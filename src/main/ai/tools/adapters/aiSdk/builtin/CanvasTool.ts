import { dynamicTool } from 'ai'
import * as z from 'zod'

import { canvasService } from '@main/services/CanvasService'
import { CanvasPatchOperationSchema } from '@shared/types/canvas'

import { getToolCallContext } from '../context'
import type { ToolEntry } from '../types'

export const CANVAS_TOOL_NAME = 'canvas'
export const CANVAS_LIST_TOOL_NAME = 'canvas_list'
export const CANVAS_OPEN_TOOL_NAME = 'canvas_open'

const openInputSchema = z.strictObject({
  relativePath: z.string().min(1)
})

const diagramSchema = z.strictObject({
  variant: z.enum(['flowchart', 'mindmap']),
  title: z.string().min(1).max(200).optional(),
  nodes: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(90),
        label: z.string().min(1).max(4_000),
        shape: z.enum(['rectangle', 'rounded', 'diamond']).optional()
      })
    )
    .min(1)
    .max(400),
  edges: z
    .array(
      z.strictObject({
        from: z.string().min(1),
        to: z.string().min(1),
        label: z.string().max(4_000).optional(),
        style: z.enum(['arrow', 'line']).optional()
      })
    )
    .max(600)
    .optional()
})

const editInputSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create') }),
  z.strictObject({
    action: z.literal('insert'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    items: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(90),
          type: z.enum(['text', 'image', 'audio', 'video', 'svg']),
          content: z.string().min(1).max(4_000),
          label: z.string().max(4_000).optional(),
          groupId: z.string().max(90).optional()
        })
      )
      .min(1)
      .max(100)
  }),
  z.strictObject({
    action: z.literal('patch'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    operations: z.array(CanvasPatchOperationSchema).min(1).max(100)
  }),
  z.strictObject({
    action: z.literal('compose'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    diagram: diagramSchema
  })
])

const canvasListTool = dynamicTool({
  description:
    'List the canvases in the current Agent workspace: file path, title, item count, and last update. ' +
    'Use it to find the canvas a request refers to before opening it.',
  inputSchema: z.strictObject({}),
  execute: async (_input, options) => {
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    return canvasService.listForSession(request.agentSessionId)
  }
})

const canvasOpenTool = dynamicTool({
  description:
    'Read one canvas at its current revision. Returns the board size, every item, and the revision you must ' +
    'pass back as baseRevision when editing. Items are rectangles, text blocks, diagram nodes, connectors, ' +
    'frames, images, SVG, audio, and video; positions are board units measured from the top-left corner.',
  inputSchema: openInputSchema,
  execute: async (input, options) => {
    const parsed = openInputSchema.parse(input)
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    return canvasService.openForSession(request.agentSessionId, parsed.relativePath)
  }
})

const canvasEditTool = dynamicTool({
  description: `Create or edit a canvas in the current Agent workspace.

Actions:
- create: make an empty canvas and return its relativePath and revision.
- compose: describe a diagram (nodes and edges) and let the canvas lay it out. Prefer this over placing nodes by hand: coordinates, box sizes, and layering are computed for you, and the group is appended below the existing content. Use variant "flowchart" for top-down processes and "mindmap" for a root with branches. Edges reference node ids from the same call; a loop is drawn but does not break the layout. Optional "title" wraps the diagram in a labelled frame.
- insert: batch-place text or media without coordinates. Each item has an id, a type (text/image/audio/video/svg), content (text or a workspace-relative media path), an optional label and an optional groupId. Consecutive items sharing a groupId fill a row left to right and wrap when it gets too wide. Use this instead of calculating x/y for several results.
- patch: revisioned operations on an existing canvas. "add" needs a complete item, "update" needs an id plus the fields to change, "remove" needs an id and also deletes that item's connectors and frame membership.

Rules:
- Call canvas_open first and pass the revision it returns as baseRevision; a stale revision is rejected.
- Item ids must be unique inside the document; adding an existing id fails.
- Connectors reference two existing diagram nodes, so add the nodes in an earlier operation or earlier in the same array.
- Every item except a connector needs x, y, width, and height, all non-negative, and must stay inside the board; the board grows when you add items near its edge.
- Media items use a workspace-relative path (for example ".canvas-assets/photo.png"), never an absolute path.`,
  inputSchema: editInputSchema,
  needsApproval: true,
  execute: async (input, options) => {
    const parsed = editInputSchema.parse(input)
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    if (parsed.action === 'create') return canvasService.createForSession(request.agentSessionId)
    if (parsed.action === 'insert') {
      return canvasService.insertForSession(request.agentSessionId, {
        relativePath: parsed.relativePath,
        baseRevision: parsed.baseRevision,
        items: parsed.items
      })
    }
    if (parsed.action === 'compose') {
      return canvasService.composeForSession(request.agentSessionId, {
        relativePath: parsed.relativePath,
        baseRevision: parsed.baseRevision,
        diagram: parsed.diagram
      })
    }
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
      name: CANVAS_LIST_TOOL_NAME,
      namespace: 'canvas',
      description: 'List the canvases in the current Agent workspace',
      defer: 'auto',
      tool: canvasListTool,
      applies: (scope) => scope.hasCanvasWorkspace === true
    },
    {
      name: CANVAS_OPEN_TOOL_NAME,
      namespace: 'canvas',
      description: 'Open a persistent canvas document in the current Agent workspace',
      defer: 'auto',
      tool: canvasOpenTool,
      applies: (scope) => scope.hasCanvasWorkspace === true
    },
    {
      name: CANVAS_TOOL_NAME,
      namespace: 'canvas',
      description: 'Create, compose, or edit a canvas document in the current Agent workspace (requires approval)',
      defer: 'never',
      tool: canvasEditTool,
      applies: (scope) => scope.hasCanvasWorkspace === true
    }
  ]
}
