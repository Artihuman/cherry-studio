import {
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CanvasItemSchema,
  type CanvasDocument,
  type CanvasItem,
  type CanvasNodeVariant
} from './canvas'

/** Node text metrics: the same numbers the editor renders with, so a laid-out box fits its label. */
const NODE_FONT_SIZE = 16
const NODE_LINE_HEIGHT = 24
const NODE_PADDING_X = 16
const NODE_PADDING_Y = 14
const FLOWCHART_MIN_WIDTH = 140
const MINDMAP_MIN_WIDTH = 110
const NODE_MAX_WIDTH = 320
const FLOWCHART_MIN_HEIGHT = 56
const MINDMAP_MIN_HEIGHT = 44
const COLUMN_GAP = 56
const ROW_GAP = 64
const GROUP_ORIGIN_X = 80
const GROUP_ORIGIN_Y = 80
/** Space between an existing group and a newly composed one. */
const GROUP_SEPARATION = 96
const FRAME_PADDING = 32
const FRAME_TITLE_HEIGHT = 44

const CJK = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/

/** A batch of user-visible content an Agent wants placed on the board. */
export interface CanvasInsertionItemSpec {
  id: string
  type: 'text' | 'image' | 'audio' | 'video' | 'svg'
  /** Text for a text item, otherwise a workspace-relative media path. */
  content: string
  /** Alt text for images, title for media and SVG. */
  label?: string
  /** Consecutive items with the same group share a row. */
  groupId?: string
}

const INSERTION_SIZES: Record<CanvasInsertionItemSpec['type'], { width: number; height: number }> = {
  text: { width: 320, height: 96 },
  image: { width: 420, height: 280 },
  audio: { width: 420, height: 88 },
  video: { width: 480, height: 270 },
  svg: { width: 420, height: 280 }
}
const INSERTION_H_GAP = 24
const INSERTION_V_GAP = 32
const INSERTION_ROW_MAX_WIDTH = 960

export type CanvasDiagramShape = 'rectangle' | 'rounded' | 'diamond'
/** Mirrors the persisted node variant union; non-mindmap variants use flowchart placement. */
export type CanvasDiagramVariant = CanvasNodeVariant

export interface CanvasDiagramNodeSpec {
  id: string
  label: string
  shape?: CanvasDiagramShape
}

export interface CanvasDiagramEdgeSpec {
  from: string
  to: string
  label?: string
  style?: 'arrow' | 'line'
}

export interface CanvasDiagramSpec {
  variant: CanvasDiagramVariant
  nodes: CanvasDiagramNodeSpec[]
  edges?: CanvasDiagramEdgeSpec[]
  /** Wraps the laid-out group in a titled frame. */
  title?: string
}

type PositionedItem = Exclude<CanvasItem, { type: 'connector' }>

interface MeasuredNode {
  id: string
  label: string
  shape: CanvasDiagramShape
  width: number
  height: number
}

interface PlacedNode extends MeasuredNode {
  x: number
  y: number
}

function isPositioned(item: CanvasItem): item is PositionedItem {
  return item.type !== 'connector'
}

function charWidth(character: string): number {
  return CJK.test(character) ? NODE_FONT_SIZE : NODE_FONT_SIZE * 0.55
}

function textWidth(text: string): number {
  let width = 0
  for (const character of text) width += charWidth(character)
  return width
}

/** Greedy wrap by measured width; explicit newlines are kept so authored labels stay intact. */
function wrapLabel(label: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const paragraph of label.split('\n')) {
    if (!paragraph) {
      lines.push('')
      continue
    }
    let line = ''
    let width = 0
    for (const character of paragraph) {
      const next = charWidth(character)
      if (line && width + next > maxWidth) {
        lines.push(line)
        line = character
        width = next
        continue
      }
      line += character
      width += next
    }
    lines.push(line)
  }
  return lines
}

function measureNode(
  id: string,
  label: string,
  shape: CanvasDiagramShape,
  variant: CanvasDiagramVariant
): MeasuredNode {
  const minWidth = variant === 'mindmap' ? MINDMAP_MIN_WIDTH : FLOWCHART_MIN_WIDTH
  const minHeight = variant === 'mindmap' ? MINDMAP_MIN_HEIGHT : FLOWCHART_MIN_HEIGHT
  const lines = wrapLabel(label, NODE_MAX_WIDTH - NODE_PADDING_X * 2)
  const longest = lines.reduce((widest, line) => Math.max(widest, textWidth(line)), 0)
  const width = Math.min(NODE_MAX_WIDTH, Math.max(minWidth, Math.ceil(longest) + NODE_PADDING_X * 2))
  const height = Math.max(minHeight, lines.length * NODE_LINE_HEIGHT + NODE_PADDING_Y * 2)
  return { id, label, shape, width, height }
}

/**
 * Drop the edges that close a cycle so ranking and tree building always terminate.
 *
 * A hand-authored diagram may legitimately contain a loop; refusing it would make the
 * whole composition fail, so the loop is drawn but not used for placement.
 */
function withoutCycles(nodes: readonly MeasuredNode[], edges: readonly CanvasDiagramEdgeSpec[]) {
  const known = new Set(nodes.map((node) => node.id))
  const adjacency = new Map<string, string[]>()
  for (const edge of edges) {
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue
    const targets = adjacency.get(edge.from) ?? []
    targets.push(edge.to)
    adjacency.set(edge.from, targets)
  }
  const state = new Map<string, 1 | 2>()
  const backEdges = new Set<string>()
  const visit = (id: string) => {
    state.set(id, 1)
    for (const target of adjacency.get(id) ?? []) {
      const seen = state.get(target)
      if (seen === 1) backEdges.add(`${id}\u0000${target}`)
      else if (!seen) visit(target)
    }
    state.set(id, 2)
  }
  for (const node of nodes) if (!state.has(node.id)) visit(node.id)
  return edges.filter((edge) => !backEdges.has(`${edge.from}\u0000${edge.to}`))
}

/** Longest-path ranking: every node sits one row below its deepest predecessor. */
function rankFlowchart(nodes: readonly MeasuredNode[], edges: readonly CanvasDiagramEdgeSpec[]) {
  const rank = new Map(nodes.map((node) => [node.id, 0]))
  const indegree = new Map(nodes.map((node) => [node.id, 0]))
  for (const edge of edges) indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  const queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id)
  while (queue.length) {
    const id = queue.shift() as string
    for (const edge of edges) {
      if (edge.from !== id) continue
      rank.set(edge.to, Math.max(rank.get(edge.to) ?? 0, (rank.get(id) ?? 0) + 1))
      const remaining = (indegree.get(edge.to) ?? 0) - 1
      indegree.set(edge.to, remaining)
      if (remaining === 0) queue.push(edge.to)
    }
  }
  return rank
}

function layoutFlowchart(
  nodes: readonly MeasuredNode[],
  edges: readonly CanvasDiagramEdgeSpec[]
): { placed: PlacedNode[]; width: number; height: number } {
  const rank = rankFlowchart(nodes, edges)
  const layers: MeasuredNode[][] = []
  for (const node of nodes) {
    const index = rank.get(node.id) ?? 0
    ;(layers[index] ??= []).push(node)
  }
  const rows = layers.filter((layer): layer is MeasuredNode[] => Boolean(layer?.length))
  const rowWidths = rows.map(
    (row) => row.reduce((total, node) => total + node.width, 0) + COLUMN_GAP * Math.max(0, row.length - 1)
  )
  const rowHeights = rows.map((row) => Math.max(...row.map((node) => node.height)))
  const width = Math.max(0, ...rowWidths)
  const placed: PlacedNode[] = []
  let top = 0
  rows.forEach((row, index) => {
    let left = (width - rowWidths[index]) / 2
    for (const node of row) {
      placed.push({ ...node, x: left, y: top + (rowHeights[index] - node.height) / 2 })
      left += node.width + COLUMN_GAP
    }
    top += rowHeights[index] + ROW_GAP
  })
  return { placed, width, height: Math.max(0, top - ROW_GAP) }
}

function layoutMindmap(
  nodes: readonly MeasuredNode[],
  edges: readonly CanvasDiagramEdgeSpec[]
): { placed: PlacedNode[]; width: number; height: number } {
  const children = new Map<string, string[]>()
  const hasParent = new Set<string>()
  for (const edge of edges) {
    if (!nodes.some((node) => node.id === edge.to)) continue
    const list = children.get(edge.from) ?? []
    list.push(edge.to)
    children.set(edge.from, list)
    hasParent.add(edge.to)
  }
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const roots = nodes.filter((node) => !hasParent.has(node.id))
  const ordered = roots.length ? roots : nodes.slice(0, 1)

  const depthOf = new Map<string, number>()
  const subtreeHeight = new Map<string, number>()
  const measureSubtree = (id: string, depth: number, seen: Set<string>): number => {
    if (seen.has(id)) return 0
    seen.add(id)
    depthOf.set(id, depth)
    const node = byId.get(id)
    if (!node) return 0
    const kids = (children.get(id) ?? []).filter((child) => !seen.has(child))
    if (!kids.length) {
      subtreeHeight.set(id, node.height)
      return node.height
    }
    let total = 0
    kids.forEach((child, index) => {
      total += measureSubtree(child, depth + 1, seen)
      if (index) total += ROW_GAP / 2
    })
    const height = Math.max(node.height, total)
    subtreeHeight.set(id, height)
    return height
  }
  let totalHeight = 0
  for (const root of ordered) {
    totalHeight += measureSubtree(root.id, 0, new Set())
    totalHeight += ROW_GAP
  }
  totalHeight = Math.max(0, totalHeight - ROW_GAP)

  const columnWidths: number[] = []
  for (const node of nodes) {
    const depth = depthOf.get(node.id) ?? 0
    columnWidths[depth] = Math.max(columnWidths[depth] ?? 0, node.width)
  }
  const columnLeft: number[] = []
  let left = 0
  for (let depth = 0; depth < columnWidths.length; depth += 1) {
    columnLeft[depth] = left
    left += (columnWidths[depth] ?? 0) + COLUMN_GAP
  }
  const width = Math.max(0, left - COLUMN_GAP)

  const placed: PlacedNode[] = []
  const placedIds = new Set<string>()
  const placeSubtree = (id: string, top: number) => {
    if (placedIds.has(id)) return
    placedIds.add(id)
    const node = byId.get(id)
    if (!node) return
    const height = subtreeHeight.get(id) ?? node.height
    placed.push({
      ...node,
      x: columnLeft[depthOf.get(id) ?? 0] ?? 0,
      y: top + (height - node.height) / 2
    })
    let cursor = top
    for (const child of children.get(id) ?? []) {
      if (placedIds.has(child)) continue
      placeSubtree(child, cursor)
      cursor += (subtreeHeight.get(child) ?? 0) + ROW_GAP / 2
    }
  }
  let top = 0
  for (const root of ordered) {
    placeSubtree(root.id, top)
    top += (subtreeHeight.get(root.id) ?? 0) + ROW_GAP
  }
  // Nodes unreachable from any root (a pure cycle) still deserve a box.
  for (const node of nodes) {
    if (placedIds.has(node.id)) continue
    placed.push({ ...node, x: 0, y: top })
    top += node.height + ROW_GAP
  }
  return { placed, width, height: Math.max(totalHeight, top - ROW_GAP) }
}

function layoutGraph(
  nodes: readonly MeasuredNode[],
  edges: readonly CanvasDiagramEdgeSpec[],
  variant: CanvasDiagramVariant
) {
  const usable = withoutCycles(nodes, edges)
  return variant === 'mindmap' ? layoutMindmap(nodes, usable) : layoutFlowchart(nodes, usable)
}

/** Ids stay readable so a model can patch the items it just composed. */
function uniqueId(taken: Set<string>, base: string): string {
  const trimmed = base.trim().slice(0, 90) || 'item'
  if (!taken.has(trimmed)) {
    taken.add(trimmed)
    return trimmed
  }
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${trimmed}-${suffix}`
    if (!taken.has(candidate)) {
      taken.add(candidate)
      return candidate
    }
  }
}

function bottomOf(items: readonly CanvasItem[]): number {
  const positioned = items.filter(isPositioned)
  return positioned.length ? Math.max(...positioned.map((item) => item.y + item.height)) : 0
}

/**
 * Turn a node/edge description into a laid-out group of canvas items.
 *
 * Coordinates, node sizes, and layering are derived here rather than left to the caller:
 * an author (or a model) describing a diagram should not also have to compute geometry.
 * The group is appended below whatever the document already holds and never overlaps it.
 */
export function composeCanvasDiagram(document: CanvasDocument, spec: CanvasDiagramSpec): CanvasDocument {
  const requested = spec.nodes.filter((node) => node.id.trim())
  const seenNodeIds = new Set<string>()
  for (const node of requested) {
    const id = node.id.trim()
    // Two nodes with one id would collapse onto the same generated id when the
    // layout is turned into items, silently dropping one of them.
    if (seenNodeIds.has(id)) throw new Error(`Duplicate node id: ${id}`)
    seenNodeIds.add(id)
  }
  const nodes = requested.map((node) =>
    measureNode(
      node.id,
      node.label.slice(0, CANVAS_MAX_TEXT_LENGTH),
      node.shape ?? (spec.variant === 'mindmap' ? 'rounded' : 'rectangle'),
      spec.variant
    )
  )
  if (!nodes.length) throw new Error('A canvas diagram needs at least one node')
  const edges = spec.edges ?? []
  const added = nodes.length + edges.length + (spec.title ? 1 : 0)
  if (document.items.length + added > CANVAS_MAX_ITEMS) {
    throw new Error(`A canvas holds at most ${CANVAS_MAX_ITEMS} items`)
  }

  const layout = layoutGraph(nodes, edges, spec.variant)
  const originX = GROUP_ORIGIN_X
  const originY = document.items.length ? bottomOf(document.items) + GROUP_SEPARATION : GROUP_ORIGIN_Y
  const taken = new Set(document.items.map((item) => item.id))
  const idByNode = new Map<string, string>()
  for (const node of nodes) idByNode.set(node.id, uniqueId(taken, node.id))

  const frameId = spec.title ? uniqueId(taken, `frame-${spec.title.slice(0, 60)}`) : undefined
  const items: CanvasItem[] = []
  if (spec.title && frameId) {
    items.push({
      id: frameId,
      type: 'frame',
      title: spec.title.slice(0, 200),
      x: originX - FRAME_PADDING,
      y: originY - FRAME_PADDING - FRAME_TITLE_HEIGHT,
      width: layout.width + FRAME_PADDING * 2,
      height: layout.height + FRAME_PADDING * 2 + FRAME_TITLE_HEIGHT
    })
  }
  for (const node of layout.placed) {
    items.push({
      id: idByNode.get(node.id) as string,
      type: 'node',
      variant: spec.variant,
      shape: node.shape,
      x: originX + node.x,
      y: originY + node.y,
      width: node.width,
      height: node.height,
      text: node.label,
      ...(frameId && { frameId })
    })
  }
  for (const edge of edges) {
    const fromId = idByNode.get(edge.from)
    const toId = idByNode.get(edge.to)
    if (!fromId || !toId || fromId === toId) continue
    const style = edge.style ?? (spec.variant === 'mindmap' ? 'line' : 'arrow')
    items.push({
      id: uniqueId(taken, `edge-${fromId}-${toId}`),
      type: 'connector',
      fromId,
      toId,
      style,
      ...(edge.label ? { text: edge.label.slice(0, CANVAS_MAX_TEXT_LENGTH) } : {})
    })
  }

  const width = Math.max(document.width, ...items.filter(isPositioned).map((item) => item.x + item.width))
  const height = Math.max(document.height, ...items.filter(isPositioned).map((item) => item.y + item.height))
  return { ...document, width, height, items: [...document.items, ...items] }
}

/**
 * Append a batch of text/media items below the existing content.
 *
 * Consecutive items sharing a `groupId` fill one row left to right, wrapping before the row
 * exceeds the board's comfortable reading width. One layout source serves every insertion
 * caller; the media path and label are validated against the persisted item schema.
 */
export function layoutCanvasInsertion(
  document: CanvasDocument,
  specs: readonly CanvasInsertionItemSpec[]
): CanvasDocument {
  if (!specs.length) throw new Error('A canvas insertion needs at least one item')
  if (document.items.length + specs.length > CANVAS_MAX_ITEMS) {
    throw new Error(`A canvas holds at most ${CANVAS_MAX_ITEMS} items`)
  }
  const taken = new Set(document.items.map((item) => item.id))
  const items: CanvasItem[] = []
  let x = GROUP_ORIGIN_X
  let y = document.items.length ? bottomOf(document.items) + GROUP_SEPARATION : GROUP_ORIGIN_Y
  let rowHeight = 0
  let rowGroup: string | undefined

  for (const spec of specs) {
    const size = INSERTION_SIZES[spec.type]
    const newRow =
      rowHeight > 0 && (spec.groupId !== rowGroup || x + size.width > GROUP_ORIGIN_X + INSERTION_ROW_MAX_WIDTH)
    if (newRow) {
      y += rowHeight + INSERTION_V_GAP
      x = GROUP_ORIGIN_X
      rowHeight = 0
    }
    const base = { id: uniqueId(taken, spec.id), x, y, width: size.width, height: size.height }
    const label = spec.label?.slice(0, CANVAS_MAX_TEXT_LENGTH)
    const candidate: CanvasItem =
      spec.type === 'text'
        ? { ...base, type: 'text', text: spec.content.slice(0, CANVAS_MAX_TEXT_LENGTH) }
        : spec.type === 'image'
          ? { ...base, type: 'image', relativePath: spec.content, ...(label ? { alt: label } : {}) }
          : { ...base, type: spec.type, relativePath: spec.content, ...(label ? { title: label } : {}) }
    const parsed = CanvasItemSchema.safeParse(candidate)
    if (!parsed.success) {
      throw new Error(`Invalid ${spec.type} insertion: ${parsed.error.issues[0]?.message ?? 'bad item'}`)
    }
    items.push(parsed.data)
    x += size.width + INSERTION_H_GAP
    rowHeight = Math.max(rowHeight, size.height)
    rowGroup = spec.groupId
  }

  const placed = items.filter(isPositioned)
  const width = Math.max(document.width, ...placed.map((item) => item.x + item.width))
  const height = Math.max(document.height, ...placed.map((item) => item.y + item.height))
  return { ...document, width, height, items: [...document.items, ...items] }
}

/**
 * Re-place the diagram nodes a document already holds, keeping ids, labels, and connectors.
 *
 * Nodes assigned to a frame are left alone: their position belongs to that frame, and moving
 * them would silently break the grouping the author chose.
 */
export function layoutCanvasDocument(document: CanvasDocument): CanvasDocument {
  const nodes = document.items.filter(
    (item): item is Extract<CanvasItem, { type: 'node' }> => item.type === 'node' && !item.frameId
  )
  if (nodes.length < 2) return document
  const connectors = document.items.filter((item) => item.type === 'connector')
  const nodeIds = new Set(nodes.map((node) => node.id))
  const edges: CanvasDiagramEdgeSpec[] = connectors
    .filter((connector) => nodeIds.has(connector.fromId) && nodeIds.has(connector.toId))
    .map((connector) => ({
      from: connector.fromId,
      to: connector.toId,
      style: connector.style,
      ...(connector.text ? { label: connector.text } : {})
    }))
  const variant: CanvasDiagramVariant =
    nodes.filter((node) => node.variant === 'mindmap').length * 2 > nodes.length ? 'mindmap' : 'flowchart'
  // Keep the authored box size: the author already decided how much room the label needs.
  const measured: MeasuredNode[] = nodes.map((node) => ({
    id: node.id,
    label: node.text,
    shape: node.shape,
    width: node.width,
    height: node.height
  }))
  const layout = layoutGraph(measured, edges, variant)
  const originX = Math.min(...nodes.map((node) => node.x))
  const originY = Math.min(...nodes.map((node) => node.y))
  const geometry = new Map(layout.placed.map((node) => [node.id, node]))
  const items = document.items.map((item) => {
    if (item.type !== 'node' || item.frameId) return item
    const next = geometry.get(item.id)
    return next ? { ...item, x: originX + next.x, y: originY + next.y, width: next.width, height: next.height } : item
  })
  const width = Math.max(document.width, ...items.filter(isPositioned).map((item) => item.x + item.width))
  const height = Math.max(document.height, ...items.filter(isPositioned).map((item) => item.y + item.height))
  return { ...document, width, height, items }
}
