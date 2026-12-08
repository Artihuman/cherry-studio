import { describe, expect, it } from 'vitest'

import { canvasExportName, canvasExportScale, serializeCanvasSvg } from '../canvasExport'

describe('canvasExportScale', () => {
  it('keeps the retina 2x for small boards', () => {
    expect(canvasExportScale(1200, 800)).toBe(2)
    expect(canvasExportScale(960, 540)).toBe(2)
  })

  it('drops to 1x for large boards so the raster stays near screen size', () => {
    expect(canvasExportScale(2400, 900)).toBe(1)
    expect(canvasExportScale(3600, 2000)).toBe(1)
  })

  it('tapers between the two anchors instead of jumping', () => {
    expect(canvasExportScale(1800, 900)).toBe(1.5)
    const mid = canvasExportScale(1500, 900)
    expect(mid).toBeGreaterThan(1)
    expect(mid).toBeLessThan(2)
  })

  it('caps the pixel budget on boards near the schema limit', () => {
    // 10 000 x 10 000 at 1x would allocate 400 MB, so the scale is reduced to the floor.
    expect(canvasExportScale(10_000, 10_000)).toBe(0.5)
    expect(canvasExportScale(6000, 6000)).toBeLessThanOrEqual(1)
  })

  it('falls back to 2x for degenerate input', () => {
    expect(canvasExportScale(0, 0)).toBe(2)
    expect(canvasExportScale(Number.NaN, 800)).toBe(2)
  })
})

describe('canvasExportName', () => {
  it('derives a safe stem from a canvas file name', () => {
    expect(canvasExportName('My Flow Chart.canvas.json', 'png')).toBe('My-Flow-Chart.png')
  })

  it('falls back to a stable name when no path is available', () => {
    expect(canvasExportName(undefined, 'svg')).toBe('canvas.svg')
  })
})

describe('serializeCanvasSvg', () => {
  it('drops editor-only overlays and pins explicit dimensions', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 400 300')
    svg.setAttribute('class', 'h-full w-full')
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    grid.setAttribute('data-canvas-grid', '')
    const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    background.setAttribute('data-canvas-background', '')
    const shape = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    shape.setAttribute('x', '10')
    svg.append(grid, background, shape)

    const markup = serializeCanvasSvg(svg, 400, 300)
    expect(markup).toContain('width="400"')
    expect(markup).toContain('height="300"')
    expect(markup).toContain('viewBox="0 0 400 300"')
    expect(markup).not.toContain('data-canvas-grid')
    expect(markup).not.toContain('data-canvas-background')
    expect(markup).not.toContain('class=')
    expect(markup).toContain('<rect x="10"')
  })

  it('does not mutate the live editor DOM', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    const grid = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    grid.setAttribute('data-canvas-grid', '')
    svg.append(grid)

    serializeCanvasSvg(svg, 100, 100)
    expect(svg.querySelector('[data-canvas-grid]')).not.toBeNull()
  })
})
