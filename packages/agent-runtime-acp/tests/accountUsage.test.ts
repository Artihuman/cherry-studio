import { RequestError } from '@agentclientprotocol/sdk'
import { expect, it } from 'vitest'

import { acpSubscriptionUsageFailure } from '../src/accountUsage'

it('reports a signed-out runtime when the agent rejects the usage request as unauthenticated', () => {
  expect(acpSubscriptionUsageFailure(new RequestError(-32000, 'Authentication required'))).toEqual({
    status: 'signed-out'
  })
})

it('reports no usage support when the agent does not implement the usage method', () => {
  expect(acpSubscriptionUsageFailure(new RequestError(-32601, 'Method not found'))).toEqual({ status: 'unsupported' })
})

it('reports any other failure as unavailable usage', () => {
  expect(acpSubscriptionUsageFailure(new Error('socket hang up'))).toEqual({ status: 'unavailable' })
})
