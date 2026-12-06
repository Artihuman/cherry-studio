import { PassThrough, Readable } from 'node:stream'

import { expect, it } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { LaunchSpec, SpawnStdio, StdioProcess } from '@cherrystudio/agent-runtime/stdio'

import { readAmpSubscriptionUsage } from '../src/accountUsage'

const launch: LaunchSpec = { executable: 'amp', args: [], cwd: '/test', env: {} }
const observer = new AbortController().signal

/**
 * Builds a fake `amp` invocation. `closed` resolves only after both pipes have
 * drained so the reader observes the same ordering as a real child process.
 */
function ampCommand(stdout: string, { stderr = '', code = 0 }: { stderr?: string; code?: number } = {}) {
  const specs: LaunchSpec[] = []
  const spawn: SpawnStdio = (spec) => {
    specs.push(spec)
    const out = Readable.from([Buffer.from(stdout)])
    const err = Readable.from([Buffer.from(stderr)])
    const closed: StdioProcess['closed'] = Promise.all([
      new Promise<void>((resolve) => out.once('end', () => resolve())),
      new Promise<void>((resolve) => err.once('end', () => resolve()))
    ]).then(() => ({ kind: 'exited' as const, code, signal: null }))
    return { stdin: new PassThrough(), stdout: out, stderr: err, closed, closeAndJoin: async () => {} }
  }
  return { spawn, specs }
}

async function read(stdout: string, options?: { stderr?: string; code?: number }) {
  const { spawn, specs } = ampCommand(stdout, options)
  const result = await readAmpSubscriptionUsage(launch, spawn, observer)
  return { result, specs }
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

function balancesOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? (result.balances ?? []) : []
}

it('asks the CLI for usage with ANSI colours disabled', async () => {
  const { result, specs } = await read('Free: $1.00/$10.00 remaining\n')
  expect(specs).toHaveLength(1)
  expect(specs[0].args).toEqual(['usage'])
  expect(specs[0].env.NO_COLOR).toBe('1')
  expect(result.status).toBe('available')
})

it('turns "remaining of limit" lines into used ratios, including thousands separators', async () => {
  const { result } = await read('Free: $4.50/$10.00 remaining\nTeam: $1,234.50/$2,000.00 remaining\n')
  const windows = windowsOf(result)
  expect(windows.map(({ id, label }) => ({ id, label }))).toEqual([
    { id: 'Free', label: 'Free' },
    { id: 'Team', label: 'Team' }
  ])
  expect(windows[0].usedRatio).toBeCloseTo(0.55, 10)
  expect(windows[1].usedRatio).toBeCloseTo(1 - 1234.5 / 2000, 10)
})

it('keeps a fully unused and a fully used window at the ends of the ratio range', async () => {
  const { result } = await read('Fresh: $10.00/$10.00 remaining\nSpent: $0.00/$10.00 remaining\n')
  const windows = windowsOf(result)
  expect(windows[0].usedRatio).toBe(0)
  expect(windows[1].usedRatio).toBe(1)
})

it('reports plain remaining balances separately from limit windows', async () => {
  const { result } = await read('Credits: $1,250.75 remaining\n')
  expect(windowsOf(result)).toEqual([])
  expect(balancesOf(result)).toEqual([{ id: 'Credits', label: 'Credits', amount: 1250.75, currency: 'USD' }])
  expect(result.status).toBe('available')
})

it('drops a window whose remaining amount exceeds its own limit', async () => {
  const { result } = await read('Overdrawn: $15.00/$10.00 remaining\n')
  expect(result).toEqual({ status: 'unavailable' })
})

it('drops a window with a zero limit instead of dividing by zero', async () => {
  const { result } = await read('Empty: $5.00/$0.00 remaining\n')
  expect(result).toEqual({ status: 'unavailable' })
})

it('drops malformed amounts rather than leaking NaN into the ratio', async () => {
  const { result } = await read('Broken: $1.2.3/$10.00 remaining\nCredit: $1.2.3 remaining\n')
  expect(result).toEqual({ status: 'unavailable' })
})

it('strips terminal colour codes so labels stay clean', async () => {
  const { result } = await read('\u001B[32mFree\u001B[0m: $5.00/$10.00 remaining\n')
  expect(windowsOf(result).map(({ label }) => label)).toEqual(['Free'])
})

it('parses CRLF output and trims indented labels', async () => {
  const { result } = await read('  Free: $5.00/$10.00 remaining\r\nTeam: $2.00/$4.00 remaining\r\n')
  const windows = windowsOf(result)
  expect(windows.map(({ label }) => label)).toEqual(['Free', 'Team'])
  expect(windows[0].usedRatio).toBeCloseTo(0.5, 10)
})

it('ignores lines without a label or without the remaining wording', async () => {
  const { result } = await read(': $5.00/$10.00 remaining\nFree: $5.00/$10.00 used\n')
  expect(result).toEqual({ status: 'unavailable' })
})

it('reports a signed-out CLI from its login hint', async () => {
  const { result } = await read('', { code: 1, stderr: 'You are not logged in. Run amp login to continue.' })
  expect(result).toEqual({ status: 'signed-out' })
})

it('reports an unavailable CLI when a failing command prints usage-looking text', async () => {
  const { result } = await read('Free: $5.00/$10.00 remaining\n', { code: 1, stderr: 'network unreachable' })
  expect(result).toEqual({ status: 'unavailable' })
})

it('reports an available-looking but empty report as unavailable', async () => {
  const { result } = await read('No usage to report.\n')
  expect(result).toEqual({ status: 'unavailable' })
})
