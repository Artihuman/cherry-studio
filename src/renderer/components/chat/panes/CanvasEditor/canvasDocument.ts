import { CANVAS_MAX_ITEMS, type CanvasDocument, type CanvasItem } from '@shared/types/canvas'

export {
  applyCanvasOperations,
  bumpCanvasRevision,
  CANVAS_FILE_SUFFIX,
  CANVAS_IMAGE_EXTENSIONS,
  CANVAS_AUDIO_EXTENSIONS,
  CANVAS_VIDEO_EXTENSIONS,
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CANVAS_SVG_EXTENSIONS,
  CANVAS_SCHEMA_VERSION,
  createEmptyCanvasDocument,
  isCanvasFilePath,
  parseCanvasDocument,
  serializeCanvasDocument,
  type CanvasDocument,
  type CanvasItem
} from '@shared/types/canvas'

export type CanvasPositionedItem = Exclude<CanvasItem, { type: 'connector' }>

function nextItemPosition(document: CanvasDocument, itemIndex: number): { x: number; y: number } {
  const column = itemIndex % 6
  const row = Math.floor(itemIndex / 6)
  return {
    x: Math.min(80 + column * 36, Math.max(0, document.width - 1)),
    y: Math.min(80 + row * 36, Math.max(0, document.height - 1))
  }
}

export function createRectangleItem(document: CanvasDocument): Extract<CanvasItem, { type: 'rectangle' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'rectangle',
    x: position.x,
    y: position.y,
    width: Math.min(240, document.width - position.x),
    height: Math.min(140, document.height - position.y)
  }
}

export function createTextItem(document: CanvasDocument, text: string): Extract<CanvasItem, { type: 'text' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'text',
    x: position.x,
    y: position.y,
    width: Math.min(320, document.width - position.x),
    height: Math.min(96, document.height - position.y),
    text
  }
}

export function createDiagramNodeItem(
  document: CanvasDocument,
  variant: Extract<CanvasItem, { type: 'node' }>['variant'],
  text: string
): Extract<CanvasItem, { type: 'node' }> {
  const nodeIndex = document.items.filter((item) => item.type === 'node').length
  const column = nodeIndex % 3
  const row = Math.floor(nodeIndex / 3)
  const position = {
    x: Math.min(80 + column * 340, Math.max(0, document.width - 1)),
    y: Math.min(80 + row * 180, Math.max(0, document.height - 1))
  }
  return {
    id: crypto.randomUUID(),
    type: 'node',
    variant,
    shape: variant === 'mindmap' ? 'rounded' : 'rectangle',
    x: position.x,
    y: position.y,
    width: Math.min(260, document.width - position.x),
    height: Math.min(112, document.height - position.y),
    text
  }
}

export function createConnectorItem(
  fromId: string,
  toId: string,
  style: Extract<CanvasItem, { type: 'connector' }>['style'] = 'arrow'
): Extract<CanvasItem, { type: 'connector' }> {
  return { id: crypto.randomUUID(), type: 'connector', fromId, toId, style }
}

export function createImageItem(
  document: CanvasDocument,
  relativePath: string,
  width = 420,
  height = 280
): Extract<CanvasItem, { type: 'image' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'image',
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(width, document.width - position.x),
    height: Math.min(height, document.height - position.y)
  }
}

export function createMediaItem(
  document: CanvasDocument,
  type: 'audio' | 'video',
  relativePath: string,
  width: number,
  height: number
): Extract<CanvasItem, { type: 'audio' | 'video' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type,
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(width, document.width - position.x),
    height: Math.min(height, document.height - position.y)
  }
}

export function createFrameItem(document: CanvasDocument, title: string): Extract<CanvasItem, { type: 'frame' }> {
  const frameIndex = document.items.filter((item) => item.type === 'frame').length
  return {
    id: crypto.randomUUID(),
    type: 'frame',
    title,
    x: 80 + frameIndex * 1040,
    y: 80,
    width: 960,
    height: 540
  }
}

export function createSvgItem(
  document: CanvasDocument,
  relativePath: string,
  frameId?: string
): Extract<CanvasItem, { type: 'svg' }> {
  const position = nextItemPosition(document, document.items.length)
  return {
    id: crypto.randomUUID(),
    type: 'svg',
    relativePath,
    x: position.x,
    y: position.y,
    width: Math.min(420, document.width - position.x),
    height: Math.min(280, document.height - position.y),
    ...(frameId && { frameId })
  }
}

export function isCanvasPositionedItem(item: CanvasItem): item is CanvasPositionedItem {
  return item.type !== 'connector'
}

export function addCanvasItem(document: CanvasDocument, item: CanvasItem): CanvasDocument {
  const width = item.type === 'frame' ? Math.max(document.width, item.x + item.width + 80) : document.width
  return { ...document, width, items: [...document.items, item] }
}

export function moveCanvasItem(document: CanvasDocument, id: string, x: number, y: number): CanvasDocument {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return document
  const target = document.items.find((item) => item.id === id)
  const nextX = target && isCanvasPositionedItem(target) ? Math.max(0, Math.min(x, document.width - target.width)) : x
  const nextY = target && isCanvasPositionedItem(target) ? Math.max(0, Math.min(y, document.height - target.height)) : y
  const deltaX = target && isCanvasPositionedItem(target) ? nextX - target.x : 0
  const deltaY = target && isCanvasPositionedItem(target) ? nextY - target.y : 0
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id && isCanvasPositionedItem(item)
        ? {
            ...item,
            x: nextX,
            y: nextY
          }
        : item.type !== 'connector' && target?.type === 'frame' && item.frameId === target.id
          ? {
              ...item,
              x: Math.max(0, Math.min(item.x + deltaX, document.width - item.width)),
              y: Math.max(0, Math.min(item.y + deltaY, document.height - item.height))
            }
          : item
    )
  }
}

export function resizeCanvasItem(document: CanvasDocument, id: string, width: number, height: number): CanvasDocument {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return document
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id &&
      isCanvasPositionedItem(item) &&
      (item.type === 'rectangle' ||
        item.type === 'text' ||
        item.type === 'node' ||
        item.type === 'image' ||
        item.type === 'audio' ||
        item.type === 'video' ||
        item.type === 'frame' ||
        item.type === 'svg')
        ? {
            ...item,
            width: Math.max(1, Math.min(width, document.width - item.x)),
            height: Math.max(1, Math.min(height, document.height - item.y))
          }
        : item
    )
  }
}

/** Move a selected item by a keyboard-sized step, reusing the drag clamping rules. */
export function nudgeCanvasItem(document: CanvasDocument, id: string, dx: number, dy: number): CanvasDocument {
  const item = document.items.find((candidate) => candidate.id === id)
  if (!item || !isCanvasPositionedItem(item)) return document
  return moveCanvasItem(document, id, item.x + dx, item.y + dy)
}

/**
 * Copy one item, together with a frame's contents and any connector whose ends both got copied.
 *
 * Returns `undefined` when the item is not positioned (a connector has no geometry to offset)
 * or when the copy would push the document past its item limit.
 */
export function duplicateCanvasItem(
  document: CanvasDocument,
  id: string
): { document: CanvasDocument; id: string } | undefined {
  const source = document.items.find((item) => item.id === id)
  if (!source || !isCanvasPositionedItem(source)) return undefined
  const members =
    source.type === 'frame'
      ? document.items.filter(
          (item): item is CanvasPositionedItem => isCanvasPositionedItem(item) && item.frameId === source.id
        )
      : []
  const idMap = new Map<string, string>([[source.id, crypto.randomUUID()]])
  for (const member of members) idMap.set(member.id, crypto.randomUUID())
  const offset = 24
  const clones: CanvasItem[] = [source, ...members].map((item) => ({
    ...item,
    id: idMap.get(item.id) as string,
    x: item.x + offset,
    y: item.y + offset,
    ...(isCanvasPositionedItem(item) && item.frameId && idMap.has(item.frameId)
      ? { frameId: idMap.get(item.frameId) }
      : {})
  }))
  for (const item of document.items) {
    if (item.type !== 'connector') continue
    const fromId = idMap.get(item.fromId)
    const toId = idMap.get(item.toId)
    if (!fromId || !toId) continue
    clones.push({ ...item, id: crypto.randomUUID(), fromId, toId })
  }
  if (document.items.length + clones.length > CANVAS_MAX_ITEMS) return undefined
  const positioned = clones.filter(isCanvasPositionedItem)
  return {
    id: idMap.get(id) as string,
    document: {
      ...document,
      width: Math.max(document.width, ...positioned.map((item) => item.x + item.width)),
      height: Math.max(document.height, ...positioned.map((item) => item.y + item.height)),
      items: [...document.items, ...clones]
    }
  }
}

/** Array order is paint order within a type group, so moving the entry moves the item. */
export function reorderCanvasItem(document: CanvasDocument, id: string, direction: 'front' | 'back'): CanvasDocument {
  const index = document.items.findIndex((item) => item.id === id)
  if (index === -1) return document
  const items = [...document.items]
  const [item] = items.splice(index, 1)
  if (direction === 'front') items.push(item)
  else items.unshift(item)
  return { ...document, items }
}

export function updateCanvasText(document: CanvasDocument, id: string, text: string): CanvasDocument {
  return {
    ...document,
    items: document.items.map((item) =>
      item.id === id && (item.type === 'text' || item.type === 'node' || item.type === 'connector')
        ? { ...item, text }
        : item
    )
  }
}

export function removeCanvasItem(document: CanvasDocument, id: string): CanvasDocument {
  const removed = document.items.find((item) => item.id === id)
  return {
    ...document,
    items: document.items
      .filter((item) => item.id !== id && (item.type !== 'connector' || (item.fromId !== id && item.toId !== id)))
      .map((item) =>
        removed?.type === 'frame' && item.type !== 'connector' && item.frameId === id
          ? { ...item, frameId: undefined }
          : item
      )
  }
}
