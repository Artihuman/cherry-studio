import { describe, expect, it } from 'vitest'

import {
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  contentBounds,
  fitViewport,
  viewportDelta,
  viewportPoint,
  zoomPercent,
  zoomViewport
} from '../canvasViewport'

const board = { width: 1200, height: 800 }

describe('canvasViewport', () => {
  it('bounds everything on the board and ignores empty items', () => {
    expect(
      contentBounds({
        ...board,
        items: [
          { x: 100, y: 200, width: 300, height: 100 },
          { x: 50, y: 120, width: 60, height: 40 },
          { x: 900, y: 700, width: 0, height: 0 }
        ]
      })
    ).toEqual({ x: 50, y: 120, width: 350, height: 180 })
    expect(contentBounds({ ...board, items: [] })).toBeUndefined()
  })

  it('fits content into the container aspect so nothing is cropped', () => {
    const fitted = fitViewport({ x: 0, y: 0, width: 400, height: 200 }, { width: 800, height: 400 }, 0)
    expect(fitted.width).toBeCloseTo(400)
    expect(fitted.height).toBeCloseTo(200)
    expect(fitted.x).toBeCloseTo(0)

    // A wide container keeps the full height but widens the viewport instead of cropping.
    const wide = fitViewport({ x: 100, y: 100, width: 200, height: 200 }, { width: 800, height: 200 }, 0)
    expect(wide.height).toBeCloseTo(200)
    expect(wide.width).toBeCloseTo(800)
    expect(wide.y).toBeCloseTo(100)
    expect(wide.x).toBeCloseTo(100 + 100 - 400)
  })

  it('falls back to the content box when the container has no size yet', () => {
    expect(fitViewport({ x: 10, y: 20, width: 100, height: 50 }, { width: 0, height: 0 }, 8)).toEqual({
      x: 2,
      y: 12,
      width: 116,
      height: 66
    })
  })

  it('keeps the board point under the cursor fixed while wheel-zooming', () => {
    const viewport = { x: 0, y: 0, width: 1200, height: 800 }
    const rect = { left: 40, top: 20, width: 600, height: 400 }
    // A deliberately off-centre pointer so a merely centre-preserving formula cannot pass.
    const pointer = { clientX: 490, clientY: 140 }
    const boardPoint = viewportPoint(viewport, rect, pointer.clientX, pointer.clientY)
    expect(boardPoint).toEqual({ x: 900, y: 240 })

    for (const factor of [2, 0.5]) {
      const zoomed = zoomViewport(viewport, factor, boardPoint, board)
      // (1) The same screen pixel still resolves to the same board coordinate after zooming.
      const after = viewportPoint(zoomed, rect, pointer.clientX, pointer.clientY)
      expect(Math.abs(after.x - boardPoint.x)).toBeLessThan(0.5)
      expect(Math.abs(after.y - boardPoint.y)).toBeLessThan(0.5)
      // (2) Inverse projection: the board anchor lands back on the original pointer.
      const screenX = rect.left + ((boardPoint.x - zoomed.x) / zoomed.width) * rect.width
      const screenY = rect.top + ((boardPoint.y - zoomed.y) / zoomed.height) * rect.height
      expect(Math.abs(screenX - pointer.clientX)).toBeLessThan(0.5)
      expect(Math.abs(screenY - pointer.clientY)).toBeLessThan(0.5)
    }

    const zoomedIn = zoomViewport(viewport, 2, boardPoint, board)
    expect(zoomedIn.width).toBe(600)
    expect(zoomedIn.height).toBe(400)
  })

  it('clamps zoom to the supported range instead of zooming past it', () => {
    let viewport = { x: 0, y: 0, width: 1200, height: 800 }
    for (let step = 0; step < 40; step += 1) {
      viewport = zoomViewport(viewport, 2, { x: 0, y: 0 }, board)
    }
    expect(viewport.width).toBeCloseTo(1200 / CANVAS_MAX_ZOOM)
    for (let step = 0; step < 60; step += 1) {
      viewport = zoomViewport(viewport, 0.5, { x: 0, y: 0 }, board)
    }
    expect(viewport.width).toBeCloseTo(1200 / CANVAS_MIN_ZOOM)
  })

  it('reports 100% when the viewport shows the whole board', () => {
    expect(zoomPercent({ x: 0, y: 0, width: 1200, height: 800 }, board)).toBe(100)
    expect(zoomPercent({ x: 0, y: 0, width: 600, height: 400 }, board)).toBe(200)
  })

  it('maps pointer positions and drag deltas through the current zoom', () => {
    const rect = { left: 100, top: 50, width: 600, height: 400 }
    const viewport = { x: 0, y: 0, width: 1200, height: 800 }
    expect(viewportPoint(viewport, rect, 400, 250)).toEqual({ x: 600, y: 400 })
    expect(viewportDelta(viewport, rect, 60, 40)).toEqual({ x: 120, y: 80 })
  })
})
