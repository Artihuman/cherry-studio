import { expect, it } from 'vitest'

import type { AcpInitializeResponse, AcpSubscriptionUsageReader } from '@cherrystudio/agent-runtime-acp/v1'

import { readGlmSubscriptionUsage } from '../src/accountUsage'

type Agent = Parameters<AcpSubscriptionUsageReader>[0]
type Target = Parameters<AcpSubscriptionUsageReader>[2]
type Usage = Awaited<ReturnType<typeof readGlmSubscriptionUsage>>

const checkedAt = Date.UTC(2026, 11, 1)
const advertised = { version: 1, method: '_glm/usage' }

/** A fake ACP peer that records every method it is asked for. */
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

function initialized(capability?: unknown) {
  return {
    protocolVersion: 1,
    ...(capability !== undefined && { agentCapabilities: { _meta: { 'glm-acp-agent/usage': capability } } })
  } as unknown as AcpInitializeResponse
}

const target: Target = { env: {} }

function windowsOf(result: Usage) {
  return result.status === 'available' ? result.windows : []
}

function report(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    checkedAt: new Date(checkedAt).toISOString(),
    windows: [{ id: 'session', label: 'GLM Session', usedPercent: 25 }],
    ...overrides
  }
}

it.each([
  ['the agent advertises no capabilities', undefined],
  ['the capability is from another version', { version: 2, method: '_glm/usage' }],
  ['the capability names another method', { version: 1, method: '_glm/quota' }],
  ['the capability is not an object', 'yes']
])('reports no usage support when %s', async (_case, capability) => {
  const { agent, methods } = fakeAgent(report())
  await expect(readGlmSubscriptionUsage(agent, initialized(capability), target)).resolves.toEqual({
    status: 'unsupported'
  })
  expect(methods).toEqual([])
})

it('reads each reported window as a used ratio', async () => {
  const { agent, methods } = fakeAgent(
    report({
      windows: [
        { id: 'session', label: 'GLM Session', usedPercent: 0, windowDurationMins: 300 },
        { id: 'weekly', label: 'GLM Weekly', usedPercent: 100, resetsAt: new Date(Date.UTC(2026, 11, 8)).toISOString() }
      ]
    })
  )
  const result = await readGlmSubscriptionUsage(agent, initialized(advertised), target)
  expect(result).toMatchObject({ status: 'available', readAt: checkedAt })
  expect(windowsOf(result)).toEqual([
    { id: 'session', label: 'GLM Session', usedRatio: 0, durationMinutes: 300, resetsAt: undefined },
    { id: 'weekly', label: 'GLM Weekly', usedRatio: 1, durationMinutes: undefined, resetsAt: Date.UTC(2026, 11, 8) }
  ])
  expect(methods).toEqual(['_glm/usage'])
})

it('drops a reset timestamp that cannot be parsed', async () => {
  const { agent } = fakeAgent(
    report({ windows: [{ id: 'session', label: 'GLM Session', usedPercent: 10, resetsAt: 'soon' }] })
  )
  const result = await readGlmSubscriptionUsage(agent, initialized(advertised), target)
  expect(windowsOf(result)[0]).toMatchObject({ usedRatio: 0.1, resetsAt: undefined })
})

it.each([
  ['missingCredentials', 'signed-out'],
  ['authenticationFailed', 'signed-out'],
  ['unsupportedEndpoint', 'unsupported'],
  ['rateLimited', 'unavailable']
] as const)('maps the agent-reported reason %s onto %s', async (reason, status) => {
  const { agent } = fakeAgent(report({ unavailable: { reason } }))
  await expect(readGlmSubscriptionUsage(agent, initialized(advertised), target)).resolves.toEqual({ status })
})

it.each([
  ['no windows at all', { windows: [] }],
  ['a negative used percentage', { windows: [{ id: 'session', label: 'GLM Session', usedPercent: -1 }] }],
  [
    'a non-positive window duration',
    { windows: [{ id: 'session', label: 'GLM Session', usedPercent: 10, windowDurationMins: 0 }] }
  ],
  ['an unparsable check timestamp', { checkedAt: 'yesterday' }],
  ['another report version', { version: 2 }]
])('reports usage as unavailable for %s', async (_case, overrides) => {
  const { agent } = fakeAgent(report(overrides))
  await expect(readGlmSubscriptionUsage(agent, initialized(advertised), target)).resolves.toEqual({
    status: 'unavailable'
  })
})

it('reports a failed usage request as unavailable instead of showing stale usage', async () => {
  const { agent } = fakeAgent(new Error('connection reset'))
  await expect(readGlmSubscriptionUsage(agent, initialized(advertised), target)).resolves.toEqual({
    status: 'unavailable'
  })
})
