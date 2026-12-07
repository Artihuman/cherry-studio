import type { CanvasRect } from './canvasViewport'

/** How close two edges must be before they are treated as aligned. */
export const CANVAS_SNAP_THRESHOLD = 6

export interface CanvasSnapGuide {
  axis: 'x' | 'y'
  position: number
  start: number
  end: number
}

export interface CanvasSnapResult {
  x: number
  y: number
  guides: CanvasSnapGuide[]
}

const X_EDGES = (rect: CanvasRect) => [rect.x, rect.x + rect.width / 2, rect.x + rect.width]
const Y_EDGES = (rect: CanvasRect) => [rect.y, rect.y + rect.height / 2, rect.y + rect.height]

interface Match {
  delta: number
  position: number
  other: CanvasRect
}

function closest(rect: CanvasRect, others: readonly CanvasRect[], axis: 'x' | 'y'): Match | undefined {
  const own = axis === 'x' ? X_EDGES(rect) : Y_EDGES(rect)
  let best: Match | undefined
  for (const other of others) {
    const target = axis === 'x' ? X_EDGES(other) : Y_EDGES(other)
    for (const mine of own) {
      for (const theirs of target) {
        const delta = theirs - mine
        if (Math.abs(delta) > CANVAS_SNAP_THRESHOLD) continue
        if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { delta, position: theirs, other }
      }
    }
  }
  return best
}

function guideFor(rect: CanvasRect, match: Match, axis: 'x' | 'y'): CanvasSnapGuide {
  return axis === 'x'
    ? {
        axis,
        position: match.position,
        start: Math.min(rect.y, match.other.y),
        end: Math.max(rect.y + rect.height, match.other.y + match.other.height)
      }
    : {
        axis,
        position: match.position,
        start: Math.min(rect.x, match.other.x),
        end: Math.max(rect.x + rect.width, match.other.x + match.other.width)
      }
}

/**
 * Snap a dragged box to the other items' edges and centres.
 *
 * Alignment only: a grid step would silently fight a user placing something by hand, while
 * an alignment guide explains itself and can be broken by dragging further away.
 */
export function snapCanvasRect(rect: CanvasRect, others: readonly CanvasRect[]): CanvasSnapResult {
  const candidates = others.filter((other) => other.width > 0 && other.height > 0)
  const matchX = closest(rect, candidates, 'x')
  const matchY = closest(rect, candidates, 'y')
  const guides: CanvasSnapGuide[] = []
  if (matchX) guides.push(guideFor(rect, matchX, 'x'))
  if (matchY) guides.push(guideFor(rect, matchY, 'y'))
  return {
    x: matchX ? rect.x + matchX.delta : rect.x,
    y: matchY ? rect.y + matchY.delta : rect.y,
    guides
  }
}
