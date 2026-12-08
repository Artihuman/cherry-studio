import * as z from 'zod'

export const CANVAS_FILE_SUFFIX = '.canvas.json'
export const CANVAS_SCHEMA_VERSION = 2
export const CANVAS_MAX_ITEMS = 500
export const MAX_OPS_PER_PATCH = 100
export const CANVAS_MAX_TEXT_LENGTH = 4_000
export const CANVAS_MAX_SEGMENTS = 20
export const CANVAS_IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] as const
export const CANVAS_AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'flac', 'aac'] as const
export const CANVAS_VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogv', 'mov', 'm4v'] as const
export const CANVAS_SVG_EXTENSIONS = ['svg'] as const

const coordinateSchema = z.number().finite().nonnegative().max(10_000)
const sizeSchema = z.number().finite().positive().max(10_000)
const hexColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #RRGGBB hex color')

/** Optional visual overrides shared by every positioned item and by connectors. */
export const appearanceSchema = z.strictObject({
  fill: hexColorSchema.optional(),
  stroke: hexColorSchema.optional(),
  strokeWidth: z.number().finite().min(0.5, 'must be between 0.5 and 8').max(8, 'must be between 0.5 and 8').optional(),
  fontSize: z.number().finite().min(8, 'must be between 8 and 72').max(72, 'must be between 8 and 72').optional(),
  fontColor: hexColorSchema.optional(),
  opacity: z.number().finite().min(0, 'must be between 0 and 1').max(1, 'must be between 0 and 1').optional()
})
export type CanvasAppearance = z.infer<typeof appearanceSchema>

export const CANVAS_NODE_VARIANTS = ['flowchart', 'mindmap', 'trigger', 'action', 'condition', 'media', 'data'] as const
const nodeVariantSchema = z.enum(CANVAS_NODE_VARIANTS)
export type CanvasNodeVariant = z.infer<typeof nodeVariantSchema>

/** A time-slice inside a media item; `label` is the human-readable clip caption. */
export const canvasSegmentSchema = z.strictObject({
  start: z.number().finite().nonnegative(),
  end: z.number().finite().nonnegative(),
  label: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional()
})
export type CanvasSegment = z.infer<typeof canvasSegmentSchema>
const mediaSegmentsSchema = z.array(canvasSegmentSchema).max(CANVAS_MAX_SEGMENTS)

const itemBaseSchema = z.strictObject({
  id: z.string().min(1).max(100),
  frameId: z.string().min(1).max(100).optional(),
  x: coordinateSchema,
  y: coordinateSchema,
  width: sizeSchema,
  height: sizeSchema,
  appearance: appearanceSchema.optional()
})
const diagramNodeSchema = itemBaseSchema.extend({
  type: z.literal('node'),
  variant: nodeVariantSchema,
  shape: z.enum(['rectangle', 'rounded', 'diamond']),
  text: z.string().max(CANVAS_MAX_TEXT_LENGTH)
})
// A connector has no geometry, so it does not inherit `itemBaseSchema`; it still
// gets the same visual overrides. `style` stays the arrow/line head type.
const connectorSchema = z.strictObject({
  id: z.string().min(1).max(100),
  type: z.literal('connector'),
  fromId: z.string().min(1).max(100),
  toId: z.string().min(1).max(100),
  style: z.enum(['arrow', 'line']),
  text: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
  appearance: appearanceSchema.optional()
})
const canvasAssetPathSchema = (extensions: readonly string[], label: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(1024)
    .refine((value) => {
      const normalized = value.replace(/\\/g, '/')
      return (
        !normalized.startsWith('/') &&
        !/^[A-Za-z]:\//.test(normalized) &&
        normalized.split('/').every((segment) => segment.length > 0 && segment !== '.' && segment !== '..') &&
        new RegExp(`\\.(${extensions.join('|')})$`, 'i').test(normalized)
      )
    }, `${label} path must be a supported workspace-relative file`)
const canvasImagePathSchema = canvasAssetPathSchema(CANVAS_IMAGE_EXTENSIONS, 'Image')
const canvasAudioPathSchema = canvasAssetPathSchema(CANVAS_AUDIO_EXTENSIONS, 'Audio')
const canvasVideoPathSchema = canvasAssetPathSchema(CANVAS_VIDEO_EXTENSIONS, 'Video')
const imageSchema = itemBaseSchema.extend({
  type: z.literal('image'),
  relativePath: canvasImagePathSchema,
  alt: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional()
})
const mediaBaseSchema = itemBaseSchema.extend({
  title: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
  segments: mediaSegmentsSchema.optional()
})
const audioSchema = mediaBaseSchema.extend({
  type: z.literal('audio'),
  relativePath: canvasAudioPathSchema
})
const videoSchema = mediaBaseSchema.extend({
  type: z.literal('video'),
  relativePath: canvasVideoPathSchema
})
const frameSchema = itemBaseSchema.extend({
  type: z.literal('frame'),
  title: z.string().min(1).max(200)
})
const svgSchema = itemBaseSchema.extend({
  type: z.literal('svg'),
  relativePath: canvasAssetPathSchema(CANVAS_SVG_EXTENSIONS, 'SVG'),
  title: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional()
})

export const CanvasItemSchema = z.discriminatedUnion('type', [
  itemBaseSchema.extend({ type: z.literal('rectangle') }),
  itemBaseSchema.extend({
    type: z.literal('text'),
    text: z.string().max(CANVAS_MAX_TEXT_LENGTH)
  }),
  diagramNodeSchema,
  connectorSchema,
  imageSchema,
  audioSchema,
  videoSchema,
  frameSchema,
  svgSchema
])

export const CanvasDocumentSchema = z
  .strictObject({
    kind: z.literal('cherry-canvas'),
    schemaVersion: z.literal(CANVAS_SCHEMA_VERSION),
    revision: z.number().int().nonnegative(),
    width: sizeSchema,
    height: sizeSchema,
    items: z.array(CanvasItemSchema).max(CANVAS_MAX_ITEMS)
  })
  .superRefine((document, context) => {
    const ids = new Set<string>()
    for (const [index, item] of document.items.entries()) {
      if (ids.has(item.id)) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, 'id'],
          message: 'Canvas item id must be unique'
        })
      }
      ids.add(item.id)
      if (
        item.type !== 'connector' &&
        (item.x + item.width > document.width || item.y + item.height > document.height)
      ) {
        context.addIssue({
          code: 'custom',
          path: ['items', index],
          message: 'Canvas item extends beyond the board'
        })
      }
    }
    // Any positioned item can be a workflow endpoint: nodes, media, text, SVG and frames.
    const positionedIds = new Set(document.items.filter((item) => item.type !== 'connector').map((item) => item.id))
    const frameIds = new Set(document.items.filter((item) => item.type === 'frame').map((item) => item.id))
    for (const [index, item] of document.items.entries()) {
      if (item.type !== 'connector' && item.frameId && (!frameIds.has(item.frameId) || item.frameId === item.id)) {
        context.addIssue({
          code: 'custom',
          path: ['items', index, 'frameId'],
          message: 'Frame reference must point to a distinct existing frame'
        })
      }
      if (item.type !== 'connector') continue
      if (!positionedIds.has(item.fromId) || !positionedIds.has(item.toId) || item.fromId === item.toId) {
        context.addIssue({
          code: 'custom',
          path: ['items', index],
          message: 'Connector must reference two distinct diagram nodes'
        })
      }
    }
  })

export type CanvasItem = z.infer<typeof CanvasItemSchema>
export type CanvasDocument = z.infer<typeof CanvasDocumentSchema>

export const CanvasPatchOperationSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), item: CanvasItemSchema }),
  z.strictObject({
    op: z.literal('update'),
    id: z.string().min(1),
    patch: z
      .strictObject({
        x: coordinateSchema.optional(),
        y: coordinateSchema.optional(),
        width: sizeSchema.optional(),
        height: sizeSchema.optional(),
        text: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
        shape: z.enum(['rectangle', 'rounded', 'diamond']).optional(),
        variant: nodeVariantSchema.optional(),
        fromId: z.string().min(1).max(100).optional(),
        toId: z.string().min(1).max(100).optional(),
        style: z.enum(['arrow', 'line']).optional(),
        frameId: z.string().min(1).max(100).optional(),
        relativePath: z
          .string()
          .trim()
          .min(1)
          .max(1024)
          .refine(
            (value) =>
              [
                ...CANVAS_IMAGE_EXTENSIONS,
                ...CANVAS_AUDIO_EXTENSIONS,
                ...CANVAS_VIDEO_EXTENSIONS,
                ...CANVAS_SVG_EXTENSIONS
              ].some((extension) => value.toLowerCase().endsWith(`.${extension}`)),
            'Path must be a supported canvas media file'
          )
          .optional(),
        alt: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
        title: z.string().max(CANVAS_MAX_TEXT_LENGTH).optional(),
        appearance: appearanceSchema.optional()
      })
      .refine((value) => Object.keys(value).length > 0, 'Patch must contain at least one field')
  }),
  z.strictObject({ op: z.literal('remove'), id: z.string().min(1) })
])
export type CanvasPatchOperation = z.infer<typeof CanvasPatchOperationSchema>

export type CanvasDocumentParseResult =
  | { ok: true; document: CanvasDocument }
  | { ok: false; reason: 'invalid-json' | 'invalid-document'; error: Error }

export function isCanvasFilePath(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(CANVAS_FILE_SUFFIX)
}

export function createEmptyCanvasDocument(): CanvasDocument {
  return {
    kind: 'cherry-canvas',
    schemaVersion: CANVAS_SCHEMA_VERSION,
    revision: 0,
    width: 1200,
    height: 800,
    items: []
  }
}

/**
 * Upgrade a persisted canvas document to the current schema version.
 *
 * Every v2-only field is optional, so the migration only has to bump the
 * version marker; all other fields (including `revision` and `items`) are
 * carried through untouched. Unknown values and already-current documents are
 * returned as-is, which makes the function safe to call repeatedly.
 */
export function migrateCanvasDocument(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== 1) return value
  return { ...value, schemaVersion: CANVAS_SCHEMA_VERSION }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseCanvasDocument(source: string): CanvasDocumentParseResult {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch (error) {
    return {
      ok: false,
      reason: 'invalid-json',
      error: error instanceof Error ? error : new Error(String(error))
    }
  }
  const parsed = CanvasDocumentSchema.safeParse(migrateCanvasDocument(value))
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid-document',
      error: new Error(parsed.error.issues.map((issue) => issue.message).join('; '))
    }
  }
  return { ok: true, document: parsed.data }
}

/**
 * Human-readable summary of a failed {@link parseCanvasDocument}.
 *
 * `parseCanvasDocument` already folds the Zod issues into a `'; '`-joined
 * sentence, so this never re-serializes `error.message` — that would hand the
 * caller the raw Zod issues JSON. Shared by the main-process write guard and
 * the renderer so the user and the model read the same sentence.
 */
export function describeCanvasParseFailure(result: CanvasDocumentParseResult): string {
  if (result.ok) return 'Canvas document is valid.'
  const detail = result.error.message
  return result.reason === 'invalid-json'
    ? `This canvas file is not valid JSON: ${detail}`
    : `This canvas document is invalid: ${detail}`
}

export function serializeCanvasDocument(document: CanvasDocument): string {
  return `${JSON.stringify(document, null, 2)}\n`
}

export function bumpCanvasRevision(document: CanvasDocument): CanvasDocument {
  return { ...document, revision: document.revision + 1 }
}

function assertItemLimit(items: readonly unknown[]): void {
  if (items.length > CANVAS_MAX_ITEMS) {
    throw new Error(`A canvas holds at most ${CANVAS_MAX_ITEMS} items`)
  }
}

/**
 * Apply a batch of patch operations without mutating the input document.
 *
 * Guards throw plain, readable errors so the renderer and the model can show
 * one sentence instead of a serialized Zod issue array.
 */
export function applyCanvasOperations(
  document: CanvasDocument,
  operations: readonly CanvasPatchOperation[]
): CanvasDocument {
  if (operations.length > MAX_OPS_PER_PATCH) {
    throw new Error(`A canvas patch holds at most ${MAX_OPS_PER_PATCH} operations`)
  }
  assertItemLimit(document.items)
  const items = [...document.items]
  for (const operation of operations) {
    if (operation.op === 'add') {
      if (items.some((item) => item.id === operation.item.id))
        throw new Error(`Canvas item already exists: ${operation.item.id}`)
      items.push(operation.item)
      assertItemLimit(items)
      continue
    }
    const index = items.findIndex((item) => item.id === operation.id)
    if (index === -1) throw new Error(`Canvas item not found: ${operation.id}`)
    if (operation.op === 'remove') {
      const removed = items[index]
      items.splice(index, 1)
      for (let connectorIndex = items.length - 1; connectorIndex >= 0; connectorIndex -= 1) {
        const item = items[connectorIndex]
        if (item.type === 'connector' && (item.fromId === operation.id || item.toId === operation.id)) {
          items.splice(connectorIndex, 1)
        }
      }
      if (removed?.type === 'frame') {
        for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
          const item = items[itemIndex]
          if (item.type !== 'connector' && item.frameId === removed.id) {
            items[itemIndex] = { ...item, frameId: undefined }
          }
        }
      }
      continue
    }
    const current = items[index]
    if (operation.patch.frameId !== undefined && current.type === 'connector') {
      throw new Error('Cannot assign a connector to a frame')
    }
    const patch = operation.patch
    if (
      (operation.patch.x !== undefined ||
        operation.patch.y !== undefined ||
        operation.patch.width !== undefined ||
        operation.patch.height !== undefined) &&
      current.type === 'connector'
    ) {
      throw new Error('Cannot edit geometry on connector')
    }
    if (
      operation.patch.text !== undefined &&
      current.type !== 'text' &&
      current.type !== 'node' &&
      current.type !== 'connector'
    ) {
      throw new Error(`Cannot edit text on ${current.type}`)
    }
    if ((operation.patch.shape !== undefined || operation.patch.variant !== undefined) && current.type !== 'node') {
      throw new Error(`Cannot edit diagram properties on ${current.type}`)
    }
    if (
      (operation.patch.fromId !== undefined ||
        operation.patch.toId !== undefined ||
        operation.patch.style !== undefined) &&
      current.type !== 'connector'
    ) {
      throw new Error(`Cannot edit connector properties on ${current.type}`)
    }
    if (
      operation.patch.relativePath !== undefined &&
      current.type !== 'image' &&
      current.type !== 'audio' &&
      current.type !== 'video'
    ) {
      throw new Error(`Cannot edit media path on ${current.type}`)
    }
    if (operation.patch.alt !== undefined && current.type !== 'image') {
      throw new Error(`Cannot edit image alt text on ${current.type}`)
    }
    if (
      operation.patch.title !== undefined &&
      current.type !== 'audio' &&
      current.type !== 'video' &&
      current.type !== 'frame' &&
      current.type !== 'svg'
    ) {
      throw new Error(`Cannot edit media title on ${current.type}`)
    }
    if (patch.appearance !== undefined) {
      const appearance = appearanceSchema.safeParse(patch.appearance)
      if (!appearance.success) {
        const issue = appearance.error.issues[0]
        const field = issue?.path.join('.') || 'appearance'
        throw new Error(`Invalid appearance on ${operation.id}: ${field} ${issue?.message ?? 'is invalid'}`)
      }
    }
    items[index] = { ...current, ...patch }
  }
  assertItemLimit(items)
  const width = Math.max(document.width, ...items.filter(isPositionedCanvasItem).map((item) => item.x + item.width))
  const height = Math.max(document.height, ...items.filter(isPositionedCanvasItem).map((item) => item.y + item.height))
  const next = { ...document, revision: document.revision + 1, width, height, items }
  const parsed = CanvasDocumentSchema.parse(next)
  return parsed
}

function isPositionedCanvasItem(item: CanvasItem): item is Exclude<CanvasItem, { type: 'connector' }> {
  return item.type !== 'connector'
}
