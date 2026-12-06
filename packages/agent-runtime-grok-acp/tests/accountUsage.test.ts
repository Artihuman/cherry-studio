import { expect, it } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type {
  AcpAccountReader,
  AcpInitializeResponse,
  AcpSubscriptionUsageReader
} from '@cherrystudio/agent-runtime-acp/v1'

import { readGrokAccount, readGrokSubscriptionUsage } from '../src/accountUsage'

type Agent = Parameters<AcpAccountReader>[0]
type Target = Parameters<AcpSubscriptionUsageReader>[2]

/**
 * A fake ACP peer. `reply` is either the response value or the error to throw,
 * keyed by method so a test can fail `authenticate` while `_x.ai/billing` succeeds.
 */
function fakeAgent(replies: Record<string, unknown>) {
  const methods: string[] = []
  const agent = {
    request: async (method: string) => {
      methods.push(method)
      const reply = replies[method]
      if (reply instanceof Error) throw reply
      if (reply === undefined) throw new Error(`unexpected ACP method ${method}`)
      return reply
    }
  } as unknown as Agent
  return { agent, methods }
}

function initialized(authMethodIds?: string[]) {
  return {
    protocolVersion: 1,
    ...(authMethodIds && { authMethods: authMethodIds.map((id) => ({ id, name: id })) })
  } as unknown as AcpInitializeResponse
}

function target(env: Record<string, string> = {}): Target {
  return { env }
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

it.each([['XAI_API_KEY'], ['GROK_API_KEY'], ['XAI_BASE_URL'], ['GROK_BASE_URL']])(
  'reports an unknown account when %s configures an API-key runtime',
  async (name) => {
    const { agent, methods } = fakeAgent({ authenticate: {} })
    await expect(
      readGrokAccount(agent, initialized(['cached_token']), { args: [], env: { [name]: 'value' } })
    ).resolves.toEqual({
      status: 'unknown'
    })
    expect(methods).toEqual([])
  }
)

it('reports a signed-in account when the cached token authenticates', async () => {
  const { agent, methods } = fakeAgent({ authenticate: {} })
  await expect(readGrokAccount(agent, initialized(['cached_token']), { args: [], env: {} })).resolves.toEqual({
    status: 'signed-in'
  })
  expect(methods).toEqual(['authenticate'])
})

it('reports an unknown account when the cached token check fails', async () => {
  const { agent } = fakeAgent({ authenticate: new Error('transport closed') })
  await expect(readGrokAccount(agent, initialized(['cached_token']), { args: [], env: {} })).resolves.toEqual({
    status: 'unknown'
  })
})

it.each([
  ['only the browser login method is offered', ['grok.com'], 'signed-out'],
  ['no login method is offered', [], 'unknown'],
  ['no methods are advertised', undefined, 'unknown']
] as const)('reports %s as %s', async (_case, methods, expected) => {
  const { agent } = fakeAgent({})
  await expect(readGrokAccount(agent, initialized(methods), { args: [], env: {} })).resolves.toEqual({
    status: expected
  })
})

it.each([['XAI_API_KEY'], ['GROK_API_KEY'], ['XAI_BASE_URL'], ['GROK_BASE_URL']])(
  'reports no subscription usage when %s configures an API-key runtime',
  async (name) => {
    const { agent, methods } = fakeAgent({ '_x.ai/billing': { config: {} } })
    await expect(readGrokSubscriptionUsage(agent, initialized(), target({ [name]: 'value' }))).resolves.toEqual({
      status: 'unsupported'
    })
    expect(methods).toEqual([])
  }
)

it('reads the credit usage percentage as the used ratio', async () => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config: { creditUsagePercent: 42 } } })
  await expect(readGrokSubscriptionUsage(agent, initialized(), target())).resolves.toMatchObject({
    status: 'available',
    windows: [{ id: 'included', label: 'Grok', usedRatio: 0.42 }]
  })
})

it('falls back to the legacy used-of-limit figures when no percentage is reported', async () => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config: { used: { val: 30 }, monthlyLimit: { val: 120 } } } })
  const result = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(result)[0].usedRatio).toBeCloseTo(0.25, 10)
})

it('prefers the reported percentage over the legacy figures', async () => {
  const { agent } = fakeAgent({
    '_x.ai/billing': { config: { creditUsagePercent: 10, used: { val: 30 }, monthlyLimit: { val: 120 } } }
  })
  const result = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(result)[0].usedRatio).toBeCloseTo(0.1, 10)
})

it.each([
  ['a zero monthly limit', { used: { val: 10 }, monthlyLimit: { val: 0 } }],
  ['a negative reported usage', { used: { val: -10 }, monthlyLimit: { val: 100 } }],
  ['a limit without usage', { monthlyLimit: { val: 100 } }],
  ['usage without a limit', { used: { val: 10 } }]
])('reports no included window for %s', async (_case, config) => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config } })
  await expect(readGrokSubscriptionUsage(agent, initialized(), target())).resolves.toEqual({ status: 'unavailable' })
})

it('reads the pay-as-you-go window alongside the included allowance', async () => {
  const { agent } = fakeAgent({
    '_x.ai/billing': { config: { creditUsagePercent: 20, onDemandUsed: { val: 5 }, onDemandCap: { val: 50 } } }
  })
  const result = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(result).map(({ id }) => id)).toEqual(['included', 'on-demand'])
  expect(windowsOf(result)[1].usedRatio).toBeCloseTo(0.1, 10)
})

it.each([
  ['a zero pay-as-you-go cap', { onDemandUsed: { val: 5 }, onDemandCap: { val: 0 } }],
  ['pay-as-you-go usage without a cap', { onDemandUsed: { val: 5 } }],
  ['a negative pay-as-you-go usage', { onDemandUsed: { val: -1 }, onDemandCap: { val: 50 } }]
])('omits the pay-as-you-go window for %s', async (_case, extra) => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config: { creditUsagePercent: 20, ...extra } } })
  const result = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(result).map(({ id }) => id)).toEqual(['included'])
})

it('marks a weekly billing period with its duration and group', async () => {
  const { agent } = fakeAgent({
    '_x.ai/billing': {
      config: {
        creditUsagePercent: 10,
        currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end: new Date(Date.UTC(2026, 11, 1)).toISOString() }
      }
    }
  })
  const result = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(result)[0]).toMatchObject({
    durationMinutes: 10080,
    groupLabel: 'Grok',
    resetsAt: Date.UTC(2026, 11, 1)
  })
})

it('falls back to the billing period end and drops an unparsable reset', async () => {
  const { agent } = fakeAgent({
    '_x.ai/billing': {
      config: {
        creditUsagePercent: 10,
        currentPeriod: {},
        billingPeriodEnd: new Date(Date.UTC(2027, 0, 1)).toISOString()
      }
    }
  })
  const withFallback = await readGrokSubscriptionUsage(agent, initialized(), target())
  expect(windowsOf(withFallback)[0].resetsAt).toBe(Date.UTC(2027, 0, 1))

  const broken = fakeAgent({ '_x.ai/billing': { config: { creditUsagePercent: 10, billingPeriodEnd: 'never' } } })
  const withoutReset = await readGrokSubscriptionUsage(broken.agent, initialized(), target())
  expect(windowsOf(withoutReset)[0]).toMatchObject({ usedRatio: 0.1, resetsAt: undefined })
})

it('reports no subscription support when the agent returns no billing config', async () => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config: null } })
  await expect(readGrokSubscriptionUsage(agent, initialized(), target())).resolves.toEqual({ status: 'unsupported' })
})

it('reports a malformed billing reply as unavailable', async () => {
  const { agent } = fakeAgent({ '_x.ai/billing': { config: { creditUsagePercent: '42%' } } })
  await expect(readGrokSubscriptionUsage(agent, initialized(), target())).resolves.toEqual({ status: 'unavailable' })
})

it('reports a failed billing request as unavailable instead of showing stale usage', async () => {
  const { agent } = fakeAgent({ '_x.ai/billing': new Error('socket hang up') })
  await expect(readGrokSubscriptionUsage(agent, initialized(), target())).resolves.toEqual({ status: 'unavailable' })
})

it('refreshes the cached token before reading billing when that method is advertised', async () => {
  const { agent, methods } = fakeAgent({
    authenticate: {},
    '_x.ai/billing': { config: { creditUsagePercent: 5 } }
  })
  await readGrokSubscriptionUsage(agent, initialized(['cached_token']), target())
  expect(methods).toEqual(['authenticate', '_x.ai/billing'])
})
