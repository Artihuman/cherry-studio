/**
 * Pure canvas-document helpers: item factories and the single/multi-selection edits.
 *
 * Lives in `@shared` rather than beside the Editor because two processes need the exact
 * same implementation: the renderer canvas UI and the main-process Agent tools
 * (`canvas` → `insert` / `patch` / `skill`). A copy in either place would drift and the
 * two callers would silently produce different documents.
 *
 * Nothing here touches the DOM, React, or Node APIs — item ids come from the global
 * `crypto.randomUUID()`, which exists in both the renderer and Node 24.
 */

import {
  appearanceSchema,
  CANVAS_MAX_ITEMS,
  type CanvasAppearance,
  type CanvasDocument,
  type CanvasItem
} from './canvas'

export {
  appearanceSchema,
  applyCanvasOperations,
  bumpCanvasRevision,
  CANVAS_FILE_SUFFIX,
  CANVAS_IMAGE_EXTENSIONS,
  CANVAS_AUDIO_EXTENSIONS,
  CANVAS_VIDEO_EXTENSIONS,
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CANVAS_SVG_EXTENSIONS,
  CANVAS_SCHEMA_VERSION,
  createEmptyCanvasDocument,
  isCanvasFilePath,
  parseCanvasDocument,
  serializeCanvasDocument,
  type CanvasAppearance,
  type CanvasDocument,
  type CanvasItem
} from './canvas'

export type CanvasPositionedItem = Exclude<CanvasItem, { type: 'connector' }>

function nextItemPosition(document: CanvasDocument, itemIndex: number): { x: number; y: number } {
  const column = itemIndex % 6
  const row = Math.floor(itemIndex / 6)
  return {
    x: Math.min(80 + column * 36, Math.max(0, document.width - 1)),
    y: Math.min(80 + row * 36, Math.max(0, document.height - 1))
  }
}

export function createRectangleItem(document: CanvasDocument): Extract<CanvasItem, { type: 'rectangle' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'rectangle',
    x: position.x,
    y: position.y,
    width: Math.min(240, document.width - position.x),
    height: Math.min(140, document.height - position.y)
  }
}

export function createTextItem(document: CanvasDocument, text: string): Extract<CanvasItem, { type: 'text' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'text',
    x: position.x,
    y: position.y,
    width: Math.min(320, document.width - position.x),
    height: Math.min(96, document.height - position.y),
    text
  }
}

export function createDiagramNodeItem(
  document: CanvasDocument,
  variant: Extract<CanvasItem, { type: 'node' }>['variant'],
  text: string
): Extract<CanvasItem, { type: 'node' }> {
  const nodeIndex = document.items.filter((item) => item.type === 'node').length
  const column = nodeIndex % 3
  const row = Math.floor(nodeIndex / 3)
  const position = {
    x: Math.min(80 + column * 340, Math.max(0, document.width - 1)),
    y: Math.min(80 + row * 180, Math.max(0, document.height - 1))
  }
  return {
    id: crypto.randomUUID(),
    type: 'node',
    variant,
    shape: variant === 'mindmap' ? 'rounded' : 'rectangle',
    x: position.x,
    y: position.y,
    width: Math.min(260, document.width - position.x),
    height: Math.min(112, document.height - position.y),
    text
  }
}

export function createConnectorItem(
  fromId: string,
  toId: string,
  style: Extract<CanvasItem, { type: 'connector' }>['style'] = 'arrow'
): Extract<CanvasItem, { type: 'connector' }> {
  return { id: crypto.randomUUID(), type: 'connector', fromId, toId, style }
}

export function createImageItem(
  document: CanvasDocument,
  relativePath: string,
  width = 420,
  height = 280
): Extract<CanvasItem, { type: 'image' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'image',
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(width, document.width - position.x),
    height: Math.min(height, document.height - position.y)
  }
}

export function createMediaItem(
  document: CanvasDocument,
  type: 'audio' | 'video',
  relativePath: string,
  width: number,
  height: number
): Extract<CanvasItem, { type: 'audio' | 'video' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type,
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(width, document.width - position.x),
    height: Math.min(height, document.height - position.y)
  }
}

export function createFrameItem(document: CanvasDocument, title: string): Extract<CanvasItem, { type: 'frame' }> {
  const frameIndex = document.items.filter((item) => item.type === 'frame').length
  return {
    id: crypto.randomUUID(),
    type: 'frame',
    title,
    x: 80 + frameIndex * 1040,
    y: 80,
    width: 960,
    height: 540
  }
}

export function createSvgItem(
  document: CanvasDocument,
  relativePath: string,
  frameId?: string
): Extract<CanvasItem, { type: 'svg' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'svg',
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(420, document.width - position.x),
    height: Math.min(280, document.height - position.y),
    ...(frameId && { frameId })
  }
}

export function isCanvasPositionedItem(item: CanvasItem): item is CanvasPositionedItem {
  return item.type !== 'connector'
}

export function addCanvasItem(document: CanvasDocument, item: CanvasItem): CanvasDocument {
  const width = item.type === 'frame' ? Math.max(document.width, item.x + item.width + 80) : document.width
  return { ...document, width, items: [...document.items, item] }
}

export function moveCanvasItem(document: CanvasDocument, id: string, x: number, y: number): CanvasDocument {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return document
  const target = document.items.find((item) => item.id === id)
  const nextX = target && isCanvasPositionedItem(target) ? Math.max(0, Math.min(x, document.width - target.width)) : x
  const nextY = target && isCanvasPositionedItem(target) ? Math.max(0, Math.min(y, document.height - target.height)) : y
  const deltaX = target && isCanvasPositionedItem(target) ? nextX - target.x : 0
  const deltaY = target && isCanvasPositionedItem(target) ? nextY - target.y : 0
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id && isCanvasPositionedItem(item)
        ? {
            ...item,
            x: nextX,
            y: nextY
          }
        : item.type !== 'connector' && target?.type === 'frame' && item.frameId === target.id
          ? {
              ...item,
              x: Math.max(0, Math.min(item.x + deltaX, document.width - item.width)),
              y: Math.max(0, Math.min(item.y + deltaY, document.height - item.height))
            }
          : item
    )
  }
}

export function resizeCanvasItem(document: CanvasDocument, id: string, width: number, height: number): CanvasDocument {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return document
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id &&
      isCanvasPositionedItem(item) &&
      (item.type === 'rectangle' ||
        item.type === 'text' ||
        item.type === 'node' ||
        item.type === 'image' ||
        item.type === 'audio' ||
        item.type === 'video' ||
        item.type === 'frame' ||
        item.type === 'svg')
        ? {
            ...item,
            width: Math.max(1, Math.min(width, document.width - item.x)),
            height: Math.max(1, Math.min(height, document.height - item.y))
          }
        : item
    )
  }
}

/** Move a selected item by a keyboard-sized step, reusing the drag clamping rules. */
export function nudgeCanvasItem(document: CanvasDocument, id: string, dx: number, dy: number): CanvasDocument {
  const item = document.items.find((candidate) => candidate.id === id)
  if (!item || !isCanvasPositionedItem(item)) return document
  return moveCanvasItem(document, id, item.x + dx, item.y + dy)
}

/**
 * Copy one item, together with a frame's contents and any connector whose ends both got copied.
 *
 * Returns `undefined` when the item is not positioned (a connector has no geometry to offset)
 * or when the copy would push the document past its item limit.
 */
export function duplicateCanvasItem(
  document: CanvasDocument,
  id: string
): { document: CanvasDocument; id: string } | undefined {
  const source = document.items.find((item) => item.id === id)
  if (!source || !isCanvasPositionedItem(source)) return undefined
  const members =
    source.type === 'frame'
      ? document.items.filter(
          (item): item is CanvasPositionedItem => isCanvasPositionedItem(item) && item.frameId === source.id
        )
      : []
  const idMap = new Map<string, string>([[source.id, crypto.randomUUID()]])
  for (const member of members) idMap.set(member.id, crypto.randomUUID())
  const offset = 24
  const clones: CanvasItem[] = [source, ...members].map((item) => ({
    ...item,
    id: idMap.get(item.id) as string,
    x: item.x + offset,
    y: item.y + offset,
    ...(isCanvasPositionedItem(item) && item.frameId && idMap.has(item.frameId)
      ? { frameId: idMap.get(item.frameId) }
      : {})
  }))
  for (const item of document.items) {
    if (item.type !== 'connector') continue
    const fromId = idMap.get(item.fromId)
    const toId = idMap.get(item.toId)
    if (!fromId || !toId) continue
    clones.push({ ...item, id: crypto.randomUUID(), fromId, toId })
  }
  if (document.items.length + clones.length > CANVAS_MAX_ITEMS) return undefined
  const positioned = clones.filter(isCanvasPositionedItem)
  return {
    id: idMap.get(id) as string,
    document: {
      ...document,
      width: Math.max(document.width, ...positioned.map((item) => item.x + item.width)),
      height: Math.max(document.height, ...positioned.map((item) => item.y + item.height)),
      items: [...document.items, ...clones]
    }
  }
}

/** Array order is paint order within a type group, so moving the entry moves the item. */
export function reorderCanvasItem(document: CanvasDocument, id: string, direction: 'front' | 'back'): CanvasDocument {
  const index = document.items.findIndex((item) => item.id === id)
  if (index === -1) return document
  const items = [...document.items]
  const [item] = items.splice(index, 1)
  if (direction === 'front') items.push(item)
  else items.unshift(item)
  return { ...document, items }
}

export function updateCanvasText(document: CanvasDocument, id: string, text: string): CanvasDocument {
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id && (item.type === 'text' || item.type === 'node' || item.type === 'connector')
        ? { ...item, text }
        : item
    )
  }
}

export function removeCanvasItem(document: CanvasDocument, id: string): CanvasDocument {
  const removed = document.items.find((item) => item.id === id)
  return {
    ...document,
    items: document.items
      .filter((item) => item.id !== id && (item.type !== 'connector' || (item.fromId !== id && item.toId !== id)))
      .map((item) =>
        removed?.type === 'frame' && item.type !== 'connector' && item.frameId === id
          ? { ...item, frameId: undefined }
          : item
      )
  }
}

/* -------------------------------------------------------------------------- */
/* Multi-selection batch operations                                            */
/*                                                                             */
/* Every helper below is pure: it returns the input document untouched when    */
/* nothing would change, so React state updates and the auto-save diff can     */
/* short-circuit on identity. None of them bumps `revision` — like the         */
/* single-item helpers above, the save path owns the revision counter.        */
/* -------------------------------------------------------------------------- */

/** Upper bound of the schema's coordinate space, mirrored so copies stay valid. */
const CANVAS_COORDINATE_LIMIT = 10_000

/** Default diagonal offset applied to duplicated items, in board units. */
export const CANVAS_DUPLICATE_OFFSET = 24

const APPEARANCE_FIELDS = ['fill', 'stroke', 'strokeWidth', 'fontSize', 'fontColor', 'opacity'] as const

/** Project the moving items onto one axis so the group delta can be clamped. */
function positionedSpans(items: readonly CanvasPositionedItem[], axis: 'x' | 'y'): { start: number; size: number }[] {
  return items.map((item) =>
    axis === 'x' ? { start: item.x, size: item.width } : { start: item.y, size: item.height }
  )
}

/**
 * Clamp one shared delta so the whole group moves together.
 *
 * Clamping each item on its own would squash the selection against the board edge and
 * destroy the relative layout the user is dragging; clamping the delta keeps the group
 * rigid and simply stops it, exactly like dragging a single item into the edge does.
 */
function clampGroupDelta(limit: number, spans: readonly { start: number; size: number }[], delta: number): number {
  if (!spans.length || !Number.isFinite(delta)) return 0
  let min = Number.POSITIVE_INFINITY
  let max = Number.NEGATIVE_INFINITY
  for (const span of spans) {
    min = Math.min(min, span.start)
    max = Math.max(max, span.start + span.size)
  }
  const lower = -min
  const upper = limit - max
  if (lower > upper) return 0
  return Math.max(lower, Math.min(delta, upper))
}

/**
 * Move every selected item by the same delta, keeping the selection's shape rigid.
 *
 * Frames drag their members along through {@link moveCanvasItem}, so a member that is
 * also selected is moved exactly once. Connectors have no geometry and are ignored.
 */
export function moveCanvasItems(
  document: CanvasDocument,
  ids: readonly string[],
  dx: number,
  dy: number
): CanvasDocument {
  const selected = new Set(ids)
  if (!selected.size || !Number.isFinite(dx) || !Number.isFinite(dy)) return document
  const selectedItems = document.items.filter(
    (item): item is CanvasPositionedItem => isCanvasPositionedItem(item) && selected.has(item.id)
  )
  if (!selectedItems.length) return document

  const selectedFrameIds = new Set(selectedItems.filter((item) => item.type === 'frame').map((frame) => frame.id))
  // A selected member rides with its selected frame, so only the frame issues the move.
  const explicit = selectedItems.filter((item) => !(item.frameId && selectedFrameIds.has(item.frameId)))
  const explicitIds = new Set(explicit.map((item) => item.id))
  // Everything that actually ends up moving must be part of the bounds clamp.
  const moving = document.items.filter(
    (item): item is CanvasPositionedItem =>
      isCanvasPositionedItem(item) &&
      (explicitIds.has(item.id) || (!!item.frameId && selectedFrameIds.has(item.frameId)))
  )
  if (!moving.length) return document

  const stepX = clampGroupDelta(document.width, positionedSpans(moving, 'x'), dx)
  const stepY = clampGroupDelta(document.height, positionedSpans(moving, 'y'), dy)
  if (stepX === 0 && stepY === 0) return document

  let next = document
  for (const id of explicitIds) {
    const current = next.items.find((item) => item.id === id)
    if (!current || !isCanvasPositionedItem(current)) continue
    // The delta is already inside the board, so moveCanvasItem's clamp is a no-op and
    // its frame-follow logic moves the members exactly once.
    next = moveCanvasItem(next, id, current.x + stepX, current.y + stepY)
  }
  return next
}

/** Move a multi-selection by a keyboard-sized step, sharing the drag clamping rules. */
export function nudgeCanvasItems(
  document: CanvasDocument,
  ids: readonly string[],
  dx: number,
  dy: number
): CanvasDocument {
  return moveCanvasItems(document, ids, dx, dy)
}

/**
 * Remove every selected item in one pass.
 *
 * Reuses {@link removeCanvasItem} so connectors pointing at a removed item disappear and
 * a removed frame releases its members. Removing an already-absent selection is a no-op
 * (same reference), which makes repeated delete key presses harmless.
 */
export function removeCanvasItems(document: CanvasDocument, ids: readonly string[]): CanvasDocument {
  const selected = new Set(ids)
  if (!selected.size) return document
  const existing = document.items.filter((item) => selected.has(item.id)).map((item) => item.id)
  if (!existing.length) return document
  let next = document
  for (const id of existing) next = removeCanvasItem(next, id)
  return next
}

/** Clamp a duplicated item into the schema's coordinate space without leaving the board limit. */
function offsetCoordinate(value: number, size: number, step: number): number {
  const max = Math.max(0, CANVAS_COORDINATE_LIMIT - size)
  return Math.max(0, Math.min(value + step, max))
}

/**
 * Copy a whole selection, remapping ids and the connectors between the copies.
 *
 * A frame brings its members along, mirroring {@link duplicateCanvasItem}. A connector is
 * copied only when both endpoints are part of the copy, so no clone ever dangles. When the
 * copies would break `CANVAS_MAX_ITEMS` the source document is returned unchanged with an
 * empty `newIds`, letting the caller show a limit message instead of throwing.
 */
export function duplicateCanvasItems(
  document: CanvasDocument,
  ids: readonly string[],
  offset: number = CANVAS_DUPLICATE_OFFSET
): { document: CanvasDocument; newIds: string[] } {
  const selected = new Set(ids)
  const step = Number.isFinite(offset) ? offset : CANVAS_DUPLICATE_OFFSET
  if (!selected.size) return { document, newIds: [] }

  const sources: CanvasPositionedItem[] = []
  const copiedIds = new Set<string>()
  for (const item of document.items) {
    if (!selected.has(item.id) || !isCanvasPositionedItem(item) || copiedIds.has(item.id)) continue
    sources.push(item)
    copiedIds.add(item.id)
  }
  // Frame contents are cloned with the frame, exactly like the single-item duplicate.
  for (const frame of sources.filter((item) => item.type === 'frame')) {
    for (const item of document.items) {
      if (!isCanvasPositionedItem(item) || item.frameId !== frame.id || copiedIds.has(item.id)) continue
      sources.push(item)
      copiedIds.add(item.id)
    }
  }
  if (!sources.length) return { document, newIds: [] }

  const idMap = new Map<string, string>(sources.map((item) => [item.id, crypto.randomUUID()]))
  const copies: CanvasItem[] = sources.map((item) => {
    const clone = {
      ...item,
      id: idMap.get(item.id) as string,
      x: offsetCoordinate(item.x, item.width, step),
      y: offsetCoordinate(item.y, item.height, step)
    }
    // A member of a copied frame follows the copy; otherwise it keeps its original frame.
    if (item.frameId) clone.frameId = idMap.get(item.frameId) ?? item.frameId
    return clone
  })
  for (const item of document.items) {
    if (item.type !== 'connector') continue
    const fromId = idMap.get(item.fromId)
    const toId = idMap.get(item.toId)
    if (!fromId || !toId) continue
    copies.push({ ...item, id: crypto.randomUUID(), fromId, toId })
  }
  if (document.items.length + copies.length > CANVAS_MAX_ITEMS) return { document, newIds: [] }

  const positioned = copies.filter(isCanvasPositionedItem)
  const width = Math.min(
    CANVAS_COORDINATE_LIMIT,
    Math.max(document.width, ...positioned.map((item) => item.x + item.width))
  )
  const height = Math.min(
    CANVAS_COORDINATE_LIMIT,
    Math.max(document.height, ...positioned.map((item) => item.y + item.height))
  )
  return {
    document: { ...document, width, height, items: [...document.items, ...copies] },
    newIds: copies.map((item) => item.id)
  }
}

/**
 * Drop appearance fields the schema would reject.
 *
 * The caller is the UI (colour pickers, sliders) and the model, so a bad value must not
 * produce a document that fails `CanvasDocumentSchema` on the next save.
 */
export function sanitizeCanvasAppearance(appearance: CanvasAppearance): CanvasAppearance {
  const clean: CanvasAppearance = {}
  for (const field of APPEARANCE_FIELDS) {
    const value = appearance[field]
    if (value === undefined) continue
    const parsed = appearanceSchema.safeParse({ [field]: value })
    if (!parsed.success) continue
    // Merging the parsed slice keeps the result typed as CanvasAppearance.
    Object.assign(clean, parsed.data)
  }
  return clean
}

function appearancesEqual(current: CanvasAppearance | undefined, next: CanvasAppearance): boolean {
  return APPEARANCE_FIELDS.every((field) => current?.[field] === next[field])
}

/**
 * Merge an appearance onto every selected item and connector.
 *
 * `Object.assign` semantics: omitted fields keep their previous value, so a fill-only call
 * never wipes a font size the user set earlier. Invalid input is filtered out and a call
 * that changes nothing returns the input document unchanged.
 */
export function applyAppearanceToItems(
  document: CanvasDocument,
  ids: readonly string[],
  appearance: CanvasAppearance
): CanvasDocument {
  const selected = new Set(ids)
  if (!selected.size) return document
  const clean = sanitizeCanvasAppearance(appearance)
  if (!APPEARANCE_FIELDS.some((field) => clean[field] !== undefined)) return document

  let changed = false
  const items = document.items.map((item) => {
    if (!selected.has(item.id)) return item
    const merged: CanvasAppearance = Object.assign({}, item.appearance, clean)
    if (appearancesEqual(item.appearance, merged)) return item
    changed = true
    return { ...item, appearance: merged }
  })
  return changed ? { ...document, items } : document
}
