import { describe, expect, it } from 'vitest'

import { canvasExportName, serializeCanvasSvg } from '../canvasExport'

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
