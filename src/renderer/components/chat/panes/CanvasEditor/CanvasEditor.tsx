import DOMPurify from 'dompurify'
import {
  ChevronLeft,
  ChevronRight,
  FileCode2,
  GitBranch,
  ImagePlus,
  Link2,
  Music2,
  Network,
  PanelsTopLeft,
  Square,
  Trash2,
  Type,
  Video,
  Workflow
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Textarea,
  Tooltip
} from '@cherrystudio/ui'
import { cn } from '@cherrystudio/ui/lib/utils'
import {
  MERMAID_LAYOUT_UNSUPPORTED,
  MERMAID_MINDMAP_NO_HEADINGS,
  markdownToMindmapSource,
  resolveMermaidTheme
} from '@cherrystudio/ui/mermaid'
import { loggerService } from '@logger'
import { ipcApi } from '@renderer/ipc'
import { mermaidRenderService } from '@renderer/services/MermaidRenderService'
import { toast } from '@renderer/services/toast'
import { joinPath } from '@renderer/utils/path'
import { AbsoluteFilePathSchema, type AbsoluteFilePath } from '@shared/types/file'
import { createFilePathHandle } from '@shared/utils/file'

import {
  addCanvasItem,
  CANVAS_IMAGE_EXTENSIONS,
  CANVAS_AUDIO_EXTENSIONS,
  CANVAS_MAX_ITEMS,
  CANVAS_MAX_TEXT_LENGTH,
  CANVAS_SVG_EXTENSIONS,
  CANVAS_VIDEO_EXTENSIONS,
  createConnectorItem,
  createDiagramNodeItem,
  createFrameItem,
  createImageItem,
  createMediaItem,
  createSvgItem,
  isCanvasPositionedItem,
  type CanvasDocument,
  createRectangleItem,
  createTextItem,
  moveCanvasItem,
  removeCanvasItem,
  resizeCanvasRectangle,
  updateCanvasText
} from './canvasDocument'
import { mermaidToCanvasDocument, type MermaidCanvasImportResult } from './mermaidToCanvas'

/** Why an import produced nothing usable, phrased for the dialog. */
const MERMAID_IMPORT_ERROR_KEYS: Record<Extract<MermaidCanvasImportResult, { ok: false }>['reason'], string> = {
  empty: 'agent.preview_pane.canvas.import_mermaid_empty',
  'too-many-items': 'agent.preview_pane.canvas.import_mermaid_too_many',
  'invalid-document': 'agent.preview_pane.canvas.import_mermaid_failed'
}

/** Why debounce: without it every keystroke would queue a worker render of a half-typed diagram. */
const MERMAID_PREVIEW_DEBOUNCE_MS = 300

/** What the import dialog can do with its current draft, resolved before anything reaches the worker. */
type MermaidDraft = { kind: 'empty' } | { kind: 'ready'; source: string } | { kind: 'no-headings' }

interface CanvasEditorProps {
  document: CanvasDocument
  onChange: (document: CanvasDocument) => void
  workspacePath?: AbsoluteFilePath
  readOnly?: boolean
  className?: string
}

interface CanvasDrag {
  itemId: string
  originX: number
  originY: number
  startX: number
  startY: number
}

const logger = loggerService.withContext('CanvasEditor')

export function sanitizeCanvasSvg(source: string): string {
  return DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'animate', 'set', 'use'],
    FORBID_ATTR: ['onload', 'onclick', 'href', 'xlink:href']
  })
}

function canvasPoint(
  svg: SVGSVGElement,
  event: ReactPointerEvent<SVGElement>,
  document: CanvasDocument
): { x: number; y: number } {
  const matrix = svg.getScreenCTM?.()
  if (matrix) {
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    return { x: point.x, y: point.y }
  }
  const bounds = svg.getBoundingClientRect()
  return {
    x: ((event.clientX - bounds.left) * document.width) / Math.max(1, bounds.width),
    y: ((event.clientY - bounds.top) * document.height) / Math.max(1, bounds.height)
  }
}

function placeInsideFrame<T extends { x: number; y: number; width: number; height: number }>(
  item: T,
  frame?: Extract<CanvasDocument['items'][number], { type: 'frame' }>
): T {
  if (!frame) return item
  return {
    ...item,
    x: frame.x + 40,
    y: frame.y + 64,
    width: Math.min(item.width, frame.width - 80),
    height: Math.min(item.height, frame.height - 104)
  }
}

function CanvasItem({
  index,
  item,
  workspacePath,
  selected,
  readOnly,
  onSelect,
  onPointerDown
}: {
  index: number
  item: Exclude<CanvasDocument['items'][number], { type: 'connector' }>
  workspacePath?: AbsoluteFilePath
  selected: boolean
  readOnly: boolean
  onSelect: (itemId: string) => void
  onPointerDown: (
    event: ReactPointerEvent<SVGGElement>,
    item: Exclude<CanvasDocument['items'][number], { type: 'connector' }>
  ) => void
}) {
  const { t } = useTranslation()
  const label =
    item.type === 'node'
      ? `${t(
          item.variant === 'flowchart'
            ? 'agent.preview_pane.canvas.flowchart_node'
            : 'agent.preview_pane.canvas.mindmap_node'
        )} ${index + 1}`
      : `${t(
          item.type === 'rectangle'
            ? 'agent.preview_pane.canvas.rectangle'
            : item.type === 'image'
              ? 'agent.preview_pane.canvas.image'
              : item.type === 'svg'
                ? 'agent.preview_pane.canvas.svg'
                : item.type === 'frame'
                  ? 'agent.preview_pane.canvas.frame'
                  : item.type === 'audio'
                    ? 'agent.preview_pane.canvas.audio'
                    : item.type === 'video'
                      ? 'agent.preview_pane.canvas.video'
                      : 'agent.preview_pane.canvas.text_item'
        )} ${index + 1}`

  return (
    <g
      role="button"
      tabIndex={readOnly ? -1 : 0}
      aria-label={label}
      aria-pressed={selected}
      data-canvas-item-id={item.id}
      className={cn('outline-none', !readOnly && 'cursor-move')}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(item.id)
        }
      }}
      onPointerDown={(event) => onPointerDown(event, item)}>
      {item.type === 'rectangle' ? (
        <rect
          x={item.x}
          y={item.y}
          width={item.width}
          height={item.height}
          rx="12"
          className={cn('fill-card stroke-1', selected ? 'stroke-primary' : 'stroke-border-strong')}
        />
      ) : item.type === 'image' ? (
        <CanvasImage item={item} workspacePath={workspacePath} selected={selected} />
      ) : item.type === 'svg' ? (
        <CanvasSvg item={item} workspacePath={workspacePath} selected={selected} />
      ) : item.type === 'frame' ? (
        <>
          <rect
            x={item.x}
            y={item.y}
            width={item.width}
            height={item.height}
            rx="12"
            className={cn('fill-transparent stroke-2', selected ? 'stroke-primary' : 'stroke-border-strong')}
            strokeDasharray="10 8"
          />
          <text
            x={item.x + 12}
            y={item.y + 28}
            className="pointer-events-none select-none fill-muted-foreground text-sm font-medium">
            {item.title}
          </text>
        </>
      ) : item.type === 'audio' || item.type === 'video' ? (
        <CanvasMedia item={item} workspacePath={workspacePath} selected={selected} />
      ) : item.type === 'node' ? (
        <>
          {item.shape === 'diamond' ? (
            <polygon
              points={`${item.x + item.width / 2},${item.y} ${item.x + item.width},${item.y + item.height / 2} ${item.x + item.width / 2},${item.y + item.height} ${item.x},${item.y + item.height / 2}`}
              className={cn('fill-card stroke-1', selected ? 'stroke-primary' : 'stroke-border-strong')}
            />
          ) : (
            <rect
              x={item.x}
              y={item.y}
              width={item.width}
              height={item.height}
              rx={item.shape === 'rounded' ? 24 : 8}
              className={cn(
                'stroke-1',
                item.variant === 'mindmap' ? 'fill-secondary' : 'fill-card',
                selected ? 'stroke-primary' : 'stroke-border-strong'
              )}
            />
          )}
          <foreignObject x={item.x + 14} y={item.y + 12} width={item.width - 28} height={item.height - 24}>
            <div className="flex h-full items-center justify-center overflow-hidden text-sm leading-5 whitespace-pre-wrap break-words text-center text-foreground">
              {item.text}
            </div>
          </foreignObject>
        </>
      ) : (
        <>
          <rect
            x={item.x}
            y={item.y}
            width={item.width}
            height={item.height}
            rx="12"
            className={cn('fill-background stroke-1', selected ? 'stroke-primary' : 'stroke-border-subtle')}
          />
          <foreignObject x={item.x + 16} y={item.y + 12} width={item.width - 32} height={item.height - 24}>
            <div className="h-full overflow-hidden text-sm leading-5 whitespace-pre-wrap break-words text-foreground">
              {item.text}
            </div>
          </foreignObject>
        </>
      )}
      {selected && (
        <rect
          x={item.x - 5}
          y={item.y - 5}
          width={item.width + 10}
          height={item.height + 10}
          rx="16"
          className="pointer-events-none fill-none stroke-primary stroke-1"
          strokeDasharray="6 4"
        />
      )}
    </g>
  )
}

function CanvasImage({
  item,
  workspacePath,
  selected
}: {
  item: Extract<CanvasDocument['items'][number], { type: 'image' }>
  workspacePath?: AbsoluteFilePath
  selected: boolean
}) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) return
    void ipcApi
      .request('file.read', {
        handle: createFilePathHandle(absolutePath.data),
        options: { mode: 'full', encoding: 'binary' }
      })
      .then(({ content, mime }) => {
        if (disposed) return
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(content)], { type: mime }))
        setUrl(objectUrl)
      })
      .catch((error) => {
        if (!disposed) logger.warn('Failed to load canvas image', { relativePath: item.relativePath, error })
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath])

  return (
    <>
      <rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx="12"
        className={cn('fill-card stroke-1', selected ? 'stroke-primary' : 'stroke-border-strong')}
      />
      {url ? (
        <image
          href={url}
          x={item.x}
          y={item.y}
          width={item.width}
          height={item.height}
          preserveAspectRatio="xMidYMid meet"
        />
      ) : (
        <foreignObject x={item.x} y={item.y} width={item.width} height={item.height}>
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {item.alt || item.relativePath || t('agent.preview_pane.canvas.image_unavailable')}
          </div>
        </foreignObject>
      )}
    </>
  )
}

function CanvasSvg({
  item,
  workspacePath,
  selected
}: {
  item: Extract<CanvasDocument['items'][number], { type: 'svg' }>
  workspacePath?: AbsoluteFilePath
  selected: boolean
}) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) return
    void ipcApi
      .request('file.read', {
        handle: createFilePathHandle(absolutePath.data),
        options: { mode: 'full', encoding: 'binary' }
      })
      .then(({ content }) => {
        if (disposed) return
        const sanitized = sanitizeCanvasSvg(new TextDecoder().decode(content))
        objectUrl = URL.createObjectURL(new Blob([sanitized], { type: 'image/svg+xml' }))
        setUrl(objectUrl)
      })
      .catch((error) => {
        if (!disposed) logger.warn('Failed to load canvas SVG', { relativePath: item.relativePath, error })
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath])
  return (
    <>
      <rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx="12"
        className={cn('fill-card stroke-1', selected ? 'stroke-primary' : 'stroke-border-strong')}
      />
      {url ? (
        <image
          href={url}
          x={item.x}
          y={item.y}
          width={item.width}
          height={item.height}
          preserveAspectRatio="xMidYMid meet"
        />
      ) : (
        <foreignObject x={item.x} y={item.y} width={item.width} height={item.height}>
          <div className="flex h-full items-center justify-center px-4 text-center text-xs text-muted-foreground">
            {item.title || t('agent.preview_pane.canvas.svg_unavailable')}
          </div>
        </foreignObject>
      )}
    </>
  )
}

function CanvasMedia({
  item,
  workspacePath,
  selected
}: {
  item: Extract<CanvasDocument['items'][number], { type: 'audio' | 'video' }>
  workspacePath?: AbsoluteFilePath
  selected: boolean
}) {
  const { t } = useTranslation()
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) return
    void ipcApi
      .request('file.read', {
        handle: createFilePathHandle(absolutePath.data),
        options: { mode: 'full', encoding: 'binary' }
      })
      .then(({ content, mime }) => {
        if (disposed) return
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(content)], { type: mime }))
        setUrl(objectUrl)
      })
      .catch((error) => {
        if (!disposed) logger.warn('Failed to load canvas media', { relativePath: item.relativePath, error })
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath])

  return (
    <>
      <rect
        x={item.x}
        y={item.y}
        width={item.width}
        height={item.height}
        rx="12"
        className={cn('fill-card stroke-1', selected ? 'stroke-primary' : 'stroke-border-strong')}
      />
      <foreignObject x={item.x + 8} y={item.y + 8} width={item.width - 16} height={item.height - 16}>
        <div className="flex h-full flex-col justify-center overflow-hidden">
          {item.title ? <span className="truncate px-1 pb-1 text-xs text-foreground">{item.title}</span> : null}
          {url ? (
            item.type === 'audio' ? (
              <audio
                aria-label={item.title || t('agent.preview_pane.canvas.audio')}
                controls
                src={url}
                className="w-full"
              />
            ) : (
              <video
                aria-label={item.title || t('agent.preview_pane.canvas.video')}
                controls
                preload="metadata"
                src={url}
                className="h-full w-full bg-background object-contain"
              />
            )
          ) : (
            <div className="flex flex-1 items-center justify-center px-4 text-center text-xs text-muted-foreground">
              {item.relativePath}
            </div>
          )}
        </div>
      </foreignObject>
    </>
  )
}

function CanvasConnector({
  connector,
  items,
  selected,
  readOnly,
  onSelect
}: {
  connector: Extract<CanvasDocument['items'][number], { type: 'connector' }>
  items: CanvasDocument['items']
  selected: boolean
  readOnly: boolean
  onSelect: (itemId: string) => void
}) {
  const { t } = useTranslation()
  const from = items.find((item) => item.id === connector.fromId)
  const to = items.find((item) => item.id === connector.toId)
  if (!from || !to || !isCanvasPositionedItem(from) || !isCanvasPositionedItem(to)) return null
  const x1 = from.x + from.width / 2
  const y1 = from.y + from.height / 2
  const x2 = to.x + to.width / 2
  const y2 = to.y + to.height / 2
  const path = `M ${x1} ${y1} L ${x2} ${y2}`
  return (
    <g
      role="button"
      tabIndex={readOnly ? -1 : 0}
      aria-label={connector.text || t('agent.preview_pane.canvas.connector')}
      aria-pressed={selected}
      data-canvas-item-id={connector.id}
      className="outline-none"
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect(connector.id)
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onSelect(connector.id)
      }}>
      <path
        d={path}
        className={cn('fill-none stroke-2', selected ? 'stroke-primary' : 'stroke-border-strong')}
        markerEnd={connector.style === 'arrow' ? 'url(#canvas-arrow)' : undefined}
      />
      <path d={path} className="fill-none stroke-transparent stroke-[16px]" />
      {connector.text ? (
        <text
          x={(x1 + x2) / 2}
          y={(y1 + y2) / 2 - 8}
          textAnchor="middle"
          className="select-none fill-muted-foreground text-xs">
          {connector.text}
        </text>
      ) : null}
    </g>
  )
}

export default function CanvasEditor({
  document,
  onChange,
  workspacePath,
  readOnly = false,
  className
}: CanvasEditorProps) {
  const { t } = useTranslation()
  const svgRef = useRef<SVGSVGElement>(null)
  const [currentDocument, setCurrentDocument] = useState(document)
  const documentRef = useRef(currentDocument)
  const dragRef = useRef<CanvasDrag | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeFrameId, setActiveFrameId] = useState<string>()
  const [connectMode, setConnectMode] = useState(false)
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null)
  const [mermaidOpen, setMermaidOpen] = useState(false)
  const [mermaidSource, setMermaidSource] = useState('')
  const [mermaidError, setMermaidError] = useState<string | null>(null)
  const [mermaidBusy, setMermaidBusy] = useState(false)
  const [mermaidPreviewSvg, setMermaidPreviewSvg] = useState<string | null>(null)
  const [mermaidPreviewError, setMermaidPreviewError] = useState<string | null>(null)
  const [mermaidPreviewLoading, setMermaidPreviewLoading] = useState(false)
  const mermaidPreviewRef = useRef<HTMLDivElement>(null)
  // Only the newest render may paint the preview, so a slow one cannot overwrite a fresher diagram.
  const mermaidPreviewToken = useRef(0)
  const [mermaidInputKind, setMermaidInputKind] = useState<'mermaid' | 'markdown'>('mermaid')
  /**
   * The draft the dialog acts on. A Markdown draft is synthesized into mindmap source first, so preview and
   * import run through the same pipeline as pasted Mermaid.
   */
  const mermaidDraft = useMemo<MermaidDraft>(() => {
    const text = mermaidOpen ? mermaidSource.trim() : ''
    if (!text) return { kind: 'empty' }
    if (mermaidInputKind === 'markdown') {
      try {
        return { kind: 'ready', source: markdownToMindmapSource(text) }
      } catch (error) {
        // The synthesizer's only failure mode is a draft without headings; anything else would be a bug.
        if (!(error instanceof Error) || error.message !== MERMAID_MINDMAP_NO_HEADINGS) {
          logger.error('Unexpected Markdown mindmap failure', error instanceof Error ? error : new Error(String(error)))
        }
        return { kind: 'no-headings' }
      }
    }
    return { kind: 'ready', source: text }
  }, [mermaidInputKind, mermaidOpen, mermaidSource])
  const mermaidPreviewSource = mermaidDraft.kind === 'ready' ? mermaidDraft.source : ''
  const selectedItem = useMemo(
    () => currentDocument.items.find((item) => item.id === selectedId),
    [currentDocument.items, selectedId]
  )
  const frames = useMemo(() => currentDocument.items.filter((item) => item.type === 'frame'), [currentDocument.items])
  const activeFrame = useMemo(() => frames.find((item) => item.id === activeFrameId), [activeFrameId, frames])
  useEffect(() => {
    if (dragRef.current || document.revision === currentDocument.revision) return
    documentRef.current = document
    setCurrentDocument(document)
    if (selectedId && !document.items.some((item) => item.id === selectedId)) setSelectedId(null)
    if (activeFrameId && !document.items.some((item) => item.id === activeFrameId && item.type === 'frame')) {
      setActiveFrameId(undefined)
    }
  }, [activeFrameId, currentDocument.revision, document, selectedId])

  // Previews the draft off the main thread, so a diagram that will not import is visible before inserting.
  useEffect(() => {
    const token = ++mermaidPreviewToken.current
    if (!mermaidPreviewSource) {
      setMermaidPreviewSvg(null)
      setMermaidPreviewError(null)
      setMermaidPreviewLoading(false)
      return
    }
    setMermaidPreviewLoading(true)
    const timer = setTimeout(() => {
      const container = mermaidPreviewRef.current ?? globalThis.document.body
      mermaidRenderService
        .render(mermaidPreviewSource, {
          theme: resolveMermaidTheme(container),
          diagramId: 'canvas-mermaid-import'
        })
        .then((svg) => {
          if (token !== mermaidPreviewToken.current) return
          setMermaidPreviewSvg(sanitizeCanvasSvg(svg))
          setMermaidPreviewError(null)
        })
        .catch((error: unknown) => {
          if (token !== mermaidPreviewToken.current) return
          setMermaidPreviewSvg(null)
          setMermaidPreviewError(error instanceof Error ? error.message : String(error))
        })
        .finally(() => {
          if (token === mermaidPreviewToken.current) setMermaidPreviewLoading(false)
        })
    }, MERMAID_PREVIEW_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [mermaidPreviewSource])

  const commit = useCallback(
    (next: CanvasDocument) => {
      documentRef.current = next
      setCurrentDocument(next)
      onChange(next)
    },
    [onChange]
  )

  const addRectangle = () => {
    if (readOnly || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    const item = {
      ...placeInsideFrame(createRectangleItem(documentRef.current), activeFrame),
      ...(activeFrameId && { frameId: activeFrameId })
    }
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
  }

  const addText = () => {
    if (readOnly || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    const item = {
      ...placeInsideFrame(createTextItem(documentRef.current, t('agent.preview_pane.canvas.text')), activeFrame),
      ...(activeFrameId && { frameId: activeFrameId })
    }
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
  }

  const addDiagramNode = (variant: 'flowchart' | 'mindmap') => {
    if (readOnly || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    const item = {
      ...placeInsideFrame(
        createDiagramNodeItem(
          documentRef.current,
          variant,
          t(
            variant === 'flowchart'
              ? 'agent.preview_pane.canvas.flowchart_node'
              : 'agent.preview_pane.canvas.mindmap_node'
          )
        ),
        activeFrame
      ),
      ...(activeFrameId && { frameId: activeFrameId })
    }
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
  }

  const addImage = async () => {
    if (readOnly || !workspacePath || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    try {
      const selected = await ipcApi.request('file.select', {
        options: {
          properties: ['openFile'],
          filters: [{ name: t('agent.preview_pane.canvas.images'), extensions: [...CANVAS_IMAGE_EXTENSIONS] }]
        }
      })
      const source = selected?.[0]
      if (!source) return
      const imported = await ipcApi.request('canvas.import_image', {
        workspacePath,
        sourcePath: AbsoluteFilePathSchema.parse(source.path)
      })
      const aspect = imported.width && imported.height ? imported.width / imported.height : 3 / 2
      const width = Math.min(420, documentRef.current.width)
      const height = Math.min(width / aspect, 320, documentRef.current.height)
      const item = {
        ...placeInsideFrame(createImageItem(documentRef.current, imported.relativePath, width, height), activeFrame),
        ...(activeFrameId && { frameId: activeFrameId })
      }
      commit(addCanvasItem(documentRef.current, item))
      setSelectedId(item.id)
    } catch (error) {
      logger.error('Failed to add canvas image', error instanceof Error ? error : new Error(String(error)))
      toast.error(t('agent.preview_pane.canvas.add_image_failed'))
    }
  }

  const addMedia = async (kind: 'audio' | 'video') => {
    if (readOnly || !workspacePath || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    try {
      const selected = await ipcApi.request('file.select', {
        options: {
          properties: ['openFile'],
          filters: [
            {
              name:
                kind === 'audio'
                  ? t('agent.preview_pane.canvas.audio_files')
                  : t('agent.preview_pane.canvas.video_files'),
              extensions: [...(kind === 'audio' ? CANVAS_AUDIO_EXTENSIONS : CANVAS_VIDEO_EXTENSIONS)]
            }
          ]
        }
      })
      const source = selected?.[0]
      if (!source) return
      const imported = await ipcApi.request('canvas.import_media', {
        workspacePath,
        sourcePath: AbsoluteFilePathSchema.parse(source.path),
        kind
      })
      const width = kind === 'audio' ? 420 : 480
      const height = kind === 'audio' ? 88 : 270
      const item = {
        ...placeInsideFrame(
          createMediaItem(documentRef.current, kind, imported.relativePath, width, height),
          activeFrame
        ),
        ...(activeFrameId && { frameId: activeFrameId })
      }
      commit(addCanvasItem(documentRef.current, item))
      setSelectedId(item.id)
    } catch (error) {
      logger.error('Failed to add canvas media', error instanceof Error ? error : new Error(String(error)))
      toast.error(t('agent.preview_pane.canvas.add_media_failed'))
    }
  }

  const addFrame = () => {
    if (readOnly || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    const item = createFrameItem(
      documentRef.current,
      t('agent.preview_pane.canvas.frame_title', { index: frames.length + 1 })
    )
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
    setActiveFrameId(item.id)
  }

  const addSvg = async () => {
    if (readOnly || !workspacePath || documentRef.current.items.length >= CANVAS_MAX_ITEMS) return
    try {
      const selected = await ipcApi.request('file.select', {
        options: {
          properties: ['openFile'],
          filters: [{ name: t('agent.preview_pane.canvas.svg_files'), extensions: [...CANVAS_SVG_EXTENSIONS] }]
        }
      })
      const source = selected?.[0]
      if (!source) return
      const imported = await ipcApi.request('canvas.import_svg', {
        workspacePath,
        sourcePath: AbsoluteFilePathSchema.parse(source.path)
      })
      const item = placeInsideFrame(
        createSvgItem(documentRef.current, imported.relativePath, activeFrameId),
        activeFrame
      )
      commit(addCanvasItem(documentRef.current, item))
      setSelectedId(item.id)
    } catch (error) {
      logger.error('Failed to add canvas SVG', error instanceof Error ? error : new Error(String(error)))
      toast.error(t('agent.preview_pane.canvas.add_svg_failed'))
    }
  }

  /** Switching syntax invalidates the pending preview, so the old diagram cannot flash into the new one. */
  const switchMermaidKind = (kind: 'mermaid' | 'markdown') => {
    if (mermaidBusy || kind === mermaidInputKind) return
    setMermaidInputKind(kind)
    setMermaidError(null)
    mermaidPreviewToken.current += 1
  }

  const importMermaid = async () => {
    if (readOnly || mermaidBusy || mermaidDraft.kind !== 'ready') return
    const source = mermaidDraft.source
    setMermaidBusy(true)
    setMermaidError(null)
    try {
      const result = mermaidToCanvasDocument(await mermaidRenderService.layout(source), documentRef.current)
      if (!result.ok) {
        setMermaidError(t(MERMAID_IMPORT_ERROR_KEYS[result.reason]))
        return
      }
      commit(result.document)
      // Leaving a frame selected would keep the imported nodes out of view.
      setActiveFrameId(undefined)
      setSelectedId(null)
      setMermaidSource('')
      setMermaidOpen(false)
    } catch (error) {
      logger.error('Failed to import Mermaid source', error instanceof Error ? error : new Error(String(error)))
      const message = error instanceof Error ? error.message : String(error)
      setMermaidError(
        message === MERMAID_LAYOUT_UNSUPPORTED ? t('agent.preview_pane.canvas.import_mermaid_unsupported') : message
      )
    } finally {
      setMermaidBusy(false)
    }
  }

  const deleteSelected = useCallback(() => {
    if (readOnly || !selectedId) return

    commit(removeCanvasItem(documentRef.current, selectedId))
    setSelectedId(null)
  }, [commit, readOnly, selectedId])

  const handlePointerDown = (
    event: ReactPointerEvent<SVGGElement>,
    item: Exclude<CanvasDocument['items'][number], { type: 'connector' }>
  ) => {
    if (readOnly) return
    if ((event.target as Element).closest('audio, video')) {
      setSelectedId(item.id)
      return
    }
    event.preventDefault()
    if (connectMode) {
      if (item.type !== 'node') {
        setSelectedId(item.id)
        return
      }
      if (!connectingFrom) {
        setConnectingFrom(item.id)
        setSelectedId(item.id)
        return
      }
      if (connectingFrom !== item.id) {
        const connector = createConnectorItem(connectingFrom, item.id)
        commit(addCanvasItem(documentRef.current, connector))
        setSelectedId(connector.id)
      }
      setConnectMode(false)
      setConnectingFrom(null)
      return
    }
    const svg = svgRef.current
    if (!svg) return
    const point = canvasPoint(svg, event, documentRef.current)
    dragRef.current = {
      itemId: item.id,
      originX: item.x,
      originY: item.y,
      startX: point.x,
      startY: point.y
    }
    setSelectedId(item.id)
    if (item.type === 'frame') setActiveFrameId(item.id)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current
    if (!drag || readOnly) return
    const svg = svgRef.current
    if (!svg) return
    const point = canvasPoint(svg, event, documentRef.current)
    const next = moveCanvasItem(
      documentRef.current,
      drag.itemId,
      drag.originX + point.x - drag.startX,
      drag.originY + point.y - drag.startY
    )
    documentRef.current = next
    setCurrentDocument(next)
  }

  const finishDrag = () => {
    if (!dragRef.current) return
    dragRef.current = null
    onChange(documentRef.current)
  }

  return (
    <div
      className={cn('flex h-full min-h-0 flex-col bg-background-subtle', className)}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (
          selectedId &&
          (event.key === 'Delete' || event.key === 'Backspace') &&
          !(event.target as Element).closest('input, textarea, button')
        ) {
          event.preventDefault()
          deleteSelected()
        }
      }}>
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b border-border-subtle px-2">
        {frames.length ? (
          <>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('agent.preview_pane.canvas.previous_frame')}
              disabled={!activeFrameId}
              onClick={() => {
                const index = frames.findIndex((item) => item.id === activeFrameId)
                setActiveFrameId(frames[index <= 0 ? 0 : index - 1].id)
              }}>
              <ChevronLeft size={16} />
            </Button>
            <Button
              type="button"
              variant={activeFrameId ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => setActiveFrameId(activeFrameId ? undefined : frames[0]?.id)}>
              {activeFrame?.title ?? t('agent.preview_pane.canvas.all_frames')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('agent.preview_pane.canvas.next_frame')}
              disabled={!activeFrameId || activeFrameId === frames.at(-1)?.id}
              onClick={() => {
                const index = frames.findIndex((item) => item.id === activeFrameId)
                setActiveFrameId(frames[Math.min(frames.length - 1, index + 1)].id)
              }}>
              <ChevronRight size={16} />
            </Button>
          </>
        ) : null}
        <Tooltip content={t('agent.preview_pane.canvas.add_frame')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_frame')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={addFrame}>
            <PanelsTopLeft size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_rectangle')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_rectangle')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={addRectangle}>
            <Square size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_text')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_text')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={addText}>
            <Type size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_image')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_image')}
            disabled={readOnly || !workspacePath || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => void addImage()}>
            <ImagePlus size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_svg')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_svg')}
            disabled={readOnly || !workspacePath || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => void addSvg()}>
            <FileCode2 size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_audio')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_audio')}
            disabled={readOnly || !workspacePath || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => void addMedia('audio')}>
            <Music2 size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_video')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_video')}
            disabled={readOnly || !workspacePath || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => void addMedia('video')}>
            <Video size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_flowchart_node')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_flowchart_node')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => addDiagramNode('flowchart')}>
            <GitBranch size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.add_mindmap_node')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.add_mindmap_node')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => addDiagramNode('mindmap')}>
            <Network size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.import_mermaid')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.import_mermaid')}
            disabled={readOnly || currentDocument.items.length >= CANVAS_MAX_ITEMS}
            onClick={() => {
              setMermaidError(null)
              setMermaidOpen(true)
            }}>
            <Workflow size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.connect_nodes')} delay={800}>
          <Button
            type="button"
            variant={connectMode ? 'secondary' : 'ghost'}
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.connect_nodes')}
            disabled={readOnly || currentDocument.items.filter((item) => item.type === 'node').length < 2}
            onClick={() => {
              setConnectMode((value) => !value)
              setConnectingFrom(null)
            }}>
            <Link2 size={16} />
          </Button>
        </Tooltip>
        <Tooltip content={t('agent.preview_pane.canvas.delete')} delay={800}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('agent.preview_pane.canvas.delete')}
            disabled={readOnly || !selectedItem}
            onClick={deleteSelected}>
            <Trash2 size={16} />
          </Button>
        </Tooltip>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-auto p-4">
          <svg
            ref={svgRef}
            data-testid="canvas-editor-board"
            role="img"
            aria-label={t('agent.preview_pane.canvas.board')}
            viewBox={
              activeFrame
                ? `${activeFrame.x} ${activeFrame.y} ${activeFrame.width} ${activeFrame.height}`
                : `0 0 ${currentDocument.width} ${currentDocument.height}`
            }
            className="mx-auto h-auto max-h-full w-full overflow-hidden rounded-xl border border-border-subtle bg-background shadow-sm"
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}>
            <defs>
              <marker
                id="canvas-arrow"
                markerWidth="8"
                markerHeight="8"
                refX="6"
                refY="3"
                orient="auto"
                markerUnits="strokeWidth">
                <path d="M0,0 L0,6 L6,3 z" className="fill-border-strong" />
              </marker>
            </defs>
            <rect
              data-canvas-background
              width={currentDocument.width}
              height={currentDocument.height}
              className="fill-background"
              onPointerDown={() => setSelectedId(null)}
            />
            {currentDocument.items.map((item, index) =>
              item.type === 'frame' ? (
                <CanvasItem
                  key={item.id}
                  index={index}
                  item={item}
                  workspacePath={workspacePath}
                  selected={selectedId === item.id}
                  readOnly={readOnly}
                  onSelect={(id) => {
                    setSelectedId(id)
                    setActiveFrameId(id)
                  }}
                  onPointerDown={handlePointerDown}
                />
              ) : null
            )}
            {currentDocument.items.map((item) =>
              item.type === 'connector' ? (
                <CanvasConnector
                  key={item.id}
                  connector={item}
                  items={currentDocument.items}
                  selected={selectedId === item.id}
                  readOnly={readOnly}
                  onSelect={setSelectedId}
                />
              ) : null
            )}
            {currentDocument.items.map((item, index) =>
              isCanvasPositionedItem(item) && item.type !== 'frame' ? (
                <CanvasItem
                  key={item.id}
                  index={index}
                  item={item}
                  workspacePath={workspacePath}
                  selected={selectedId === item.id}
                  readOnly={readOnly}
                  onSelect={setSelectedId}
                  onPointerDown={handlePointerDown}
                />
              ) : null
            )}
          </svg>
        </div>
        {selectedItem && (
          <aside className="w-60 shrink-0 overflow-auto border-l border-border-subtle bg-card p-3">
            {selectedItem.type === 'rectangle' ||
            selectedItem.type === 'node' ||
            selectedItem.type === 'image' ||
            selectedItem.type === 'audio' ||
            selectedItem.type === 'video' ||
            selectedItem.type === 'svg' ||
            selectedItem.type === 'frame' ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t('agent.preview_pane.canvas.width')}</span>
                  <Input
                    aria-label={t('agent.preview_pane.canvas.width')}
                    type="number"
                    min={1}
                    value={selectedItem.width}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        resizeCanvasRectangle(
                          documentRef.current,
                          selectedItem.id,
                          event.currentTarget.valueAsNumber,
                          selectedItem.height
                        )
                      )
                    }
                  />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t('agent.preview_pane.canvas.height')}</span>
                  <Input
                    aria-label={t('agent.preview_pane.canvas.height')}
                    type="number"
                    min={1}
                    value={selectedItem.height}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        resizeCanvasRectangle(
                          documentRef.current,
                          selectedItem.id,
                          selectedItem.width,
                          event.currentTarget.valueAsNumber
                        )
                      )
                    }
                  />
                </label>
              </div>
            ) : null}
            {selectedItem.type === 'text' || selectedItem.type === 'node' || selectedItem.type === 'connector' ? (
              <label className="space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.text')}</span>
                <Textarea.Input
                  aria-label={t('agent.preview_pane.canvas.text')}
                  rows={8}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.text ?? ''}
                  disabled={readOnly}
                  onChange={(event) =>
                    commit(updateCanvasText(documentRef.current, selectedItem.id, event.currentTarget.value))
                  }
                />
              </label>
            ) : null}
            {selectedItem.type === 'image' ? (
              <label className="space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.alt_text')}</span>
                <Textarea.Input
                  aria-label={t('agent.preview_pane.canvas.alt_text')}
                  rows={4}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.alt ?? ''}
                  disabled={readOnly}
                  onChange={(event) =>
                    commit({
                      ...documentRef.current,
                      items: documentRef.current.items.map((item) =>
                        item.id === selectedItem.id && item.type === 'image'
                          ? { ...item, alt: event.currentTarget.value }
                          : item
                      )
                    })
                  }
                />
              </label>
            ) : null}
            {selectedItem.type === 'audio' || selectedItem.type === 'video' ? (
              <label className="space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.media_title')}</span>
                <Input
                  aria-label={t('agent.preview_pane.canvas.media_title')}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.title ?? ''}
                  disabled={readOnly}
                  onChange={(event) => {
                    commit({
                      ...documentRef.current,
                      items: documentRef.current.items.map((item) =>
                        item.id === selectedItem.id && (item.type === 'audio' || item.type === 'video')
                          ? { ...item, title: event.currentTarget.value }
                          : item
                      )
                    })
                  }}
                />
              </label>
            ) : null}
            {selectedItem.type === 'frame' || selectedItem.type === 'svg' ? (
              <label className="space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.title')}</span>
                <Input
                  aria-label={t('agent.preview_pane.canvas.title')}
                  maxLength={selectedItem.type === 'frame' ? 200 : CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.title ?? ''}
                  disabled={readOnly}
                  onChange={(event) => {
                    if (selectedItem.type === 'frame' && !event.currentTarget.value.trim()) return
                    commit({
                      ...documentRef.current,
                      items: documentRef.current.items.map((item) =>
                        item.id === selectedItem.id && (item.type === 'frame' || item.type === 'svg')
                          ? { ...item, title: event.currentTarget.value }
                          : item
                      )
                    })
                  }}
                />
              </label>
            ) : null}
          </aside>
        )}
      </div>
      <Dialog
        open={mermaidOpen}
        onOpenChange={(open) => {
          if (mermaidBusy) return
          setMermaidOpen(open)
          if (!open) setMermaidError(null)
        }}>
        <DialogContent closeLabel={t('common.close')} showCloseButton={!mermaidBusy}>
          <DialogHeader>
            <DialogTitle>{t('agent.preview_pane.canvas.import_mermaid')}</DialogTitle>
            <DialogDescription>{t('agent.preview_pane.canvas.import_mermaid_description')}</DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant={mermaidInputKind === 'mermaid' ? 'secondary' : 'ghost'}
              aria-pressed={mermaidInputKind === 'mermaid'}
              disabled={mermaidBusy}
              onClick={() => switchMermaidKind('mermaid')}>
              {t('agent.preview_pane.canvas.import_mermaid_kind_mermaid')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mermaidInputKind === 'markdown' ? 'secondary' : 'ghost'}
              aria-pressed={mermaidInputKind === 'markdown'}
              disabled={mermaidBusy}
              onClick={() => switchMermaidKind('markdown')}>
              {t('agent.preview_pane.canvas.import_mermaid_kind_markdown')}
            </Button>
          </div>
          <Textarea.Input
            aria-label={t('agent.preview_pane.canvas.import_mermaid')}
            rows={10}
            value={mermaidSource}
            placeholder={
              mermaidInputKind === 'markdown'
                ? t('agent.preview_pane.canvas.import_mermaid_placeholder_markdown')
                : t('agent.preview_pane.canvas.import_mermaid_placeholder')
            }
            disabled={mermaidBusy}
            hasError={mermaidError !== null || mermaidDraft.kind === 'no-headings'}
            onChange={(event) => setMermaidSource(event.currentTarget.value)}
          />
          {mermaidError || mermaidDraft.kind === 'no-headings' ? (
            <p role="alert" className="text-xs text-destructive">
              {mermaidDraft.kind === 'no-headings'
                ? t('agent.preview_pane.canvas.import_mermaid_no_headings')
                : mermaidError}
            </p>
          ) : null}
          <div className="space-y-1">
            <p className="text-xs font-medium text-muted-foreground">
              {t('agent.preview_pane.canvas.import_mermaid_preview')}
            </p>
            <div
              ref={mermaidPreviewRef}
              role="group"
              aria-label={t('agent.preview_pane.canvas.import_mermaid_preview')}
              aria-busy={mermaidPreviewLoading}
              className="max-h-56 min-h-24 overflow-auto rounded-md border border-border bg-background-subtle p-3 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full">
              {mermaidPreviewSvg ? (
                // Why innerHTML: sanitizeCanvasSvg already stripped scripts and external references.
                <div dangerouslySetInnerHTML={{ __html: mermaidPreviewSvg }} />
              ) : (
                <p className={cn('text-xs', mermaidPreviewError ? 'text-destructive' : 'text-muted-foreground')}>
                  {mermaidPreviewError ?? t('agent.preview_pane.canvas.import_mermaid_preview_empty')}
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={mermaidBusy} onClick={() => setMermaidOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              disabled={mermaidBusy || mermaidDraft.kind !== 'ready'}
              onClick={() => void importMermaid()}>
              {t('agent.preview_pane.canvas.import_mermaid_insert')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
