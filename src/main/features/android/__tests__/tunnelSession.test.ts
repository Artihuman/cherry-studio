import { afterEach, describe, expect, it, vi } from 'vitest'

import { TUNNEL_SAFETY_DEFAULTS, TunnelSessionManager } from '../tunnel/tunnelSession'
import type {
  TunnelAuditEvent,
  TunnelChildProcess,
  TunnelSessionDependencies,
  TunnelSpawnOptions
} from '../tunnel/tunnelSession'

interface FakeSpawnHandle {
  spawn: TunnelSessionDependencies['spawn']
  killSpy: ReturnType<typeof vi.fn>
  exit: (code: number | null) => void
  emitStdout: (text: string) => void
  emitStderr: (text: string) => void
}

function createFakeSpawn(): FakeSpawnHandle {
  let exitCb: ((code: number | null) => void) | null = null
  let stdoutCb: ((chunk: string | Buffer) => void) | null = null
  let stderrCb: ((chunk: string | Buffer) => void) | null = null
  const killSpy = vi.fn()

  const child: TunnelChildProcess = {
    stdout: {
      on: (_event: 'data', cb: (chunk: string | Buffer) => void) => {
        stdoutCb = cb
      }
    },
    stderr: {
      on: (_event: 'data', cb: (chunk: string | Buffer) => void) => {
        stderrCb = cb
      }
    },
    onExit: (cb: (code: number | null) => void) => {
      exitCb = cb
    },
    kill: killSpy
  }
  const spawn = vi.fn((cmd: string, args: string[], opts: TunnelSpawnOptions) => {
    void cmd
    void args
    void opts
    return child
  })

  return {
    spawn,
    killSpy,
    exit: (code) => exitCb?.(code),
    emitStdout: (text) => stdoutCb?.(text),
    emitStderr: (text) => stderrCb?.(text)
  }
}

function buildDeps(overrides: Partial<TunnelSessionDependencies> = {}): {
  deps: TunnelSessionDependencies
  audits: TunnelAuditEvent[]
  fake: FakeSpawnHandle
} {
  const audits: TunnelAuditEvent[] = []
  const fake = createFakeSpawn()
  const deps: TunnelSessionDependencies = {
    spawn: fake.spawn,
    now: () => 1_000_000,
    randomToken: () => 'fixed-secret-token',
    audit: (event) => audits.push(event),
    ...overrides
  }
  return { deps, audits, fake }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('TunnelSessionManager validation', () => {
  it('rejects a non-loopback upstream host', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await expect(manager.start({ kind: 'cloudflared', upstreamPort: 8080, upstreamHost: '10.0.0.1' })).rejects.toThrow(
      /loopback/i
    )
    expect(fake.spawn).not.toHaveBeenCalled()
  })

  it.each([5555, 5037])('blocks port %i (adb has no authentication)', async (port) => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await expect(manager.start({ kind: 'cloudflared', upstreamPort: port })).rejects.toThrow(
      'Port 5555/5037 is blocked: adb has no authentication'
    )
    expect(fake.spawn).not.toHaveBeenCalled()
  })

  it('rejects an out-of-range upstream port', async () => {
    const { deps } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await expect(manager.start({ kind: 'cloudflared', upstreamPort: 70_000 })).rejects.toThrow(/1 and 65535/)
  })

  it('rejects frpc without an explicit self-hosted remote', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await expect(manager.start({ kind: 'frpc', upstreamPort: 8080 })).rejects.toThrow(/self-hosted/)
    expect(fake.spawn).not.toHaveBeenCalled()
  })
})

describe('TunnelSessionManager session lifecycle', () => {
  it('clamps ttlMs to the 60-minute ceiling', async () => {
    const { deps } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    const status = await manager.start({
      kind: 'cloudflared',
      upstreamPort: 8080,
      ttlMs: 9_999_999_999
    })

    expect(status.ttlMs).toBe(TUNNEL_SAFETY_DEFAULTS.maxTtlMs)
    expect(status.expiresAt).toBe(1_000_000 + TUNNEL_SAFETY_DEFAULTS.maxTtlMs)
  })

  it('uses the default TTL when none is provided', async () => {
    const { deps } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    const status = await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })

    expect(status.ttlMs).toBe(TUNNEL_SAFETY_DEFAULTS.defaultTtlMs)
  })

  it('reaches running and captures the public URL from stderr', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    const status = await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })

    expect(status.state).toBe('running')
    expect(status.publicUrl).toBeNull()
    fake.emitStderr('2026-12-08 INFO Your quick tunnel: https://demo.trycloudflare.com')
    expect(manager.getStatus().publicUrl).toBe('https://demo.trycloudflare.com')
  })

  it('throws when a session is already running', async () => {
    const { deps } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    await expect(manager.start({ kind: 'cloudflared', upstreamPort: 8081 })).rejects.toThrow(
      'Tunnel session already running'
    )
  })

  it('stops to idle and revokes the token', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    const started = await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    expect(started.token).toBe('fixed-secret-token')

    const stopped = await manager.stop('user')
    expect(stopped.state).toBe('idle')
    expect(stopped.token).toBeNull()
    expect(fake.killSpy).toHaveBeenCalledTimes(1)
  })

  it('is idempotent on repeated stop', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    await manager.stop('user')
    await expect(manager.stop('user')).resolves.toMatchObject({ state: 'idle' })
    expect(fake.killSpy).toHaveBeenCalledTimes(1)
  })

  it('marks the session failed when the child process exits', async () => {
    const { deps, fake } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    fake.exit(1)

    const status = manager.getStatus()
    expect(status.state).toBe('failed')
    expect(status.lastError).toBe('Tunnel process exited (code 1)')
    expect(status.token).toBeNull()
  })

  it('auto-stops when the TTL expires', async () => {
    vi.useFakeTimers()
    const { deps, audits } = buildDeps()
    const manager = new TunnelSessionManager(deps)

    await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    await vi.advanceTimersByTimeAsync(TUNNEL_SAFETY_DEFAULTS.defaultTtlMs)

    expect(manager.getStatus().state).toBe('idle')
    expect(audits.some((event) => event.action === 'stop' && event.reason === 'ttl')).toBe(true)
  })

  it('never writes the token plaintext into audit events', async () => {
    const { deps, audits } = buildDeps({ randomToken: () => 'super-secret-token' })
    const manager = new TunnelSessionManager(deps)

    await manager.start({ kind: 'cloudflared', upstreamPort: 8080 })
    await manager.stop('user')

    const serialized = JSON.stringify(audits)
    expect(serialized).not.toContain('super-secret-token')
    for (const event of audits) {
      expect(event).not.toHaveProperty('token')
      expect(typeof event.tokenRevoked).toBe('boolean')
    }
  })
})
