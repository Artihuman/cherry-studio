import { describe, expect, it } from 'vitest'

import {
  applyCanvasOperations,
  createEmptyCanvasDocument,
  moveCanvasItem,
  parseCanvasDocument,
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
})
