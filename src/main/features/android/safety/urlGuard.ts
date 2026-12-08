import {
  normalizeSettingsValue,
  planPrivateDnsEnable,
  planPrivateDnsRestore,
  planProxyEnable,
  planProxyRestore,
  type DeviceGuardSnapshot
} from './deviceProxy'
import { HttpForwardProxy, type ProxyDecisionRecord } from './httpForwardProxy'
import { waitForCommittedUrl } from './navigationWatcher'
import { checkConnectHost, checkUrl, DEFAULT_URL_POLICY, type UrlBlockReason, type UrlPolicyConfig } from './urlPolicy'

/**
 * The single entry point for "open a URL on the device".
 *
 * Ordering matters and is deliberate:
 *   L1 preflight (pure)  ->  L2 proxy armed + L4 settings snapshot  ->  VIEW intent
 *   ->  L3 post-commit host check  ->  force-stop if it escaped.
 *
 * `am start -a android.intent.action.VIEW` for a web URL exists in exactly one place in the
 * codebase: `issueViewIntent` below. The file-opening path in `actions/androidActions.ts` is
 * `file://` only and is not a web navigation, so it keeps its own call.
 */

export interface UrlGuardAudit {
  at: number
  deviceId: string
  originalUrl: string
  requestedUrl: string | null
  finalUrl: string | null
  decision: 'allowed' | 'blocked' | 'armed' | 'restored'
  phase: 'preflight' | 'in-transit' | 'final' | 'lifecycle'
  reason: string | null
}

export interface UrlGuardDeps {
  /** Runs the adb binary; the guard never shells out through a shell string. */
  execAdb: (
    args: string[],
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ) => Promise<{ stdout: string; stderr: string }>
  /** Fallback for L3 when DevTools is unreachable: reads the browser address bar text. */
  readAddressBar: (deviceId: string) => Promise<string | null>
  policy?: UrlPolicyConfig
  now?: () => number
  onAudit?: (entry: UrlGuardAudit) => void
  /** Stop the proxy automatically when nothing has been opened for this long. */
  idleTimeoutMs?: number
  /** DevTools is forwarded on this host port; 9222 is Chrome's own default. */
  cdpPort?: number
  /** Resolver used only when strict mode is requested; default runs never change DNS. */
  strictDnsSpecifier?: string
}

export interface OpenUrlResult {
  opened: boolean
  blocked: boolean
  reason: string | null
  /** The URL that was actually sent to the device (after normalization). */
  url: string | null
  finalUrl: string | null
  source: 'cdp' | 'address-bar' | 'none'
  commits: number
  proxyPort: number | null
}

interface DeviceGuard {
  proxy: HttpForwardProxy
  port: number
  snapshot: DeviceGuardSnapshot
  dnsChanged: boolean
  idleTimer: ReturnType<typeof setTimeout> | null
}

export class UrlGuard {
  private readonly deps: UrlGuardDeps
  private readonly policy: UrlPolicyConfig
  private readonly devices = new Map<string, DeviceGuard>()
  private readonly log: UrlGuardAudit[] = []

  constructor(deps: UrlGuardDeps) {
    this.deps = deps
    this.policy = deps.policy ?? DEFAULT_URL_POLICY
  }

  get policyConfig(): UrlPolicyConfig {
    return this.policy
  }

  getAuditLog(): UrlGuardAudit[] {
    return [...this.log]
  }

  isActive(deviceId: string): boolean {
    return this.devices.has(deviceId)
  }

  /** Device ids currently behind the proxy, with the port each is pointed at. */
  activeDevices(): { deviceId: string; port: number }[] {
    return [...this.devices.entries()].map(([deviceId, guard]) => ({ deviceId, port: guard.port }))
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private audit(entry: UrlGuardAudit): void {
    this.log.push(entry)
    if (this.log.length > 200) this.log.shift()
    this.deps.onAudit?.(entry)
  }

  private record(
    deviceId: string,
    originalUrl: string,
    decision: UrlGuardAudit['decision'],
    phase: UrlGuardAudit['phase'],
    reason: string | null,
    requestedUrl: string | null = null,
    finalUrl: string | null = null
  ): void {
    this.audit({ at: this.now(), deviceId, originalUrl, requestedUrl, finalUrl, decision, phase, reason })
  }

  private onProxyDecision(record: ProxyDecisionRecord): void {
    this.audit({
      at: record.at,
      deviceId: 'proxy',
      originalUrl: record.url,
      requestedUrl: record.url,
      finalUrl: null,
      decision: record.allowed ? 'allowed' : 'blocked',
      phase: 'in-transit',
      reason: record.reason
    })
  }

  private async exec(args: string[], signal?: AbortSignal): Promise<string> {
    const result = await this.deps.execAdb(args, { signal, timeoutMs: 20_000 })
    return `${result.stdout}${result.stderr}`.trim()
  }

  private async settingsGet(deviceId: string, key: string, signal?: AbortSignal): Promise<string | null> {
    const raw = await this.exec(['-s', deviceId, 'shell', `settings get global ${key}`], signal)
    return normalizeSettingsValue(raw)
  }

  private async shell(deviceId: string, command: string, signal?: AbortSignal): Promise<string> {
    // One argument: adb hands the whole string to the device shell, so settings values with
    // spaces or colons cannot be split by our own tokenizer.
    return this.exec(['-s', deviceId, 'shell', command], signal)
  }

  private async readSnapshot(deviceId: string, signal?: AbortSignal): Promise<DeviceGuardSnapshot> {
    return {
      httpProxy: await this.settingsGet(deviceId, 'http_proxy', signal).catch(() => null),
      privateDnsMode: await this.settingsGet(deviceId, 'private_dns_mode', signal).catch(() => null),
      privateDnsSpecifier: await this.settingsGet(deviceId, 'private_dns_specifier', signal).catch(() => null),
      browserPackage: null
    }
  }

  /**
   * Arms L2 and L4 for one device. Safe to call repeatedly; a second call is a no-op.
   */
  async start(deviceId: string, options: { strict?: boolean; signal?: AbortSignal } = {}): Promise<{ port: number }> {
    const existing = this.devices.get(deviceId)
    if (existing) return { port: existing.port }

    const snapshot = await this.readSnapshot(deviceId, options.signal)
    const proxy = new HttpForwardProxy({ policy: this.policy, onDecision: (record) => this.onProxyDecision(record) })
    const { port } = await proxy.start()
    try {
      await this.shell(deviceId, planProxyEnable(port), options.signal)
      const applied = await this.settingsGet(deviceId, 'http_proxy', options.signal)
      if (!applied || !applied.endsWith(`:${port}`)) {
        throw new Error(`Device refused the proxy setting (http_proxy=${applied ?? 'null'})`)
      }
    } catch (error) {
      await proxy.stop()
      throw error
    }

    let dnsChanged = false
    if (options.strict) {
      // Only strict mode touches DNS, and only towards a resolver the caller controls. Without one
      // there is nothing to point at, so strict mode refuses to start rather than guessing.
      const specifier = this.deps.strictDnsSpecifier
      if (!specifier) throw new Error('Strict mode requires a controlled resolver (strictDnsSpecifier)')
      for (const command of planPrivateDnsEnable(specifier)) {
        await this.shell(deviceId, command, options.signal)
      }
      dnsChanged = true
    }

    const guard: DeviceGuard = { proxy, port, snapshot, dnsChanged, idleTimer: null }
    this.devices.set(deviceId, guard)
    this.record(deviceId, '', 'armed', 'lifecycle', `proxy 10.0.2.2:${port} (was ${snapshot.httpProxy ?? 'unset'})`)
    this.resetIdle(deviceId)
    return { port }
  }

  private resetIdle(deviceId: string): void {
    const guard = this.devices.get(deviceId)
    if (!guard) return
    if (guard.idleTimer) clearTimeout(guard.idleTimer)
    const timeout = this.deps.idleTimeoutMs ?? 15 * 60 * 1000
    guard.idleTimer = setTimeout(() => {
      void this.stop(deviceId, 'idle')
    }, timeout)
    guard.idleTimer.unref?.()
  }

  /** Restores L4 exactly, then tears down L2. Idempotent. */
  async stop(deviceId: string, reason: 'user' | 'idle' | 'quit' = 'user'): Promise<void> {
    const guard = this.devices.get(deviceId)
    if (!guard) return
    this.devices.delete(deviceId)
    if (guard.idleTimer) clearTimeout(guard.idleTimer)
    let restored = false
    try {
      await this.shell(deviceId, planProxyRestore(guard.snapshot.httpProxy))
      const current = await this.settingsGet(deviceId, 'http_proxy')
      restored = normalizeSettingsValue(current) === normalizeSettingsValue(guard.snapshot.httpProxy)
      if (guard.dnsChanged) {
        for (const command of planPrivateDnsRestore(
          guard.snapshot.privateDnsMode,
          guard.snapshot.privateDnsSpecifier
        )) {
          await this.shell(deviceId, command)
        }
      }
    } finally {
      await guard.proxy.stop()
    }
    this.record(
      deviceId,
      '',
      'restored',
      'lifecycle',
      `reason=${reason} http_proxy=${restored ? 'restored' : 'restore-unverified'}`
    )
  }

  async stopAll(reason: 'quit' = 'quit'): Promise<void> {
    for (const deviceId of [...this.devices.keys()]) {
      await this.stop(deviceId, reason).catch(() => undefined)
    }
  }

  /**
   * L1 -> L2/L4 -> L3. Returns a verdict rather than throwing for policy refusals: a blocked
   * navigation is a normal answer, and the caller (agent or UI) needs the reason.
   */
  async openUrlSafe(
    deviceId: string,
    rawUrl: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<OpenUrlResult> {
    const verdict = checkUrl(rawUrl, this.policy)
    if (!verdict.ok || !verdict.normalized) {
      this.record(deviceId, rawUrl, 'blocked', 'preflight', verdict.reason ?? 'BLOCKED')
      return {
        opened: false,
        blocked: true,
        reason: verdict.reason ?? 'BLOCKED',
        url: null,
        finalUrl: null,
        source: 'none',
        commits: 0,
        proxyPort: null
      }
    }

    const { port } = await this.start(deviceId, { signal: options.signal })
    this.resetIdle(deviceId)
    const browserPackage = await this.resolveBrowserPackage(deviceId, verdict.normalized, options.signal)
    await this.issueViewIntent(deviceId, verdict.normalized, options.signal)

    const forwardPort = this.deps.cdpPort ?? 9222
    await this.exec(
      ['-s', deviceId, 'forward', `tcp:${forwardPort}`, 'localabstract:chrome_devtools_remote'],
      options.signal
    ).catch(() => undefined)
    const observation = await waitForCommittedUrl({
      port: forwardPort,
      timeoutMs: options.timeoutMs ?? 6000,
      initialUrl: verdict.normalized,
      readAddressBar: () => this.deps.readAddressBar(deviceId)
    })

    if (!observation.finalUrl) {
      // Fail closed: an unverified navigation is treated as an escape.
      await this.forceStop(deviceId, browserPackage, options.signal)
      this.record(deviceId, rawUrl, 'blocked', 'final', 'UNVERIFIED', verdict.normalized, null)
      return {
        opened: true,
        blocked: true,
        reason: 'UNVERIFIED',
        url: verdict.normalized,
        finalUrl: null,
        source: 'none',
        commits: observation.commits,
        proxyPort: port
      }
    }

    const finalVerdict = checkUrl(observation.finalUrl, this.policy)
    const finalHostVerdict = checkConnectHost(new URL(observation.finalUrl).hostname, this.policy)
    if (!finalVerdict.ok || !finalHostVerdict.ok) {
      await this.forceStop(deviceId, browserPackage, options.signal)
      const reason: UrlBlockReason | string = finalVerdict.reason ?? finalHostVerdict.reason ?? 'BLOCKED'
      this.record(deviceId, rawUrl, 'blocked', 'final', reason, verdict.normalized, observation.finalUrl)
      return {
        opened: true,
        blocked: true,
        reason,
        url: verdict.normalized,
        finalUrl: observation.finalUrl,
        source: observation.source,
        commits: observation.commits,
        proxyPort: port
      }
    }

    this.record(deviceId, rawUrl, 'allowed', 'final', null, verdict.normalized, observation.finalUrl)
    return {
      opened: true,
      blocked: false,
      reason: null,
      url: verdict.normalized,
      finalUrl: observation.finalUrl,
      source: observation.source,
      commits: observation.commits,
      proxyPort: port
    }
  }

  /**
   * The only place a web URL becomes a VIEW intent. Everything else must go through openUrlSafe.
   */
  private async issueViewIntent(deviceId: string, url: string, signal?: AbortSignal): Promise<void> {
    await this.exec(
      ['-s', deviceId, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url, '-f', '0x10000000'],
      signal
    )
  }

  private async resolveBrowserPackage(deviceId: string, url: string, signal?: AbortSignal): Promise<string | null> {
    try {
      const output = await this.exec(
        [
          '-s',
          deviceId,
          'shell',
          'cmd',
          'package',
          'resolve-activity',
          '--brief',
          '-a',
          'android.intent.action.VIEW',
          '-d',
          url
        ],
        signal
      )
      const line = output
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter((entry) => entry.includes('/'))
        .pop()
      return line?.split('/')[0] ?? null
    } catch {
      return null
    }
  }

  private async forceStop(deviceId: string, packageName: string | null, signal?: AbortSignal): Promise<void> {
    const target = packageName ?? 'com.android.chrome'
    await this.exec(['-s', deviceId, 'shell', 'am', 'force-stop', target], signal).catch(() => undefined)
  }

  async dispose(): Promise<void> {
    await this.stopAll('quit')
  }
}
