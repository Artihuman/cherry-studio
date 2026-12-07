import * as z from 'zod'

import type { TraceDataResult } from '@shared/data/types/trace'

import { defineRoute } from '../define'

export const traceRequestSchemas = {
  'trace.get_data': defineRoute({
    input: z.object({
      topicId: z.string(),
      traceId: z.string(),
      cursor: z
        .object({
          historyVersion: z.string().nullable(),
          liveRevision: z.number()
        })
        .optional()
    }),
    output: z.custom<TraceDataResult>()
  })
}
