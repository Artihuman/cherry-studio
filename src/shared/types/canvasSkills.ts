/**
 * Canvas skill recipes — pure layout templates shared by the Editor toolbar and the
 * main-process Agent tool (`canvas` → `action: 'skill'`).
 *
 * Lives in `@shared` because both processes must produce byte-identical layouts: the
 * renderer sidebar and the Agent cannot import each other (main is lint-banned from
 * renderer code, and the main bundle has no `@renderer` alias), so a private copy in
 * either layer would silently drift.
 *
 * Every recipe is side-effect free: it only reads the document's board size and returns
 * items for the caller to insert. Ids come from the global `crypto.randomUUID()`.
 */

import {
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  createFrameItem,
  createImageItem,
  createSvgItem,
  createTextItem,
  type CanvasAppearance,
  type CanvasDocument,
  type CanvasItem
} from './canvasDocument'

/** Parameters accepted by every canvas skill recipe. */
export interface CanvasSkillParams {
  /** Number of comic cells: 4, 6 or 9. Invalid values fall back to 4. */
  columns?: number
  /** Headline / cover title. */
  title?: string
  /** Body copy used by captions and page text. */
  body?: string
  /** Generation or illustration description. */
  prompt?: string
  /** Visual style hint passed through to downstream image engines. */
  style?: string
  /** Workspace-relative asset paths (image extensions for images, .svg for SVG skills). */
  assets?: string[]
}

/**
 * A lightweight, side-effect-free canvas layout recipe.
 * `build` only creates items; callers insert them into the document.
 */
export interface CanvasSkill {
  id: string
  name: string
  description: string
  kind: 'grid' | 'poster' | 'social' | 'svg' | 'image-edit'
  build: (document: CanvasDocument, params: CanvasSkillParams) => CanvasItem[]
}

type FrameItem = Extract<CanvasItem, { type: 'frame' }>
type PositionedCanvasItem = Exclude<CanvasItem, { type: 'connector' }>

interface Box {
  x: number
  y: number
  width: number
  height: number
}

const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] as const
const SVG_EXTENSIONS = ['svg'] as const

/**
 * Placeholder paths are schema-valid workspace-relative paths, not Artifact ids.
 * The Editor/Agent layer must replace them with paths returned by importImage/importSvg.
 */
const PLACEHOLDER_IMAGE_PATH = '.canvas-assets/templates/placeholder.png'
const PLACEHOLDER_SVG_PATH = '.canvas-assets/templates/placeholder.svg'

const GRID_SHAPES: Readonly<Record<number, { columns: number; rows: number }>> = {
  4: { columns: 2, rows: 2 },
  6: { columns: 3, rows: 2 },
  9: { columns: 3, rows: 3 }
}

/* -------------------------------------------------------------------------- */
/* Visual defaults                                                             */
/*                                                                             */
/* Templates ship with a light, paper-like look instead of raw black outlines,  */
/* so a freshly composed board reads as a finished layout. Every value is      */
/* inside the v2 `appearance` schema: #RRGGBB hex, strokeWidth 0.5-8,          */
/* fontSize 8-72, opacity 0-1.                                                 */
/* -------------------------------------------------------------------------- */

/** A frame reads as a card: pale surface, hairline border. */
const FRAME_APPEARANCE: CanvasAppearance = { fill: '#f8fafc', stroke: '#cbd5e1', strokeWidth: 1 }
/** Media slots share the frame's hairline so mixed layouts stay coherent. */
const MEDIA_APPEARANCE: CanvasAppearance = { stroke: '#cbd5e1', strokeWidth: 1 }
const TITLE_COLOR = '#0f172a'
const BODY_COLOR = '#475569'
const CAPTION_COLOR = '#334155'

/**
 * Text appearance sized from the box the recipe reserved.
 *
 * The result is clamped into the schema's 8-72 fontSize window, so even a 64px board
 * still produces a valid document.
 */
function textAppearance(fontSize: number, fontColor: string = BODY_COLOR): CanvasAppearance {
  return { fontSize: clamp(Math.round(fontSize), 8, 72), fontColor }
}

/** Attach a schema-valid visual default to an item produced by a factory. */
function withAppearance<T extends CanvasItem>(item: T, appearance: CanvasAppearance): T {
  return { ...item, appearance }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(value, max))
}

/**
 * Clamp a box to a board: non-negative coordinates, positive size, inside the
 * document and inside the schema's 10_000 coordinate limit.
 */
function fitBox(document: CanvasDocument, box: Box): Box {
  const boardWidth = Math.min(Math.max(document.width, 0.001), 10_000)
  const boardHeight = Math.min(Math.max(document.height, 0.001), 10_000)
  const x = clamp(box.x, 0, Math.max(0, boardWidth - 1))
  const y = clamp(box.y, 0, Math.max(0, boardHeight - 1))
  return {
    x,
    y,
    width: clamp(box.width, Math.min(boardWidth, 0.001), boardWidth - x),
    height: clamp(box.height, Math.min(boardHeight, 0.001), boardHeight - y)
  }
}

/** Reuse an existing factory for identity/type, but apply an explicit layout box. */
function place<T extends PositionedCanvasItem>(document: CanvasDocument, item: T, box: Box): T {
  return { ...item, ...fitBox(document, box) }
}

/** Group a factory-produced item with its frame without creating a connector. */
function attachToFrame<T extends PositionedCanvasItem>(item: T, frame: FrameItem): T {
  return { ...item, frameId: frame.id }
}

/** Artifact ids and absolute paths are rejected: only workspace-relative asset paths survive. */
function assetPath(value: string | undefined, extensions: readonly string[], fallback: string): string {
  const normalized = (value ?? '').trim().replace(/\\/g, '/')
  if (!normalized || normalized.length > 1024) return fallback
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) return fallback
  if (normalized.split('/').some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return fallback
  }
  if (!extensions.some((extension) => normalized.toLowerCase().endsWith(`.${extension}`))) return fallback
  return normalized
}

function clipText(value: string | undefined, fallback: string): string {
  const source = (value ?? '').trim() || fallback
  return source.length > CANVAS_MAX_TEXT_LENGTH ? source.slice(0, CANVAS_MAX_TEXT_LENGTH) : source
}

function boardInsets(document: CanvasDocument): { margin: number; gutter: number } {
  const shorterSide = Math.min(document.width, document.height)
  return {
    margin: clamp(Math.floor(shorterSide * 0.06), 0, 64),
    gutter: clamp(Math.floor(shorterSide * 0.02), 0, 24)
  }
}

function gridShape(columns: number | undefined): { columns: number; rows: number } {
  const requested = columns ?? 4
  return GRID_SHAPES[requested] ?? GRID_SHAPES[4]
}

function limited(items: PositionedCanvasItem[]): CanvasItem[] {
  return items.slice(0, CANVAS_MAX_ITEMS)
}

/** `params.columns` is the cell count (4/6/9), not the literal column count. */
function buildGridComic(document: CanvasDocument, params: CanvasSkillParams): CanvasItem[] {
  const shape = gridShape(params.columns)
  const { margin, gutter } = boardInsets(document)
  const usableWidth = Math.max(1, document.width - 2 * margin - gutter * (shape.columns - 1))
  const usableHeight = Math.max(1, document.height - 2 * margin - gutter * (shape.rows - 1))
  const cellWidth = Math.max(1, Math.floor(usableWidth / shape.columns))
  const cellHeight = Math.max(1, Math.floor(usableHeight / shape.rows))
  const offsetX = Math.max(
    0,
    Math.floor((document.width - (shape.columns * cellWidth + (shape.columns - 1) * gutter)) / 2)
  )
  const offsetY = Math.max(0, Math.floor((document.height - (shape.rows * cellHeight + (shape.rows - 1) * gutter)) / 2))
  const baseCaption = clipText(params.body ?? (params.title ? `${params.title} panel` : ''), '')

  const items: PositionedCanvasItem[] = []
  for (let index = 0; index < shape.columns * shape.rows; index += 1) {
    const column = index % shape.columns
    const row = Math.floor(index / shape.columns)
    const cell: Box = {
      x: offsetX + column * (cellWidth + gutter),
      y: offsetY + row * (cellHeight + gutter),
      width: cellWidth,
      height: cellHeight
    }
    const caption = baseCaption ? clipText(`${baseCaption} ${index + 1}`, '') : ''
    const frame = withAppearance(
      place(document, createFrameItem(document, caption || `Panel ${index + 1}`), cell),
      FRAME_APPEARANCE
    )
    items.push(frame)

    const inset = clamp(Math.floor(Math.min(cellWidth, cellHeight) * 0.05), 0, 12)
    const captionHeight = caption ? clamp(Math.floor(cellHeight * 0.18), 16, 56) : 0
    const imageBox: Box = {
      x: cell.x + inset,
      y: cell.y + inset,
      width: Math.max(1, cellWidth - 2 * inset),
      height: Math.max(1, cellHeight - 2 * inset - captionHeight)
    }
    const image = withAppearance(
      place(
        document,
        createImageItem(
          document,
          assetPath(params.assets?.[index], IMAGE_EXTENSIONS, PLACEHOLDER_IMAGE_PATH),
          imageBox.width,
          imageBox.height
        ),
        imageBox
      ),
      MEDIA_APPEARANCE
    )
    items.push(attachToFrame(image, frame))

    if (caption) {
      const captionBox: Box = {
        x: cell.x + inset,
        y: cell.y + cellHeight - captionHeight - inset,
        width: imageBox.width,
        height: Math.max(1, captionHeight - inset)
      }
      items.push(
        attachToFrame(
          withAppearance(
            place(document, createTextItem(document, caption), captionBox),
            textAppearance(captionHeight * 0.42, CAPTION_COLOR)
          ),
          frame
        )
      )
    }
  }
  return limited(items)
}

function buildPoster(document: CanvasDocument, params: CanvasSkillParams): CanvasItem[] {
  const title = clipText(params.title, 'Poster Title')
  const subtitle = clipText(params.body ?? params.prompt ?? params.style, 'Add a subtitle')
  const margin = clamp(Math.floor(Math.min(document.width, document.height) * 0.07), 12, 72)
  const outer: Box = {
    x: margin,
    y: margin,
    width: Math.max(1, document.width - 2 * margin),
    height: Math.max(1, document.height - 2 * margin)
  }
  const frame = withAppearance(place(document, createFrameItem(document, title), outer), FRAME_APPEARANCE)

  const pad = clamp(Math.floor(Math.min(outer.width, outer.height) * 0.05), 6, 32)
  const titleHeight = clamp(Math.floor(outer.height * 0.18), 20, 96)
  const subtitleHeight = clamp(Math.floor(outer.height * 0.1), 16, 56)
  const titleBox: Box = {
    x: outer.x + pad,
    y: outer.y + pad,
    width: Math.max(1, outer.width - 2 * pad),
    height: titleHeight
  }
  const subtitleBox: Box = {
    x: titleBox.x,
    y: titleBox.y + titleHeight + Math.floor(pad / 2),
    width: titleBox.width,
    height: subtitleHeight
  }
  const imageTop = subtitleBox.y + subtitleHeight + pad
  const availableHeight = Math.max(1, outer.y + outer.height - pad - imageTop)
  const imageHeight = Math.max(1, Math.min(Math.floor((titleBox.width * 9) / 16), availableHeight))
  const imageBox: Box = {
    x: titleBox.x,
    y: imageTop + Math.floor((availableHeight - imageHeight) / 2),
    width: titleBox.width,
    height: imageHeight
  }

  const image = withAppearance(
    place(
      document,
      createImageItem(
        document,
        assetPath(params.assets?.[0], IMAGE_EXTENSIONS, PLACEHOLDER_IMAGE_PATH),
        imageBox.width,
        imageBox.height
      ),
      imageBox
    ),
    MEDIA_APPEARANCE
  )
  const titleItem = withAppearance(
    place(document, createTextItem(document, title), titleBox),
    textAppearance(titleHeight * 0.34, TITLE_COLOR)
  )
  const subtitleItem = withAppearance(
    place(document, createTextItem(document, subtitle), subtitleBox),
    textAppearance(subtitleHeight * 0.32)
  )
  return limited([
    frame,
    attachToFrame(image, frame),
    attachToFrame(titleItem, frame),
    attachToFrame(subtitleItem, frame)
  ])
}

/** Cover + up to five portrait pages; each page has a title, body and image slot. */
function buildXiaohongshu(document: CanvasDocument, params: CanvasSkillParams): CanvasItem[] {
  const pageCount = clamp(1 + (params.assets?.length ?? 2), 2, 6)
  const { margin, gutter } = boardInsets(document)
  const pageWidth = Math.max(1, Math.floor((document.width - 2 * margin - gutter * (pageCount - 1)) / pageCount))
  const pageHeight = Math.max(1, Math.floor(document.height - 2 * margin))
  const offsetX = Math.max(0, Math.floor((document.width - (pageCount * pageWidth + (pageCount - 1) * gutter)) / 2))
  const offsetY = Math.max(0, Math.floor((document.height - pageHeight) / 2))
  const baseTitle = clipText(params.title, 'Note Title')
  const baseBody = clipText(params.body ?? params.prompt, 'Add page content')

  const items: PositionedCanvasItem[] = []
  for (let index = 0; index < pageCount; index += 1) {
    const isCover = index === 0
    const page: Box = {
      x: offsetX + index * (pageWidth + gutter),
      y: offsetY,
      width: pageWidth,
      height: pageHeight
    }
    const frame = withAppearance(
      place(document, createFrameItem(document, isCover ? 'Cover' : `Page ${index + 1}`), page),
      FRAME_APPEARANCE
    )

    const pad = clamp(Math.floor(Math.min(page.width, page.height) * 0.06), 4, 20)
    const headerHeight = clamp(Math.floor(page.height * (isCover ? 0.22 : 0.14)), 16, 140)
    const bodyHeight = clamp(Math.floor(page.height * 0.22), 16, 160)
    const headerBox: Box = {
      x: page.x + pad,
      y: page.y + pad,
      width: Math.max(1, page.width - 2 * pad),
      height: headerHeight
    }
    const bodyBox: Box = {
      x: headerBox.x,
      y: headerBox.y + headerHeight + Math.floor(pad / 2),
      width: headerBox.width,
      height: bodyHeight
    }
    const imageTop = bodyBox.y + bodyHeight + pad
    const imageBox: Box = {
      x: headerBox.x,
      y: imageTop,
      width: headerBox.width,
      height: Math.max(1, page.y + page.height - pad - imageTop)
    }
    const assetIndex = isCover ? 0 : index - 1
    const image = withAppearance(
      place(
        document,
        createImageItem(
          document,
          assetPath(params.assets?.[assetIndex], IMAGE_EXTENSIONS, PLACEHOLDER_IMAGE_PATH),
          imageBox.width,
          imageBox.height
        ),
        imageBox
      ),
      MEDIA_APPEARANCE
    )
    const header = withAppearance(
      place(
        document,
        createTextItem(document, clipText(isCover ? baseTitle : `${baseTitle} ${index + 1}`, 'Note Title')),
        headerBox
      ),
      textAppearance(headerHeight * (isCover ? 0.26 : 0.34), TITLE_COLOR)
    )
    const body = withAppearance(
      place(document, createTextItem(document, baseBody || 'Add page content'), bodyBox),
      textAppearance(bodyHeight * 0.22)
    )
    items.push(frame, attachToFrame(header, frame), attachToFrame(body, frame), attachToFrame(image, frame))
  }
  return limited(items)
}

/** SVG slot plus a caption; the Editor fills relativePath via renderMermaidSvg + importSvg. */
function buildSvgIllustration(document: CanvasDocument, params: CanvasSkillParams): CanvasItem[] {
  const { margin } = boardInsets(document)
  const width = Math.max(1, Math.floor(document.width * 0.62))
  const height = Math.max(1, Math.floor(document.height * 0.58))
  const svgBox: Box = {
    x: Math.max(0, Math.floor((document.width - width) / 2)),
    y: Math.max(0, Math.floor((document.height - height - margin) / 2)),
    width,
    height
  }
  const svg = withAppearance(
    place(
      document,
      createSvgItem(document, assetPath(params.assets?.[0], SVG_EXTENSIONS, PLACEHOLDER_SVG_PATH)),
      svgBox
    ),
    MEDIA_APPEARANCE
  )
  const captionBox: Box = {
    x: svgBox.x,
    y: Math.min(Math.max(0, document.height - 1), svgBox.y + svgBox.height + Math.floor(margin / 2)),
    width: svgBox.width,
    height: Math.max(1, Math.floor(document.height * 0.12))
  }
  const caption = withAppearance(
    place(
      document,
      createTextItem(document, clipText(params.prompt ?? params.body, 'Describe the SVG illustration...')),
      captionBox
    ),
    textAppearance(captionBox.height * 0.3)
  )
  return limited([svg, caption])
}

/** Image slot plus an editable-operation hint; actual edits are performed by a later engine. */
function buildImageEdit(document: CanvasDocument, params: CanvasSkillParams): CanvasItem[] {
  const margin = clamp(Math.floor(Math.min(document.width, document.height) * 0.06), 8, 64)
  const innerWidth = Math.max(1, document.width - 2 * margin)
  const innerHeight = Math.max(1, document.height - 2 * margin)
  const gutter = clamp(Math.floor(innerWidth * 0.04), 8, 32)
  const imageWidth = Math.max(1, Math.floor((innerWidth - gutter) * 0.62))
  const textWidth = Math.max(1, innerWidth - gutter - imageWidth)
  const imageBox: Box = { x: margin, y: margin, width: imageWidth, height: innerHeight }
  const textBox: Box = { x: margin + imageWidth + gutter, y: margin, width: textWidth, height: innerHeight }

  const mode = (params.style ?? '').trim() || 'crop'
  const detail = (params.prompt ?? '').trim()
  const description = clipText(
    `Edit: ${mode}${detail ? ` · ${detail}` : ''}. Placeholder for crop / remove-background / stylize operations.`,
    'Edit: crop. Placeholder for image operations.'
  )
  const image = withAppearance(
    place(
      document,
      createImageItem(
        document,
        assetPath(params.assets?.[0], IMAGE_EXTENSIONS, PLACEHOLDER_IMAGE_PATH),
        imageBox.width,
        imageBox.height
      ),
      imageBox
    ),
    MEDIA_APPEARANCE
  )
  const text = withAppearance(
    place(document, createTextItem(document, description), textBox),
    textAppearance(textBox.height * 0.06)
  )
  return limited([image, text])
}

/** Registry consumed by the canvas toolbar and by the Agent `canvas` tool (`action: 'skill'`). */
export const CANVAS_SKILLS: readonly CanvasSkill[] = Object.freeze([
  {
    id: 'grid-comic',
    name: 'Grid Comic',
    description: 'Four, six or nine evenly spaced comic panels with optional captions.',
    kind: 'grid',
    build: buildGridComic
  },
  {
    id: 'poster',
    name: 'Poster',
    description: 'Centered poster with a decorative frame, headline, subtitle and hero image.',
    kind: 'poster',
    build: buildPoster
  },
  {
    id: 'xiaohongshu',
    name: 'Xiaohongshu Note',
    description: 'Portrait cover plus paged notes, each with a title, body and image slot.',
    kind: 'social',
    build: buildXiaohongshu
  },
  {
    id: 'svg-illustration',
    name: 'SVG Illustration',
    description: 'SVG illustration slot and description for Mermaid-rendered vectors.',
    kind: 'svg',
    build: buildSvgIllustration
  },
  {
    id: 'image-edit',
    name: 'Image Edit',
    description: 'Image slot with crop, remove-background and stylize operation hints.',
    kind: 'image-edit',
    build: buildImageEdit
  }
])

/** Look up a recipe by id; unknown ids return null instead of throwing. */
export function buildCanvasSkill(
  id: string,
  document: CanvasDocument,
  params: CanvasSkillParams = {}
): CanvasItem[] | null {
  const skill = CANVAS_SKILLS.find((candidate) => candidate.id === id)
  return skill ? skill.build(document, params) : null
}
