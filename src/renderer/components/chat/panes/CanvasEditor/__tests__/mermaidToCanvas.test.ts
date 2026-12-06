import { describe, expect, it } from 'vitest'

import type { MermaidLayout } from '@cherrystudio/ui/mermaid'
import { CanvasDocumentSchema, createEmptyCanvasDocument, type CanvasDocument } from '@shared/types/canvas'

import { MERMAID_IMPORT_PADDING, mermaidToCanvasDocument, mermaidToCanvasItems } from '../mermaidToCanvas'

/** Two nodes and one labelled edge, shaped like Merman's output for `graph TD`. */
function flowchart(): MermaidLayout {
  return {
    nodes: [
      { id: 'A', x: 100, y: 50, width: 100, height: 40, label: 'Start', shape: 'squareRect' },
      { id: 'B', x: 100, y: 150, width: 100, height: 40, label: 'Done', shape: 'diamond' }
    ],
    edges: [{ id: 'L_A_B_0', from: 'A', to: 'B', label: 'Yes', arrow: true }]
  }
}

/**
 * Nodes of different sizes, all reported by their center. Equal-sized nodes cannot tell a center-to-origin
 * conversion apart from treating the center as the origin, because both shift every node by the same amount.
 */
function sizedFlowchart(): MermaidLayout {
  return {
    nodes: [
      { id: 'A', x: 100, y: 50, width: 200, height: 60, label: 'Start', shape: 'squareRect' },
      { id: 'B', x: 100, y: 170, width: 80, height: 40, label: 'Done', shape: 'diamond' }
    ],
    edges: [{ id: 'L_A_B_0', from: 'A', to: 'B', label: 'Yes', arrow: true }]
  }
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

  it('maps each reported shape onto a canvas shape', () => {
    const layout: MermaidLayout = {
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
    expect(mermaidToCanvasItems({ nodes: [], edges: [] }, createEmptyCanvasDocument())).toEqual([])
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
    expect(mermaidToCanvasDocument({ nodes: [], edges: [] }, createEmptyCanvasDocument())).toEqual({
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
