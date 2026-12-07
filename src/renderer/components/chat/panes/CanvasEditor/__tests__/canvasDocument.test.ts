import { describe, expect, it } from 'vitest'

import {
  applyCanvasOperations,
  CANVAS_MAX_ITEMS,
  createEmptyCanvasDocument,
  duplicateCanvasItem,
  moveCanvasItem,
  nudgeCanvasItem,
  parseCanvasDocument,
  reorderCanvasItem,
  resizeCanvasItem,
  serializeCanvasDocument
} from '../canvasDocument'

describe('canvasDocument', () => {
  it('round-trips the current schema and rejects unsupported documents', () => {
    const document = createEmptyCanvasDocument()

    expect(parseCanvasDocument(serializeCanvasDocument(document))).toEqual({ ok: true, document })
    expect(parseCanvasDocument('{')).toMatchObject({ ok: false, reason: 'invalid-json' })
    expect(parseCanvasDocument(JSON.stringify({ ...document, schemaVersion: 2 }))).toMatchObject({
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
      { op: 'add', item: { id: 'a', type: 'node', variant: 'flowchart', shape: 'rectangle', text: 'A', x: 20, y: 20, width: 100, height: 60 } },
      { op: 'add', item: { id: 'b', type: 'node', variant: 'flowchart', shape: 'rectangle', text: 'B', x: 200, y: 20, width: 100, height: 60 } },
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
