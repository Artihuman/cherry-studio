import { LAYOUT_RESOURCE_OPTIONS, loadMermaidRuntime } from './runtime'

/**
 * Error message used when the source describes a diagram the canvas importer cannot consume yet.
 * Callers compare against this constant to show a translated message instead of a raw engine string.
 */
export const MERMAID_LAYOUT_UNSUPPORTED = 'unsupported-diagram'

/** Neutral shape tokens reported by Merman; consumers map them onto their own shape vocabulary. */
export type MermaidLayoutShape = 'squareRect' | 'roundedRect' | 'diamond' | 'cylinder' | 'circle' | 'other'

/** A laid-out node. `x`/`y` are the node's center in layout coordinates. */
export interface MermaidLayoutNode {
  id: string
  x: number
  y: number
  width: number
  height: number
  label: string
  shape: MermaidLayoutShape
}

/** A laid-out edge, already joined with its parsed label and reduced to the information a consumer needs. */
export interface MermaidLayoutEdge {
  id: string
  from: string
  to: string
  label: string | null
  /** True when at least one end is drawn with an arrowhead. */
  arrow: boolean
}

export interface MermaidLayout {
  nodes: MermaidLayoutNode[]
  edges: MermaidLayoutEdge[]
}

/* The WASM bindings return plain data; these mirrors keep the join local and typed. */
interface RawNode {
  id: string
  x: number
  y: number
  width: number
  height: number
  is_cluster: boolean
}

interface RawEdge {
  id: string
  from: string
  to: string
  start_marker: string | null
  end_marker: string | null
}

interface RawFamilyBlock {
  nodes?: RawNode[]
  edges?: RawEdge[]
}

interface RawLayoutResult {
  meta?: { diagram_type?: string }
  layout?: Record<string, RawFamilyBlock | undefined>
}

interface RawSemanticNode {
  id: string
  label?: string | null
  labelType?: string
  layoutShape?: string | null
}

interface RawSemanticEdge {
  id: string
  label?: string | null
  labelType?: string
  type?: string | null
}

interface RawSemantic {
  nodes?: RawSemanticNode[]
  edges?: RawSemanticEdge[]
}

const FLOWCHART_BLOCK_KEY = 'FlowchartV2'
const SUPPORTED_DIAGRAM_PREFIX = 'flowchart'

const LAYOUT_SHAPES: ReadonlySet<string> = new Set(['squareRect', 'roundedRect', 'diamond', 'cylinder', 'circle'])

function toError(error: unknown): Error {
  if (error instanceof Error) return error
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return new Error(error.message)
  }
  return new Error(String(error))
}

/** Finds the family block that carries nodes and edges; non-graph diagrams (pie, gantt, ...) have none. */
function findGraphBlock(layout: RawLayoutResult['layout']): RawFamilyBlock | null {
  if (!layout) return null
  const flowchart = layout[FLOWCHART_BLOCK_KEY]
  if (Array.isArray(flowchart?.nodes) && Array.isArray(flowchart.edges)) return flowchart
  for (const block of Object.values(layout)) {
    if (Array.isArray(block?.nodes) && Array.isArray(block.edges)) return block
  }
  return null
}

/** HTML-like labels would leak markup into the editable text, so tags are dropped for anything but plain text. */
function toLabel(value: string | null | undefined, labelType: string | undefined, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const text = labelType === undefined || labelType === 'text' ? value : value.replace(/<[^>]*>/g, ' ')
  return text.trim() || fallback
}

function toShape(layoutShape: string | null | undefined): MermaidLayoutShape {
  return layoutShape && LAYOUT_SHAPES.has(layoutShape) ? (layoutShape as MermaidLayoutShape) : 'other'
}

/** Merman reports no marker for `-->`, so the parsed edge kind decides whether an arrowhead is drawn. */
function hasArrowHead(edge: RawEdge, semanticEdge: RawSemanticEdge | undefined): boolean {
  if (edge.start_marker || edge.end_marker) return true
  const kind = semanticEdge?.type
  return typeof kind === 'string' ? kind !== 'arrow_open' : true
}

/**
 * Parses and lays out Mermaid source into positioned nodes and edges.
 * Geometry comes from the layout pass and text/shape from the parse pass, joined by node and edge id.
 *
 * The layout runs with the same text measurer and layout budget as `renderMermaidSvg`, so an import is never
 * refused for work the preview would have allowed. Theme variables are not applied here (a layout request
 * carries no theme), so text metrics use Merman's default font and box sizes can differ slightly from a
 * themed preview.
 */
export async function layoutMermaid(source: string): Promise<MermaidLayout> {
  const { merman, measure } = await loadMermaidRuntime()
  let result: RawLayoutResult
  let semantic: RawSemantic
  try {
    // No measurer variant of `layoutObject` exists; the JSON one is the same structure serialized.
    result = JSON.parse(merman.layoutJsonWithTextMeasurer(source, measure, { resources: LAYOUT_RESOURCE_OPTIONS }))
    semantic = merman.parseObject<RawSemantic>(source)
  } catch (error) {
    throw toError(error)
  }
  const diagramType = result.meta?.diagram_type
  if (typeof diagramType !== 'string' || !diagramType.startsWith(SUPPORTED_DIAGRAM_PREFIX)) {
    throw new Error(MERMAID_LAYOUT_UNSUPPORTED)
  }
  const block = findGraphBlock(result.layout)
  if (!block?.nodes || !block.edges) throw new Error(MERMAID_LAYOUT_UNSUPPORTED)

  const semanticNodes = new Map((semantic.nodes ?? []).map((node) => [node.id, node]))
  const semanticEdges = new Map((semantic.edges ?? []).map((edge) => [edge.id, edge]))

  // Subgraph boxes appear in `nodes` with `is_cluster`; drawing them as nodes would box in their children.
  const nodes = block.nodes
    .filter((node) => !node.is_cluster)
    .map((node): MermaidLayoutNode => {
      const parsed = semanticNodes.get(node.id)
      return {
        id: node.id,
        x: node.x,
        y: node.y,
        width: node.width,
        height: node.height,
        label: toLabel(parsed?.label, parsed?.labelType, node.id),
        shape: toShape(parsed?.layoutShape)
      }
    })

  const nodeIds = new Set(nodes.map((node) => node.id))
  const edges = block.edges
    // A cluster id is not a node id once clusters are dropped, so those references cannot be drawn.
    .filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to))
    .map((edge): MermaidLayoutEdge => {
      const parsed = semanticEdges.get(edge.id)
      return {
        id: edge.id,
        from: edge.from,
        to: edge.to,
        label: toLabel(parsed?.label, parsed?.labelType, '') || null,
        arrow: hasArrowHead(edge, parsed)
      }
    })

  return { nodes, edges }
}
