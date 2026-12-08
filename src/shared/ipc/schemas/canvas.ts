import * as z from 'zod'

import { CanvasDocumentSchema, CanvasPatchOperationSchema, MAX_OPS_PER_PATCH } from '@shared/types/canvas'
import { AbsoluteFilePathSchema } from '@shared/types/file'

import { defineRoute } from '../define'

const workspacePath = AbsoluteFilePathSchema
const relativePath = z
  .string()
  .trim()
  .min(1)
  .max(1024)
  .refine((value) => value.toLowerCase().endsWith('.canvas.json'), 'Path must end in .canvas.json')
const assetRelativePath = z.string().trim().min(1).max(1024)

const canvasResultSchema = z.strictObject({
  id: z.string().uuid(),
  workspacePath,
  relativePath,
  absolutePath: workspacePath,
  revision: z.number().int().nonnegative(),
  document: CanvasDocumentSchema,
  mirrorPending: z.boolean()
})

export const canvasRequestSchemas = {
  'canvas.open': defineRoute({
    input: z.strictObject({ workspacePath, relativePath }),
    output: canvasResultSchema
  }),
  'canvas.create': defineRoute({
    input: z.strictObject({ workspacePath: workspacePath.optional() }),
    output: canvasResultSchema
  }),
  'canvas.import_image': defineRoute({
    input: z.strictObject({
      workspacePath,
      sourcePath: workspacePath
    }),
    output: z.strictObject({
      relativePath: assetRelativePath,
      width: z.number().positive().optional(),
      height: z.number().positive().optional()
    })
  }),
  'canvas.import_media': defineRoute({
    input: z.strictObject({
      workspacePath,
      sourcePath: workspacePath,
      kind: z.enum(['audio', 'video'])
    }),
    output: z.strictObject({
      relativePath: assetRelativePath,
      kind: z.enum(['audio', 'video'])
    })
  }),
  'canvas.import_svg': defineRoute({
    input: z.strictObject({
      workspacePath,
      sourcePath: workspacePath
    }),
    output: z.strictObject({ relativePath: assetRelativePath })
  }),
  'canvas.rename': defineRoute({
    input: z.strictObject({ workspacePath, relativePath, title: z.string().trim().min(1).max(200) }),
    output: canvasResultSchema
  }),
  'canvas.duplicate': defineRoute({
    input: z.strictObject({ workspacePath, relativePath }),
    output: canvasResultSchema
  }),
  'canvas.delete': defineRoute({
    input: z.strictObject({ workspacePath, relativePath }),
    output: z.strictObject({ deleted: z.literal(true) })
  }),
  'canvas.apply_patch': defineRoute({
    input: z.strictObject({
      workspacePath,
      relativePath,
      baseRevision: z.number().int().nonnegative(),
      operations: z.array(CanvasPatchOperationSchema).min(1).max(MAX_OPS_PER_PATCH)
    }),
    output: canvasResultSchema
  }),
  // Batched variant so high-throughput producers apply many ops without one round-trip per batch.
  'canvas.apply_patch_batch': defineRoute({
    input: z.strictObject({
      workspacePath,
      relativePath,
      baseRevision: z.number().int().nonnegative(),
      batches: z.array(z.array(CanvasPatchOperationSchema).min(1).max(MAX_OPS_PER_PATCH)).min(1)
    }),
    output: canvasResultSchema
  })
}

export type CanvasIpcResult = z.infer<typeof canvasResultSchema>
export type CanvasPatchInput = z.infer<(typeof canvasRequestSchemas)['canvas.apply_patch']['input']>

export type CanvasEventSchemas = {
  'canvas.changed': CanvasIpcResult & { source: 'ui' | 'agent' | 'external' }
  'canvas.invalidated': { workspacePath: string; relativePath: string }
}
