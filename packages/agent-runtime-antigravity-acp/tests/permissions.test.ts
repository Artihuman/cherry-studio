import { expect, it } from 'vitest'

import { antigravityPermissions } from '../src/permissions'

type QuestionInput = Parameters<typeof antigravityPermissions.permissionQuestion>[0]
type OptionInput = Parameters<typeof antigravityPermissions.describePermissionOption>[0]

const LIMIT = 512

function question(overrides: Partial<QuestionInput> = {}): QuestionInput {
  return {
    toolCall: { toolCallId: 'interaction_1', title: 'Pick one', rawInput: { prompt: '  Which branch?  ' } },
    options: [
      { optionId: 'main', name: 'main' },
      { optionId: 'dev', name: 'dev' }
    ],
    ...overrides
  }
}

it('ignores tool calls that are not Antigravity interactions', () => {
  expect(
    antigravityPermissions.permissionQuestion(question({ toolCall: { toolCallId: 'tool_1', title: 'Pick one' } }))
  ).toBeUndefined()
})

it.each([
  ['the prompt input', { prompt: '  Which branch?  ', question: 'Other?' }, 'Pick one', 'Which branch?'],
  ['the question input', { question: '  Which branch?  ' }, 'Pick one', 'Which branch?'],
  ['the tool call title', { prompt: '   ' }, 'Pick one', 'Pick one'],
  ['a placeholder when nothing is provided', {}, undefined, 'Question'],
  ['a placeholder when only whitespace is provided', { prompt: '  ', question: ' ' }, '   ', 'Question']
] as const)('takes the question text from %s', (_case, rawInput, title, expected) => {
  const result = antigravityPermissions.permissionQuestion(
    question({ toolCall: { toolCallId: 'interaction_1', title, rawInput } })
  )
  expect(result?.text).toBe(expected)
})

it('offers the ACP options by their names', () => {
  const result = antigravityPermissions.permissionQuestion(question())
  expect(result?.options).toEqual([{ label: 'main' }, { label: 'dev' }])
})

it('falls back to the option id when an option has no name', () => {
  const result = antigravityPermissions.permissionQuestion(
    question({ options: [{ optionId: 'allow', name: '   ' }] } as unknown as Partial<QuestionInput>)
  )
  expect(result?.options).toEqual([{ label: 'allow' }])
})

it('truncates an overlong option label so the picker stays readable', () => {
  const result = antigravityPermissions.permissionQuestion(
    question({ options: [{ optionId: 'long', name: 'x'.repeat(LIMIT + 50) }] } as unknown as Partial<QuestionInput>)
  )
  const label = result!.options[0].label
  expect(label).toHaveLength(LIMIT)
  expect(label.endsWith('x')).toBe(true)
})

it('resolves an answer that names an option id', () => {
  const result = antigravityPermissions.permissionQuestion(question())!
  expect(result.optionIdFor('dev')).toBe('dev')
})

it('resolves an answer that names exactly one option label', () => {
  const result = antigravityPermissions.permissionQuestion(question())!
  expect(result.optionIdFor('main')).toBe('main')
})

it('refuses an ambiguous answer instead of guessing which option was meant', () => {
  const result = antigravityPermissions.permissionQuestion(
    question({
      options: [
        { optionId: 'a', name: 'Continue' },
        { optionId: 'b', name: 'Continue' }
      ]
    } as unknown as Partial<QuestionInput>)
  )!
  expect(result.optionIdFor('Continue')).toBeUndefined()
})

it('refuses an answer that matches no option', () => {
  const result = antigravityPermissions.permissionQuestion(question())!
  expect(result.optionIdFor('neither')).toBeUndefined()
})

it('marks an always-allow option as a session-scoped choice', () => {
  expect(antigravityPermissions.describePermissionOption({ optionId: 'x', name: 'x', kind: 'allow_always' })).toEqual({
    scope: 'session',
    warning: undefined
  })
  expect(antigravityPermissions.describePermissionOption({ optionId: 'x', name: 'x', kind: 'allow_once' })).toEqual({
    scope: undefined,
    warning: undefined
  })
})

it('surfaces the agent security warning text', () => {
  const option = {
    optionId: 'x',
    name: 'x',
    kind: 'allow_once',
    _meta: { 'agy.security.warning': { message: '  This runs a shell command.  ' } }
  } as unknown as OptionInput
  expect(antigravityPermissions.describePermissionOption(option)).toEqual({
    scope: undefined,
    warning: 'This runs a shell command.'
  })
})

it('falls back to the warning title and truncates an overlong warning', () => {
  const titled = {
    optionId: 'x',
    name: 'x',
    kind: 'allow_once',
    _meta: { 'agy.security.warning': { title: 'Runs a shell command' } }
  } as unknown as OptionInput
  expect(antigravityPermissions.describePermissionOption(titled).warning).toBe('Runs a shell command')

  const long = {
    optionId: 'x',
    name: 'x',
    kind: 'allow_once',
    _meta: { 'agy.security.warning': { message: 'y'.repeat(LIMIT + 10) } }
  } as unknown as OptionInput
  const warning = antigravityPermissions.describePermissionOption(long).warning!
  expect(warning).toHaveLength(LIMIT)
  expect(warning.endsWith('...')).toBe(true)
})

it.each([
  ['a string', 'beware'],
  ['an array', ['beware']],
  ['an object without text', { message: '   ', title: '' }],
  ['an empty object', {}]
])('ignores a security warning that is %s', (_case, warning) => {
  const option = {
    optionId: 'x',
    name: 'x',
    kind: 'allow_once',
    _meta: { 'agy.security.warning': warning }
  } as unknown as OptionInput
  expect(antigravityPermissions.describePermissionOption(option).warning).toBeUndefined()
})
