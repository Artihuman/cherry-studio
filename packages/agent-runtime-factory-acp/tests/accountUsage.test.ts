import { afterEach, expect, it, vi } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { AcpAccountReader, AcpInitializeResponse } from '@cherrystudio/agent-runtime-acp/v1'
import type { LaunchSpec, SpawnStdio } from '@cherrystudio/agent-runtime/stdio'

import { readFactoryAccount, readFactorySubscriptionUsage } from '../src/accountUsage'

type Agent = Parameters<AcpAccountReader>[0]
type AcpLaunch = Parameters<AcpAccountReader>[2]

const observer = new AbortController().signal
// Relative to now: the reader compares the window end against the wall clock.
const future = Date.now() + 7 * 24 * 60 * 60 * 1000
const launch: LaunchSpec = { executable: 'droid', args: [], cwd: '/test', env: {} }
/** Factory usage is read over HTTP; spawning a CLI here would be a defect. */
const noSpawn: SpawnStdio = () => {
  throw new Error('Factory usage must not spawn a CLI process')
}

/** A fake ACP peer that records the methods the reader asks for. */
function fakeAgent(reply: unknown) {
  const methods: string[] = []
  const agent = {
    request: async (method: string) => {
      methods.push(method)
      if (reply instanceof Error) throw reply
      return reply
    }
  } as unknown as Agent
  return { agent, methods }
}

function initialized(agentCapabilities?: Record<string, unknown>) {
  return { protocolVersion: 1, agentCapabilities } as unknown as AcpInitializeResponse
}

function acpLaunch(env: Record<string, string> = {}): AcpLaunch {
  return { args: [], env }
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

afterEach(() => vi.restoreAllMocks())

it('does not read an account when an API key already drives the runtime', async () => {
  const { agent, methods } = fakeAgent({ state: 'authenticated' })
  await expect(
    readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch({ FACTORY_API_KEY: 'test-key' }))
  ).resolves.toEqual({ status: 'unknown' })
  expect(methods).toEqual([])
})

it.each([
  ['the agent advertises no capabilities', undefined],
  ['the agent advertises no auth method', {}],
  ['the agent disables auth', { auth: { status: false } }],
  ['the agent omits the auth status', { auth: {} }]
])('reports no account support when %s', async (_case, capabilities) => {
  const { agent, methods } = fakeAgent({ state: 'authenticated' })
  await expect(readFactoryAccount(agent, initialized(capabilities), acpLaunch())).resolves.toEqual({
    status: 'unsupported'
  })
  expect(methods).toEqual([])
})

it('reports a signed-out CLI', async () => {
  const { agent } = fakeAgent({ state: 'unauthenticated' })
  await expect(readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch())).resolves.toEqual({
    status: 'signed-out'
  })
})

it('reports an unrecognised account status as unknown rather than guessing', async () => {
  const { agent } = fakeAgent({ state: 'expired' })
  await expect(readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch())).resolves.toEqual({
    status: 'unknown'
  })
})

it('reports the active account email', async () => {
  const { agent, methods } = fakeAgent({
    state: 'authenticated',
    accounts: [
      { active: false, email: 'old@example.test' },
      { active: true, email: '  dev@example.test  ' }
    ]
  })
  await expect(readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch())).resolves.toEqual({
    status: 'signed-in',
    account: { email: 'dev@example.test' }
  })
  expect(methods).toEqual(['auth/status'])
})

it('does not present a Factory API key account as a signed-in user', async () => {
  const { agent } = fakeAgent({ state: 'authenticated', accounts: [{ active: true, label: 'Factory API key' }] })
  await expect(readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch())).resolves.toEqual({
    status: 'unknown'
  })
})

it('reports signed-in without identity details when no account is active', async () => {
  const { agent } = fakeAgent({ state: 'authenticated', accounts: [{ active: false, email: 'dev@example.test' }] })
  await expect(readFactoryAccount(agent, initialized({ auth: { status: true } }), acpLaunch())).resolves.toEqual({
    status: 'signed-in'
  })
})

it('reports no usage without a Factory API key', async () => {
  await expect(readFactorySubscriptionUsage(launch, noSpawn, observer)).resolves.toEqual({ status: 'unsupported' })
})

it.each([
  ['a non-Factory host', 'https://relay.example'],
  ['the plain-HTTP Factory host', 'http://api.factory.ai'],
  ['a Factory-looking subdomain', 'https://api.factory.ai.example.test']
])('refuses to send the API key to %s', async (_case, baseUrl) => {
  const requested: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    requested.push(String(url))
    return Response.json({})
  })
  await expect(
    readFactorySubscriptionUsage(
      { ...launch, env: { FACTORY_API_KEY: 'test-key', FACTORY_API_BASE_URL: baseUrl } },
      noSpawn,
      observer
    )
  ).resolves.toEqual({ status: 'unsupported' })
  expect(requested).toEqual([])
})

it('reads limits from the EU host when the runtime is pointed there', async () => {
  const requested: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    requested.push(String(url))
    return Response.json({ limits: { standard: { weekly: { usedPercent: 10 } } } })
  })
  await readFactorySubscriptionUsage(
    { ...launch, env: { FACTORY_API_KEY: 'test-key', FACTORY_API_BASE_URL: 'https://api.eu.factory.ai/v1' } },
    noSpawn,
    observer
  )
  expect(requested).toEqual(['https://api.eu.factory.ai/api/billing/limits'])
})

it('reports both standard and core limits as windows with their period durations', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      hasActiveSubscription: true,
      limits: {
        standard: { fiveHour: { usedPercent: 25, windowEnd: new Date(future).toISOString() } },
        core: { monthly: { usedPercent: 50 } }
      }
    })
  )
  const result = await readFactorySubscriptionUsage(
    { ...launch, env: { FACTORY_API_KEY: 'test-key' } },
    noSpawn,
    observer
  )
  const windows = windowsOf(result)
  expect(windows.map(({ id, label, durationMinutes }) => ({ id, label, durationMinutes }))).toEqual([
    { id: 'standard:fiveHour', label: 'Droid', durationMinutes: 300 },
    { id: 'core:monthly', label: 'Droid Core', durationMinutes: undefined }
  ])
  expect(windows[0]).toMatchObject({ usedRatio: 0.25, resetsAt: future })
  expect(windows[1].usedRatio).toBeCloseTo(0.5, 10)
})

it('treats a limit whose window has already elapsed as fully reset', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({
      limits: { standard: { weekly: { usedPercent: 90, windowEnd: new Date(Date.now() - 86_400_000).toISOString() } } }
    })
  )
  const result = await readFactorySubscriptionUsage(
    { ...launch, env: { FACTORY_API_KEY: 'test-key' } },
    noSpawn,
    observer
  )
  expect(windowsOf(result)[0]).toMatchObject({ usedRatio: 0, resetsAt: undefined })
})

it.each([
  ['an unlimited limit', { unlimited: true, usedPercent: 50 }],
  ['a limit without a used percentage', {}],
  ['a null used percentage', { usedPercent: null }]
])('omits %s from the reported windows', async (_case, limit) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ limits: { standard: { fiveHour: limit } } })
  )
  await expect(
    readFactorySubscriptionUsage({ ...launch, env: { FACTORY_API_KEY: 'test-key' } }, noSpawn, observer)
  ).resolves.toEqual({ status: 'unavailable' })
})

it('reports no subscription when the account has none and no limit is active', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ hasActiveSubscription: false }))
  await expect(
    readFactorySubscriptionUsage({ ...launch, env: { FACTORY_API_KEY: 'test-key' } }, noSpawn, observer)
  ).resolves.toEqual({ status: 'unsupported' })
})

it.each([
  [401, 'signed-out'],
  [403, 'signed-out'],
  [404, 'unsupported'],
  [500, 'unavailable']
] as const)('maps HTTP %i onto %s', async (status, expected) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status }))
  await expect(
    readFactorySubscriptionUsage({ ...launch, env: { FACTORY_API_KEY: 'test-key' } }, noSpawn, observer)
  ).resolves.toEqual({ status: expected })
})

it('never reports usage from a malformed limit reply', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
    Response.json({ limits: { standard: { fiveHour: { usedPercent: '25' } } } })
  )
  await expect(
    readFactorySubscriptionUsage({ ...launch, env: { FACTORY_API_KEY: 'test-key' } }, noSpawn, observer)
  ).rejects.toThrow()
})
