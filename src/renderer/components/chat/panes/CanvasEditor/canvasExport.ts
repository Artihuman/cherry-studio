import { CANVAS_FILE_SUFFIX } from '@shared/types/canvas'

/**
 * Serialize the already-rendered board SVG. Using the live DOM (rather than rebuilding markup)
 * keeps media blob URLs and measured text layout intact.
 */
export function serializeCanvasSvg(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))
  clone.removeAttribute('class')
  // Editor-only affordances must not leak into the exported artwork.
  clone.querySelectorAll('[data-canvas-grid], [data-canvas-background], [data-canvas-selection]').forEach((node) => {
    node.remove()
  })
  clone.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove())
  return new XMLSerializer().serializeToString(clone)
}

/**
 * Export resolution policy.
 *
 * A 2x raster of a large board is where the export memory peak comes from: a 500-item
 * board can easily be 2400px wide, and 2x on top of that allocates ~4x the pixels of the
 * board on every export. Small boards keep the retina 2x, large boards fall back to 1x so
 * the raster stays around the on-screen size, and the pixel budget is the final guard for
 * boards near the 10 000px schema limit.
 */
export const CANVAS_EXPORT_SCALE_SMALL_MAX = 1200
export const CANVAS_EXPORT_SCALE_LARGE_MIN = 2400
export const CANVAS_EXPORT_SCALE_SMALL = 2
export const CANVAS_EXPORT_SCALE_LARGE = 1
/** ~24 MP ≈ 96 MB of RGBA, the ceiling a single export may allocate. */
export const CANVAS_EXPORT_MAX_PIXELS = 24_000_000
export const CANVAS_EXPORT_MIN_SCALE = 0.5

function roundScale(value: number): number {
  return Math.round(value * 100) / 100
}

function baseExportScale(size: number): number {
  if (!Number.isFinite(size) || size <= CANVAS_EXPORT_SCALE_SMALL_MAX) return CANVAS_EXPORT_SCALE_SMALL
  if (size >= CANVAS_EXPORT_SCALE_LARGE_MIN) return CANVAS_EXPORT_SCALE_LARGE
  // Between the two anchors the scale tapers linearly, so a mid-size board is not
  // forced onto either extreme.
  const ratio = (size - CANVAS_EXPORT_SCALE_SMALL_MAX) / (CANVAS_EXPORT_SCALE_LARGE_MIN - CANVAS_EXPORT_SCALE_SMALL_MAX)
  return roundScale(CANVAS_EXPORT_SCALE_SMALL - ratio * (CANVAS_EXPORT_SCALE_SMALL - CANVAS_EXPORT_SCALE_LARGE))
}

/**
 * Pick the raster scale for a board: 2x up to 1200px, tapering to 1x from 2400px, then
 * capped by {@link CANVAS_EXPORT_MAX_PIXELS} and floored at {@link CANVAS_EXPORT_MIN_SCALE}.
 */
export function canvasExportScale(width: number, height: number): number {
  const size = Math.max(Math.abs(width), Math.abs(height))
  const base = baseExportScale(size)
  const pixels = Math.abs(width) * Math.abs(height)
  if (!Number.isFinite(pixels) || pixels <= 0) return base
  const budget = Math.sqrt(CANVAS_EXPORT_MAX_PIXELS / pixels)
  if (!Number.isFinite(budget)) return base
  return roundScale(Math.max(CANVAS_EXPORT_MIN_SCALE, Math.min(base, budget)))
}

function resolveExportScale(width: number, height: number, scale: number | undefined): number {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0 ? scale : canvasExportScale(width, height)
}

export async function renderCanvasPng(
  svg: SVGSVGElement,
  width: number,
  height: number,
  scale?: number
): Promise<Blob> {
  const effectiveScale = resolveExportScale(width, height, scale)
  const markup = serializeCanvasSvg(svg, width, height)
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const image = new Image()
    image.decoding = 'sync'
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Failed to rasterize canvas SVG'))
      image.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * effectiveScale))
    canvas.height = Math.max(1, Math.round(height * effectiveScale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D context unavailable')
    context.scale(effectiveScale, effectiveScale)
    context.drawImage(image, 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode canvas PNG'))), 'image/png')
    })
  } finally {
    // The rasterized bitmap is detached from the blob URL, so it can be released as soon
    // as the draw finished — the `finally` also covers the load/encode failure paths.
    URL.revokeObjectURL(url)
  }
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  // Revoking synchronously can cancel the download in some Chromium builds.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** Derive a safe, human-readable filename from the canvas document path. */
export function canvasExportName(relativePath: string | undefined, extension: 'png' | 'svg'): string {
  const base = relativePath
    ?.split(/[\\/]/)
    .pop()
    ?.replace(new RegExp(`${CANVAS_FILE_SUFFIX}$`, 'i'), '')
  const safe = base?.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-|-$/g, '')
  return `${safe || 'canvas'}.${extension}`
}

export async function exportCanvas(
  svg: SVGSVGElement,
  document: { width: number; height: number },
  relativePath: string | undefined,
  format: 'png' | 'svg'
): Promise<void> {
  if (format === 'svg') {
    const markup = serializeCanvasSvg(svg, document.width, document.height)
    downloadBlob(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }), canvasExportName(relativePath, 'svg'))
    return
  }
  const png = await renderCanvasPng(svg, document.width, document.height)
  downloadBlob(png, canvasExportName(relativePath, 'png'))
}
