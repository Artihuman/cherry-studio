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

export async function renderCanvasPng(svg: SVGSVGElement, width: number, height: number, scale = 2): Promise<Blob> {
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
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas 2D context unavailable')
    context.scale(scale, scale)
    context.drawImage(image, 0, 0, width, height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode canvas PNG'))), 'image/png')
    })
  } finally {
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
