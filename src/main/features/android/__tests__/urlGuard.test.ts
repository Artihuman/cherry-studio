import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { UrlGuard, type UrlGuardAudit } from '../safety/urlGuard'
import { DEFAULT_URL_POLICY } from '../safety/urlPolicy'

/**
 * Drives the guard with a fake adb that keeps the two settings it is asked to change, so the
 * ordering (snapshot -> proxy up -> settings -> intent -> final check) is observable in the
 * command log rather than assumed.
 */

interface FakeAdb {
  commands: string[]
  settings: Map<string, string>
  exec: (args: string[]) => Promise<{ stdout: string; stderr: string }>
}

function createFakeAdb(initial: Record<string, string> = {}): FakeAdb {
  const commands: string[] = []
  const settings = new Map(Object.entries(initial))
  const exec = async (args: string[]) => {
    const command = args.includes('shell') ? args.slice(args.indexOf('shell') + 1).join(' ') : args.join(' ')
    commands.push(command)
    if (command.startsWith('settings get global ')) {
      const key = command.slice('settings get global '.length)
      return { stdout: `${settings.get(key) ?? 'null'}\n`, stderr: '' }
    }
    if (command.startsWith('settings put global ')) {
      const rest = command.slice('settings put global '.length)
      const separator = rest.indexOf(' ')
      settings.set(separator < 0 ? rest : rest.slice(0, separator), separator < 0 ? '' : rest.slice(separator + 1))
      return { stdout: '', stderr: '' }
    }
    if (command.startsWith('settings delete global ')) {
      settings.delete(command.slice('settings delete global '.length))
      return { stdout: '', stderr: '' }
    }
    if (command.startsWith('cmd package resolve-activity')) {
      return { stdout: 'priority=0 preferredOrder=0\ncom.android.chrome/.Main\n', stderr: '' }
    }
    return { stdout: 'ok', stderr: '' }
  }
  return { commands, settings, exec }
}

function guardFor(adb: FakeAdb, finalUrl: string | null, audits: UrlGuardAudit[]): UrlGuard {
  return new UrlGuard({
    execAdb: adb.exec,
    readAddressBar: async () => finalUrl,
    policy: { ...DEFAULT_URL_POLICY, ipLiteralAllowlist: ['127.0.0.1'] },
    cdpPort: 1,
    // The fake DevTools port is closed; keep the fallback wait short so the suite stays fast.
    idleTimeoutMs: 60_000,
    onAudit: (entry) => audits.push(entry)
  })
}

const DEVICE = 'emulator-5554'

/** The fake DevTools port is closed, so the address-bar fallback is reached immediately. */
function open(guard: UrlGuard, url: string) {
  return guard.openUrlSafe(DEVICE, url, { timeoutMs: 250 })
}

describe('UrlGuard L1 preflight', () => {
  it('refuses a non-http scheme before touching adb at all', async () => {
    const adb = createFakeAdb()
    const audits: UrlGuardAudit[] = []
    const guard = guardFor(adb, 'https://evil.test/', audits)
    const result = await open(guard, 'market://details?id=com.example')
    expect(result.blocked).toBe(true)
    expect(result.reason).toBe('SCHEME')
    expect(adb.commands).toHaveLength(0)
    expect(audits[0]).toMatchObject({ phase: 'preflight', decision: 'blocked', reason: 'SCHEME' })
  })

  it('refuses a redirect gate and exposes the destination without opening it', async () => {
    const adb = createFakeAdb()
    const guard = guardFor(adb, null, [])
    const result = await open(guard, 'https://news.test/out?url=https%3A%2F%2Fevil.test')
    expect(result.blocked).toBe(true)
    expect(result.reason).toBe('REDIRECT_GATE')
    expect(adb.commands).toHaveLength(0)
  })
})

describe('UrlGuard L2/L4 arming', () => {
  it('arms a loopback proxy, sets the guest alias and sends one VIEW intent', async () => {
    const adb = createFakeAdb({ http_proxy: ':0' })
    const audits: UrlGuardAudit[] = []
    const guard = guardFor(adb, 'https://f-droid.org/packages/org.fdroid.fdroid/', audits)
    const result = await open(guard, 'https://f-droid.org/packages/org.fdroid.fdroid/')

    expect(result.blocked).toBe(false)
    expect(result.opened).toBe(true)
    expect(result.proxyPort).toBeGreaterThan(0)

    const settingWrite = adb.commands.find((command) => command.startsWith('settings put global http_proxy '))
    expect(settingWrite?.split(' ').at(-1)).toMatch(/^10\.0\.2\.2:\d+$/)
    const viewIntent = adb.commands.filter((command) => command.startsWith('am start'))
    expect(viewIntent).toHaveLength(1)
    expect(viewIntent[0]).toContain('android.intent.action.VIEW')
    expect(viewIntent[0]).toContain('https://f-droid.org/packages/org.fdroid.fdroid/')
    expect(audits.some((entry) => entry.decision === 'allowed' && entry.phase === 'final')).toBe(true)

    // A second call reuses the armed session instead of stacking proxies.
    await open(guard, 'https://f-droid.org/')
    const settingWrites = adb.commands.filter((command) => command.startsWith('settings put global http_proxy '))
    expect(settingWrites).toHaveLength(1)
    await guard.dispose()
  })
})

describe('UrlGuard L3 post-commit', () => {
  it('force-stops the browser when the committed host is denylisted', async () => {
    const adb = createFakeAdb({ http_proxy: ':0' })
    const audits: UrlGuardAudit[] = []
    const guard = guardFor(adb, 'https://evil.test/landing', audits)
    const result = await open(guard, 'https://f-droid.org/')

    expect(result.blocked).toBe(true)
    expect(result.reason).toBe('DENYLIST')
    expect(result.finalUrl).toBe('https://evil.test/landing')
    const forceStop = adb.commands.find((command) => command.startsWith('am force-stop'))
    expect(forceStop?.split(' ').at(-1)).toBe('com.android.chrome')
    expect(audits.some((entry) => entry.phase === 'final' && entry.decision === 'blocked')).toBe(true)
    await guard.dispose()
  })

  it('fails closed when neither DevTools nor the address bar reports a URL', async () => {
    const adb = createFakeAdb({ http_proxy: ':0' })
    const guard = guardFor(adb, null, [])
    const result = await open(guard, 'https://f-droid.org/')
    expect(result.blocked).toBe(true)
    expect(result.reason).toBe('UNVERIFIED')
    expect(adb.commands.some((command) => command.startsWith('am force-stop'))).toBe(true)
    await guard.dispose()
  })
})

describe('UrlGuard L4 restore', () => {
  it('restores the no-proxy marker exactly', async () => {
    const adb = createFakeAdb({ http_proxy: ':0' })
    const audits: UrlGuardAudit[] = []
    const guard = guardFor(adb, 'https://f-droid.org/', audits)
    await open(guard, 'https://f-droid.org/')
    await guard.stop(DEVICE, 'user')

    expect(adb.settings.get('http_proxy')).toBe(':0')
    expect(adb.commands.filter((command) => command === 'settings put global http_proxy :0')).toHaveLength(1)
    expect(audits.at(-1)).toMatchObject({ decision: 'restored', phase: 'lifecycle' })
    expect(audits.at(-1)?.reason).toContain('http_proxy=restored')
  })

  it('deletes the key when it was never set', async () => {
    const adb = createFakeAdb()
    const guard = guardFor(adb, 'https://f-droid.org/', [])
    await open(guard, 'https://f-droid.org/')
    await guard.stop(DEVICE, 'user')
    expect(adb.settings.has('http_proxy')).toBe(false)
    expect(adb.commands.some((command) => command === 'settings delete global http_proxy')).toBe(true)
  })

  it('does not leave a proxy behind when the device refuses the setting', async () => {
    const guard = new UrlGuard({
      execAdb: async () => ({ stdout: 'null\n', stderr: '' }),
      readAddressBar: async () => null,
      cdpPort: 1
    })
    await expect(open(guard, 'https://f-droid.org/')).rejects.toThrow(/refused the proxy setting/)
    expect(guard.isActive(DEVICE)).toBe(false)
  })
})

describe('single VIEW call site', () => {
  it('keeps web VIEW intents inside the guard', async () => {
    const root = process.cwd()
    const androidRoot = path.join(root, 'src/main/features/android')
    const files: string[] = []
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === '__tests__') continue
          await walk(full)
        } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
          files.push(full)
        }
      }
    }
    await walk(androidRoot)
    const withViewIntent: string[] = []
    for (const file of files) {
      const content = await readFile(file, 'utf8')
      if (content.includes('android.intent.action.VIEW')) {
        withViewIntent.push(path.relative(root, file).split(path.sep).join('/'))
      }
    }
    expect(withViewIntent.sort()).toEqual([
      'src/main/features/android/actions/androidActions.ts',
      'src/main/features/android/safety/urlGuard.ts'
    ])
    // The other call site is the file:// opener: it is not a web navigation and must stay file-only.
    const fileOpen = await readFile(path.join(androidRoot, 'actions/androidActions.ts'), 'utf8')
    expect(fileOpen).toContain('file://${target}')
  })
})
