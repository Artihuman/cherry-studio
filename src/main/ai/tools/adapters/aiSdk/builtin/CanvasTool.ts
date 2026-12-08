import path from 'node:path'

import { dynamicTool } from 'ai'
import * as z from 'zod'

import { agentSessionService } from '@data/services/AgentSessionService'
import { canvasService } from '@main/services/CanvasService'
import {
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CanvasPatchOperationSchema,
  type CanvasDocument,
  type CanvasItem,
  type CanvasPatchOperation
} from '@shared/types/canvas'
import { createImageItem, createMediaItem, createSvgItem, isCanvasPositionedItem } from '@shared/types/canvasDocument'
import { buildCanvasSkill } from '@shared/types/canvasSkills'
import { AbsoluteFilePathSchema } from '@shared/types/file'

import { getToolCallContext } from '../context'
import type { ToolEntry } from '../types'

export const CANVAS_TOOL_NAME = 'canvas'
export const CANVAS_LIST_TOOL_NAME = 'canvas_list'
export const CANVAS_OPEN_TOOL_NAME = 'canvas_open'

/**
 * Recipe ids the tool accepts.
 *
 * Hard-coded as a literal tuple because `z.enum` needs the literal type; a unit test walks
 * `CANVAS_SKILLS` and fails if the shared registry ever publishes an id missing here.
 */
const CANVAS_SKILL_IDS = ['grid-comic', 'poster', 'xiaohongshu', 'svg-illustration', 'image-edit'] as const

/**
 * Per-call diagram budget.
 *
 * `canvas_compose` appends a whole diagram in a single revision, so its nodes and
 * edges are items of the document that receives them. The earlier limits (400 nodes
 * + 600 edges) summed to 1000 against a document cap of {@link CANVAS_MAX_ITEMS}:
 * a diagram well inside both maxima still produced a patch the document schema
 * rejected. Deriving the edge budget from the remainder of the item cap makes the
 * combined total fail the bound by construction, not by convention.
 */
const CANVAS_DIAGRAM_MAX_NODES = 300
const CANVAS_DIAGRAM_MAX_EDGES = CANVAS_MAX_ITEMS - CANVAS_DIAGRAM_MAX_NODES

/**
 * Ids echoed back to the model after a write.
 *
 * The model needs the new revision (every later call must pass it as `baseRevision`)
 * and enough ids to patch what it just added. Everything else is what `canvas_open`
 * is for; re-sending a 500-item document on every turn is pure context waste.
 */
const CANVAS_MODEL_OUTPUT_MAX_IDS = 40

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
    .max(CANVAS_DIAGRAM_MAX_NODES),
  edges: z
    .array(
      z.strictObject({
        from: z.string().min(1),
        to: z.string().min(1),
        label: z.string().max(4_000).optional(),
        style: z.enum(['arrow', 'line']).optional()
      })
    )
    .max(CANVAS_DIAGRAM_MAX_EDGES)
    .optional()
})

const canvasSkillParamsSchema = z.strictObject({
  // Cell count for grid-comic (2x2 / 3x2 / 3x3), not the literal column count.
  columns: z.union([z.literal(4), z.literal(6), z.literal(9)]).optional(),
  title: z.string().max(200).optional(),
  body: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
  prompt: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
  style: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
  assets: z.array(z.string().min(1).max(1_024)).max(24).optional()
})

/** Optional explicit box for an imported item; omitted fields keep the factory's default. */
const placementSchema = z.strictObject({
  x: z.number().finite().nonnegative().max(10_000).optional(),
  y: z.number().finite().nonnegative().max(10_000).optional(),
  width: z.number().finite().positive().max(10_000).optional(),
  height: z.number().finite().positive().max(10_000).optional()
})

/**
 * Gap between the last existing item and an appended group.
 *
 * Mirrors `GROUP_SEPARATION` in `@shared/types/canvasLayout` so a composed diagram, an
 * inserted row and a skill layout all land the same distance below the board's content.
 */
const CANVAS_APPEND_GAP = 96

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
  }),
  z.strictObject({
    action: z.literal('skill'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    skillId: z.enum(CANVAS_SKILL_IDS),
    params: canvasSkillParamsSchema.optional()
  }),
  z.strictObject({
    action: z.literal('import'),
    relativePath: z.string().min(1),
    baseRevision: z.int().nonnegative(),
    // Workspace-relative or absolute; resolved against the Agent session workspace.
    sourcePath: z.string().min(1).max(1_024),
    // `importMedia` needs audio|video, so the kind is explicit instead of a bare "media"
    // that would have to guess from the extension.
    kind: z.enum(['image', 'audio', 'video', 'svg']),
    placement: placementSchema.optional()
  })
])

/**
 * Translate a prepared group below everything already on the board.
 *
 * The skill recipes are full-bleed templates laid out from the origin, and an imported
 * item is positioned by its factory — on a non-empty canvas either would land on top of
 * the user's existing work. Shifting the whole group keeps its internal spacing intact,
 * which is the same "append below the content" rule `composeCanvasDiagram` and
 * `layoutCanvasInsertion` follow. The board grows to fit because `applyCanvasOperations`
 * recomputes width/height from the resulting items.
 */
function appendBelowExistingContent(document: CanvasDocument, items: readonly CanvasItem[]): CanvasItem[] {
  const positioned = document.items.filter(isCanvasPositionedItem)
  if (positioned.length === 0) return [...items]
  const existingBottom = Math.max(...positioned.map((item) => item.y + item.height))
  const offsetY = existingBottom + CANVAS_APPEND_GAP
  return items.map((item) => (item.type === 'connector' ? item : { ...item, y: item.y + offsetY }))
}

/** Override an imported item's box with an explicit placement, leaving the rest as built. */
function withPlacement(item: CanvasItem, placement: z.infer<typeof placementSchema> | undefined): CanvasItem {
  if (!placement || !isCanvasPositionedItem(item)) return item
  return {
    ...item,
    ...(placement.x === undefined ? {} : { x: placement.x }),
    ...(placement.y === undefined ? {} : { y: placement.y }),
    ...(placement.width === undefined ? {} : { width: placement.width }),
    ...(placement.height === undefined ? {} : { height: placement.height })
  }
}

/** Build the canvas item for an asset that `CanvasService` has just copied into the workspace. */
function buildImportedItem(
  document: CanvasDocument,
  kind: 'image' | 'audio' | 'video' | 'svg',
  imported: { relativePath: string; width?: number; height?: number }
): CanvasItem {
  if (kind === 'image') {
    // Intrinsic dimensions come from the image metadata, so the item is not distorted.
    return createImageItem(document, imported.relativePath, imported.width ?? 420, imported.height ?? 280)
  }
  if (kind === 'svg') return createSvgItem(document, imported.relativePath)
  return createMediaItem(document, kind, imported.relativePath, imported.width ?? 420, imported.height ?? 280)
}

/** Placeholder paths recipes leave behind; they are schema-valid but have no file behind them. */
function placeholderNoticeCount(items: readonly CanvasItem[]): number {
  return items.filter((item) => 'relativePath' in item && item.relativePath.includes('/templates/placeholder.')).length
}

/** Revision pre-check shared by the actions that lay out against the board they just read. */
function assertSameRevision(expected: number, actual: number): void {
  if (expected === actual) return
  throw new Error(
    `Canvas changed since it was read: baseRevision ${expected}, current revision ${actual}. Call canvas_open again before applying this layout.`
  )
}

const canvasListTool = dynamicTool({
  description:
    'List the canvases in the current Agent workspace: file path, title, item count, and last update. ' +
    'Use it to find the canvas a request refers to before opening it.',
  inputSchema: z.strictObject({}),
  execute: async (_input, options) => {
    const { request } = getToolCallContext(options)
    if (!request.agentSessionId) throw new Error('Canvas is available only inside an Agent session')
    return canvasService.listForSession(request.agentSessionId)
  },
  toModelOutput: ({ output }) => canvasListModelOutput(output)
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
- skill: apply a built-in layout recipe in one revision instead of placing the pieces yourself. Recipes: "grid-comic" (4, 6 or 9 comic panels), "poster" (headline, subtitle, hero image), "xiaohongshu" (portrait cover plus note pages), "svg-illustration" (SVG slot plus caption), "image-edit" (image slot plus crop/remove-background/stylize notes). Parameters: columns (grid only: 4, 6 or 9), title, body, prompt, style, and assets (workspace-relative image or .svg paths, one per slot). The layout is appended below everything already on the board and never moves or deletes existing items. A missing asset leaves a placeholder path you can later replace with patch or import.
- import: copy an existing local file into the canvas asset folder and place it as one item. kind is image, audio, video or svg; sourcePath is workspace-relative or absolute and must point at a real file of that type. Optional placement {x, y, width, height} pins the item; without it the item is appended below the existing content. An Artifact id from image generation is not a file path — the file has to exist on disk first.

Rules:
- Call canvas_open first and pass the revision it returns as baseRevision; a stale revision is rejected.
- Item ids must be unique inside the document; adding an existing id fails.
- Connectors reference two existing diagram nodes, so add the nodes in an earlier operation or earlier in the same array.
- Every item except a connector needs x, y, width, and height, all non-negative, and must stay inside the board; the board grows when you add items near its edge.
- Media items use a workspace-relative path (for example ".canvas-assets/photo.png"), never an absolute path.
- A canvas holds at most ${CANVAS_MAX_ITEMS} items. One compose call may add at most ${CANVAS_DIAGRAM_MAX_NODES} nodes and ${CANVAS_DIAGRAM_MAX_EDGES} edges; longer diagrams must be split across calls. A skill layout that would push the board past ${CANVAS_MAX_ITEMS} items is refused, so remove items before applying a large recipe to a full canvas.
- Every action returns a summary (relativePath, new revision, item count, recent item ids), never the whole document. Call canvas_open when you need the full board or existing geometry.`,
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
    if (parsed.action === 'skill') {
      // The recipe lays out against the *current* board size, so a stale baseRevision has to
      // be refused here: applying boxes computed for a board the model never saw would land
      // items in the wrong place even though the CAS below would accept the revision.
      const opened = await canvasService.openForSession(request.agentSessionId, parsed.relativePath)
      assertSameRevision(parsed.baseRevision, opened.revision)
      const built = buildCanvasSkill(parsed.skillId, opened.document, parsed.params)
      if (!built) {
        throw new Error(`Unknown canvas skill "${parsed.skillId}". Available skills: ${CANVAS_SKILL_IDS.join(', ')}.`)
      }
      const items = appendBelowExistingContent(opened.document, built)
      const known = new Set(opened.document.items.map((item) => item.id))
      const operations: CanvasPatchOperation[] = items
        .filter((item) => !known.has(item.id))
        .map((item) => ({ op: 'add', item }))
      const projectedItemCount = opened.document.items.length + operations.length
      if (projectedItemCount > CANVAS_MAX_ITEMS) {
        throw new Error(
          `A canvas holds at most ${CANVAS_MAX_ITEMS} items; the ${parsed.skillId} layout would make ${projectedItemCount}. Remove items or use a smaller recipe first.`
        )
      }
      const result = await canvasService.applyPatchForSession(request.agentSessionId, {
        relativePath: parsed.relativePath,
        baseRevision: parsed.baseRevision,
        operations
      })
      const placeholders = placeholderNoticeCount(items)
      return placeholders === 0
        ? result
        : {
            ...result,
            notices: [
              `${placeholders} item(s) still point at a placeholder asset path. Import a real file with canvas({action:'import', ...}) or patch relativePath before presenting the layout as final.`
            ]
          }
    }
    if (parsed.action === 'import') {
      const session = agentSessionService.getById(request.agentSessionId)
      const workspacePath = AbsoluteFilePathSchema.parse(session.workspace.path)
      const opened = await canvasService.openForSession(request.agentSessionId, parsed.relativePath)
      assertSameRevision(parsed.baseRevision, opened.revision)
      // A workspace-relative source resolves against the Agent workspace; the service copies
      // the file into `.canvas-assets/` and hands back the path the document may store.
      const sourcePath = AbsoluteFilePathSchema.parse(
        path.isAbsolute(parsed.sourcePath) ? parsed.sourcePath : path.join(workspacePath, parsed.sourcePath)
      )
      const imported =
        parsed.kind === 'image'
          ? await canvasService.importImage(workspacePath, sourcePath)
          : parsed.kind === 'svg'
            ? await canvasService.importSvg(workspacePath, sourcePath)
            : await canvasService.importMedia(workspacePath, sourcePath, parsed.kind)
      const placed = withPlacement(buildImportedItem(opened.document, parsed.kind, imported), parsed.placement)
      const items = parsed.placement ? [placed] : appendBelowExistingContent(opened.document, [placed])
      const projectedItemCount = opened.document.items.length + items.length
      if (projectedItemCount > CANVAS_MAX_ITEMS) {
        throw new Error(
          `A canvas holds at most ${CANVAS_MAX_ITEMS} items; adding this ${parsed.kind} would make ${projectedItemCount}.`
        )
      }
      return canvasService.applyPatchForSession(request.agentSessionId, {
        relativePath: parsed.relativePath,
        baseRevision: parsed.baseRevision,
        operations: items.map((item) => ({ op: 'add', item }))
      })
    }
    return canvasService.applyPatchForSession(request.agentSessionId, {
      relativePath: parsed.relativePath,
      baseRevision: parsed.baseRevision,
      operations: parsed.operations
    })
  },
  toModelOutput: ({ output }) => canvasWriteModelOutput(output)
})

/**
 * Model-facing projection of a canvas write.
 *
 * Declared as a type alias rather than an interface so it keeps the implicit index
 * signature `ToolResultOutput`'s `JSONValue` requires.
 */
export type CanvasWriteModelOutput = {
  /** Workspace-relative path of the canvas that changed. */
  relativePath: string
  /** Revision to pass as `baseRevision` on the next edit. */
  revision: number
  /** Total items on the board after the write. */
  itemCount: number
  /** Ids of the most recent items (paint order), capped at {@link CANVAS_MODEL_OUTPUT_MAX_IDS}. */
  itemIds: string[]
  /** True when the board holds more items than `itemIds` lists. */
  itemIdsTruncated: boolean
  /** Item count per type, so the model can tell a frame-heavy board from a text-heavy one. */
  itemTypeCounts: Record<string, number>
  /** One-sentence human-readable result. */
  summary: string
  /** Warnings the model must act on (for example slots still holding a placeholder path). */
  notices?: string[]
}

/** Model-facing projection of one row from `canvas_list` (a type alias for the same JSON reason). */
export type CanvasListModelOutput = {
  /** Canvas row id (what the data API uses), not the document id. */
  id: string
  relativePath: string
  title: string
  revision: number
  itemCount: number
  updatedAt: string
}

/**
 * Loose projection of `CanvasIpcResult`.
 *
 * Only the fields the summary reads are described, and the object is not strict, so
 * the extra fields a real result carries (`id`, `document` geometry, `mirrorPending`)
 * are dropped instead of failing the parse.
 */
const canvasResultProjectionSchema = z.object({
  relativePath: z.string().min(1),
  revision: z.number().int().nonnegative(),
  document: z.object({
    items: z.array(z.object({ id: z.string().min(1), type: z.string().min(1) }))
  }),
  // Attached by the actions that know something the document itself cannot express
  // (a skill layout whose slots still hold placeholder paths).
  notices: z.array(z.string()).optional()
})

const canvasListProjectionSchema = z.array(
  z.object({
    id: z.string().min(1),
    relativePath: z.string().min(1),
    title: z.string(),
    revision: z.number().int().nonnegative(),
    itemCount: z.number().int().nonnegative(),
    updatedAt: z.string()
  })
)

/**
 * Model-facing projection of a canvas write result.
 *
 * The full `CanvasIpcResult` embeds the entire document — several kilobytes once a
 * board fills up — and it is re-sent on every turn of the conversation. A write only
 * has to report where it landed, so the model receives the new revision, the item
 * tally, and the ids worth patching next. `canvas_open` remains the one place that
 * returns the complete board.
 */
export function canvasWriteModelOutput(
  output: unknown
): { type: 'text'; value: string } | { type: 'json'; value: CanvasWriteModelOutput } {
  const parsed = canvasResultProjectionSchema.safeParse(output)
  if (!parsed.success) {
    // An unexpected shape cannot be summarised without guessing; hand the raw value
    // back as text rather than dropping the result.
    return { type: 'text', value: jsonFallback(output) }
  }
  const { relativePath, revision, document, notices } = parsed.data
  const itemCount = document.items.length
  const itemTypeCounts: Record<string, number> = {}
  for (const item of document.items) {
    itemTypeCounts[item.type] = (itemTypeCounts[item.type] ?? 0) + 1
  }
  const recentIds = document.items.slice(Math.max(0, itemCount - CANVAS_MODEL_OUTPUT_MAX_IDS)).map((item) => item.id)
  const composition = Object.entries(itemTypeCounts)
    .map(([type, count]) => `${count} ${type}`)
    .join(', ')
  const summary = `${relativePath} is at revision ${revision} with ${itemCount} item(s)${
    composition ? ` (${composition})` : ''
  }. Call canvas_open only when you need the full board or existing item geometry.`
  return {
    type: 'json',
    value: {
      relativePath,
      revision,
      itemCount,
      itemIds: recentIds,
      itemIdsTruncated: itemCount > recentIds.length,
      itemTypeCounts,
      summary,
      ...(notices && notices.length > 0 ? { notices } : {})
    }
  }
}

/**
 * Model-facing projection of the workspace canvas list.
 *
 * `contentHash`, `absolutePath` and `workspaceId` address the mirror row on disk, not
 * the canvas the model works with, so they stay out of the prompt.
 */
export function canvasListModelOutput(
  output: unknown
): { type: 'text'; value: string } | { type: 'json'; value: CanvasListModelOutput[] } {
  const parsed = canvasListProjectionSchema.safeParse(output)
  if (!parsed.success) return { type: 'text', value: jsonFallback(output) }
  return {
    type: 'json',
    value: parsed.data.map((canvas) => ({
      id: canvas.id,
      relativePath: canvas.relativePath,
      title: canvas.title,
      revision: canvas.revision,
      itemCount: canvas.itemCount,
      updatedAt: canvas.updatedAt
    }))
  }
}

/** Best-effort text rendering for a result that does not match its projection. */
function jsonFallback(output: unknown): string {
  if (typeof output === 'string') return output
  try {
    return JSON.stringify(output) ?? String(output)
  } catch {
    return String(output)
  }
}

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
