import { expect, it } from 'vitest'

import { bindPiContextUsage } from '../src/contextUsage'

type Agent = Parameters<typeof bindPiContextUsage>[1]

const capability = { piAcp: { contextUsage: 1 } }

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

function promptResponse(meta: unknown) {
  return { stopReason: 'end_turn', _meta: meta } as never
}

it('does not bind context usage when Pi does not advertise the capability', () => {
  const { agent } = fakeAgent({})
  expect(bindPiContextUsage({}, agent, 'session-1', () => 'model-a')).toBeUndefined()
  expect(bindPiContextUsage(undefined, agent, 'session-1', () => 'model-a')).toBeUndefined()
  expect(bindPiContextUsage({ piAcp: { contextUsage: 2 } }, agent, 'session-1', () => 'model-a')).toBeUndefined()
})

it('asks Pi to report the last request of a prompt', () => {
  const { agent } = fakeAgent({})
  expect(bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')?.promptMeta).toEqual({
    piAcp: { reportLastRequest: true }
  })
})

it('records the tokens Pi reported for the current model', () => {
  const { agent } = fakeAgent({})
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  const usage = session.contextAfterPrompt(
    promptResponse({ piAcp: { lastRequest: { model: 'model-a', tokens: 1234, contextWindow: 200_000 } } }),
    'rev-1'
  )
  expect(usage).toEqual({
    model: 'model-a',
    revision: 'rev-1',
    contextWindow: 200_000,
    basis: 'last-request',
    used: { tokens: 1234, precision: 'reported' }
  })
})

it('records a zero-token reading as zero rather than as unknown', () => {
  const { agent } = fakeAgent({})
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  const usage = session.contextAfterPrompt(
    promptResponse({ piAcp: { lastRequest: { model: 'model-a', tokens: 0, contextWindow: 8192 } } }),
    'rev-1'
  )
  expect(usage?.used).toEqual({ tokens: 0, precision: 'reported' })
})

it('ignores a reading for a model the session has since switched away from', () => {
  const { agent } = fakeAgent({})
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-b')!
  const usage = session.contextAfterPrompt(
    promptResponse({ piAcp: { lastRequest: { model: 'model-a', tokens: 1234, contextWindow: 200_000 } } }),
    'rev-1'
  )
  expect(usage).toBeUndefined()
})

it.each([
  ['no metadata', undefined],
  ['another extension namespace', { other: { lastRequest: { model: 'model-a', tokens: 1, contextWindow: 10 } } }],
  ['negative tokens', { piAcp: { lastRequest: { model: 'model-a', tokens: -1, contextWindow: 10 } } }],
  ['fractional tokens', { piAcp: { lastRequest: { model: 'model-a', tokens: 1.5, contextWindow: 10 } } }],
  ['a zero context window', { piAcp: { lastRequest: { model: 'model-a', tokens: 1, contextWindow: 0 } } }],
  ['a missing model', { piAcp: { lastRequest: { tokens: 1, contextWindow: 10 } } }]
])('ignores a prompt reading with %s', (_case, meta) => {
  const { agent } = fakeAgent({})
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  expect(session.contextAfterPrompt(promptResponse(meta), 'rev-1')).toBeUndefined()
})

it('reads the current context usage for the active model', async () => {
  const { agent, methods } = fakeAgent({ contextUsage: { tokens: 5000, contextWindow: 200_000 } })
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  const result = await session.inspectContextUsage()
  expect(result).toEqual({
    status: 'confirmed',
    value: {
      model: 'model-a',
      revision: 'model-a',
      contextWindow: 200_000,
      basis: 'current-context',
      used: { tokens: 5000, precision: 'estimated' }
    }
  })
  expect(methods).toEqual(['_pi/context_usage'])
})

it('omits the used tokens when Pi reports no token count', async () => {
  const { agent } = fakeAgent({ contextUsage: { tokens: null, contextWindow: 200_000 } })
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  await expect(session.inspectContextUsage()).resolves.toEqual({
    status: 'confirmed',
    value: {
      model: 'model-a',
      revision: 'model-a',
      contextWindow: 200_000,
      basis: 'current-context'
    }
  })
})

it('reports unknown context usage when Pi has no reading for the active model', async () => {
  const { agent } = fakeAgent({ contextUsage: null })
  const session = bindPiContextUsage(capability, agent, 'session-1', () => 'model-a')!
  await expect(session.inspectContextUsage()).resolves.toEqual({
    status: 'unknown',
    error: {
      operation: 'contextUsage',
      code: 'unavailable',
      message: 'Pi did not report current context usage for this model'
    }
  })
})

it('reports unknown context usage when the session has no active model', async () => {
  const { agent } = fakeAgent({ contextUsage: { tokens: 10, contextWindow: 100 } })
  const session = bindPiContextUsage(capability, agent, 'session-1', () => undefined)!
  await expect(session.inspectContextUsage()).resolves.toMatchObject({ status: 'unknown' })
})
