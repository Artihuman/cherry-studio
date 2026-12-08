/**
 * Maps pointer coordinates from the pane's screen element to device pixels.
 *
 * The screen surface draws the device image with `object-contain`, so the element's box and
 * the drawn picture are not the same rectangle: in fill mode (or after a resize) the box can
 * be wider or taller than the picture and the difference turns into letterbox padding. Using
 * the box directly sends clicks at the padding edge to device coordinates that are outside
 * the panel — the same class of error as a click landing at x=1092 on a 1080-wide device.
 *
 * The mapping is therefore two steps: find the picture rectangle inside the box, then map
 * that rectangle onto the device pixel grid. Points in the padding are rejected instead of
 * clamped, so a mis-aim past the edge is a no-op rather than a tap on the screen border.
 */

export interface Rect {
  width: number
  height: number
  /** DOMRect carries x/y; older shapes and test doubles may only carry left/top. */
  x?: number
  y?: number
  left?: number
  top?: number
}

export interface Size {
  width: number
  height: number
}

export function isUsableSize(size: Size | null | undefined): size is Size {
  return !!size && Number.isFinite(size.width) && Number.isFinite(size.height) && size.width > 0 && size.height > 0
}

function originX(rect: Rect): number {
  if (Number.isFinite(rect.x)) return rect.x as number
  if (Number.isFinite(rect.left)) return rect.left as number
  return 0
}

function originY(rect: Rect): number {
  if (Number.isFinite(rect.y)) return rect.y as number
  if (Number.isFinite(rect.top)) return rect.top as number
  return 0
}

/**
 * The rectangle the picture actually occupies inside `box` under `object-contain`.
 * Falls back to the full box when the content size is not known yet.
 */
export function containedRect(box: Rect, content: Size | null | undefined): Rect {
  if (!isUsableSize(content) || !(box.width > 0) || !(box.height > 0)) return box
  const scale = Math.min(box.width / content.width, box.height / content.height)
  const width = content.width * scale
  const height = content.height * scale
  return {
    x: originX(box) + (box.width - width) / 2,
    y: originY(box) + (box.height - height) / 2,
    width,
    height
  }
}

export interface DeviceMapping {
  x: number
  y: number
}

/**
 * `null` means the pointer was outside the picture (letterbox padding or outside the box),
 * which callers treat as "no input" rather than "tap the nearest edge".
 */
export function clientToDevice(
  clientX: number,
  clientY: number,
  box: Rect,
  content: Size | null | undefined,
  device: Size
): DeviceMapping | null {
  if (!(box.width > 0) || !(box.height > 0) || !isUsableSize(device)) return null
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null

  const picture = containedRect(box, content)
  if (!(picture.width > 0) || !(picture.height > 0)) return null

  const rx = (clientX - originX(picture)) / picture.width
  const ry = (clientY - originY(picture)) / picture.height
  // A pixel of tolerance: a click exactly on the edge is inside, one past it is not.
  if (rx < -0.002 || rx > 1.002 || ry < -0.002 || ry > 1.002) return null

  const clampedX = Math.min(1, Math.max(0, rx))
  const clampedY = Math.min(1, Math.max(0, ry))
  return {
    // Scale by the full device size so the centre stays the centre, then clamp to the last
    // pixel: rounding the ratio straight through produced taps one pixel outside the panel.
    x: Math.min(device.width - 1, Math.max(0, Math.round(clampedX * device.width))),
    y: Math.min(device.height - 1, Math.max(0, Math.round(clampedY * device.height)))
  }
}
