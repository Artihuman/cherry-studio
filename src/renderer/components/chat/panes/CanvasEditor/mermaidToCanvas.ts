import type { MermaidLayout, MermaidLayoutNode, MermaidLayoutShape } from '@cherrystudio/ui/mermaid'
import {
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CanvasDocumentSchema,
  type CanvasDocument,
  type CanvasItem
} from '@shared/types/canvas'

/** Gap kept between the imported diagram and the canvas edges, and between it and the existing items. */
export const MERMAID_IMPORT_PADDING = 64

/** Largest span an import may cover; the schema rejects coordinates above 10 000, so the rest is headroom. */
const MAX_IMPORT_SPAN = 9_000

/** Matches the frame title limit in `CanvasDocumentSchema`. */
const FRAME_TITLE_MAX_LENGTH = 200

const CANVAS_SHAPES: Record<MermaidLayoutShape, Extract<CanvasItem, { type: 'node' }>['shape']> = {
  squareRect: 'rectangle',
  roundedRect: 'rounded',
  diamond: 'diamond',
  // The canvas has no cylinder; rounded keeps a database node distinct from a plain process box.
  cylinder: 'rounded',
  circle: 'rounded',
  other: 'rectangle'
}

/** Tallest edge of the existing content, so an import never lands on top of what is already on the board. */
function existingContentBottom(document: CanvasDocument): number {
  let bottom = 0
  for (const item of document.items) {
    if (item.type === 'connector') continue
    bottom = Math.max(bottom, item.y + item.height)
  }
  return bottom
}

function nodeBox(node: MermaidLayoutNode): { left: number; top: number; width: number; height: number } {
  // Merman reports node centers; the canvas stores top-left corners.
  return {
    left: node.x - node.width / 2,
    top: node.y - node.height / 2,
    width: node.width,
    height: node.height
  }
}

/**
 * Maps a Mermaid layout onto canvas items.
 *
 * The diagram is placed below whatever is already on the board and offset by {@link MERMAID_IMPORT_PADDING}.
 * It is kept at natural size and only scaled down when it exceeds {@link MAX_IMPORT_SPAN}, because shrinking
 * a flowchart any further would make the labels — the reason for importing it — unreadable.
 */
export function mermaidToCanvasItems(layout: MermaidLayout, document: CanvasDocument): CanvasItem[] {
  const nodes = layout.nodes.filter((node) => node.width > 0 && node.height > 0)
  if (nodes.length === 0) return []

  const boxes = nodes.map((node) => ({ node, box: nodeBox(node) }))
  const minLeft = Math.min(...boxes.map(({ box }) => box.left))
  const minTop = Math.min(...boxes.map(({ box }) => box.top))
  const maxRight = Math.max(...boxes.map(({ box }) => box.left + box.width))
  const maxBottom = Math.max(...boxes.map(({ box }) => box.top + box.height))

  const spanWidth = Math.max(1, maxRight - minLeft)
  const spanHeight = Math.max(1, maxBottom - minTop)
  const scale = Math.min(1, MAX_IMPORT_SPAN / spanWidth, MAX_IMPORT_SPAN / spanHeight)

  const originX = MERMAID_IMPORT_PADDING - minLeft * scale
  const originY = existingContentBottom(document) + MERMAID_IMPORT_PADDING - minTop * scale

  // Distinct ids per import: re-importing the same source must not collide with items already on the board.
  const ids = new Map<string, string>()
  const items: CanvasItem[] = []

  // Frames are emitted first so the board paints them behind the nodes they group.
  // A canvas item carries at most one frame, so if nested subgraphs claim the same node the last group wins.
  const frameIdByNodeId = new Map<string, string>()
  for (const frame of layout.frames ?? []) {
    const id = crypto.randomUUID()
    items.push({
      id,
      type: 'frame',
      title: frame.title.slice(0, FRAME_TITLE_MAX_LENGTH),
      x: Math.round(originX + frame.x * scale),
      y: Math.round(originY + frame.y * scale),
      width: Math.max(1, Math.round(frame.width * scale)),
      height: Math.max(1, Math.round(frame.height * scale))
    })
    for (const nodeId of frame.nodeIds) frameIdByNodeId.set(nodeId, id)
  }

  for (const { node, box } of boxes) {
    const id = crypto.randomUUID()
    ids.set(node.id, id)
    const frameId = frameIdByNodeId.get(node.id)
    items.push({
      id,
      type: 'node',
      variant: layout.variant,
      shape: CANVAS_SHAPES[node.shape],
      text: node.label.slice(0, CANVAS_MAX_TEXT_LENGTH),
      x: Math.round(originX + box.left * scale),
      y: Math.round(originY + box.top * scale),
      width: Math.max(1, Math.round(box.width * scale)),
      height: Math.max(1, Math.round(box.height * scale)),
      ...(frameId && { frameId })
    })
  }

  for (const edge of layout.edges) {
    const fromId = ids.get(edge.from)
    const toId = ids.get(edge.to)
    // A connector must join two distinct nodes that survived the mapping, so self-loops are dropped too.
    if (!fromId || !toId || fromId === toId) continue
    items.push({
      id: crypto.randomUUID(),
      type: 'connector',
      fromId,
      toId,
      style: edge.arrow ? 'arrow' : 'line',
      ...(edge.label && { text: edge.label.slice(0, CANVAS_MAX_TEXT_LENGTH) })
    })
  }

  return items
}

export type MermaidCanvasImportResult =
  | { ok: true; document: CanvasDocument }
  | { ok: false; reason: 'empty' }
  | { ok: false; reason: 'too-many-items' }
  | { ok: false; reason: 'invalid-document'; error: Error }

/**
 * Builds the document an import would commit: the mapped items appended to `document`, with the board grown
 * just enough to hold them. The result is schema-validated, so an illegal board can never be committed.
 */
export function mermaidToCanvasDocument(layout: MermaidLayout, document: CanvasDocument): MermaidCanvasImportResult {
  const items = mermaidToCanvasItems(layout, document)
  if (items.length === 0) return { ok: false, reason: 'empty' }
  if (document.items.length + items.length > CANVAS_MAX_ITEMS) return { ok: false, reason: 'too-many-items' }

  let width = document.width
  let height = document.height
  for (const item of items) {
    if (item.type === 'connector') continue
    width = Math.max(width, Math.ceil(item.x + item.width + MERMAID_IMPORT_PADDING))
    height = Math.max(height, Math.ceil(item.y + item.height + MERMAID_IMPORT_PADDING))
  }

  const parsed = CanvasDocumentSchema.safeParse({ ...document, width, height, items: [...document.items, ...items] })
  if (!parsed.success) {
    return {
      ok: false,
      reason: 'invalid-document',
      error: new Error(parsed.error.issues.map((issue) => issue.message).join('; '))
    }
  }
  return { ok: true, document: parsed.data }
}
