import { describe, expect, it } from 'vitest'

import type { MermaidLayout } from '@cherrystudio/ui/mermaid'
import { CanvasDocumentSchema, createEmptyCanvasDocument, type CanvasDocument } from '@shared/types/canvas'

import { MERMAID_IMPORT_PADDING, mermaidToCanvasDocument, mermaidToCanvasItems } from '../mermaidToCanvas'

/** Two nodes and one labelled edge, shaped like Merman's output for `graph TD`. */
function flowchart(): MermaidLayout {
  return {
    variant: 'flowchart',
    nodes: [
      { id: 'A', x: 100, y: 50, width: 100, height: 40, label: 'Start', shape: 'squareRect' },
      { id: 'B', x: 100, y: 150, width: 100, height: 40, label: 'Done', shape: 'diamond' }
    ],
    edges: [{ id: 'L_A_B_0', from: 'A', to: 'B', label: 'Yes', arrow: true }]
  }
}

/** A root and one branch, shaped like Merman's output for `mindmap` (undirected, no labels on edges). */
function mindmap(): MermaidLayout {
  return {
    variant: 'mindmap',
    nodes: [
      { id: '0', x: 200, y: 100, width: 60, height: 60, label: 'Root', shape: 'circle' },
      { id: '1', x: 330, y: 100, width: 80, height: 34, label: 'Child', shape: 'roundedRect' }
    ],
    edges: [{ id: 'edge_0_1', from: '0', to: '1', label: null, arrow: false }]
  }
}

/**
 * Nodes of different sizes, all reported by their center. Equal-sized nodes cannot tell a center-to-origin
 * conversion apart from treating the center as the origin, because both shift every node by the same amount.
 */
function sizedFlowchart(): MermaidLayout {
  return {
    variant: 'flowchart',
    nodes: [
      { id: 'A', x: 100, y: 50, width: 200, height: 60, label: 'Start', shape: 'squareRect' },
      { id: 'B', x: 100, y: 170, width: 80, height: 40, label: 'Done', shape: 'diamond' }
    ],
    edges: [{ id: 'L_A_B_0', from: 'A', to: 'B', label: 'Yes', arrow: true }]
  }
}

/** One subgraph grouping A and B; C stays ungrouped. */
function groupedFlowchart(): MermaidLayout {
  return {
    variant: 'flowchart',
    nodes: [
      { id: 'A', x: 100, y: 50, width: 100, height: 40, label: 'In group', shape: 'squareRect' },
      { id: 'B', x: 100, y: 150, width: 100, height: 40, label: 'Also in group', shape: 'squareRect' },
      { id: 'C', x: 400, y: 50, width: 100, height: 40, label: 'Outside', shape: 'squareRect' }
    ],
    edges: [{ id: 'L_B_C_0', from: 'B', to: 'C', label: null, arrow: true }],
    // A and B span x 50..150 / y 30..170; grown by the 16px frame padding on every side.
    frames: [{ id: 'g1', title: 'Group', nodeIds: ['A', 'B'], x: 34, y: 14, width: 132, height: 172 }]
  }
}

function emptyLayout(): MermaidLayout {
  return { variant: 'flowchart', nodes: [], edges: [] }
}

describe('mermaidToCanvasItems', () => {
  it('converts node centers to top-left corners and offsets the diagram by the padding', () => {
    const items = mermaidToCanvasItems(sizedFlowchart(), createEmptyCanvasDocument())

    expect(items).toHaveLength(3)
    // A (w=200) has its left edge at the padding; B (w=80) shares the same center and must sit 60px right of it.
    expect(items[0]).toMatchObject({
      type: 'node',
      variant: 'flowchart',
      shape: 'rectangle',
      text: 'Start',
      x: MERMAID_IMPORT_PADDING,
      y: MERMAID_IMPORT_PADDING,
      width: 200,
      height: 60
    })
    expect(items[1]).toMatchObject({
      type: 'node',
      shape: 'diamond',
      text: 'Done',
      x: MERMAID_IMPORT_PADDING + 60,
      y: MERMAID_IMPORT_PADDING + 130,
      width: 80,
      height: 40
    })
  })

  it('places each node by its own width and height instead of the diagram origin', () => {
    const [start, done] = mermaidToCanvasItems(sizedFlowchart(), createEmptyCanvasDocument()).filter(
      (item) => item.type === 'node'
    )

    // Both nodes share a center line, so their left edges differ by half the width difference: (200 - 80) / 2.
    expect(done.x - start.x).toBe(60)
    // Centers are 120 apart, and the taller node's top edge is a further 10 above its center: 120 + (60 - 40) / 2.
    expect(done.y - start.y).toBe(130)
  })

  it('imports a mindmap as mindmap nodes joined by plain lines', () => {
    const items = mermaidToCanvasItems(mindmap(), createEmptyCanvasDocument())
    const [root, child] = items.filter((item) => item.type === 'node')

    // Same center-to-origin and padding rules as a flowchart.
    expect(root).toMatchObject({
      type: 'node',
      variant: 'mindmap',
      shape: 'rounded',
      text: 'Root',
      x: MERMAID_IMPORT_PADDING,
      y: MERMAID_IMPORT_PADDING,
      width: 60,
      height: 60
    })
    expect(child).toMatchObject({
      type: 'node',
      variant: 'mindmap',
      shape: 'rounded',
      text: 'Child',
      x: MERMAID_IMPORT_PADDING + 120,
      y: MERMAID_IMPORT_PADDING + 13,
      width: 80,
      height: 34
    })
    // Mindmap branches carry no arrowheads and no labels.
    expect(items.filter((item) => item.type === 'connector')).toEqual([
      expect.objectContaining({ fromId: root.id, toId: child.id, style: 'line' })
    ])
    expect(items.filter((item) => item.type === 'connector')).toHaveLength(1)
    expect(items.find((item) => item.type === 'connector')).not.toHaveProperty('text')
  })

  it('keeps the flowchart variant for flowchart layouts', () => {
    const nodes = mermaidToCanvasItems(flowchart(), createEmptyCanvasDocument()).filter((item) => item.type === 'node')

    expect(nodes.map((item) => (item.type === 'node' ? item.variant : null))).toEqual(['flowchart', 'flowchart'])
  })

  it('keeps real mindmap geometry integral and inside the board', () => {
    // Fractions exactly as Merman reports them for `mindmap / root((Root)) / Child1 / Child2 / GrandChild`.
    const layout: MermaidLayout = {
      variant: 'mindmap',
      nodes: [
        {
          id: '0',
          x: 342.00872249526066,
          y: 44.30101960804548,
          width: 58.602039216090965,
          height: 58.602039216090965,
          label: 'Root',
          shape: 'circle'
        },
        {
          id: '1',
          x: 465.44484354691826,
          y: 44.30101960804552,
          width: 81.28125,
          height: 34,
          label: 'Child1',
          shape: 'roundedRect'
        },
        {
          id: '2',
          x: 218.57260144361203,
          y: 44.30101960804552,
          width: 81.28125,
          height: 34,
          label: 'Child2',
          shape: 'roundedRect'
        },
        {
          id: '3',
          x: 69.71875,
          y: 44.30101960804552,
          width: 109.4375,
          height: 34,
          label: 'GrandChild',
          shape: 'roundedRect'
        }
      ],
      edges: [
        { id: 'edge_0_1', from: '0', to: '1', label: null, arrow: false },
        { id: 'edge_0_2', from: '0', to: '2', label: null, arrow: false },
        { id: 'edge_2_3', from: '2', to: '3', label: null, arrow: false }
      ]
    }

    const result = mermaidToCanvasDocument(layout, createEmptyCanvasDocument())
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(CanvasDocumentSchema.safeParse(result.document).success).toBe(true)
    expect(result.document.items).toHaveLength(7)
    for (const item of result.document.items) {
      if (item.type === 'connector') {
        expect(item.style).toBe('line')
        continue
      }
      // Canvas geometry is whole pixels, so fractional layout coordinates must not leak through.
      for (const value of [item.x, item.y, item.width, item.height]) expect(Number.isInteger(value)).toBe(true)
      expect(item.x + item.width).toBeLessThanOrEqual(result.document.width)
      expect(item.y + item.height).toBeLessThanOrEqual(result.document.height)
    }
  })

  it('groups subgraph members into a frame that precedes the nodes it holds', () => {
    const items = mermaidToCanvasItems(groupedFlowchart(), createEmptyCanvasDocument())
    const frames = items.filter((item) => item.type === 'frame')
    const [grouped, alsoGrouped, outside] = items.filter((item) => item.type === 'node')

    expect(frames).toHaveLength(1)
    // A and B span x 50..150 / y 30..170; origin (14, 34) plus the frame's own top-left (34, 14).
    expect(frames[0]).toMatchObject({ type: 'frame', title: 'Group', x: 48, y: 48, width: 132, height: 172 })
    expect(items[0]).toMatchObject({ type: 'frame' })

    expect(grouped).toMatchObject({ type: 'node', x: MERMAID_IMPORT_PADDING, y: MERMAID_IMPORT_PADDING })
    expect(grouped).toHaveProperty('frameId', frames[0].id)
    expect(alsoGrouped).toHaveProperty('frameId', frames[0].id)
    // A node outside every subgraph must not be adopted by the frame.
    expect(outside).not.toHaveProperty('frameId')
  })

  it('keeps a grouped import schema-valid end to end', () => {
    const result = mermaidToCanvasDocument(groupedFlowchart(), createEmptyCanvasDocument())

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(CanvasDocumentSchema.safeParse(result.document).success).toBe(true)
    expect(result.document.items.map((item) => item.type)).toEqual(['frame', 'node', 'node', 'node', 'connector'])
    for (const item of result.document.items) {
      if (item.type === 'connector') continue
      expect(item.x + item.width).toBeLessThanOrEqual(result.document.width)
      expect(item.y + item.height).toBeLessThanOrEqual(result.document.height)
    }
  })

  it('emits no frame when the diagram groups nothing', () => {
    for (const layout of [flowchart(), mindmap()]) {
      const frames = mermaidToCanvasItems(layout, createEmptyCanvasDocument()).filter((item) => item.type === 'frame')
      expect(frames).toEqual([])
    }
  })

  it('grows the board so a frame wider than the diagram still fits', () => {
    const document = createEmptyCanvasDocument()
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: [
        { id: 'A', x: 100, y: 50, width: 100, height: 40, label: 'A', shape: 'squareRect' },
        { id: 'B', x: 2_100, y: 50, width: 100, height: 40, label: 'B', shape: 'squareRect' }
      ],
      edges: [],
      // The frame is the widest extent: nodes span 50..2150, the padded box spans 34..2166.
      frames: [{ id: 'g1', title: 'Wide group', nodeIds: ['A', 'B'], x: 34, y: 14, width: 2_132, height: 92 }]
    }

    const result = mermaidToCanvasDocument(layout, document)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.width).toBeGreaterThan(document.width)
    const frame = result.document.items.find((item) => item.type === 'frame')
    expect(frame).toMatchObject({ x: 48, width: 2_132 })
    expect(CanvasDocumentSchema.safeParse(result.document).success).toBe(true)
  })

  it('imports a real subgraph as a frame holding exactly its members', () => {
    // Geometry as Merman reports it for the `Backend` subgraph sample (DB, S1, S2 group; A, B, OUT do not).
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: [
        { id: 'A', x: 213, y: 34.5, width: 152, height: 45, label: 'Client', shape: 'squareRect' },
        { id: 'B', x: 213, y: 182.5, width: 171, height: 171, label: 'Load Balancer', shape: 'diamond' },
        { id: 'OUT', x: 213, y: 652.6486988847583, width: 152, height: 45, label: 'Report', shape: 'squareRect' },
        { id: 'S1', x: 112, y: 388.5, width: 152, height: 45, label: 'Service One', shape: 'squareRect' },
        { id: 'S2', x: 314, y: 388.5, width: 152, height: 45, label: 'Service Two', shape: 'squareRect' },
        {
          id: 'DB',
          x: 213,
          y: 513.5743494423792,
          width: 144,
          height: 85.14869888475837,
          label: 'Database',
          shape: 'cylinder'
        }
      ],
      edges: [
        { id: 'L_A_B_0', from: 'A', to: 'B', label: null, arrow: true },
        { id: 'L_B_S1_0', from: 'B', to: 'S1', label: null, arrow: true },
        { id: 'L_B_S2_0', from: 'B', to: 'S2', label: null, arrow: true },
        { id: 'L_S1_DB_0', from: 'S1', to: 'DB', label: null, arrow: true },
        { id: 'L_S2_DB_0', from: 'S2', to: 'DB', label: null, arrow: true },
        { id: 'L_DB_OUT_0', from: 'DB', to: 'OUT', label: null, arrow: true }
      ],
      frames: [
        {
          id: 'Backend',
          title: 'Backend',
          nodeIds: ['DB', 'S1', 'S2'],
          x: 20,
          y: 350,
          width: 386,
          height: 222.14869888475846
        }
      ]
    }

    const result = mermaidToCanvasDocument(layout, createEmptyCanvasDocument())
    expect(result.ok).toBe(true)
    if (!result.ok) return

    expect(CanvasDocumentSchema.safeParse(result.document).success).toBe(true)
    expect(result.document.items).toHaveLength(13)
    const frame = result.document.items[0]
    expect(frame).toMatchObject({ type: 'frame', title: 'Backend', x: 48, y: 402, width: 386, height: 222 })

    const byText = new Map(
      result.document.items.filter((item) => item.type === 'node').map((item) => [item.text, item])
    )
    for (const member of ['Database', 'Service One', 'Service Two']) {
      expect(byText.get(member)).toHaveProperty('frameId', frame.id)
    }
    for (const outsider of ['Client', 'Load Balancer', 'Report']) {
      expect(byText.get(outsider)).not.toHaveProperty('frameId')
    }
  })

  it('maps each reported shape onto a canvas shape', () => {
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: (
        [
          ['roundedRect', 'rounded'],
          ['cylinder', 'rounded'],
          ['circle', 'rounded'],
          ['other', 'rectangle'],
          ['squareRect', 'rectangle'],
          ['diamond', 'diamond']
        ] as const
      ).map(([shape], index) => ({
        id: `n${index}`,
        x: index * 200,
        y: 0,
        width: 100,
        height: 40,
        label: shape,
        shape
      })),
      edges: []
    }

    const shapes = mermaidToCanvasItems(layout, createEmptyCanvasDocument()).map((item) =>
      item.type === 'node' ? item.shape : null
    )
    expect(shapes).toEqual(['rounded', 'rounded', 'rounded', 'rectangle', 'rectangle', 'diamond'])
  })

  it('links connectors to the generated node ids and keeps the edge label and style', () => {
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: flowchart().nodes,
      edges: [
        { id: 'e1', from: 'A', to: 'B', label: 'Yes', arrow: true },
        { id: 'e2', from: 'B', to: 'A', label: null, arrow: false }
      ]
    }
    const items = mermaidToCanvasItems(layout, createEmptyCanvasDocument())
    const [first, second] = items.filter((item) => item.type === 'node')

    expect(items.filter((item) => item.type === 'connector')).toEqual([
      expect.objectContaining({ fromId: first.id, toId: second.id, style: 'arrow', text: 'Yes' }),
      expect.objectContaining({ fromId: second.id, toId: first.id, style: 'line' })
    ])
  })

  it('drops edges that do not join two mapped nodes, including self-loops', () => {
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: flowchart().nodes,
      edges: [
        { id: 'self', from: 'A', to: 'A', label: null, arrow: true },
        { id: 'dangling', from: 'A', to: 'missing', label: null, arrow: true },
        { id: 'cluster', from: 'subgraph', to: 'B', label: null, arrow: true }
      ]
    }

    expect(
      mermaidToCanvasItems(layout, createEmptyCanvasDocument()).filter((item) => item.type === 'connector')
    ).toEqual([])
  })

  it('returns no items for an empty diagram', () => {
    expect(mermaidToCanvasItems(emptyLayout(), createEmptyCanvasDocument())).toEqual([])
  })

  it('places the diagram below content that is already on the board', () => {
    const document: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'existing', type: 'rectangle', x: 10, y: 10, width: 100, height: 300 }]
    }

    const nodes = mermaidToCanvasItems(flowchart(), document).filter((item) => item.type === 'node')
    expect(nodes[0]).toMatchObject({ x: MERMAID_IMPORT_PADDING, y: 310 + MERMAID_IMPORT_PADDING })
  })

  it('scales a diagram that exceeds the importable span', () => {
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: [
        { id: 'A', x: 0, y: 0, width: 100, height: 40, label: 'A', shape: 'squareRect' },
        { id: 'B', x: 20_000, y: 0, width: 100, height: 40, label: 'B', shape: 'squareRect' }
      ],
      edges: []
    }

    const nodes = mermaidToCanvasItems(layout, createEmptyCanvasDocument()).filter((item) => item.type === 'node')
    const right = Math.max(...nodes.map((item) => item.x + item.width))
    expect(right).toBeLessThanOrEqual(10_000)
    expect(nodes[0].width).toBeLessThan(100)
  })
})

describe('mermaidToCanvasDocument', () => {
  it('appends the mapped items to the document and produces a valid board', () => {
    const document = createEmptyCanvasDocument()
    const result = mermaidToCanvasDocument(flowchart(), document)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.items).toHaveLength(3)
    expect(CanvasDocumentSchema.safeParse(result.document).success).toBe(true)
    expect(result.document.revision).toBe(document.revision)
    for (const item of result.document.items) {
      if (item.type === 'connector') continue
      expect(item.y + item.height).toBeLessThanOrEqual(result.document.height)
    }
  })

  it('grows the board so wide diagrams keep their natural size', () => {
    const layout: MermaidLayout = {
      variant: 'flowchart',
      nodes: [
        { id: 'A', x: 0, y: 0, width: 100, height: 40, label: 'A', shape: 'squareRect' },
        { id: 'B', x: 2_000, y: 0, width: 100, height: 40, label: 'B', shape: 'squareRect' }
      ],
      edges: []
    }

    const document = createEmptyCanvasDocument()
    const result = mermaidToCanvasDocument(layout, document)

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.width).toBeGreaterThan(document.width)
    for (const item of result.document.items) {
      if (item.type === 'connector') continue
      expect(item.width).toBe(100)
      expect(item.x + item.width).toBeLessThanOrEqual(result.document.width)
      expect(item.y + item.height).toBeLessThanOrEqual(result.document.height)
    }
  })

  it('refuses an empty diagram', () => {
    expect(mermaidToCanvasDocument(emptyLayout(), createEmptyCanvasDocument())).toEqual({
      ok: false,
      reason: 'empty'
    })
  })

  it('refuses an import that would push the board past the item limit', () => {
    const filler = Array.from({ length: 499 }, (_, index) => ({
      id: `filler-${index}`,
      type: 'rectangle' as const,
      x: 0,
      y: 0,
      width: 10,
      height: 10
    }))
    const document: CanvasDocument = { ...createEmptyCanvasDocument(), items: filler }

    expect(mermaidToCanvasDocument(flowchart(), document)).toEqual({ ok: false, reason: 'too-many-items' })
  })
})
