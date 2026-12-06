import { PassThrough, Readable } from 'node:stream'

import { afterEach, expect, it, vi } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { LaunchSpec, SpawnStdio, StdioProcess } from '@cherrystudio/agent-runtime/stdio'

import { readOpenCodeGoSubscriptionUsage } from '../src/accountUsage'

const observer = new AbortController().signal
type OpenCodeLaunch = LaunchSpec & { readonly model?: string }
const launch: OpenCodeLaunch = {
  executable: 'opencode',
  args: [],
  cwd: '/test',
  env: {},
  model: 'opencode-go/kimi-k2'
}
const future = Date.UTC(2026, 11, 1)
const integrations = [{ id: 'opencode' }, { id: 'opencode-go' }]
const credentials = [{ integrationID: 'opencode-go', active: true, value: { type: 'key', key: 'test-key' } }]

interface CommandResult {
  stdout?: string
  stderr?: string
  code?: number
}

/**
 * A fake `opencode` CLI. Commands the reader does not issue fail loudly so a
 * regression in the invoked subcommands is visible.
 */
function openCodeCommand(results: Record<string, CommandResult>) {
  const commands: string[] = []
  const spawn: SpawnStdio = (spec) => {
    const command = spec.args.join(' ')
    commands.push(command)
    const result = results[command]
    if (!result) throw new Error(`unexpected OpenCode command: ${command}`)
    const out = Readable.from([Buffer.from(result.stdout ?? '')])
    const err = Readable.from([Buffer.from(result.stderr ?? '')])
    const closed: StdioProcess['closed'] = Promise.all([
      new Promise<void>((resolve) => out.once('end', () => resolve())),
      new Promise<void>((resolve) => err.once('end', () => resolve()))
    ]).then(() => ({ kind: 'exited' as const, code: result.code ?? 0, signal: null }))
    return { stdin: new PassThrough(), stdout: out, stderr: err, closed, closeAndJoin: async () => {} }
  }
  return { spawn, commands }
}

function listed(entries: unknown = integrations): CommandResult {
  return { stdout: JSON.stringify(entries) }
}

function exported(entries: unknown = credentials): CommandResult {
  return { stdout: JSON.stringify(entries) }
}

function usageReply(percent = 25): Response {
  return Response.json({
    usage: {
      rolling: { percent, resetsAt: new Date(future).toISOString() },
      weekly: { percent, resetsAt: new Date(future).toISOString() },
      monthly: { percent, resetsAt: 'not-a-date' }
    }
  })
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

afterEach(() => vi.restoreAllMocks())

it('reports no usage for a model that is not routed through OpenCode Go', async () => {
  const { spawn, commands } = openCodeCommand({})
  await expect(
    readOpenCodeGoSubscriptionUsage({ ...launch, model: 'anthropic/claude-sonnet' }, spawn, observer)
  ).resolves.toEqual({ status: 'unsupported' })
  expect(commands).toEqual([])
})

it('reports a signed-out CLI when no OpenCode integration is stored', async () => {
  const { spawn } = openCodeCommand({ '--standalone auth list --format json': listed([]) })
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'signed-out' })
})

it('prefers the OpenCode Go integration over the plain OpenCode one', async () => {
  const requested: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    requested.push(String(url))
    return usageReply()
  })
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported()
  })
  await readOpenCodeGoSubscriptionUsage(launch, spawn, observer)
  expect(requested).toEqual(['https://opencode.ai/inference/go/v1/usage'])
})

it('falls back to the plain OpenCode integration', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageReply())
  const { spawn, commands } = openCodeCommand({
    '--standalone auth list --format json': listed([{ id: 'opencode' }]),
    '--standalone auth export opencode': exported([
      { integrationID: 'opencode', active: true, value: { type: 'key', key: 'test-key' } }
    ])
  })
  await readOpenCodeGoSubscriptionUsage(launch, spawn, observer)
  expect(commands).toContain('--standalone auth export opencode')
})

it('reads rolling, weekly and monthly windows from the usage reply', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageReply(25))
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported()
  })
  const result = await readOpenCodeGoSubscriptionUsage(launch, spawn, observer)
  const windows = windowsOf(result)
  expect(windows.map(({ id, label, durationMinutes }) => ({ id, label, durationMinutes }))).toEqual([
    { id: 'rolling', label: 'OpenCode Go', durationMinutes: 300 },
    { id: 'weekly', label: 'OpenCode Go', durationMinutes: 10080 },
    { id: 'monthly', label: 'OpenCode Go', durationMinutes: undefined }
  ])
  expect(windows[0]).toMatchObject({ usedRatio: 0.25, resetsAt: future })
  expect(windows[2]).toMatchObject({ usedRatio: 0.25, resetsAt: undefined })
})

it.each([
  ['the CLI cannot list integrations', { '--standalone auth list --format json': { code: 1 } }],
  [
    'the CLI cannot export the credential',
    { '--standalone auth list --format json': listed(), '--standalone auth export opencode-go': { code: 1 } }
  ]
])('reports no usage support when %s', async (_case, results) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageReply())
  const { spawn } = openCodeCommand(results)
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unsupported' })
})

it.each([
  [
    'the stored credential is not an API key',
    [{ integrationID: 'opencode-go', active: true, value: { type: 'oauth' } }]
  ],
  [
    'the stored credential is inactive',
    [{ integrationID: 'opencode-go', active: false, value: { type: 'key', key: 'test-key' } }]
  ],
  [
    'the stored credential belongs to another integration',
    [{ integrationID: 'other', active: true, value: { type: 'key', key: 'k' } }]
  ]
])('reports no usage support when %s', async (_case, entries) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageReply())
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported(entries)
  })
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unsupported' })
})

it('refuses to read usage when the runtime is configured with a different API key', async () => {
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported()
  })
  await expect(
    readOpenCodeGoSubscriptionUsage({ ...launch, env: { OPENCODE_API_KEY: 'another-key' } }, spawn, observer)
  ).resolves.toEqual({ status: 'unsupported' })
})

it.each([
  [401, 'signed-out'],
  [403, 'unsupported'],
  [404, 'unsupported'],
  [500, 'unavailable']
] as const)('maps HTTP %i onto %s', async (status, expected) => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status }))
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported()
  })
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: expected })
})

it('never reports usage from a reply whose percentages are out of range', async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => usageReply(101))
  const { spawn } = openCodeCommand({
    '--standalone auth list --format json': listed(),
    '--standalone auth export opencode-go': exported()
  })
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).rejects.toThrow()
})

it('never reports usage from an unparsable CLI reply', async () => {
  const { spawn } = openCodeCommand({ '--standalone auth list --format json': { stdout: 'not json' } })
  await expect(readOpenCodeGoSubscriptionUsage(launch, spawn, observer)).rejects.toThrow()
})
