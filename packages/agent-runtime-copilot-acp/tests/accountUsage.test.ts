import { PassThrough } from 'node:stream'

import { expect, it } from 'vitest'
import {
  ResponseError,
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter
} from 'vscode-jsonrpc/node.js'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'
import type { LaunchSpec, SpawnStdio, StdioProcess } from '@cherrystudio/agent-runtime/stdio'

import { readCopilotAccount, readCopilotSubscriptionUsage } from '../src/accountUsage'

type OpenLaunch = LaunchSpec & { readonly model?: string }

const observer = new AbortController().signal
const launch: OpenLaunch = { executable: 'copilot', args: [], cwd: '/test', env: {} }
const reset = Date.UTC(2026, 11, 1)

type Handlers = Record<string, () => unknown>

/**
 * A fake Copilot agent that speaks the same JSON-RPC wire protocol as the real
 * one over in-memory pipes. `connect` always answers a valid handshake unless the
 * test overrides it.
 */
function copilotPeer(handlers: Handlers) {
  const specs: LaunchSpec[] = []
  const spawn: SpawnStdio = (spec) => {
    specs.push(spec)
    const toAgent = new PassThrough()
    const fromAgent = new PassThrough()
    const rpc = createMessageConnection(new StreamMessageReader(fromAgent), new StreamMessageWriter(toAgent))
    rpc.onError(() => {})
    rpc.onClose(() => {})
    const all: Handlers = { connect: () => ({ protocolVersion: 1 }), ...handlers }
    for (const [method, handler] of Object.entries(all)) rpc.onRequest(method, handler)
    rpc.listen()
    const closed = new Promise<{ kind: 'exited'; code: number | null; signal: string | null }>(() => {})
    return {
      stdin: fromAgent,
      stdout: toAgent,
      stderr: new PassThrough(),
      closed,
      closeAndJoin: async () => {
        rpc.dispose()
      }
    } satisfies StdioProcess
  }
  return { spawn, specs }
}

function quota(windows: Record<string, unknown>) {
  return { quotaSnapshots: windows }
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

it('reports no subscription usage for a model routed through a provider', async () => {
  const { spawn, specs } = copilotPeer({})
  await expect(
    readCopilotSubscriptionUsage({ ...launch, model: 'anthropic/claude-sonnet-4' }, spawn, observer)
  ).resolves.toEqual({ status: 'unsupported' })
  expect(specs).toEqual([])
})

it('reports a signed-out account', async () => {
  const { spawn } = copilotPeer({ 'auth.getStatus': () => ({ isAuthenticated: false }) })
  await expect(readCopilotAccount(launch, spawn, observer)).resolves.toEqual({ status: 'signed-out' })
})

it('reports the signed-in account name', async () => {
  const { spawn, specs } = copilotPeer({ 'auth.getStatus': () => ({ isAuthenticated: true, login: 'octocat' }) })
  await expect(readCopilotAccount(launch, spawn, observer)).resolves.toEqual({
    status: 'signed-in',
    account: { displayName: 'octocat' }
  })
  expect(specs[0].args).toEqual(['--headless', '--stdio', '--no-auto-update'])
})

it('reports signed-in without a name when the CLI omits one', async () => {
  const { spawn } = copilotPeer({ 'auth.getStatus': () => ({ isAuthenticated: true }) })
  await expect(readCopilotAccount(launch, spawn, observer)).resolves.toEqual({ status: 'signed-in' })
})

it('reports no subscription usage for a signed-out account', async () => {
  const { spawn } = copilotPeer({ 'auth.getStatus': () => ({ isAuthenticated: false }) })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'signed-out' })
})

it('reads each quota snapshot as a used ratio with a readable label', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true, login: 'octocat' }),
    'account.getQuota': () =>
      quota({
        chat_panel_monthly: { entitlementRequests: 300, usedRequests: 75, resetDate: new Date(reset).toISOString() },
        completions: { entitlementRequests: 1000, usedRequests: 1000, resetDate: 'not-a-date' }
      })
  })
  const result = await readCopilotSubscriptionUsage(launch, spawn, observer)
  const windows = windowsOf(result)
  expect(windows.map(({ id, label }) => ({ id, label }))).toEqual([
    { id: 'chat_panel_monthly', label: 'chat panel monthly' },
    { id: 'completions', label: 'completions' }
  ])
  expect(windows[0]).toMatchObject({ usedRatio: 0.25, resetsAt: reset })
  expect(windows[1]).toMatchObject({ usedRatio: 1, resetsAt: undefined })
})

it('skips quotas the account is not entitled to', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () =>
      quota({
        none: { entitlementRequests: 0, usedRequests: 0 },
        negative: { entitlementRequests: -5, usedRequests: 0 },
        real: { entitlementRequests: 10, usedRequests: 1 }
      })
  })
  const result = await readCopilotSubscriptionUsage(launch, spawn, observer)
  expect(windowsOf(result).map(({ id }) => id)).toEqual(['real'])
})

it('reports no usage support when the account has no entitled quota', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () => quota({ none: { entitlementRequests: 0, usedRequests: 0 } })
  })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unsupported' })
})

it('reports a negative used count as a malformed reply rather than a negative ratio', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () => quota({ chat: { entitlementRequests: 10, usedRequests: -1 } })
  })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('reports no usage support when the agent does not implement the quota method', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () => {
      throw new ResponseError(-32601, 'Method not found')
    }
  })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unsupported' })
})

it('reports a failing quota request as unavailable', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () => {
      throw new ResponseError(-32603, 'Internal error')
    }
  })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('reports a malformed quota reply as unavailable', async () => {
  const { spawn } = copilotPeer({
    'auth.getStatus': () => ({ isAuthenticated: true }),
    'account.getQuota': () => ({ quotaSnapshots: { chat: { entitlementRequests: '10', usedRequests: 1 } } })
  })
  await expect(readCopilotSubscriptionUsage(launch, spawn, observer)).resolves.toEqual({ status: 'unavailable' })
})
