import { afterEach, expect, it, vi } from 'vitest'

import type { SubscriptionUsageResult } from '@cherrystudio/agent-runtime'

import { type KiroQuotaIdentity, readKiroSubscriptionUsage } from '../src/accountUsage'

const observer = new AbortController().signal
const profileArn = 'arn:aws:codewhisperer:us-east-1:123456789012:profile/test-profile'
const identity: KiroQuotaIdentity = { accessToken: 'test-token', profileArn }
const resetSeconds = Date.UTC(2026, 11, 1) / 1000

function creditUsage(overrides: Record<string, unknown> = {}) {
  return {
    nextDateReset: resetSeconds,
    usageBreakdownList: [
      {
        resourceType: 'CREDIT',
        usageLimitWithPrecision: 100,
        currentUsageWithPrecision: 25,
        currentOveragesWithPrecision: 0,
        bonuses: [],
        ...overrides
      }
    ]
  }
}

function serve(payload: unknown, status = 200) {
  const requests: { url: string; body: unknown }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
    requests.push({ url: String(url), body: request?.body ? JSON.parse(String(request.body)) : undefined })
    return status === 200 ? Response.json(payload) : new Response(null, { status })
  })
  return requests
}

function windowsOf(result: SubscriptionUsageResult) {
  return result.status === 'available' ? result.windows : []
}

afterEach(() => vi.restoreAllMocks())

it('reports no usage when the CLI is not signed in', async () => {
  const requests = serve(creditUsage())
  await expect(readKiroSubscriptionUsage(() => undefined, observer)).resolves.toEqual({ status: 'unsupported' })
  expect(requests).toHaveLength(0)
})

it.each([
  ['a profile ARN outside the two supported regions', 'arn:aws:codewhisperer:ap-southeast-2:123456789012:profile/test'],
  ['a profile ARN that is not a profile ARN', 'not-an-arn']
])('reports no usage for %s', async (_case, arn) => {
  const requests = serve(creditUsage())
  await expect(
    readKiroSubscriptionUsage(() => ({ accessToken: 'test-token', profileArn: arn }), observer)
  ).resolves.toEqual({ status: 'unsupported' })
  expect(requests).toHaveLength(0)
})

it('queries the regional endpoint that matches the profile ARN', async () => {
  const requests = serve(creditUsage())
  const euArn = 'arn:aws:codewhisperer:eu-central-1:123456789012:profile/test-profile'
  await readKiroSubscriptionUsage(() => ({ accessToken: 'test-token', profileArn: euArn }), observer)
  expect(requests.map(({ url }) => url)).toEqual(['https://q.eu-central-1.amazonaws.com/'])
  expect(requests[0].body).toEqual({ profileArn: euArn })
})

it('reports usage as a used ratio of the included credits and converts the reset to milliseconds', async () => {
  serve(creditUsage())
  const result = await readKiroSubscriptionUsage(() => identity, observer)
  expect(windowsOf(result)).toEqual([
    { id: 'credits', label: 'Credits', groupLabel: 'Kiro', usedRatio: 0.25, resetsAt: resetSeconds * 1000 }
  ])
})

it('excludes overage requests from the included-credit ratio', async () => {
  serve(creditUsage({ currentUsageWithPrecision: 28.5, currentOveragesWithPrecision: 3.5 }))
  const result = await readKiroSubscriptionUsage(() => identity, observer)
  expect(windowsOf(result)[0].usedRatio).toBeCloseTo(0.25, 10)
})

it('caps the ratio at fully used when reported usage exceeds the limit', async () => {
  serve(creditUsage({ currentUsageWithPrecision: 150 }))
  const result = await readKiroSubscriptionUsage(() => identity, observer)
  expect(windowsOf(result)[0].usedRatio).toBe(1)
})

it('falls back to the top-level reset when the credit breakdown omits one', async () => {
  serve(creditUsage({ nextDateReset: null }))
  const result = await readKiroSubscriptionUsage(() => identity, observer)
  expect(windowsOf(result)[0].resetsAt).toBe(resetSeconds * 1000)
})

it.each([
  ['a zero credit limit', { usageLimitWithPrecision: 0 }],
  ['a missing credit limit', { usageLimitWithPrecision: null }],
  ['a negative credit limit', { usageLimitWithPrecision: -5 }],
  ['a negative reported usage', { currentUsageWithPrecision: -1 }],
  ['a missing reported usage', { currentUsageWithPrecision: null }],
  ['overages larger than the reported usage', { currentOveragesWithPrecision: 30 }],
  ['bonus credits that the ratio cannot represent', { bonuses: [{ amount: 5 }] }]
])('reports usage as unavailable for %s', async (_case, overrides) => {
  serve(creditUsage(overrides))
  await expect(readKiroSubscriptionUsage(() => identity, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('reports usage as unavailable when no credit breakdown is returned', async () => {
  serve({ nextDateReset: resetSeconds, usageBreakdownList: [{ resourceType: 'AGENTIC_REQUEST' }] })
  await expect(readKiroSubscriptionUsage(() => identity, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('reports usage as unavailable for a malformed or failing reply', async () => {
  serve({ usageBreakdownList: 'not-a-list' })
  await expect(readKiroSubscriptionUsage(() => identity, observer)).resolves.toEqual({ status: 'unavailable' })
  serve(null, 503)
  await expect(readKiroSubscriptionUsage(() => identity, observer)).resolves.toEqual({ status: 'unavailable' })
})

it('discards a reply whose request was made with credentials that have since changed', async () => {
  let token = 'test-token'
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    token = 'rotated-token'
    return Response.json(creditUsage())
  })
  await expect(readKiroSubscriptionUsage(() => ({ accessToken: token, profileArn }), observer)).resolves.toEqual({
    status: 'unavailable'
  })
})
