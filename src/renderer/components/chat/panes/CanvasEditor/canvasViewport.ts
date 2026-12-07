/** Minimum and maximum zoom expressed as a fraction of the board's natural size. */
export const CANVAS_MIN_ZOOM = 0.2
export const CANVAS_MAX_ZOOM = 4

export interface CanvasRect {
  x: number
  y: number
  width: number
  height: number
}

export interface CanvasSize {
  width: number
  height: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Bounding box of everything drawn on the board, or `undefined` for an empty canvas.
 *
 * Frames are skipped: a frame is a container, and fitting one that sits behind its own
 * contents would hide what the user actually wants to look at.
 */
export function contentBounds(
  document: CanvasSize & { items: readonly CanvasRect[] },
  padding = 0
): CanvasRect | undefined {
  const boxes = document.items.filter((item) => item.width > 0 && item.height > 0)
  if (!boxes.length) return undefined
  const left = Math.min(...boxes.map((item) => item.x))
  const top = Math.min(...boxes.map((item) => item.y))
  const right = Math.max(...boxes.map((item) => item.x + item.width))
  const bottom = Math.max(...boxes.map((item) => item.y + item.height))
  return { x: left - padding, y: top - padding, width: right - left + padding * 2, height: bottom - top + padding * 2 }
}

/** Fit `bounds` into `container`, matching the container's aspect so nothing is letterboxed away. */
export function fitViewport(bounds: CanvasRect, container: CanvasSize, padding = 32): CanvasRect {
  const width = Math.max(1, bounds.width + padding * 2)
  const height = Math.max(1, bounds.height + padding * 2)
  if (!(container.width > 0) || !(container.height > 0)) {
    return { x: bounds.x - padding, y: bounds.y - padding, width, height }
  }
  const scale = Math.min(container.width / width, container.height / height)
  const fittedWidth = container.width / scale
  const fittedHeight = container.height / scale
  return {
    x: bounds.x + bounds.width / 2 - fittedWidth / 2,
    y: bounds.y + bounds.height / 2 - fittedHeight / 2,
    width: fittedWidth,
    height: fittedHeight
  }
}

/** Keep the current zoom but centre the viewport on a board rectangle. */
export function centerViewportOn(viewport: CanvasRect, bounds: CanvasRect): CanvasRect {
  return {
    ...viewport,
    x: bounds.x + bounds.width / 2 - viewport.width / 2,
    y: bounds.y + bounds.height / 2 - viewport.height / 2
  }
}

/** The viewport that shows the whole board at 100%. */
export function boardViewport(document: CanvasSize): CanvasRect {
  return { x: 0, y: 0, width: document.width, height: document.height }
}

/** 100% means one board unit per screen pixel, so the board width is the reference. */
export function zoomPercent(viewport: CanvasRect, document: CanvasSize): number {
  if (!(viewport.width > 0)) return 100
  return Math.round((document.width / viewport.width) * 100)
}

/**
 * Zoom by `factor` while keeping the board point under `anchor` where it is.
 *
 * `anchor` is in board coordinates — the caller converts the pointer position first, so the
 * zoom follows the cursor instead of the viewport centre.
 */
export function zoomViewport(
  viewport: CanvasRect,
  factor: number,
  anchor: { x: number; y: number },
  document: CanvasSize
): CanvasRect {
  const minWidth = document.width / CANVAS_MAX_ZOOM
  const maxWidth = document.width / CANVAS_MIN_ZOOM
  const width = clamp(viewport.width / factor, minWidth, maxWidth)
  const scale = width / viewport.width
  return {
    x: anchor.x - (anchor.x - viewport.x) * scale,
    y: anchor.y - (anchor.y - viewport.y) * scale,
    width,
    height: viewport.height * scale
  }
}

/** Convert a pointer position inside the rendered board into board coordinates. */
export function viewportPoint(
  viewport: CanvasRect,
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const width = rect.width || 1
  const height = rect.height || 1
  return {
    x: viewport.x + ((clientX - rect.left) / width) * viewport.width,
    y: viewport.y + ((clientY - rect.top) / height) * viewport.height
  }
}

/** Screen-space delta between two pointer positions, expressed in board units. */
export function viewportDelta(
  viewport: CanvasRect,
  rect: { width: number; height: number },
  dx: number,
  dy: number
): { x: number; y: number } {
  return {
    x: (dx / (rect.width || 1)) * viewport.width,
    y: (dy / (rect.height || 1)) * viewport.height
  }
}
