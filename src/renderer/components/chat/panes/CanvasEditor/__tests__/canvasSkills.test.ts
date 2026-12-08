import { describe, expect, it } from 'vitest'

import {
  CanvasDocumentSchema,
  createEmptyCanvasDocument,
  type CanvasDocument,
  type CanvasItem
} from '@shared/types/canvas'

import { buildCanvasSkill, CANVAS_SKILLS, type CanvasSkillParams } from '../canvasSkills'

const BOARD: CanvasDocument = { ...createEmptyCanvasDocument(), width: 1440, height: 900 }

/** Matches the schema's `#RRGGBB` requirement exactly. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

function build(id: string, params: CanvasSkillParams = {}): CanvasItem[] {
  const items = buildCanvasSkill(id, BOARD, params)
  expect(items).not.toBeNull()
  return items ?? []
}

function expectSchemaValid(items: CanvasItem[], document: CanvasDocument = BOARD): void {
  const parsed = CanvasDocumentSchema.safeParse({ ...document, items })
  expect(parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)).toEqual(
    []
  )

  const ids = items.map((item) => item.id)
  expect(new Set(ids).size).toBe(ids.length)
  for (const item of items) {
    expect(item.type).not.toBe('connector')
    if (item.type === 'connector') continue
    expect(item.x).toBeGreaterThanOrEqual(0)
    expect(item.y).toBeGreaterThanOrEqual(0)
    expect(item.x + item.width).toBeLessThanOrEqual(document.width)
    expect(item.y + item.height).toBeLessThanOrEqual(document.height)
  }
}

function overlaps(a: CanvasItem, b: CanvasItem): boolean {
  if (a.type === 'connector' || b.type === 'connector') return false
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

describe('canvasSkills', () => {
  it('registers exactly the five canvas recipes', () => {
    expect(CANVAS_SKILLS.map((skill) => skill.id)).toEqual([
      'grid-comic',
      'poster',
      'xiaohongshu',
      'svg-illustration',
      'image-edit'
    ])
  })

  const paramsById: Record<string, CanvasSkillParams> = {
    'grid-comic': { columns: 6, title: 'Comic', body: 'Panel', assets: ['.canvas-assets/panel.png'] },
    poster: { title: 'Launch', body: 'A subtitle', assets: ['.canvas-assets/hero.png'] },
    xiaohongshu: { title: 'Note', body: 'Body copy', assets: ['.canvas-assets/cover.png'] },
    'svg-illustration': { prompt: 'A flowchart', assets: ['.canvas-assets/flow.svg'] },
    'image-edit': { prompt: 'Softer light', style: 'stylize', assets: ['.canvas-assets/source.png'] }
  }

  it.each(CANVAS_SKILLS.map((skill) => skill.id))('%s produces schema-valid items', (id) => {
    const items = build(id, paramsById[id])

    expect(items.length).toBeGreaterThan(0)
    expectSchemaValid(items)
  })

  it.each([4, 6, 9])('grid-comic with %i cells is uniform, non-overlapping and inside the board', (columns) => {
    const items = build('grid-comic', { columns, title: 'Comic', body: 'Panel' })
    const frames = items.filter((item) => item.type === 'frame')

    expect(frames).toHaveLength(columns)
    expect(new Set(frames.map((frame) => (frame.type === 'frame' ? `${frame.width}x${frame.height}` : ''))).size).toBe(
      1
    )
    for (let index = 0; index < frames.length; index += 1) {
      for (let other = index + 1; other < frames.length; other += 1) {
        expect(overlaps(frames[index], frames[other])).toBe(false)
      }
    }
    expectSchemaValid(items)
  })

  it('falls back to four cells and placeholder assets for invalid inputs', () => {
    const items = build('grid-comic', { columns: 7, assets: ['artifact://not-a-path', '/absolute.png'] })
    const frames = items.filter((item) => item.type === 'frame')

    expect(frames).toHaveLength(4)
    expectSchemaValid(items)
  })

  it('builds a poster as one frame, one hero image and two text layers', () => {
    const items = build('poster', { title: 'Launch', body: 'Subtitle' })

    expect(items.filter((item) => item.type === 'frame')).toHaveLength(1)
    expect(items.filter((item) => item.type === 'image')).toHaveLength(1)
    expect(items.filter((item) => item.type === 'text')).toHaveLength(2)
    expectSchemaValid(items)
  })

  it('builds a xiaohongshu cover and paged notes with title, body and image per page', () => {
    const items = build('xiaohongshu', { title: 'Note', body: 'Copy' })
    const frames = items.filter((item) => item.type === 'frame')
    const texts = items.filter((item) => item.type === 'text')
    const images = items.filter((item) => item.type === 'image')

    expect(frames.length).toBeGreaterThanOrEqual(3)
    expect(texts).toHaveLength(frames.length * 2)
    expect(images).toHaveLength(frames.length)
    expectSchemaValid(items)
  })

  it('builds SVG and image-edit recipes without assets', () => {
    for (const id of ['svg-illustration', 'image-edit']) {
      const items = build(id, { prompt: 'Describe it' })
      expect(items.length).toBe(2)
      expectSchemaValid(items)
    }
  })

  it('returns null for an unknown skill id', () => {
    expect(buildCanvasSkill('unknown', BOARD, {})).toBeNull()
  })

  it('keeps every recipe valid on a small board without params', () => {
    const smallBoard: CanvasDocument = { ...createEmptyCanvasDocument(), width: 64, height: 64 }
    for (const skill of CANVAS_SKILLS) {
      const items = skill.build(smallBoard, {})
      expectSchemaValid(items, smallBoard)
    }
  })

  it.each(CANVAS_SKILLS.map((skill) => skill.id))('%s ships a schema-valid appearance on every item', (id) => {
    const items = build(id, paramsById[id])

    for (const item of items) {
      expect(item.appearance).toBeDefined()
      const appearance = item.appearance ?? {}
      if (appearance.fill !== undefined) expect(appearance.fill).toMatch(HEX_COLOR)
      if (appearance.stroke !== undefined) expect(appearance.stroke).toMatch(HEX_COLOR)
      if (appearance.fontColor !== undefined) expect(appearance.fontColor).toMatch(HEX_COLOR)
      if (appearance.strokeWidth !== undefined) {
        expect(appearance.strokeWidth).toBeGreaterThanOrEqual(0.5)
        expect(appearance.strokeWidth).toBeLessThanOrEqual(8)
      }
      if (appearance.fontSize !== undefined) {
        expect(appearance.fontSize).toBeGreaterThanOrEqual(8)
        expect(appearance.fontSize).toBeLessThanOrEqual(72)
      }
      if (appearance.opacity !== undefined) {
        expect(appearance.opacity).toBeGreaterThanOrEqual(0)
        expect(appearance.opacity).toBeLessThanOrEqual(1)
      }
    }
    // The appearance must survive a real schema round-trip, not just look plausible.
    expectSchemaValid(items)
  })

  it('gives frames a pale surface and media slots a hairline border', () => {
    const items = build('poster', { title: 'Launch', body: 'Subtitle' })

    for (const frame of items.filter((item) => item.type === 'frame')) {
      expect(frame.appearance).toMatchObject({ fill: '#f8fafc', stroke: '#cbd5e1', strokeWidth: 1 })
    }
    for (const image of items.filter((item) => item.type === 'image')) {
      expect(image.appearance).toMatchObject({ stroke: '#cbd5e1', strokeWidth: 1 })
    }
  })

  it('sizes the poster headline above the subtitle', () => {
    const items = build('poster', { title: 'Launch', body: 'Subtitle' })
    const texts = items.filter((item) => item.type === 'text')
    const [title, subtitle] = texts

    expect(title.appearance?.fontSize).toBeGreaterThan(subtitle.appearance?.fontSize ?? 0)
    expect(title.appearance?.fontColor).toBe('#0f172a')
  })
})
