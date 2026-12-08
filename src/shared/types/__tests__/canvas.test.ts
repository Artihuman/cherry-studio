import { describe, expect, it } from 'vitest'

import {
  applyCanvasOperations,
  CanvasDocumentSchema,
  CanvasPatchOperationSchema,
  CANVAS_MAX_ITEMS,
  CANVAS_SCHEMA_VERSION,
  createEmptyCanvasDocument,
  describeCanvasParseFailure,
  MAX_OPS_PER_PATCH,
  migrateCanvasDocument,
  parseCanvasDocument,
  type CanvasDocument
} from '../canvas'

function rawDocument(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'cherry-canvas',
    schemaVersion: 2,
    revision: 3,
    width: 1200,
    height: 800,
    items: [],
    ...overrides
  }
}

function parsedDocument(overrides: Record<string, unknown> = {}): CanvasDocument {
  const parsed = CanvasDocumentSchema.safeParse(rawDocument(overrides))
  if (!parsed.success) throw new Error(parsed.error.message)
  return parsed.data
}

describe('schema version migration', () => {
  it('reports the current schema version', () => {
    expect(CANVAS_SCHEMA_VERSION).toBe(2)
    expect(createEmptyCanvasDocument().schemaVersion).toBe(2)
  })

  it('upgrades a v1 document without losing any field', () => {
    const v1 = rawDocument({
      schemaVersion: 1,
      revision: 7,
      items: [
        {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 10,
          y: 20,
          width: 100,
          height: 60,
          text: 'A'
        },
        {
          id: 'a2',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 200,
          y: 20,
          width: 100,
          height: 60,
          text: 'A2'
        },
        { id: 'edge', type: 'connector', fromId: 'a', toId: 'a2', style: 'arrow' }
      ]
    })

    const result = parseCanvasDocument(JSON.stringify(v1))

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.document.schemaVersion).toBe(2)
    expect(result.document.revision).toBe(7)
    expect(result.document.width).toBe(1200)
    expect(result.document.height).toBe(800)
    expect(result.document.items).toEqual(v1.items)
  })

  it('is idempotent for both v1 and v2 documents', () => {
    const v1 = rawDocument({ schemaVersion: 1, revision: 5 })
    const once = migrateCanvasDocument(v1)
    const twice = migrateCanvasDocument(once)

    expect(once).toEqual(twice)
    expect(twice).not.toBe(v1)
    expect(v1.schemaVersion).toBe(1)
    expect(migrateCanvasDocument(once)).toBe(once)

    const v2 = rawDocument()
    expect(migrateCanvasDocument(v2)).toBe(v2)
  })

  it('parses a v2 document and keeps non-v1 versions invalid', () => {
    expect(parseCanvasDocument(JSON.stringify(rawDocument()))).toMatchObject({ ok: true })

    const future = parseCanvasDocument(JSON.stringify(rawDocument({ schemaVersion: 3 })))
    expect(future).toMatchObject({ ok: false, reason: 'invalid-document' })
  })
})

describe('appearance', () => {
  it('accepts the full optional visual palette on items and connectors', () => {
    const appearance = {
      fill: '#12abCD',
      stroke: '#000000',
      strokeWidth: 8,
      fontSize: 72,
      fontColor: '#ffffff',
      opacity: 1
    }
    const document = rawDocument({
      items: [
        { id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 100, appearance },
        {
          id: 'edge',
          type: 'connector',
          fromId: 'box',
          toId: 'box2',
          style: 'line',
          appearance: { opacity: 0 }
        },
        { id: 'box2', type: 'rectangle', x: 200, y: 0, width: 100, height: 100 }
      ]
    })

    const parsed = CanvasDocumentSchema.safeParse(document)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.items[0]).toMatchObject({ appearance })
    expect(parsed.data.items[1]).toMatchObject({ appearance: { opacity: 0 }, style: 'line' })
  })

  it('rejects out-of-range and malformed visual values', () => {
    const base = { id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }
    for (const appearance of [
      { opacity: 2 },
      { opacity: -0.1 },
      { fontSize: 100 },
      { strokeWidth: 9 },
      { fill: 'red' },
      { fontColor: '#12345' }
    ]) {
      const parsed = CanvasDocumentSchema.safeParse(rawDocument({ items: [{ ...base, appearance }] }))
      expect(parsed.success, JSON.stringify(appearance)).toBe(false)
    }
  })

  it('keeps connector.style limited to arrow and line', () => {
    const endpoints = [
      { id: 'a', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 },
      { id: 'b', type: 'rectangle', x: 200, y: 0, width: 100, height: 100 }
    ]
    const connector = {
      id: 'edge',
      type: 'connector',
      fromId: 'a',
      toId: 'b',
      style: 'dashed',
      appearance: { fill: '#aabbcc' }
    }
    expect(CanvasDocumentSchema.safeParse(rawDocument({ items: [...endpoints, connector] })).success).toBe(false)
    expect(
      CanvasDocumentSchema.safeParse(rawDocument({ items: [...endpoints, { ...connector, style: 'arrow' }] })).success
    ).toBe(true)
  })

  it('writes appearance through a patch and reports bad values in plain language', () => {
    const source = parsedDocument({
      items: [
        {
          id: 'a',
          type: 'node',
          variant: 'flowchart',
          shape: 'rectangle',
          x: 0,
          y: 0,
          width: 100,
          height: 60,
          text: 'A'
        },
        {
          id: 'b',
          type: 'node',
          variant: 'action',
          shape: 'rectangle',
          x: 200,
          y: 0,
          width: 100,
          height: 60,
          text: 'B'
        },
        { id: 'edge', type: 'connector', fromId: 'a', toId: 'b', style: 'arrow' }
      ]
    })

    expect(
      CanvasPatchOperationSchema.safeParse({ op: 'update', id: 'edge', patch: { appearance: { opacity: 0.5 } } })
        .success
    ).toBe(true)

    const patched = applyCanvasOperations(source, [
      { op: 'update', id: 'edge', patch: { appearance: { strokeWidth: 2, fontColor: '#010203' } } }
    ])
    expect(patched.items.find((item) => item.id === 'edge')).toMatchObject({
      appearance: { strokeWidth: 2, fontColor: '#010203' }
    })
    expect(source.items.find((item) => item.id === 'edge')).not.toHaveProperty('appearance')

    const illegal = { op: 'update', id: 'edge', patch: { appearance: { opacity: 2 } } } as never
    expect(() => applyCanvasOperations(source, [illegal])).toThrow(/Invalid appearance on edge/u)
    expect(() => applyCanvasOperations(source, [illegal])).toThrow(/opacity must be between 0 and 1/u)
    try {
      applyCanvasOperations(source, [illegal])
    } catch (error) {
      const message = (error as Error).message
      expect(message).not.toContain('"code"')
      expect(message).not.toContain('ZodError')
    }
  })
})

describe('workflow semantics', () => {
  it('accepts every workflow node variant', () => {
    const variants = ['flowchart', 'mindmap', 'trigger', 'action', 'condition', 'media', 'data'] as const
    const items = variants.map((variant, index) => ({
      id: variant,
      type: 'node',
      variant,
      shape: 'rectangle',
      x: index * 120,
      y: 0,
      width: 100,
      height: 60,
      text: variant
    }))
    const parsed = CanvasDocumentSchema.safeParse(rawDocument({ width: 1200, items }))
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.items.map((item) => (item.type === 'node' ? item.variant : ''))).toEqual(variants)
  })

  it('allows a connector to reference image and video items', () => {
    const source = parsedDocument({
      items: [
        { id: 'img', type: 'image', x: 0, y: 0, width: 100, height: 100, relativePath: '.canvas-assets/a.png' },
        { id: 'vid', type: 'video', x: 200, y: 0, width: 100, height: 100, relativePath: '.canvas-assets/b.mp4' }
      ]
    })
    const edge = { id: 'edge', type: 'connector', fromId: 'img', toId: 'vid', style: 'arrow' } as const
    expect(CanvasDocumentSchema.safeParse({ ...source, items: [...source.items, edge] }).success).toBe(true)
    expect(applyCanvasOperations(source, [{ op: 'add', item: edge }]).items).toHaveLength(3)
  })

  it('still rejects connectors with a missing or identical endpoint', () => {
    const node = {
      id: 'a',
      type: 'node',
      variant: 'flowchart',
      shape: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      text: 'A'
    }
    for (const endpoints of [
      { fromId: 'a', toId: 'a' },
      { fromId: 'a', toId: 'ghost' }
    ]) {
      const parsed = CanvasDocumentSchema.safeParse(
        rawDocument({ items: [node, { id: 'edge', type: 'connector', style: 'arrow', ...endpoints }] })
      )
      expect(parsed.success).toBe(false)
    }
  })

  it('parses media timeline segments and accepts media without them', () => {
    const withSegments = rawDocument({
      items: [
        {
          id: 'clip',
          type: 'video',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          relativePath: '.canvas-assets/a.mp4',
          segments: [
            { start: 0, end: 3, label: 'intro' },
            { start: 3, end: 8 }
          ]
        },
        { id: 'old', type: 'audio', x: 200, y: 0, width: 100, height: 100, relativePath: '.canvas-assets/b.mp3' }
      ]
    })
    const parsed = CanvasDocumentSchema.safeParse(withSegments)
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.items[0]).toMatchObject({
      segments: [
        { start: 0, end: 3, label: 'intro' },
        { start: 3, end: 8 }
      ]
    })
    expect(parsed.data.items[1]).not.toHaveProperty('segments')

    const tooMany = Array.from({ length: 21 }, (_, index) => ({ start: index, end: index + 1 }))
    expect(
      CanvasDocumentSchema.safeParse(
        rawDocument({
          items: [
            {
              id: 'clip',
              type: 'video',
              x: 0,
              y: 0,
              width: 100,
              height: 100,
              relativePath: '.canvas-assets/a.mp4',
              segments: tooMany
            }
          ]
        })
      ).success
    ).toBe(false)
  })
})

describe('operation limits', () => {
  it('reports the item limit in plain language instead of a Zod error', () => {
    const items = Array.from({ length: CANVAS_MAX_ITEMS }, (_, index) => ({
      id: `item-${index}`,
      type: 'rectangle',
      x: 0,
      y: 0,
      width: 10,
      height: 10
    }))
    const source = parsedDocument({ items })
    const add = {
      op: 'add',
      item: { id: 'one-too-many', type: 'rectangle', x: 20, y: 0, width: 10, height: 10 }
    } as const

    expect(() => applyCanvasOperations(source, [add])).toThrow(/at most 500 items/u)
    try {
      applyCanvasOperations(source, [add])
    } catch (error) {
      expect((error as Error).message).not.toContain('ZodError')
      expect((error as Error).message).not.toContain('"code"')
    }
  })

  it('reports an over-large patch batch in plain language', () => {
    const operations = Array.from({ length: MAX_OPS_PER_PATCH + 1 }, (_, index) => ({
      op: 'remove',
      id: `missing-${index}`
    })) as never[]
    expect(() => applyCanvasOperations(createEmptyCanvasDocument(), operations)).toThrow(/at most 100 operations/u)
  })
})

describe('describeCanvasParseFailure', () => {
  it('explains a JSON syntax failure in one sentence', () => {
    const result = parseCanvasDocument('not json at all')

    expect(result.ok).toBe(false)
    const message = describeCanvasParseFailure(result)
    expect(message).toContain('not valid JSON')
    // A blob would start with the bracket that opens the array/object.
    expect(message).not.toMatch(/^\s*[[{]/)
  })

  it('explains a document violation without leaking the Zod issues JSON', () => {
    const result = parseCanvasDocument(
      JSON.stringify(
        rawDocument({
          items: [
            { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
            { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }
          ]
        })
      )
    )

    expect(result.ok).toBe(false)
    const message = describeCanvasParseFailure(result)
    expect(message).toContain('invalid')
    expect(message).toContain('Canvas item id must be unique')
    // The raw Zod issue array would carry these markers and open with a bracket.
    expect(message).not.toContain('"code"')
    expect(message).not.toContain('"path"')
    expect(message).not.toContain('[')
    expect(message).not.toContain('{')
  })

  it('passes a valid document through', () => {
    const result = parseCanvasDocument(JSON.stringify(rawDocument()))

    expect(result.ok).toBe(true)
    expect(describeCanvasParseFailure(result)).toBe('Canvas document is valid.')
  })
})
