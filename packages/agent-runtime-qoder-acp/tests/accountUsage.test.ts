import { beforeEach, expect, it, vi } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { LaunchSpec } from '@cherrystudio/agent-runtime/stdio'

const harness = vi.hoisted(() => {
  interface DaemonCall {
    sdk: 'global' | 'cn'
    auth: unknown
    executable: string
  }
  interface FakeDaemon {
    stopped: boolean
    getUsageInfo(): Promise<unknown>
    stop(): Promise<void>
  }
  const calls: DaemonCall[] = []
  const daemons: FakeDaemon[] = []
  let behaviour: { usage?: unknown; error?: unknown } = {}

  const startDaemonFor = (sdk: 'global' | 'cn') => async (options: Record<string, unknown>) => {
    calls.push({
      sdk,
      auth: options.auth,
      executable: String(options.pathToQoderCLIExecutable)
    })
    if (behaviour.error) throw behaviour.error
    const daemon: FakeDaemon = {
      stopped: false,
      getUsageInfo: async () => behaviour.usage,
      stop: async () => {
        daemon.stopped = true
      }
    }
    daemons.push(daemon)
    return daemon
  }

  return {
    calls,
    daemons,
    behave(next: { usage?: unknown; error?: unknown }) {
      behaviour = next
    },
    reset() {
      calls.length = 0
      daemons.length = 0
      behaviour = {}
    },
    startDaemonFor
  }
})

vi.mock('@qoder-ai/qoder-agent-sdk', () => ({
  startDaemon: harness.startDaemonFor('global'),
  accessToken: (token: string) => ({ kind: 'global-token', token }),
  qodercliAuth: () => ({ kind: 'global-cli' })
}))

vi.mock('@qodercn-ai/qodercn-agent-sdk', () => ({
  startDaemon: harness.startDaemonFor('cn'),
  accessToken: (token: string) => ({ kind: 'cn-token', token }),
  qodercliAuth: () => ({ kind: 'cn-cli' })
}))

const { readQoderSubscriptionUsage } = await import('../src/accountUsage')

const observer = new AbortController().signal
const launch: LaunchSpec = { executable: '/opt/qoder/qodercli', args: [], cwd: '/test', env: {} }

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

beforeEach(() => harness.reset())

it('authenticates the global runtime with the global personal access token', async () => {
  harness.behave({ usage: { userQuota: { used: 1, total: 2 } } })
  await readQoderSubscriptionUsage(
    'global',
    { ...launch, env: { QODER_PERSONAL_ACCESS_TOKEN: ' global-token ' } },
    () => undefined as never,
    observer
  )
  expect(harness.calls).toEqual([
    { sdk: 'global', auth: { kind: 'global-token', token: 'global-token' }, executable: '/opt/qoder/qodercli' }
  ])
})

it('authenticates the China runtime with the China personal access token', async () => {
  harness.behave({ usage: { userQuota: { used: 1, total: 2 } } })
  await readQoderSubscriptionUsage(
    'cn',
    { ...launch, env: { QODERCN_PERSONAL_ACCESS_TOKEN: 'cn-token' } },
    () => undefined as never,
    observer
  )
  expect(harness.calls).toEqual([
    { sdk: 'cn', auth: { kind: 'cn-token', token: 'cn-token' }, executable: '/opt/qoder/qodercli' }
  ])
})

it('falls back to the CLI login when no personal access token is configured', async () => {
  harness.behave({ usage: { userQuota: { used: 1, total: 2 } } })
  await readQoderSubscriptionUsage('cn', launch, () => undefined as never, observer)
  expect(harness.calls[0].auth).toEqual({ kind: 'cn-cli' })
})

it('reads the plan, add-on and organization quotas as used ratios', async () => {
  harness.behave({
    usage: {
      userQuota: { used: 30, total: 120 },
      addOnQuota: { used: 5, total: 10 },
      orgResourcePackage: { used: 0, cap: 100 }
    }
  })
  const result = await readQoderSubscriptionUsage('global', launch, () => undefined as never, observer)
  const windows = windowsOf(result)
  expect(windows.map(({ id, label }) => ({ id, label }))).toEqual([
    { id: 'plan', label: 'Qoder' },
    { id: 'add-on', label: 'Qoder Add-on' },
    { id: 'organization', label: 'Qoder Organization' }
  ])
  expect(windows.map(({ usedRatio }) => usedRatio)).toEqual([0.25, 0.5, 0])
})

it.each([
  ['a zero quota', { userQuota: { used: 5, total: 0 } }],
  ['a missing quota total', { userQuota: { used: 5 } }],
  ['a negative used amount', { userQuota: { used: -5, total: 100 } }],
  ['a non-finite used amount', { userQuota: { used: Number.POSITIVE_INFINITY, total: 100 } }],
  ['no quota at all', {}]
])('reports no usage for %s', async (_case, usage) => {
  harness.behave({ usage })
  await expect(readQoderSubscriptionUsage('global', launch, () => undefined as never, observer)).resolves.toEqual({
    status: 'unavailable'
  })
})

it('reports no usage when the daemon returns nothing', async () => {
  harness.behave({ usage: undefined })
  await expect(readQoderSubscriptionUsage('global', launch, () => undefined as never, observer)).resolves.toEqual({
    status: 'unavailable'
  })
})

it.each([
  [{ code: 'AUTH_FAILED' }, 'signed-out'],
  [{ code: 'AUTH_PAYLOAD_REQUIRED' }, 'signed-out'],
  [{ code: 'METHOD_NOT_FOUND' }, 'unsupported'],
  [{ code: -32601 }, 'unsupported'],
  [{ code: 'SOMETHING_ELSE' }, 'unavailable'],
  [new Error('daemon crashed'), 'unavailable']
] as const)('maps the daemon failure %s onto %s', async (error, status) => {
  harness.behave({ error })
  await expect(readQoderSubscriptionUsage('global', launch, () => undefined as never, observer)).resolves.toEqual({
    status
  })
})

it('stops the daemon once the usage has been read', async () => {
  harness.behave({ usage: { userQuota: { used: 1, total: 2 } } })
  await readQoderSubscriptionUsage('global', launch, () => undefined as never, observer)
  expect(harness.daemons).toHaveLength(1)
  expect(harness.daemons[0].stopped).toBe(true)
})

it('stops the daemon when the observer has already aborted', async () => {
  harness.behave({ usage: { userQuota: { used: 1, total: 2 } } })
  const aborted = AbortSignal.abort()
  await expect(readQoderSubscriptionUsage('global', launch, () => undefined as never, aborted)).rejects.toThrow()
  expect(harness.calls).toHaveLength(0)
})
