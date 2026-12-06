import { afterEach, expect, it, vi } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'

import { readMiniMaxSubscriptionUsage } from '../src/accountUsage'

const observer = new AbortController().signal
const resetSeconds = Date.UTC(2026, 11, 1) / 1000

/** A config whose official base URL resolves to the mainland-China site. */
const cnConfig = { minimax_api: { apiKey: 'test-token', baseURL: 'https://api.minimaxi.com/anthropic' } }

function serve(payload: unknown, status = 200) {
  const urls: string[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    urls.push(String(url))
    return status === 200 ? Response.json(payload) : new Response(null, { status })
  })
  return urls
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

afterEach(() => vi.restoreAllMocks())

it.each([[undefined], [''], ['custom/MiniMax-M3'], ['m:custom:MiniMax-M3:v:']])(
  'reports no usage for a model id that is not a MiniMax model (%s)',
  async (model) => {
    const urls = serve({ model_remains: [] })
    const readConfig = vi.fn(async () => cnConfig)
    await expect(readMiniMaxSubscriptionUsage(model, undefined, readConfig, observer)).resolves.toEqual({
      status: 'unsupported'
    })
    expect(readConfig).not.toHaveBeenCalled()
    expect(urls).toHaveLength(0)
  }
)

it('maps remaining percentages onto used ratios for both windows', async () => {
  serve({
    base_resp: { status_code: 0 },
    model_remains: [
      {
        model_name: 'MiniMax-M3',
        current_interval_remaining_percent: 75,
        current_weekly_remaining_percent: 0,
        end_time: resetSeconds
      }
    ]
  })
  const result = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:MiniMax-M3:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  const windows = windowsOf(result)
  expect(
    windows.map(({ id, label, groupLabel, durationMinutes }) => ({ id, label, groupLabel, durationMinutes }))
  ).toEqual([
    { id: 'interval', label: 'Session', groupLabel: 'MiniMax Token Plan', durationMinutes: 300 },
    { id: 'weekly', label: 'Weekly', groupLabel: 'MiniMax Token Plan', durationMinutes: 10080 }
  ])
  expect(windows[0].usedRatio).toBeCloseTo(0.25, 10)
  expect(windows[1].usedRatio).toBe(1)
})

it('accepts the fully-unused end of the percentage range', async () => {
  serve({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: 100 }] })
  const result = await readMiniMaxSubscriptionUsage('minimax_api/MiniMax-M3', undefined, async () => cnConfig, observer)
  expect(windowsOf(result)[0].usedRatio).toBe(0)
})

it.each([[101], [-1]])('rejects a remaining percentage outside 0..100 (%s) as unavailable', async (percent) => {
  serve({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: percent }] })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, async () => cnConfig, observer)
  ).resolves.toEqual({ status: 'unavailable' })
})

it('skips a window whose status marks it as inactive', async () => {
  serve({
    model_remains: [
      {
        model_name: 'MiniMax-M3',
        current_interval_remaining_percent: 10,
        current_interval_status: 3,
        current_weekly_remaining_percent: 50
      }
    ]
  })
  const result = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:MiniMax-M3:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  expect(windowsOf(result).map(({ id }) => id)).toEqual(['weekly'])
})

it('reads a seconds-based reset as milliseconds and keeps a millisecond reset unchanged', async () => {
  const resetMs = Date.UTC(2027, 0, 2)
  serve({
    model_remains: [
      { model_name: 'MiniMax-M3', current_interval_remaining_percent: 10, end_time: resetSeconds },
      { model_name: 'general', current_interval_remaining_percent: 10, end_time: resetMs }
    ]
  })
  const seconds = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:MiniMax-M3:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  expect(windowsOf(seconds)[0].resetsAt).toBe(resetSeconds * 1000)
  const milliseconds = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:Other:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  expect(windowsOf(milliseconds)[0].resetsAt).toBe(resetMs)
})

it('derives the reset from the remaining duration when the payload has no end time', async () => {
  serve({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: 40, remains_time: 60_000 }] })
  const result = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:MiniMax-M3:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  expect(windowsOf(result)[0].resetsAt! - (result as { readAt: number }).readAt).toBe(60_000)
})

it('falls back to the general bucket for a model without its own bucket', async () => {
  serve({
    model_remains: [
      { model_name: 'video', current_interval_remaining_percent: 100 },
      { model_name: 'general', current_interval_remaining_percent: 50 }
    ]
  })
  const result = await readMiniMaxSubscriptionUsage(
    'm:minimax_api:MiniMax-M3:v:',
    undefined,
    async () => cnConfig,
    observer
  )
  expect(windowsOf(result)[0].usedRatio).toBeCloseTo(0.5, 10)
})

it('reports no usage when neither the model nor the general bucket is present', async () => {
  serve({ model_remains: [{ model_name: 'video', current_interval_remaining_percent: 100 }] })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, async () => cnConfig, observer)
  ).resolves.toEqual({ status: 'unsupported' })
})

it('reports an error status code as unavailable usage', async () => {
  serve({
    base_resp: { status_code: 1004 },
    model_remains: [{ model_name: 'general', current_interval_remaining_percent: 50 }]
  })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, async () => cnConfig, observer)
  ).resolves.toEqual({ status: 'unavailable' })
})

it.each([
  [401, 'unsupported'],
  [403, 'unsupported'],
  [500, 'unavailable']
] as const)('maps HTTP %i onto %s', async (status, expected) => {
  serve(null, status)
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, async () => cnConfig, observer)
  ).resolves.toEqual({ status: expected })
})

it('queries the region-appropriate site when the config has no base URL', async () => {
  const payload = { model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: 50 }] }
  const urls = serve(payload)
  const config = { minimax_api: { apiKey: 'test-token' } }
  await readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', 'cn', async () => config, observer)
  await readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, async () => config, observer)
  expect(urls).toEqual([
    'https://www.minimaxi.com/v1/token_plan/remains',
    'https://www.minimax.io/v1/token_plan/remains'
  ])
})

it('reports no usage for a relay base URL, which cannot be tied to the official plan', async () => {
  const urls = serve({ model_remains: [] })
  const readConfig = async () => ({ minimax_api: { apiKey: 'test-token', baseURL: 'https://relay.example/anthropic' } })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, readConfig, observer)
  ).resolves.toEqual({ status: 'unsupported' })
  expect(urls).toHaveLength(0)
})

it('requires the MiniMax API key model source before using the API-key credential', async () => {
  serve({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: 50 }] })
  const readSelected = async () => ({ ...cnConfig, minimaxModelSource: 'minimax_api_key' })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax:MiniMax-M3:v:', undefined, readSelected, observer)
  ).resolves.toMatchObject({
    status: 'available'
  })
})

it('discards a reply when the credential changes while the request is in flight', async () => {
  let apiKey = 'test-token'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    apiKey = 'rotated-token'
    return Response.json({ model_remains: [{ model_name: 'MiniMax-M3', current_interval_remaining_percent: 50 }] })
  })
  const readConfig = async () => ({ minimax_api: { apiKey, baseURL: 'https://api.minimaxi.com/anthropic' } })
  await expect(
    readMiniMaxSubscriptionUsage('m:minimax_api:MiniMax-M3:v:', undefined, readConfig, observer)
  ).resolves.toEqual({ status: 'unavailable' })
})
