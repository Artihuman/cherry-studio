import { describe, expect, it } from 'vitest'

import {
  CanvasDocumentSchema,
  createEmptyCanvasDocument,
  type CanvasDocument,
  type CanvasItem
} from '@shared/types/canvas'
import { composeCanvasDiagram, layoutCanvasInsertion, layoutCanvasDocument } from '@shared/types/canvasLayout'

function composed(
  spec: Parameters<typeof composeCanvasDiagram>[1],
  document: CanvasDocument = createEmptyCanvasDocument()
) {
  const next = composeCanvasDiagram(document, spec)
  // Every composed document must still satisfy the persisted format.
  expect(() => CanvasDocumentSchema.parse(next)).not.toThrow()
  return next
}

function nodesOf(document: CanvasDocument) {
  return document.items.filter((item): item is Extract<CanvasItem, { type: 'node' }> => item.type === 'node')
}

function positionedOf(document: CanvasDocument) {
  return document.items.filter((item): item is Exclude<CanvasItem, { type: 'connector' }> => item.type !== 'connector')
}

function overlaps(
  left: { x: number; y: number; width: number; height: number },
  right: { x: number; y: number; width: number; height: number }
) {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  )
}

describe('composeCanvasDiagram', () => {
  it('stacks flowchart layers and keeps every box clear of the others', () => {
    const document = composed({
      variant: 'flowchart',
      nodes: [
        { id: 'start', label: 'Start' },
        { id: 'left', label: 'Left branch' },
        { id: 'right', label: 'Right branch' },
        { id: 'end', label: 'End' }
      ],
      edges: [
        { from: 'start', to: 'left' },
        { from: 'start', to: 'right' },
        { from: 'left', to: 'end' },
        { from: 'right', to: 'end' }
      ]
    })

    const nodes = nodesOf(document)
    expect(nodes).toHaveLength(4)
    const byId = new Map(nodes.map((node) => [node.id, node]))
    // Ranking puts the root above its two children, which both sit above the sink.
    expect(byId.get('start')!.y).toBeLessThan(byId.get('left')!.y)
    expect(byId.get('left')!.y).toBe(byId.get('right')!.y)
    expect(byId.get('left')!.x).not.toBe(byId.get('right')!.x)
    expect(byId.get('end')!.y).toBeGreaterThan(byId.get('left')!.y)

    for (const [index, node] of nodes.entries()) {
      for (const other of nodes.slice(index + 1)) expect(overlaps(node, other)).toBe(false)
    }
    expect(document.items.filter((item) => item.type === 'connector')).toHaveLength(4)
    expect(document.width).toBeGreaterThan(0)
    expect(document.height).toBeGreaterThan(0)
  })

  it('gives a node enough room for a long label instead of clipping it', () => {
    const short = composed({ variant: 'flowchart', nodes: [{ id: 'a', label: 'Hi' }] })
    const long = composed({
      variant: 'flowchart',
      nodes: [{ id: 'a', label: 'A deliberately long label that has to wrap across several lines' }]
    })
    expect(nodesOf(long)[0].height).toBeGreaterThan(nodesOf(short)[0].height)
    expect(nodesOf(long)[0].width).toBeLessThanOrEqual(320)
  })

  it('draws arrows for flowcharts and plain lines for mindmaps', () => {
    const flowchart = composed({
      variant: 'flowchart',
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' }
      ],
      edges: [{ from: 'a', to: 'b', label: 'next' }]
    })
    const mindmap = composed({
      variant: 'mindmap',
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' }
      ],
      edges: [{ from: 'a', to: 'b' }]
    })

    expect(flowchart.items.find((item) => item.type === 'connector')).toMatchObject({
      style: 'arrow',
      text: 'next'
    })
    expect(mindmap.items.find((item) => item.type === 'connector')).toMatchObject({ style: 'line' })
    // A mindmap grows sideways from its root, so depth moves along x, not y.
    const [root, child] = nodesOf(mindmap)
    expect(child.x).toBeGreaterThan(root.x)
  })

  it('groups a titled diagram in a frame that contains all of its nodes', () => {
    const document = composed({
      variant: 'flowchart',
      title: 'Release flow',
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' }
      ],
      edges: [{ from: 'a', to: 'b' }]
    })
    const frame = document.items.find((item) => item.type === 'frame')
    expect(frame).toMatchObject({ title: 'Release flow' })
    for (const node of nodesOf(document)) {
      expect(node.frameId).toBe(frame!.id)
      expect(node.x).toBeGreaterThanOrEqual(frame!.x)
      expect(node.y).toBeGreaterThanOrEqual(frame!.y)
      expect(node.x + node.width).toBeLessThanOrEqual(frame!.x + frame!.width)
      expect(node.y + node.height).toBeLessThanOrEqual(frame!.y + frame!.height)
    }
  })

  it('appends the new group below existing content instead of stacking on top of it', () => {
    const existing: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'old', type: 'rectangle', x: 100, y: 100, width: 300, height: 200 }]
    }
    const document = composed({ variant: 'flowchart', nodes: [{ id: 'a', label: 'A' }] }, existing)
    const node = nodesOf(document)[0]
    expect(node.y).toBeGreaterThan(300)
    expect(document.height).toBeGreaterThanOrEqual(node.y + node.height)
  })

  it('does not reuse an id that the document already holds', () => {
    const existing: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }]
    }
    const document = composed({ variant: 'flowchart', nodes: [{ id: 'a', label: 'A' }] }, existing)
    expect(nodesOf(document)[0].id).toBe('a-2')
  })

  it('still draws a loop but does not hang while ranking it', () => {
    const document = composed({
      variant: 'flowchart',
      nodes: [
        { id: 'a', label: 'A' },
        { id: 'b', label: 'B' }
      ],
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' }
      ]
    })
    expect(document.items.filter((item) => item.type === 'connector')).toHaveLength(2)
  })

  it('rejects an empty diagram and one that would overflow the item limit', () => {
    expect(() => composeCanvasDiagram(createEmptyCanvasDocument(), { variant: 'flowchart', nodes: [] })).toThrow(
      /at least one node/u
    )
    const many = Array.from({ length: 501 }, (_, index) => ({ id: `n${index}`, label: `Node ${index}` }))
    expect(() => composeCanvasDiagram(createEmptyCanvasDocument(), { variant: 'flowchart', nodes: many })).toThrow(
      /at most 500 items/u
    )
  })

  it('rejects duplicate node ids instead of emitting two items with one id', () => {
    expect(() =>
      composeCanvasDiagram(createEmptyCanvasDocument(), {
        variant: 'flowchart',
        nodes: [
          { id: 'same', label: 'First' },
          { id: 'same', label: 'Second' }
        ]
      })
    ).toThrow(/Duplicate node id: same/u)
  })

  it('skips edges that reference a node the spec never declared', () => {
    const document = composed({
      variant: 'flowchart',
      nodes: [{ id: 'a', label: 'A' }],
      edges: [
        { from: 'a', to: 'ghost' },
        { from: 'a', to: 'a' }
      ]
    })
    expect(document.items.filter((item) => item.type === 'connector')).toHaveLength(0)
  })
})

describe('layoutCanvasDocument', () => {
  it('re-places a tangled diagram without renaming or dropping anything', () => {
    const document: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [
        {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 10,
          y: 400,
          width: 160,
          height: 60,
          text: 'A'
        },
        {
          id: 'b',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 500,
          y: 10,
          width: 160,
          height: 60,
          text: 'B'
        },
        { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' }
      ]
    }
    const next = layoutCanvasDocument(document)
    expect(() => CanvasDocumentSchema.parse(next)).not.toThrow()
    expect(next.items.map((item) => item.id)).toEqual(['a', 'b', 'edge'])
    const [a, b] = nodesOf(next)
    expect(b.y).toBeGreaterThan(a.y)
  })

  it('leaves a framed node where its frame put it', () => {
    const document: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [
        { id: 'frame', type: 'frame', title: 'F', x: 0, y: 0, width: 600, height: 400 },
        {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 40,
          y: 60,
          width: 160,
          height: 60,
          text: 'A',
          frameId: 'frame'
        },
        {
          id: 'b',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 300,
          y: 300,
          width: 160,
          height: 60,
          text: 'B'
        },
        {
          id: 'c',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 700,
          y: 10,
          width: 160,
          height: 60,
          text: 'C'
        }
      ]
    }
    const next = layoutCanvasDocument(document)
    expect(next.items.find((item) => item.id === 'a')).toMatchObject({ x: 40, y: 60 })
    // The two unframed nodes have no edges, so they share the first row, side by side.
    const [b, c] = nodesOf(next).filter((item) => item.id !== 'a')
    expect(b.y).toBe(c.y)
    expect(b.x).not.toBe(c.x)
  })

  it('is a no-op when there is nothing to arrange', () => {
    const document = createEmptyCanvasDocument()
    expect(layoutCanvasDocument(document)).toBe(document)
  })
})

describe('workflow node variants', () => {
  it('composes trigger/action/condition nodes with flowchart placement', () => {
    const document = composed({
      variant: 'trigger',
      nodes: [
        { id: 'trigger', label: 'Trigger' },
        { id: 'action', label: 'Action' },
        { id: 'condition', label: 'Condition' }
      ],
      edges: [
        { from: 'trigger', to: 'action' },
        { from: 'action', to: 'condition' }
      ]
    })
    const nodes = nodesOf(document)
    expect(nodes.map((node) => node.variant)).toEqual(['trigger', 'trigger', 'trigger'])
    expect(nodes[0].y).toBeLessThan(nodes[1].y)
    expect(nodes[1].y).toBeLessThan(nodes[2].y)
    for (const [index, node] of nodes.entries()) {
      for (const other of nodes.slice(index + 1)) expect(overlaps(node, other)).toBe(false)
    }
  })

  it('re-places documents that mix new workflow variants', () => {
    const document: CanvasDocument = {
      ...createEmptyCanvasDocument(),
      items: [
        {
          id: 'start',
          type: 'node',
          variant: 'action',
          shape: 'rectangle',
          x: 400,
          y: 400,
          width: 160,
          height: 60,
          text: 'Start'
        },
        {
          id: 'gate',
          type: 'node',
          variant: 'condition',
          shape: 'diamond',
          x: 10,
          y: 10,
          width: 160,
          height: 60,
          text: 'Gate'
        },
        {
          id: 'clip',
          type: 'node',
          variant: 'media',
          shape: 'rounded',
          x: 800,
          y: 20,
          width: 160,
          height: 60,
          text: 'Clip'
        },
        { id: 'edge', type: 'connector', fromId: 'start', toId: 'gate', style: 'arrow' }
      ]
    }

    const next = layoutCanvasDocument(document)
    expect(() => CanvasDocumentSchema.parse(next)).not.toThrow()
    expect(next.items.map((item) => item.id)).toEqual(['start', 'gate', 'clip', 'edge'])
    const [start, gate] = nodesOf(next)
    expect(start.y).toBeLessThan(gate.y)
  })
})

describe('layoutCanvasInsertion', () => {
  it('places grouped items side by side and starts a new row for a new group', () => {
    const base = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'old', type: 'rectangle' as const, x: 10, y: 20, width: 100, height: 50 }]
    }
    const next = layoutCanvasInsertion(base, [
      { id: 't1', type: 'text', content: 'one', groupId: 'g1' },
      { id: 'img', type: 'image', content: '.canvas-assets/a.png', label: 'A', groupId: 'g1' },
      { id: 'vid', type: 'video', content: '.canvas-assets/b.mp4', groupId: 'g2' }
    ])
    expect(() => CanvasDocumentSchema.parse(next)).not.toThrow()
    const [text, image, video] = next.items.slice(1)
    expect(text).toMatchObject({ x: 80, y: 166, width: 320, height: 96 })
    expect(image).toMatchObject({ x: 424, y: 166, alt: 'A' })
    expect(video).toMatchObject({ x: 80, y: 478 })
  })

  it('wraps a long group before it exceeds the comfortable row width', () => {
    const next = layoutCanvasInsertion(createEmptyCanvasDocument(), [
      { id: 'a', type: 'image', content: '.canvas-assets/a.png', groupId: 'g' },
      { id: 'b', type: 'image', content: '.canvas-assets/b.png', groupId: 'g' },
      { id: 'c', type: 'image', content: '.canvas-assets/c.png', groupId: 'g' }
    ])
    const [a, b, c] = positionedOf(next)
    expect(a.y).toBe(b.y)
    expect(c.y).toBeGreaterThan(b.y)
    expect(c.x).toBe(80)
  })

  it('rejects an empty batch and invalid media paths, and keeps ids unique', () => {
    expect(() => layoutCanvasInsertion(createEmptyCanvasDocument(), [])).toThrow(/at least one item/u)
    expect(() =>
      layoutCanvasInsertion(createEmptyCanvasDocument(), [{ id: 'x', type: 'image', content: '/abs/a.png' }])
    ).toThrow(/Invalid image insertion/u)
    const next = layoutCanvasInsertion(createEmptyCanvasDocument(), [
      { id: 'same', type: 'text', content: 'a' },
      { id: 'same', type: 'text', content: 'b' }
    ])
    expect(new Set(next.items.map((item) => item.id)).size).toBe(2)
  })
})
