/**
 * One-shot tunnel session state machine for the Android remote-access feature.
 *
 * v1 does not bundle tunnel binaries; this manager only spawns a binary the user
 * already has installed, exposes a single loopback upstream for a bounded TTL,
 * and revokes the session token on stop. Spawn, clock, token generation and audit
 * sinks are all injected so the state machine is testable without real processes.
 */

import { randomBytes } from 'node:crypto'

export type TunnelState = 'idle' | 'starting' | 'running' | 'stopping' | 'failed'

export type TunnelKind = 'cloudflared' | 'frpc'

export type TunnelStopReason = 'user' | 'ttl' | 'quit' | 'error' | 'kill'

export interface TunnelStatus {
  state: TunnelState
  kind: TunnelKind | null
  publicUrl: string | null
  upstream: string | null
  startedAt: number | null
  expiresAt: number | null
  ttlMs: number | null
  token: string | null
  lastError: string | null
}

export interface TunnelAuditEvent {
  action: 'start' | 'stop'
  at: number
  kind: TunnelKind | null
  upstream: string | null
  publicUrl: string | null
  ttlMs: number | null
  tokenRevoked: boolean
  reason?: TunnelStopReason
}

/**
 * Hard-coded safety defaults. Read-only: callers cannot loosen the loopback-only
 * upstream, the TTL ceiling, or the blocked ADB ports through configuration.
 */
export const TUNNEL_SAFETY_DEFAULTS = Object.freeze({
  upstreamHost: '127.0.0.1',
  defaultTtlMs: 30 * 60 * 1000,
  maxTtlMs: 60 * 60 * 1000,
  blockedPorts: Object.freeze([5555, 5037]),
  exposeAdbByDefault: false,
  sessionMode: 'one-shot'
})

export interface FrpcRemoteOptions {
  serverAddr: string
  serverPort: number
  token: string
}

export interface TunnelStartOptions {
  kind: TunnelKind
  upstreamPort: number
  upstreamHost?: string
  ttlMs?: number
  remote?: FrpcRemoteOptions
}

export interface TunnelOutputChannel {
  on: (event: 'data', cb: (chunk: string | Buffer) => void) => void
}

export interface TunnelChildProcess {
  stdout?: TunnelOutputChannel
  stderr?: TunnelOutputChannel
  onExit: (cb: (code: number | null) => void) => void
  kill: () => void
}

export interface TunnelSpawnOptions {
  upstreamPort: number
  upstreamHost: string
}

export interface TunnelSessionDependencies {
  spawn: (cmd: string, args: string[], opts: TunnelSpawnOptions) => TunnelChildProcess
  now?: () => number
  randomToken?: () => string
  audit?: (event: TunnelAuditEvent) => void
}

const PUBLIC_URL_PATTERN = /https?:\/\/\S+/
const LOOPBACK_HOSTS = ['127.0.0.1', '::1'] as const

export class TunnelSessionManager {
  private readonly deps: TunnelSessionDependencies
  private status: TunnelStatus
  private child: TunnelChildProcess | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(deps: TunnelSessionDependencies) {
    this.deps = deps
    this.status = {
      state: 'idle',
      kind: null,
      publicUrl: null,
      upstream: null,
      startedAt: null,
      expiresAt: null,
      ttlMs: null,
      token: null,
      lastError: null
    }
  }

  async start(options: TunnelStartOptions): Promise<TunnelStatus> {
    if (this.status.state === 'starting' || this.status.state === 'running') {
      throw new Error('Tunnel session already running')
    }

    const upstreamHost = options.upstreamHost ?? TUNNEL_SAFETY_DEFAULTS.upstreamHost
    if (!LOOPBACK_HOSTS.includes(upstreamHost as (typeof LOOPBACK_HOSTS)[number])) {
      throw new Error('Tunnel upstream must be a loopback address (127.0.0.1 or ::1) only')
    }

    const port = options.upstreamPort
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('upstreamPort must be an integer between 1 and 65535')
    }
    if (TUNNEL_SAFETY_DEFAULTS.blockedPorts.includes(port)) {
      throw new Error('Port 5555/5037 is blocked: adb has no authentication')
    }

    const requestedTtl = options.ttlMs ?? TUNNEL_SAFETY_DEFAULTS.defaultTtlMs
    const ttlMs = Math.min(Math.max(requestedTtl, 1), TUNNEL_SAFETY_DEFAULTS.maxTtlMs)

    const { cmd, args } = this.buildCommand(options, port)

    const now = this.deps.now?.() ?? Date.now()
    const token = this.deps.randomToken?.() ?? randomBytes(16).toString('hex')

    this.status = {
      state: 'starting',
      kind: options.kind,
      publicUrl: null,
      upstream: `${upstreamHost}:${port}`,
      startedAt: now,
      expiresAt: now + ttlMs,
      ttlMs,
      token,
      lastError: null
    }

    const child = this.deps.spawn(cmd, args, { upstreamPort: port, upstreamHost })
    this.child = child
    this.attachOutput(child)
    child.onExit((code) => this.handleExit(code))

    this.status.state = 'running'
    this.clearTimer()
    this.timer = setTimeout(() => {
      void this.stop('ttl')
    }, ttlMs)

    this.emitAudit('start', { tokenRevoked: false })
    return this.getStatus()
  }

  async stop(reason: TunnelStopReason = 'user'): Promise<TunnelStatus> {
    if (this.status.state === 'idle') return this.getStatus()

    this.status.state = 'stopping'
    this.clearTimer()
    this.child?.kill()
    this.child = null

    const tokenRevoked = this.status.token !== null
    const snapshot = {
      kind: this.status.kind,
      upstream: this.status.upstream,
      publicUrl: this.status.publicUrl,
      ttlMs: this.status.ttlMs
    }
    this.status = {
      state: 'idle',
      kind: null,
      publicUrl: null,
      upstream: null,
      startedAt: null,
      expiresAt: null,
      ttlMs: null,
      token: null,
      lastError: reason === 'error' ? this.status.lastError : null
    }

    this.emitAudit('stop', { ...snapshot, tokenRevoked, reason })
    return this.getStatus()
  }

  kill(): Promise<TunnelStatus> {
    return this.stop('kill')
  }

  getStatus(): TunnelStatus {
    return { ...this.status }
  }

  private buildCommand(options: TunnelStartOptions, port: number): { cmd: string; args: string[] } {
    if (options.kind === 'cloudflared') {
      return {
        cmd: 'cloudflared',
        args: ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate']
      }
    }

    const remote = options.remote
    if (!remote || !remote.serverAddr || !remote.serverPort || !remote.token) {
      throw new Error(
        'frpc requires a self-hosted server: provide remote.serverAddr, remote.serverPort and remote.token'
      )
    }
    return {
      cmd: 'frpc',
      args: [
        'http',
        '--serverAddr',
        remote.serverAddr,
        '--serverPort',
        String(remote.serverPort),
        '--token',
        remote.token,
        '--localPort',
        String(port)
      ]
    }
  }

  private attachOutput(child: TunnelChildProcess): void {
    const capture = (channel: TunnelOutputChannel | undefined) => {
      if (!channel) return
      channel.on('data', (chunk) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString()
        const match = text.match(PUBLIC_URL_PATTERN)
        if (match && this.status.publicUrl === null) {
          this.status.publicUrl = match[0]
        }
      })
    }
    capture(child.stdout)
    capture(child.stderr)
  }

  private handleExit(code: number | null): void {
    if (this.status.state !== 'running' && this.status.state !== 'starting') return
    this.clearTimer()
    this.child = null
    this.status.state = 'failed'
    this.status.lastError = `Tunnel process exited (code ${code ?? 'null'})`
    this.status.token = null
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private emitAudit(action: 'start' | 'stop', extra: Partial<TunnelAuditEvent>): void {
    this.deps.audit?.({
      action,
      at: this.deps.now?.() ?? Date.now(),
      kind: this.status.kind,
      upstream: this.status.upstream,
      publicUrl: this.status.publicUrl,
      ttlMs: this.status.ttlMs,
      tokenRevoked: false,
      ...extra
    })
  }
}
