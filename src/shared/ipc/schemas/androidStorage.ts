import * as z from 'zod'

import { defineRoute } from '../define'

export const androidDataRootStatusSchema = z.object({
  /** The explicitly configured directory, or null when using the app default. */
  root: z.string().nullable(),
  /** The directory that will actually hold Android data after the next restart. */
  effectiveRoot: z.string(),
  /** True when the configured root differs from the currently active one. */
  requiresRestart: z.boolean()
})

export const androidStorageStatusSchema = z.object({
  /** Directory the figures were taken from — the nearest existing ancestor of the Android root. */
  root: z.string(),
  /** Null when the volume could not be queried. */
  freeBytes: z.number().nonnegative().nullable(),
  totalBytes: z.number().nonnegative().nullable(),
  /** Space a full first-time setup wants, and the floor below which it cannot finish. */
  recommendedBytes: z.number().positive(),
  minimumBytes: z.number().positive(),
  level: z.enum(['ok', 'low', 'critical', 'unknown'])
})
export type AndroidStorageStatus = z.infer<typeof androidStorageStatusSchema>

export const androidStorageRequestSchemas = {
  'android.get_data_root': defineRoute({
    input: z.void(),
    output: androidDataRootStatusSchema
  }),
  'android.set_data_root': defineRoute({
    input: z.object({ root: z.string().min(1) }),
    output: androidDataRootStatusSchema
  }),
  'android.clear_data_root': defineRoute({
    input: z.void(),
    output: androidDataRootStatusSchema
  }),
  'android.get_storage_status': defineRoute({
    input: z.void(),
    output: androidStorageStatusSchema
  })
}
