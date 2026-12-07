import { describe, expect, it } from 'vitest'

import { CANVAS_SNAP_THRESHOLD, snapCanvasRect } from '../canvasSnap'

const anchored = { x: 100, y: 100, width: 200, height: 100 }

describe('snapCanvasRect', () => {
  it('aligns left edges that are within the threshold and reports the guide', () => {
    const result = snapCanvasRect({ x: 104, y: 400, width: 200, height: 100 }, [anchored])
    expect(result.x).toBe(100)
    // The vertical guide spans both boxes so the user sees what it lined up with.
    expect(result.guides).toEqual([{ axis: 'x', position: 100, start: 100, end: 500 }])
  })

  it('aligns centres even when no edge matches', () => {
    const result = snapCanvasRect({ x: 0, y: 400, width: 400, height: 100 }, [anchored])
    // Centres are 200 and 200, so x stays put and only the guide is produced.
    expect(result.x).toBe(0)
    expect(result.guides).toEqual([{ axis: 'x', position: 200, start: 100, end: 500 }])
  })

  it('leaves the box alone when nothing is close enough', () => {
    const result = snapCanvasRect(
      { x: 100 + CANVAS_SNAP_THRESHOLD + 1, y: 100 + CANVAS_SNAP_THRESHOLD + 1, width: 200, height: 100 },
      [anchored]
    )
    expect(result.x).toBe(100 + CANVAS_SNAP_THRESHOLD + 1)
    expect(result.y).toBe(100 + CANVAS_SNAP_THRESHOLD + 1)
    expect(result.guides).toEqual([])
  })

  it('snaps both axes at once and ignores degenerate boxes', () => {
    const result = snapCanvasRect({ x: 302, y: 98, width: 200, height: 100 }, [
      anchored,
      { x: 0, y: 0, width: 0, height: 0 }
    ])
    // Right edge 502 is far from 300, but the left edge 302 snaps to the anchor's right edge 300.
    expect(result.x).toBe(300)
    expect(result.y).toBe(100)
    expect(result.guides.map((guide) => guide.axis)).toEqual(['x', 'y'])
  })
})
