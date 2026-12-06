import { expect, it } from 'vitest'

import { grokInteractions, type GrokInteractionHost } from '../src/interactions'

type Registration = {
  method: string
  schema: { parse(value: unknown): unknown }
  handle: (params: unknown, signal: AbortSignal) => Promise<unknown>
}

const observer = new AbortController().signal

/** Registers the Grok interaction handlers against a recording `onRequest`. */
function register(host: GrokInteractionHost) {
  const registrations: Registration[] = []
  grokInteractions(host)(
    <P, R>(
      method: string,
      schema: { parse(value: unknown): P },
      handle: (params: P, signal: AbortSignal) => Promise<R>
    ) => {
      registrations.push({
        method,
        schema,
        handle
      })
    }
  )
  const handler = (method: string) => {
    const found = registrations.find((entry) => entry.method === method)
    if (!found) throw new Error(`handler not registered: ${method}`)
    return found
  }
  return { registrations, handler }
}

/**
 * A host that answers the pending question with `reply` and records both halves
 * of the settle result: the reply sent to the agent and the output shown to the user.
 */
function hostAnswering(
  reply: unknown,
  planDecision: { approved: boolean; reason?: string; reasonSource?: 'user' } = { approved: true }
) {
  const seen: { target: unknown; input: unknown } = { target: undefined, input: undefined }
  let settled: { reply: unknown; output: unknown } | undefined
  const host: GrokInteractionHost = {
    ask: async (target, input, _signal, settle) => {
      seen.target = target
      seen.input = input
      const result = settle(reply as never)
      settled = result
      return result.reply
    },
    reviewPlan: async () => planDecision
  }
  return { host, seen, settled: () => settled }
}

const questionnaire = {
  sessionId: 'session-1',
  toolCallId: 'call-1',
  questions: [
    {
      question: 'Which database?',
      options: [
        { label: 'SQLite', description: 'Embedded', preview: 'CREATE TABLE t()' },
        { label: 'Postgres', description: 'Server' }
      ]
    }
  ]
}

const planRequest = { sessionId: 'session-1', toolCallId: 'call-1', planContent: '# Plan' }

it('registers both interaction methods under both Grok namespaces', () => {
  const { registrations } = register(hostAnswering(undefined).host)
  expect(registrations.map(({ method }) => method).sort()).toEqual([
    '_x.ai/ask_user_question',
    '_x.ai/exit_plan_mode',
    'x.ai/ask_user_question',
    'x.ai/exit_plan_mode'
  ])
})

it.each([
  ['an empty question list', { ...questionnaire, questions: [] }],
  ['an empty question text', { ...questionnaire, questions: [{ question: '', options: [] }] }],
  [
    'two questions sharing one text',
    {
      ...questionnaire,
      questions: [
        { question: 'Same?', options: [] },
        { question: 'Same?', options: [] }
      ]
    }
  ],
  ['a question without options', { ...questionnaire, questions: [{ question: 'Which?' }] }],
  ['an unknown mode', { ...questionnaire, mode: 'review' }],
  ['a missing session id', { toolCallId: 'call-1', questions: [] }]
])('rejects a questionnaire with %s', (_case, params) => {
  const { handler } = register(hostAnswering(undefined).host)
  expect(() => handler('_x.ai/ask_user_question').schema.parse(params)).toThrow()
})

it('presents each question with the option descriptions joined into one hint', async () => {
  const { host, seen } = hostAnswering({ action: 'submit', selections: [{ selected: ['SQLite'] }] })
  const { handler } = register(host)
  await handler('_x.ai/ask_user_question').handle(questionnaire, observer)
  expect(seen.input).toEqual({
    questions: [
      {
        question: 'Which database?',
        header: 'Which database?',
        multiSelect: false,
        options: [
          { label: 'SQLite', description: 'Embedded\nCREATE TABLE t()' },
          { label: 'Postgres', description: 'Server' }
        ]
      }
    ]
  })
})

it('offers the interview actions only in plan mode', async () => {
  const plan = hostAnswering({ action: 'skip-interview', selections: [{ selected: [] }] })
  const ask = register(plan.host).handler('_x.ai/ask_user_question')
  await ask.handle({ ...questionnaire, mode: 'plan' }, observer)
  expect(plan.seen.input).toMatchObject({ interviewActions: ['discuss', 'skip-interview'] })

  const standard = hostAnswering({ action: 'submit', selections: [{ selected: ['SQLite'] }] })
  const standardAsk = register(standard.host).handler('_x.ai/ask_user_question')
  await standardAsk.handle(questionnaire, observer)
  expect(standard.seen.input).not.toHaveProperty('interviewActions')
})

it('returns the chosen labels keyed by question text', async () => {
  const { host, settled } = hostAnswering({ action: 'submit', selections: [{ selected: ['SQLite'] }] })
  const { handler } = register(host)
  const reply = await handler('_x.ai/ask_user_question').handle(questionnaire, observer)
  expect(reply).toMatchObject({
    outcome: 'accepted',
    answers: { 'Which database?': ['SQLite'] }
  })
  expect(settled()?.output).toMatchObject({ answers: { 'Which database?': 'SQLite' } })
})

it('records a single-select preview and free-text notes as annotations', async () => {
  const { host } = hostAnswering({
    action: 'submit',
    selections: [{ selected: ['SQLite'], notes: 'because it is embedded' }]
  })
  const { handler } = register(host)
  const reply = await handler('_x.ai/ask_user_question').handle(questionnaire, observer)
  expect(reply).toMatchObject({
    outcome: 'accepted',
    annotations: { 'Which database?': { preview: 'CREATE TABLE t()', notes: 'because it is embedded' } }
  })
})

it('accepts several labels for a multi-select question', async () => {
  const multi = {
    ...questionnaire,
    questions: [{ question: 'Which ones?', multiSelect: true, options: [{ label: 'A' }, { label: 'B' }] }]
  }
  const { host } = hostAnswering({ action: 'submit', selections: [{ selected: ['A', 'B'] }] })
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(multi, observer)).resolves.toEqual({
    outcome: 'accepted',
    answers: { 'Which ones?': ['A', 'B'] }
  })
})

it.each([
  [
    'more than one label for a single-select question',
    { action: 'submit', selections: [{ selected: ['SQLite', 'Postgres'] }] }
  ],
  ['a label the question never offered', { action: 'submit', selections: [{ selected: ['MySQL'] }] }],
  ['a selection count that does not match the question count', { action: 'submit', selections: [] }],
  ['an interview action outside plan mode', { action: 'discuss', selections: [{ selected: ['SQLite'] }] }],
  ['no answer at all', undefined]
])('cancels the question for %s', async (_case, reply) => {
  const { host } = hostAnswering(reply)
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(questionnaire, observer)).resolves.toEqual({
    outcome: 'cancelled'
  })
})

it('records a free-text answer as "Other" when no option was chosen', async () => {
  const { host, settled } = hostAnswering({
    action: 'submit',
    selections: [{ selected: [], notes: 'DuckDB' }]
  })
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(questionnaire, observer)).resolves.toMatchObject({
    outcome: 'accepted',
    answers: { 'Which database?': ['Other'] }
  })
  expect(settled()?.output).toMatchObject({ answers: { 'Which database?': 'DuckDB' } })
})

it('skips a question that was left blank with no notes', async () => {
  const { host } = hostAnswering({ action: 'submit', selections: [{ selected: [] }] })
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(questionnaire, observer)).resolves.toEqual({
    outcome: 'cancelled'
  })
})

it('answers the questions the user filled in and drops the blank ones', async () => {
  const two = {
    ...questionnaire,
    questions: [
      { question: 'First?', options: [{ label: 'A' }] },
      { question: 'Second?', options: [{ label: 'B' }] }
    ]
  }
  const { host } = hostAnswering({ action: 'submit', selections: [{ selected: ['A'] }, { selected: [] }] })
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(two, observer)).resolves.toEqual({
    outcome: 'accepted',
    answers: { 'First?': ['A'] }
  })
})

it('maps the plan-mode actions onto their protocol outcomes', async () => {
  const discuss = hostAnswering({ action: 'discuss', selections: [{ selected: ['SQLite'] }] })
  const discussAsk = register(discuss.host).handler('_x.ai/ask_user_question')
  await expect(discussAsk.handle({ ...questionnaire, mode: 'plan' }, observer)).resolves.toEqual({
    outcome: 'chat_about_this',
    partial_answers: { 'Which database?': 'SQLite' }
  })

  const skip = hostAnswering({ action: 'skip-interview', selections: [{ selected: [] }] })
  const skipAsk = register(skip.host).handler('_x.ai/ask_user_question')
  await expect(skipAsk.handle({ ...questionnaire, mode: 'plan' }, observer)).resolves.toEqual({
    outcome: 'skip_interview',
    partial_answers: {}
  })
})

it('cancels a question that is settled after the turn was aborted', async () => {
  const { host } = hostAnswering({ action: 'submit', selections: [{ selected: ['SQLite'] }] })
  const { handler } = register(host)
  await expect(handler('_x.ai/ask_user_question').handle(questionnaire, AbortSignal.abort())).resolves.toEqual({
    outcome: 'cancelled'
  })
})

it('approves a plan the user accepted', async () => {
  const { host } = hostAnswering(undefined, { approved: true })
  const { handler } = register(host)
  await expect(handler('_x.ai/exit_plan_mode').handle(planRequest, observer)).resolves.toEqual({ outcome: 'approved' })
})

it('returns the rejection feedback when the user gave a reason', async () => {
  const { host } = hostAnswering(undefined, { approved: false, reason: 'Needs tests', reasonSource: 'user' })
  const { handler } = register(host)
  await expect(handler('_x.ai/exit_plan_mode').handle(planRequest, observer)).resolves.toEqual({
    outcome: 'cancelled',
    feedback: 'Needs tests'
  })
})

it.each([
  ['the rejection has no reason', { approved: false }],
  [
    'the reason came from the tool rather than the user',
    { approved: false, reason: 'blocked', reasonSource: undefined }
  ],
  ['the reason is blank', { approved: false, reason: '   ', reasonSource: 'user' }]
] as const)('abandons the plan when %s', async (_case, decision) => {
  const { host } = hostAnswering(undefined, decision)
  const { handler } = register(host)
  await expect(handler('_x.ai/exit_plan_mode').handle(planRequest, observer)).resolves.toEqual({
    outcome: 'abandoned'
  })
})

it('abandons the plan when the turn was aborted', async () => {
  const { host } = hostAnswering(undefined, { approved: true })
  const { handler } = register(host)
  await expect(handler('_x.ai/exit_plan_mode').handle(planRequest, AbortSignal.abort())).resolves.toEqual({
    outcome: 'abandoned'
  })
})
