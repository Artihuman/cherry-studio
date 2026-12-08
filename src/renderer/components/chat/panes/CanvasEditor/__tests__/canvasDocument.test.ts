import { describe, expect, it } from 'vitest'

import {
  applyAppearanceToItems,
  applyCanvasOperations,
  CANVAS_DUPLICATE_OFFSET,
  CANVAS_MAX_ITEMS,
  createEmptyCanvasDocument,
  duplicateCanvasItem,
  duplicateCanvasItems,
  moveCanvasItem,
  moveCanvasItems,
  nudgeCanvasItem,
  nudgeCanvasItems,
  parseCanvasDocument,
  removeCanvasItems,
  reorderCanvasItem,
  resizeCanvasItem,
  serializeCanvasDocument
} from '../canvasDocument'

describe('canvasDocument', () => {
  it('round-trips the current schema and rejects unsupported documents', () => {
    const document = createEmptyCanvasDocument()

    expect(parseCanvasDocument(serializeCanvasDocument(document))).toEqual({ ok: true, document })
    expect(parseCanvasDocument('{')).toMatchObject({ ok: false, reason: 'invalid-json' })
    expect(parseCanvasDocument(JSON.stringify({ ...document, schemaVersion: 3 }))).toMatchObject({
      ok: false,
      reason: 'invalid-document'
    })
    expect(
      parseCanvasDocument(
        JSON.stringify({
          ...document,
          items: [{ id: 'outside', type: 'rectangle', x: 1190, y: 790, width: 20, height: 20 }]
        })
      )
    ).toMatchObject({ ok: false, reason: 'invalid-document' })
    expect(
      parseCanvasDocument(
        JSON.stringify({
          ...document,
          items: [{ id: 'image', type: 'image', x: 0, y: 0, width: 10, height: 10 }]
        })
      )
    ).toMatchObject({ ok: false, reason: 'invalid-document' })
    expect(
      parseCanvasDocument(
        JSON.stringify({
          ...document,
          items: [
            { id: 'duplicate', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
            { id: 'duplicate', type: 'rectangle', x: 20, y: 20, width: 10, height: 10 }
          ]
        })
      )
    ).toMatchObject({ ok: false, reason: 'invalid-document' })
  })

  it('keeps dragged items inside the board without mutating the source', () => {
    const source = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 20, width: 200, height: 100 }]
    }

    const moved = moveCanvasItem(source, 'shape', 10_000, -50)

    expect(moved.items[0]).toMatchObject({ x: 1000, y: 0 })
    expect(source.items[0]).toMatchObject({ x: 20, y: 20 })
  })

  it('applies one revisioned Agent patch while rejecting unknown items', () => {
    const initial = createEmptyCanvasDocument()
    const patched = applyCanvasOperations(initial, [
      { op: 'add', item: { id: 'shape', type: 'rectangle', x: 10, y: 10, width: 100, height: 80 } },
      { op: 'update', id: 'shape', patch: { x: 40 } }
    ])

    expect(patched.revision).toBe(1)
    expect(patched.items).toEqual([{ id: 'shape', type: 'rectangle', x: 40, y: 10, width: 100, height: 80 }])
    expect(() => applyCanvasOperations(patched, [{ op: 'remove', id: 'missing' }])).toThrow('Canvas item not found')
  })

  it('supports diagram nodes and validates connector endpoints', () => {
    const initial = createEmptyCanvasDocument()
    const patched = applyCanvasOperations(initial, [
      {
        op: 'add',
        item: {
          id: 'root',
          type: 'node',
          variant: 'mindmap',
          shape: 'rounded',
          x: 20,
          y: 20,
          width: 200,
          height: 100,
          text: 'Root'
        }
      },
      {
        op: 'add',
        item: {
          id: 'child',
          type: 'node',
          variant: 'mindmap',
          shape: 'rounded',
          x: 300,
          y: 20,
          width: 200,
          height: 100,
          text: 'Child'
        }
      },
      {
        op: 'add',
        item: { id: 'edge', type: 'connector', fromId: 'root', toId: 'child', style: 'arrow' }
      }
    ])

    expect(patched.items.at(-1)).toMatchObject({ type: 'connector', fromId: 'root', toId: 'child' })
    expect(() => applyCanvasOperations(patched, [{ op: 'update', id: 'edge', patch: { toId: 'missing' } }])).toThrow(
      'Connector must reference two distinct diagram nodes'
    )
    expect(applyCanvasOperations(patched, [{ op: 'remove', id: 'root' }]).items).toEqual([
      expect.objectContaining({ id: 'child', type: 'node' })
    ])
  })

  it('keeps image references workspace-relative and rejects path escapes', () => {
    const initial = createEmptyCanvasDocument()
    const patched = applyCanvasOperations(initial, [
      {
        op: 'add',
        item: {
          id: 'image',
          type: 'image',
          relativePath: '.canvas-assets/photo.webp',
          x: 20,
          y: 20,
          width: 320,
          height: 180
        }
      }
    ])

    expect(patched.items[0]).toMatchObject({ type: 'image', relativePath: '.canvas-assets/photo.webp' })
    expect(() =>
      applyCanvasOperations(initial, [
        {
          op: 'add',
          item: {
            id: 'escape',
            type: 'image',
            relativePath: '../secret.png',
            x: 20,
            y: 20,
            width: 320,
            height: 180
          }
        }
      ])
    ).toThrow()
  })

  it('supports workspace-relative audio and video objects', () => {
    const patched = applyCanvasOperations(createEmptyCanvasDocument(), [
      {
        op: 'add',
        item: {
          id: 'voice',
          type: 'audio',
          relativePath: '.canvas-assets/voice.mp3',
          x: 20,
          y: 20,
          width: 360,
          height: 80
        }
      },
      {
        op: 'add',
        item: {
          id: 'clip',
          type: 'video',
          relativePath: '.canvas-assets/clip.mp4',
          title: 'Demo',
          x: 20,
          y: 120,
          width: 420,
          height: 240
        }
      }
    ])

    expect(patched.items).toEqual([
      expect.objectContaining({ type: 'audio', relativePath: '.canvas-assets/voice.mp3' }),
      expect.objectContaining({ type: 'video', title: 'Demo' })
    ])
    expect(() =>
      applyCanvasOperations(patched, [{ op: 'update', id: 'clip', patch: { relativePath: '../clip.mp4' } }])
    ).toThrow()
  })

  it('supports slides and sanitized workspace SVG references', () => {
    const framed = applyCanvasOperations(createEmptyCanvasDocument(), [
      {
        op: 'add',
        item: {
          id: 'slide',
          type: 'frame',
          title: 'Slide 1',
          x: 80,
          y: 80,
          width: 960,
          height: 540
        }
      },
      {
        op: 'add',
        item: {
          id: 'vector',
          type: 'svg',
          relativePath: '.canvas-assets/chart.svg',
          frameId: 'slide',
          title: 'Chart',
          x: 120,
          y: 140,
          width: 400,
          height: 260
        }
      }
    ])

    expect(framed.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'slide', type: 'frame' }),
        expect.objectContaining({ id: 'vector', type: 'svg', frameId: 'slide' })
      ])
    )
    const removed = applyCanvasOperations(framed, [{ op: 'remove', id: 'slide' }])
    expect(removed.items).toEqual([expect.objectContaining({ id: 'vector', frameId: undefined })])
    expect(
      applyCanvasOperations(createEmptyCanvasDocument(), [
        {
          op: 'add',
          item: {
            id: 'second-slide',
            type: 'frame',
            title: 'Slide 2',
            x: 1120,
            y: 80,
            width: 960,
            height: 540
          }
        }
      ])
    ).toMatchObject({ width: 2080, height: 800 })
  })

  it('nudges an item by a step and stops at the board edge', () => {
    const source = {
      ...createEmptyCanvasDocument(),
      items: [{ id: 'shape', type: 'rectangle' as const, x: 20, y: 20, width: 200, height: 100 }]
    }
    expect(nudgeCanvasItem(source, 'shape', 10, 0).items[0]).toMatchObject({ x: 30, y: 20 })
    expect(nudgeCanvasItem(source, 'shape', -100, 0).items[0]).toMatchObject({ x: 0 })
    // A connector has no geometry, so nudging it is a no-op rather than an error.
    expect(nudgeCanvasItem(source, 'missing', 10, 0)).toBe(source)
  })

  it('duplicates a frame together with its contents and their connectors', () => {
    const source = applyCanvasOperations(createEmptyCanvasDocument(), [
      { op: 'add', item: { id: 'slide', type: 'frame', title: 'Slide 1', x: 80, y: 80, width: 600, height: 400 } },
      {
        op: 'add',
        item: {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'A',
          frameId: 'slide',
          x: 120,
          y: 160,
          width: 160,
          height: 60
        }
      },
      {
        op: 'add',
        item: {
          id: 'b',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'B',
          frameId: 'slide',
          x: 320,
          y: 160,
          width: 160,
          height: 60
        }
      },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } }
    ])

    const duplicated = duplicateCanvasItem(source, 'slide')
    expect(duplicated).toBeDefined()
    const next = duplicated!.document
    expect(next.items).toHaveLength(8)

    const frameCopy = next.items.find((item) => item.type === 'frame' && item.id !== 'slide')
    expect(frameCopy).toMatchObject({ type: 'frame', x: 104, y: 104 })
    const nodeCopies = next.items.filter(
      (item): item is Extract<typeof item, { type: 'node' }> =>
        item.type === 'node' && item.id !== 'a' && item.id !== 'b'
    )
    expect(nodeCopies).toHaveLength(2)
    expect(nodeCopies.every((item) => item.frameId === frameCopy!.id)).toBe(true)
    // The connector between the copied nodes is copied too, and now points at the copies.
    const copiedIds = new Set([frameCopy!.id, ...nodeCopies.map((item) => item.id)])
    const copiedEdge = next.items.find((item) => item.type === 'connector' && item.id !== 'edge')
    expect(copiedEdge).toMatchObject({ type: 'connector' })
    expect(copiedIds.has((copiedEdge as Extract<typeof copiedEdge, { type: 'connector' }>).fromId)).toBe(true)
    // The originals are untouched.
    expect(next.items.find((item) => item.id === 'a')).toMatchObject({ x: 120, y: 160, frameId: 'slide' })
  })

  it('returns undefined when duplicating a missing item', () => {
    const source = applyCanvasOperations(createEmptyCanvasDocument(), [
      { op: 'add', item: { id: 'shape', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } }
    ])
    expect(duplicateCanvasItem(source, 'shape')).toBeDefined()
    expect(duplicateCanvasItem({ ...source, items: [] }, 'shape')).toBeUndefined()
  })

  it('refuses to duplicate a connector because it has no geometry to offset', () => {
    const source = applyCanvasOperations(createEmptyCanvasDocument(), [
      {
        op: 'add',
        item: {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'A',
          x: 20,
          y: 20,
          width: 100,
          height: 60
        }
      },
      {
        op: 'add',
        item: {
          id: 'b',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'B',
          x: 200,
          y: 20,
          width: 100,
          height: 60
        }
      },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } }
    ])

    expect(duplicateCanvasItem(source, 'edge')).toBeUndefined()
    // A rejected duplicate must not mutate the source document.
    expect(source.items).toHaveLength(3)
  })

  it('refuses a copy that would exceed CANVAS_MAX_ITEMS without mutating the source', () => {
    const items = Array.from({ length: CANVAS_MAX_ITEMS }, (_, index) => ({
      id: `shape-${index}`,
      type: 'rectangle' as const,
      x: (index % 100) * 10,
      y: 0,
      width: 10,
      height: 10
    }))
    const source = { ...createEmptyCanvasDocument(), items }
    const before = JSON.stringify(source)

    // Duplicating any single item would produce CANVAS_MAX_ITEMS + 1 entries.
    expect(duplicateCanvasItem(source, 'shape-0')).toBeUndefined()
    expect(JSON.stringify(source)).toBe(before)
  })

  it('reorders items so the last one paints on top', () => {
    const source = applyCanvasOperations(createEmptyCanvasDocument(), [
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 40, y: 40, width: 100, height: 100 } }
    ])
    expect(reorderCanvasItem(source, 'a', 'front').items.map((item) => item.id)).toEqual(['b', 'a'])
    expect(reorderCanvasItem(source, 'b', 'back').items.map((item) => item.id)).toEqual(['b', 'a'])
    expect(reorderCanvasItem(source, 'missing', 'front')).toBe(source)
  })

  it('resizes a text box but never past the board edge', () => {
    const source = applyCanvasOperations(createEmptyCanvasDocument(), [
      { op: 'add', item: { id: 'note', type: 'text', text: 'Note', x: 20, y: 20, width: 100, height: 60 } }
    ])
    expect(resizeCanvasItem(source, 'note', 300, 200).items[0]).toMatchObject({ width: 300, height: 200 })
    expect(resizeCanvasItem(source, 'note', 10_000, 10_000).items[0]).toMatchObject({
      width: 1180,
      height: 780
    })
    expect(resizeCanvasItem(source, 'note', Number.NaN, 10)).toBe(source)
  })
})

/** Build a valid document from patch operations; keeps every fixture schema-checked. */
function board(operations: Parameters<typeof applyCanvasOperations>[1] = []) {
  return applyCanvasOperations({ ...createEmptyCanvasDocument(), width: 1200, height: 800 }, operations)
}

function positionOf(items: readonly { id: string; x?: number; y?: number }[], id: string) {
  const item = items.find((candidate) => candidate.id === id)
  return item ? { x: item.x, y: item.y } : undefined
}

describe('moveCanvasItems', () => {
  it('moves every selected item by the same delta', () => {
    const source = board([
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 300, y: 200, width: 100, height: 100 } },
      { op: 'add', item: { id: 'c', type: 'rectangle', x: 600, y: 600, width: 100, height: 100 } }
    ])

    const moved = moveCanvasItems(source, ['a', 'b'], 40, 30)

    expect(positionOf(moved.items, 'a')).toEqual({ x: 60, y: 50 })
    expect(positionOf(moved.items, 'b')).toEqual({ x: 340, y: 230 })
    // Unselected items stay put, and the source document is not mutated.
    expect(positionOf(moved.items, 'c')).toEqual({ x: 600, y: 600 })
    expect(positionOf(source.items, 'a')).toEqual({ x: 20, y: 20 })
  })

  it('stops the group at the board edge without squashing the relative layout', () => {
    const source = {
      ...board([
        { op: 'add', item: { id: 'left', type: 'rectangle', x: 0, y: 20, width: 100, height: 100 } },
        { op: 'add', item: { id: 'right', type: 'rectangle', x: 250, y: 20, width: 100, height: 100 } }
      ]),
      width: 400
    }

    const moved = moveCanvasItems(source, ['left', 'right'], 200, 0)

    // The group is clamped to +50 so both offsets survive the edge.
    expect(positionOf(moved.items, 'left')).toEqual({ x: 50, y: 20 })
    expect(positionOf(moved.items, 'right')).toEqual({ x: 300, y: 20 })
    // Dragging further cannot push either item past the board.
    expect(positionOf(moveCanvasItems(source, ['left', 'right'], 10_000, 0).items, 'right')).toEqual({
      x: 300,
      y: 20
    })
  })

  it('moves a frame member exactly once when the frame is selected too', () => {
    const source = board([
      { op: 'add', item: { id: 'slide', type: 'frame', title: 'Slide', x: 80, y: 80, width: 600, height: 400 } },
      {
        op: 'add',
        item: { id: 'inside', type: 'rectangle', frameId: 'slide', x: 120, y: 160, width: 160, height: 60 }
      },
      {
        op: 'add',
        item: { id: 'sibling', type: 'rectangle', frameId: 'slide', x: 320, y: 160, width: 160, height: 60 }
      }
    ])

    const moved = moveCanvasItems(source, ['slide', 'inside'], 10, 10)

    expect(positionOf(moved.items, 'slide')).toEqual({ x: 90, y: 90 })
    expect(positionOf(moved.items, 'inside')).toEqual({ x: 130, y: 170 })
    // A member that was not selected still follows its frame.
    expect(positionOf(moved.items, 'sibling')).toEqual({ x: 330, y: 170 })
  })

  it('ignores connectors, unknown ids and an empty selection without allocating', () => {
    const source = board([
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 200, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } }
    ])

    expect(moveCanvasItems(source, [], 10, 10)).toBe(source)
    expect(moveCanvasItems(source, ['missing'], 10, 10)).toBe(source)
    expect(moveCanvasItems(source, ['edge'], 10, 10)).toBe(source)
    expect(moveCanvasItems(source, ['a'], Number.NaN, 10)).toBe(source)
    // A zero delta is a no-op, so React state can short-circuit on identity.
    expect(moveCanvasItems(source, ['a', 'b'], 0, 0)).toBe(source)
    expect(moveCanvasItems(source, ['a', 'edge'], 5, 0)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: 'a', x: 25 })])
    })
  })
})

describe('nudgeCanvasItems', () => {
  it('steps the whole selection and stops at the board edge', () => {
    const source = board([
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 10, y: 10, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 200, y: 10, width: 100, height: 100 } }
    ])

    expect(positionOf(nudgeCanvasItems(source, ['a', 'b'], 10, 0).items, 'b')).toEqual({ x: 210, y: 10 })
    // The group can travel 10 units left before `a` reaches the edge, then it stops.
    const clamped = nudgeCanvasItems(source, ['a', 'b'], -100, 0)
    expect(positionOf(clamped.items, 'a')).toEqual({ x: 0, y: 10 })
    expect(positionOf(clamped.items, 'b')).toEqual({ x: 190, y: 10 })
    expect(nudgeCanvasItems(source, ['a', 'b'], 0, -100)).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: 'a', y: 0 })])
    })
  })
})

describe('removeCanvasItems', () => {
  it('removes the selection and cascades to connectors and frame memberships', () => {
    const source = board([
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 200, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'c', type: 'rectangle', frameId: 'slide', x: 300, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } },
      { op: 'add', item: { id: 'slide', type: 'frame', title: 'Slide', x: 280, y: 0, width: 400, height: 300 } }
    ])

    const removed = removeCanvasItems(source, ['a', 'b'])

    expect(removed.items.map((item) => item.id)).toEqual(['c', 'slide'])
    // Removing the frame releases its member instead of deleting it.
    const withoutFrame = removeCanvasItems(source, ['slide'])
    expect(withoutFrame.items).toHaveLength(4)
    expect(withoutFrame.items.find((item) => item.id === 'c')).toMatchObject({ frameId: undefined })
  })

  it('is idempotent for empty and already-absent selections', () => {
    const source = board([{ op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } }])

    expect(removeCanvasItems(source, [])).toBe(source)
    expect(removeCanvasItems(source, ['missing'])).toBe(source)
    const once = removeCanvasItems(source, ['a'])
    expect(once.items).toEqual([])
    expect(removeCanvasItems(once, ['a'])).toBe(once)
  })
})

describe('duplicateCanvasItems', () => {
  it('copies the selection with fresh ids and remaps internal connectors', () => {
    const source = board([
      { op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'b', type: 'rectangle', x: 200, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'c', type: 'rectangle', x: 400, y: 20, width: 100, height: 100 } },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } },
      { op: 'add', item: { id: 'escapes', type: 'connector', fromId: 'a', toId: 'c', style: 'line' } }
    ])

    const { document: next, newIds } = duplicateCanvasItems(source, ['a', 'b'])

    // Two shape copies plus the connector whose ends are both copied.
    expect(newIds).toHaveLength(3)
    expect(next.items).toHaveLength(8)
    const copies = next.items.filter((item) => newIds.includes(item.id))
    const copiedShapes = copies.filter((item) => item.type === 'rectangle')
    expect(copiedShapes).toHaveLength(2)
    // Copies keep the source order and add the documented 24px offset.
    expect(positionOf(copies, newIds[0])).toEqual({ x: 44, y: 44 })
    expect(positionOf(copies, newIds[1])).toEqual({ x: 224, y: 44 })
    const copiedEdge = copies.filter((item) => item.type === 'connector')
    expect(copiedEdge).toHaveLength(1)
    // The copy points at the copies, never at the originals.
    const copiedShapeIds = new Set(copiedShapes.map((item) => item.id))
    expect(copiedEdge[0]).toMatchObject({ type: 'connector', style: 'arrow' })
    if (copiedEdge[0].type === 'connector') {
      expect(copiedShapeIds.has(copiedEdge[0].fromId)).toBe(true)
      expect(copiedShapeIds.has(copiedEdge[0].toId)).toBe(true)
    }
    // Two originals plus one copy; the a→c connector has no copy because c was not selected.
    expect(next.items.filter((item) => item.type === 'connector')).toHaveLength(3)
    expect(positionOf(source.items, 'a')).toEqual({ x: 20, y: 20 })
  })

  it('copies a frame with its members and rewrites their frameId', () => {
    const source = board([
      { op: 'add', item: { id: 'slide', type: 'frame', title: 'Slide', x: 80, y: 80, width: 600, height: 400 } },
      {
        op: 'add',
        item: {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'A',
          frameId: 'slide',
          x: 120,
          y: 160,
          width: 160,
          height: 60
        }
      },
      {
        op: 'add',
        item: {
          id: 'b',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          text: 'B',
          frameId: 'slide',
          x: 320,
          y: 160,
          width: 160,
          height: 60
        }
      },
      { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } }
    ])

    const { document: next, newIds } = duplicateCanvasItems(source, ['slide'], 40)

    expect(newIds).toHaveLength(4)
    expect(next.items).toHaveLength(8)
    const frameCopyId = newIds[0]
    const frameCopy = next.items.find((item) => item.id === frameCopyId)
    expect(frameCopy).toMatchObject({ type: 'frame', x: 120, y: 120 })
    const memberCopies = next.items.filter((item) => item.type === 'node' && newIds.includes(item.id))
    expect(memberCopies).toHaveLength(2)
    expect(memberCopies.every((item) => item.type === 'node' && item.frameId === frameCopyId)).toBe(true)
  })

  it('uses the default offset and tolerates empty or missing selections', () => {
    const source = board([{ op: 'add', item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100 } }])

    expect(duplicateCanvasItems(source, []).document).toBe(source)
    expect(duplicateCanvasItems(source, ['missing']).newIds).toEqual([])
    const { document: next, newIds } = duplicateCanvasItems(source, ['a'])
    expect(next.items.find((item) => item.id === newIds[0])).toMatchObject({
      x: 20 + CANVAS_DUPLICATE_OFFSET,
      y: 20 + CANVAS_DUPLICATE_OFFSET
    })
  })

  it('reports an empty newIds list instead of throwing at the item limit', () => {
    const items = Array.from({ length: CANVAS_MAX_ITEMS }, (_, index) => ({
      id: `shape-${index}`,
      type: 'rectangle' as const,
      x: (index % 100) * 10,
      y: 0,
      width: 10,
      height: 10
    }))
    const source = { ...createEmptyCanvasDocument(), items }

    expect(duplicateCanvasItems(source, ['shape-0'])).toEqual({ document: source, newIds: [] })
  })
})

describe('applyAppearanceToItems', () => {
  const source = board([
    {
      op: 'add',
      item: { id: 'a', type: 'rectangle', x: 20, y: 20, width: 100, height: 100, appearance: { opacity: 0.5 } }
    },
    { op: 'add', item: { id: 'b', type: 'rectangle', x: 200, y: 20, width: 100, height: 100 } },
    { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' } }
  ])

  it('merges appearance without dropping fields that were already set', () => {
    const next = applyAppearanceToItems(source, ['a', 'b'], { fill: '#22c55e' })

    expect(next.items.find((item) => item.id === 'a')).toMatchObject({ appearance: { opacity: 0.5, fill: '#22c55e' } })
    expect(next.items.find((item) => item.id === 'b')).toMatchObject({ appearance: { fill: '#22c55e' } })
    // Connectors were not selected, and the source is untouched.
    expect(next.items.find((item) => item.id === 'edge')?.appearance).toBeUndefined()
    expect(source.items.find((item) => item.id === 'a')).toMatchObject({ appearance: { opacity: 0.5 } })
  })

  it('styles connectors too, because both share the appearance schema', () => {
    const next = applyAppearanceToItems(source, ['edge'], { stroke: '#ef4444', strokeWidth: 2 })

    expect(next.items.find((item) => item.id === 'edge')).toMatchObject({
      appearance: { stroke: '#ef4444', strokeWidth: 2 }
    })
  })

  it('drops schema-invalid values instead of producing an unsaveable document', () => {
    const next = applyAppearanceToItems(source, ['b'], { fill: 'red', strokeWidth: 20, fontSize: 12 })

    expect(next.items.find((item) => item.id === 'b')).toMatchObject({ appearance: { fontSize: 12 } })
    expect(next).toEqual(expect.objectContaining({ items: expect.any(Array) }))
    // Everything invalid means nothing to do.
    expect(applyAppearanceToItems(source, ['b'], { fill: 'not-a-color' })).toBe(source)
  })

  it('is idempotent and tolerant of empty or unknown selections', () => {
    const once = applyAppearanceToItems(source, ['a'], { fill: '#22c55e' })

    expect(applyAppearanceToItems(once, ['a'], { fill: '#22c55e' })).toBe(once)
    expect(applyAppearanceToItems(source, [], { fill: '#22c55e' })).toBe(source)
    expect(applyAppearanceToItems(source, ['missing'], { fill: '#22c55e' })).toBe(source)
  })
})
