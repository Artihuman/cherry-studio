import { PassThrough, Readable } from 'node:stream'

import { expect, it } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { LaunchSpec, SpawnStdio, StdioProcess } from '@cherrystudio/agent-runtime/stdio'

import { readMuseSubscriptionUsage } from '../src/accountUsage'

const observer = new AbortController().signal
const launch: LaunchSpec = { executable: 'muse', args: [], cwd: '/test', env: {} }
const reset = Date.UTC(2026, 11, 1)

interface MuseOptions {
  version?: string
  versionCode?: number
  usage?: string
  usageStderr?: string
  usageCode?: number
}

/** Builds a fake Muse CLI that answers only the two commands the reader may issue. */
function museCommand({
  version = '1.4.13',
  versionCode = 0,
  usage = '',
  usageStderr = '',
  usageCode = 0
}: MuseOptions) {
  const commands: string[] = []
  const spawn: SpawnStdio = (spec) => {
    const command = spec.args.join(' ')
    commands.push(command)
    const isVersion = command === '--version'
    const stdout = isVersion ? (versionCode === 0 ? `Muse Code ${version}\n` : '') : usage
    const stderr = isVersion ? '' : usageStderr
    const out = Readable.from([Buffer.from(stdout)])
    const err = Readable.from([Buffer.from(stderr)])
    const closed: StdioProcess['closed'] = Promise.all([
      new Promise<void>((resolve) => out.once('end', () => resolve())),
      new Promise<void>((resolve) => err.once('end', () => resolve()))
    ]).then(() => ({ kind: 'exited' as const, code: isVersion ? versionCode : usageCode, signal: null }))
    return { stdin: new PassThrough(), stdout: out, stderr: err, closed, closeAndJoin: async () => {} }
  }
  return { spawn, commands }
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

it('does not ask a CLI for usage when an API key is configured instead of a subscription', async () => {
  const { spawn, commands } = museCommand({})
  await expect(
    readMuseSubscriptionUsage({ ...launch, env: { META_API_KEY: 'test-key' } }, spawn, observer)
  ).resolves.toEqual({ status: 'unsupported' })
  expect(commands).toEqual([])
})

it('refuses to run the usage command on CLI versions that would treat it as a prompt', async () => {
  const { spawn, commands } = museCommand({ version: '1.4.12' })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unsupported' })
  expect(commands).toEqual(['--version'])
})

it.each([
  ['1.4.13', 'available'],
  ['1.4.14', 'available'],
  ['1.5.0', 'available'],
  ['2.0.0', 'available'],
  ['1.4.9', 'unsupported'],
  ['0.9.9', 'unsupported']
] as const)('reports %s as %s when the CLI supports a usage command', async (version, status) => {
  const { spawn } = museCommand({
    version,
    usage: JSON.stringify({ schemaVersion: 1, allowance: { window: { usedPercent: 10 } } })
  })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toMatchObject({ status })
})

it('reports unavailable when the version cannot be identified', async () => {
  const { spawn, commands } = museCommand({ version: 'Muse 1.4.13' })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
  expect(commands).toEqual(['--version'])
})

it('reads both quota windows with the tier as the group label', async () => {
  const { spawn } = museCommand({
    usage: JSON.stringify({
      schemaVersion: 1,
      allowance: {
        tier: 'Muse Code Everyday Usage',
        asOfMs: reset,
        window: { usedPercent: 9, resetsAtMs: reset },
        weekly: { usedPercent: 100, resetsAtMs: null }
      }
    })
  })
  const result = await readMuseSubscriptionUsage(launch, spawn, observer)
  expect(result).toMatchObject({ status: 'available', readAt: reset })
  const windows = windowsOf(result)
  expect(windows).toEqual([
    {
      id: 'session',
      label: 'Session',
      groupLabel: 'Muse Code Everyday Usage',
      usedRatio: 0.09,
      durationMinutes: 300,
      resetsAt: reset
    },
    {
      id: 'weekly',
      label: 'Weekly',
      groupLabel: 'Muse Code Everyday Usage',
      usedRatio: 1,
      durationMinutes: 10080,
      resetsAt: undefined
    }
  ])
})

it('falls back to a generic group label when the tier is blank', async () => {
  const { spawn } = museCommand({
    usage: JSON.stringify({ schemaVersion: 1, allowance: { tier: '   ', window: { usedPercent: 0 } } })
  })
  const result = await readMuseSubscriptionUsage(launch, spawn, observer)
  expect(windowsOf(result)[0]).toMatchObject({ groupLabel: 'Muse Code', usedRatio: 0 })
})

it('shows only the windows the CLI actually reports', async () => {
  const { spawn } = museCommand({
    usage: JSON.stringify({ schemaVersion: 1, allowance: { weekly: { usedPercent: 40 } } })
  })
  const result = await readMuseSubscriptionUsage(launch, spawn, observer)
  expect(windowsOf(result).map(({ id }) => id)).toEqual(['weekly'])
})

it.each([
  ['an unknown schema version', { schemaVersion: 2, allowance: { window: { usedPercent: 10 } } }],
  ['a used percentage above 100', { schemaVersion: 1, allowance: { window: { usedPercent: 150 } } }],
  ['a negative used percentage', { schemaVersion: 1, allowance: { window: { usedPercent: -1 } } }],
  ['an allowance without windows', { schemaVersion: 1, allowance: { tier: 'Everyday' } }],
  ['a missing allowance', { schemaVersion: 1 }]
])('reports %s as unavailable usage', async (_case, payload) => {
  const { spawn } = museCommand({ usage: JSON.stringify(payload) })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('reports unparsable usage output as unavailable rather than crashing', async () => {
  const { spawn } = museCommand({ usage: 'Muse Code usage is currently unavailable' })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
})

it.each([
  ['not-logged-in', 'signed-out'],
  ['no-subscription', 'unsupported'],
  ['something-else', 'unavailable']
] as const)('maps the CLI reason %s onto %s', async (reason, status) => {
  const { spawn } = museCommand({ usage: JSON.stringify({ schemaVersion: 1, reason }) })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status })
})

it('recognises a login prompt printed by a failing usage command', async () => {
  const { spawn } = museCommand({ usageCode: 1, usageStderr: 'Please log in to use Muse Code.' })
  await expect(readMuseSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'signed-out' })
})
