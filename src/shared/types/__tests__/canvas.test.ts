import { describe, expect, it } from 'vitest'

import { describeCanvasParseFailure, parseCanvasDocument } from '../canvas'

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
      JSON.stringify({
        kind: 'cherry-canvas',
        schemaVersion: 1,
        revision: 0,
        width: 1200,
        height: 800,
        items: [
          { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
          { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }
        ]
      })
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
    const result = parseCanvasDocument(
      JSON.stringify({
        kind: 'cherry-canvas',
        schemaVersion: 1,
        revision: 0,
        width: 1200,
        height: 800,
        items: []
      })
    )

    expect(result.ok).toBe(true)
    expect(describeCanvasParseFailure(result)).toBe('Canvas document is valid.')
  })
})
