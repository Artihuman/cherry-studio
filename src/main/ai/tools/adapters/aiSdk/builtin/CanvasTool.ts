import { dynamicTool } from 'ai'
import * as z from 'zod'

import { canvasService } from '@main/services/CanvasService'
import { CanvasPatchOperationSchema } from '@shared/types/canvas'

import { getToolCallContext } from '../context'
import type { ToolEntry } from '../types'

export const CANVAS_TOOL_NAME = 'canvas'

const openInputSchema = z.strictObject({
  relativePath: z.string().min(1)
})
const editInputSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create') }),
  z.strictObject({
    action: z.literal('patch'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    operations: z.array(CanvasPatchOperationSchema).min(1).max(100)
  })
])

const canvasOpenTool = dynamicTool({
  description: 'Open the current revision of one canvas in the Agent workspace.',
  inputSchema: openInputSchema,
  execute: async (input, options) => {
    const parsed = openInputSchema.parse(input)
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    return canvasService.openForSession(request.agentSessionId, parsed.relativePath)
  }
})

const canvasEditTool = dynamicTool({
  description:
    'Create a canvas or apply a revisioned structured patch for rectangles, text, diagrams, frames, workspace-relative images, SVG, audio, and video in the Agent workspace. ' +
    'Use canvas_open to obtain the current revision, then patch with that baseRevision. Never write workspace paths directly.',
  inputSchema: editInputSchema,
  needsApproval: true,
  execute: async (input, options) => {
    const parsed = editInputSchema.parse(input)
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    if (parsed.action === 'create') return canvasService.createForSession(request.agentSessionId)
    return canvasService.applyPatchForSession(request.agentSessionId, {
      relativePath: parsed.relativePath,
      baseRevision: parsed.baseRevision,
      operations: parsed.operations
    })
  }
})

export function createCanvasToolEntries(): ToolEntry[] {
  return [
    {
      name: 'canvas_open',
      namespace: 'canvas',
      description: 'Open a persistent canvas document in the current Agent workspace',
      defer: 'auto',
      tool: canvasOpenTool,
      applies: (scope) => scope.hasCanvasWorkspace === true
    },
    {
      name: CANVAS_TOOL_NAME,
      namespace: 'canvas',
      description: 'Create or edit a canvas document in the current Agent workspace (requires approval)',
      defer: 'never',
      tool: canvasEditTool,
      applies: (scope) => scope.hasCanvasWorkspace === true
    }
  ]
}
