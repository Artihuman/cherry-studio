import DOMPurify from 'dompurify'
import {
  BringToFront,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  FileCode2,
  GitBranch,
  Hand,
  ImagePlus,
  Link2,
  Maximize2,
  Minus,
  Music2,
  Network,
  PanelsTopLeft,
  Plus,
  Redo2,
  Search,
  SendToBack,
  Square,
  Trash2,
  Type,
  Undo2,
  Video,
  Wand2,
  Workflow,
  X
} from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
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
import { layoutCanvasDocument } from '@shared/types/canvasLayout'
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
  createRectangleItem,
  createSvgItem,
  createTextItem,
  duplicateCanvasItem,
  isCanvasPositionedItem,
  moveCanvasItem,
  nudgeCanvasItem,
  removeCanvasItem,
  reorderCanvasItem,
  resizeCanvasItem,
  updateCanvasText,
  type CanvasDocument
} from './canvasDocument'
import { exportCanvas } from './canvasExport'
import { snapCanvasRect, type CanvasSnapGuide } from './canvasSnap'
import {
  boardViewport,
  centerViewportOn,
  contentBounds,
  fitViewport,
  viewportDelta,
  viewportPoint,
  zoomPercent,
  zoomViewport,
  type CanvasRect
} from './canvasViewport'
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

/** How many documents the in-editor undo stack keeps before dropping the oldest. */
const CANVAS_HISTORY_LIMIT = 60
/** Consecutive edits of the same field within this window collapse into one undo step. */
const CANVAS_HISTORY_COALESCE_MS = 800
/** Keyboard nudge distance in board units; Shift multiplies it. */
const CANVAS_NUDGE_STEP = 1
const CANVAS_NUDGE_STEP_LARGE = 10

interface CanvasEditorProps {
  document: CanvasDocument
  onChange: (document: CanvasDocument) => void
  workspacePath?: AbsoluteFilePath
  readOnly?: boolean
  className?: string
}

type PositionedItem = Exclude<CanvasDocument['items'][number], { type: 'connector' }>

interface CanvasDrag {
  mode: 'move' | 'resize'
  itemId: string
  originX: number
  originY: number
  originWidth: number
  originHeight: number
  startClientX: number
  startClientY: number
  /** Board units per screen pixel, captured once so the gesture does not drift while dragging. */
  scaleX: number
  scaleY: number
  /** The document as it was before the gesture, so undo lands on the pre-drag state. */
  before: CanvasDocument
  /** Set once the pointer actually moved, so a click that selects does not create an undo step. */
  moved: boolean
}

interface CanvasPan {
  startClientX: number
  startClientY: number
  originX: number
  originY: number
  scaleX: number
  scaleY: number
}

const logger = loggerService.withContext('CanvasEditor')

export function sanitizeCanvasSvg(source: string): string {
  return DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'animate', 'set', 'use'],
    FORBID_ATTR: ['onload', 'onclick', 'href', 'xlink:href']
  })
}

/** Screen pixels per board unit, derived from the rendered board box. */
function boardScale(rect: { width: number; height: number }, viewport: CanvasRect) {
  return {
    scaleX: viewport.width / (rect.width || 1),
    scaleY: viewport.height / (rect.height || 1)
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

function ToolButton({
  label,
  disabled,
  active,
  onClick,
  children
}: {
  label: string
  disabled?: boolean
  active?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip content={label} delay={800}>
      <Button
        type="button"
        variant={active ? 'secondary' : 'ghost'}
        size="icon-sm"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onClick}>
        {children}
      </Button>
    </Tooltip>
  )
}

function itemLabel(item: PositionedItem, index: number, t: (key: string) => string): string {
  const key =
    item.type === 'node'
      ? item.variant === 'flowchart'
        ? 'agent.preview_pane.canvas.flowchart_node'
        : 'agent.preview_pane.canvas.mindmap_node'
      : item.type === 'rectangle'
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
  return `${t(key)} ${index + 1}`
}

const CanvasItem = memo(function CanvasItem({
  index,
  item,
  workspacePath,
  selected,
  connectSource,
  readOnly,
  onSelect,
  onPointerDown,
  onContextMenu
}: {
  index: number
  item: PositionedItem
  workspacePath?: AbsoluteFilePath
  selected: boolean
  connectSource?: boolean
  readOnly: boolean
  onSelect: (itemId: string) => void
  onPointerDown: (event: ReactPointerEvent<SVGGElement>, item: PositionedItem) => void
  onContextMenu: (itemId: string) => void
}) {
  const { t } = useTranslation()
  const label = itemLabel(item, index, t)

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
          event.stopPropagation()
          onSelect(item.id)
        }
      }}
      onContextMenu={() => onContextMenu(item.id)}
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
            <div className="flex h-full items-center justify-center overflow-hidden text-base leading-6 whitespace-pre-wrap break-words text-center text-foreground">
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
            <div className="h-full overflow-hidden text-base leading-6 whitespace-pre-wrap break-words text-foreground">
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
      {connectSource && !readOnly ? (
        <rect
          data-canvas-connect-source
          x={item.x - 10}
          y={item.y - 10}
          width={item.width + 20}
          height={item.height + 20}
          rx="20"
          className="pointer-events-none fill-none stroke-primary stroke-2"
        />
      ) : null}
    </g>
  )
})

/** Shared failure UI for canvas media; HTML so the retry button stays a real control. */
function ItemLoadFailure({ label, onRetry }: { label: string; onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center text-xs">
      <span className="w-full truncate text-muted-foreground">{label}</span>
      <span className="text-destructive">{t('agent.preview_pane.canvas.load_failed')}</span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        className="pointer-events-auto"
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onRetry()
        }}>
        {t('agent.preview_pane.canvas.retry')}
      </Button>
    </div>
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
  const [error, setError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  useEffect(() => {
    setUrl(undefined)
    setError(false)
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) {
      setError(true)
      return
    }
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
        if (disposed) return
        logger.warn('Failed to load canvas image', { relativePath: item.relativePath, error })
        setError(true)
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath, retryKey])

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
      {error ? (
        <foreignObject x={item.x} y={item.y} width={item.width} height={item.height}>
          <ItemLoadFailure
            label={item.alt || item.relativePath || t('agent.preview_pane.canvas.image_unavailable')}
            onRetry={() => setRetryKey((key) => key + 1)}
          />
        </foreignObject>
      ) : url ? (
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
  const [error, setError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  useEffect(() => {
    setUrl(undefined)
    setError(false)
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) {
      setError(true)
      return
    }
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
        if (disposed) return
        logger.warn('Failed to load canvas SVG', { relativePath: item.relativePath, error })
        setError(true)
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath, retryKey])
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
      {error ? (
        <foreignObject x={item.x} y={item.y} width={item.width} height={item.height}>
          <ItemLoadFailure
            label={item.title || item.relativePath || t('agent.preview_pane.canvas.svg_unavailable')}
            onRetry={() => setRetryKey((key) => key + 1)}
          />
        </foreignObject>
      ) : url ? (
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
  const [error, setError] = useState(false)
  const [retryKey, setRetryKey] = useState(0)
  useEffect(() => {
    setUrl(undefined)
    setError(false)
    if (!workspacePath) return
    let disposed = false
    let objectUrl: string | undefined
    const absolutePath = AbsoluteFilePathSchema.safeParse(joinPath(workspacePath, item.relativePath))
    if (!absolutePath.success) {
      setError(true)
      return
    }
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
        if (disposed) return
        logger.warn('Failed to load canvas media', { relativePath: item.relativePath, error })
        setError(true)
      })
    return () => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [item.relativePath, workspacePath, retryKey])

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
          {error ? (
            <ItemLoadFailure label={item.relativePath} onRetry={() => setRetryKey((key) => key + 1)} />
          ) : url ? (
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

const CanvasConnector = memo(function CanvasConnector({
  connector,
  items,
  selected,
  readOnly,
  onSelect,
  onContextMenu
}: {
  connector: Extract<CanvasDocument['items'][number], { type: 'connector' }>
  items: CanvasDocument['items']
  selected: boolean
  readOnly: boolean
  onSelect: (itemId: string) => void
  onContextMenu: (itemId: string) => void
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
          event.stopPropagation()
          onSelect(connector.id)
        }
      }}
      onContextMenu={() => onContextMenu(connector.id)}
      onPointerDown={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onSelect(connector.id)
      }}>
      <path
        d={path}
        className={cn('fill-none stroke-2', selected ? 'stroke-primary' : 'stroke-muted-foreground')}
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
})

export default function CanvasEditor({
  document,
  onChange,
  workspacePath,
  readOnly = false,
  className
}: CanvasEditorProps) {
  const { t } = useTranslation()
  const rootRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const boardRef = useRef<HTMLDivElement>(null)
  const [currentDocument, setCurrentDocument] = useState(document)
  const documentRef = useRef(currentDocument)
  const dragRef = useRef<CanvasDrag | null>(null)
  const panRef = useRef<CanvasPan | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [activeFrameId, setActiveFrameId] = useState<string>()
  const [connectMode, setConnectMode] = useState(false)
  const [connectingFrom, setConnectingFrom] = useState<string | null>(null)
  const [connectPointer, setConnectPointer] = useState<{ x: number; y: number } | null>(null)
  const [guides, setGuides] = useState<CanvasSnapGuide[]>([])
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchIndex, setSearchIndex] = useState(0)
  const [viewport, setViewport] = useState<CanvasRect>(() => boardViewport(document))
  const viewportRef = useRef(viewport)
  const [panMode, setPanMode] = useState(false)
  const [spacePressed, setSpacePressed] = useState(false)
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
  const connectOrigin = useMemo(() => {
    const item = currentDocument.items.find((candidate) => candidate.id === connectingFrom)
    if (!item || !isCanvasPositionedItem(item)) return undefined
    return { x: item.x + item.width / 2, y: item.y + item.height / 2 }
  }, [connectingFrom, currentDocument.items])
  const frames = useMemo(() => currentDocument.items.filter((item) => item.type === 'frame'), [currentDocument.items])
  const activeFrame = useMemo(() => frames.find((item) => item.id === activeFrameId), [activeFrameId, frames])
  const nodeCount = useMemo(
    () => currentDocument.items.filter((item) => item.type === 'node').length,
    [currentDocument.items]
  )
  const isBoardEmpty = currentDocument.items.length === 0
  const searchMatches = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return []
    return currentDocument.items.filter((item) => {
      const text =
        item.type === 'text' || item.type === 'node' || item.type === 'connector'
          ? (item.text ?? '')
          : item.type === 'frame' || item.type === 'svg'
            ? (item.title ?? '')
            : item.type === 'image'
              ? (item.alt ?? '')
              : item.type === 'audio' || item.type === 'video'
                ? (item.title ?? '')
                : ''
      return text.toLowerCase().includes(query)
    })
  }, [currentDocument.items, searchQuery])
  const zoom = zoomPercent(viewport, currentDocument)
  /** Handle size in board units, so the grip keeps a constant on-screen size at any zoom. */
  const handleSize = Math.max(8, viewport.width / 90)
  const guideStroke = Math.max(0.6, viewport.width / 1200)

  useEffect(() => {
    viewportRef.current = viewport
  }, [viewport])

  useEffect(() => {
    if (dragRef.current || document.revision === currentDocument.revision) return
    // An Agent can add a whole diagram while the editor is open. Bring the new
    // content into view instead of leaving the user staring at the old area.
    const knownIds = new Set(currentDocument.items.map((item) => item.id))
    const added = document.items.filter(
      (item): item is PositionedItem => isCanvasPositionedItem(item) && !knownIds.has(item.id)
    )
    documentRef.current = document
    setCurrentDocument(document)
    if (added.length) {
      const bounds = contentBounds({ width: document.width, height: document.height, items: added }, 48)
      if (bounds) setViewport((current) => centerViewportOn(current, bounds))
    }
    if (selectedId && !document.items.some((item) => item.id === selectedId)) setSelectedId(null)
    if (activeFrameId && !document.items.some((item) => item.id === activeFrameId && item.type === 'frame')) {
      setActiveFrameId(undefined)
    }
  }, [activeFrameId, currentDocument.items, currentDocument.revision, document, selectedId])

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

  /* ── History ───────────────────────────────────────────────────────────── */

  const historyRef = useRef<{
    past: CanvasDocument[]
    future: CanvasDocument[]
    lastKey?: string
    lastAt: number
  }>({ past: [], future: [], lastAt: 0 })
  const [, setHistoryVersion] = useState(0)
  const bumpHistory = useCallback(() => setHistoryVersion((version) => version + 1), [])

  /** Push an explicit snapshot. The drag gesture calls this lazily, on the first real movement. */
  const recordSnapshot = useCallback(
    (snapshot: CanvasDocument) => {
      const history = historyRef.current
      history.past.push(snapshot)
      if (history.past.length > CANVAS_HISTORY_LIMIT) history.past.shift()
      history.future.length = 0
      history.lastKey = undefined
      history.lastAt = Date.now()
      bumpHistory()
    },
    [bumpHistory]
  )

  /**
   * Record the current document as an undo step.
   *
   * `coalesceKey` folds a burst of edits to the same field (typing in a text box) into one step,
   * so undo moves by intent instead of by keystroke.
   */
  const pushHistory = useCallback(
    (coalesceKey?: string) => {
      const history = historyRef.current
      const now = Date.now()
      if (coalesceKey && history.lastKey === coalesceKey && now - history.lastAt < CANVAS_HISTORY_COALESCE_MS) {
        history.lastAt = now
        return
      }
      recordSnapshot(documentRef.current)
      history.lastKey = coalesceKey
      history.lastAt = now
    },
    [recordSnapshot]
  )

  const apply = useCallback(
    (next: CanvasDocument) => {
      documentRef.current = next
      setCurrentDocument(next)
      onChange(next)
    },
    [onChange]
  )

  const commit = useCallback(
    (next: CanvasDocument, coalesceKey?: string) => {
      if (next === documentRef.current) return
      pushHistory(coalesceKey)
      apply(next)
    },
    [apply, pushHistory]
  )

  const undo = useCallback(() => {
    const history = historyRef.current
    const previous = history.past.pop()
    if (!previous) return
    history.future.push(documentRef.current)
    history.lastKey = undefined
    bumpHistory()
    apply(previous)
  }, [apply, bumpHistory])

  const redo = useCallback(() => {
    const history = historyRef.current
    const next = history.future.pop()
    if (!next) return
    history.past.push(documentRef.current)
    history.lastKey = undefined
    bumpHistory()
    apply(next)
  }, [apply, bumpHistory])

  /* ── Viewport ──────────────────────────────────────────────────────────── */

  const boardBounds = useCallback(() => {
    const current = documentRef.current
    const positioned = current.items.filter(isCanvasPositionedItem)
    const content = positioned.filter((item) => item.type !== 'frame')
    return (
      contentBounds(
        { width: current.width, height: current.height, items: content.length ? content : positioned },
        48
      ) ?? boardViewport(current)
    )
  }, [])

  const focusRect = useCallback((rect: CanvasRect) => {
    setViewport({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })
  }, [])

  const fitView = useCallback(() => {
    const bounds = svgRef.current?.getBoundingClientRect()
    setViewport(fitViewport(boardBounds(), { width: bounds?.width ?? 0, height: bounds?.height ?? 0 }))
  }, [boardBounds])

  const zoomBy = useCallback((factor: number) => {
    const bounds = svgRef.current?.getBoundingClientRect()
    const view = viewportRef.current
    const anchor =
      bounds && bounds.width > 0
        ? viewportPoint(view, bounds, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        : { x: view.x + view.width / 2, y: view.y + view.height / 2 }
    setViewport((current) => zoomViewport(current, factor, anchor, documentRef.current))
  }, [])

  /** Select a text match and centre the board on it, wrapping around at both ends. */
  const focusSearchMatch = useCallback(
    (index: number) => {
      if (!searchMatches.length) return
      const safe = ((index % searchMatches.length) + searchMatches.length) % searchMatches.length
      setSearchIndex(safe)
      const item = searchMatches[safe]
      setSelectedId(item.id)
      const rect = isCanvasPositionedItem(item)
        ? { x: item.x, y: item.y, width: item.width, height: item.height }
        : (() => {
            const from = currentDocument.items.find((candidate) => candidate.id === item.fromId)
            const to = currentDocument.items.find((candidate) => candidate.id === item.toId)
            if (!from || !to || !isCanvasPositionedItem(from) || !isCanvasPositionedItem(to)) return undefined
            return {
              x: (from.x + from.width / 2 + to.x + to.width / 2) / 2 - 40,
              y: (from.y + from.height / 2 + to.y + to.height / 2) / 2 - 40,
              width: 80,
              height: 80
            }
          })()
      if (rect) setViewport((current) => centerViewportOn(current, rect))
    },
    [currentDocument.items, searchMatches]
  )

  useEffect(() => {
    if (!searchOpen) return
    setSearchIndex(0)
    if (searchMatches.length) focusSearchMatch(0)
  }, [focusSearchMatch, searchMatches, searchOpen, searchQuery])

  // Native listener: React's wheel handler is passive, so it cannot stop the pane from scrolling.
  useEffect(() => {
    const element = boardRef.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      // Navigation stays available in read-only mode; only editing is locked.
      const bounds = element.getBoundingClientRect()
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault()
        const anchor = viewportPoint(viewportRef.current, bounds, event.clientX, event.clientY)
        const factor = Math.exp(-event.deltaY * 0.002)
        setViewport((current) => zoomViewport(current, factor, anchor, documentRef.current))
        return
      }
      event.preventDefault()
      const delta = viewportDelta(viewportRef.current, bounds, event.deltaX, event.deltaY)
      setViewport((current) => ({ ...current, x: current.x + delta.x, y: current.y + delta.y }))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [])

  /* ── Item creation ─────────────────────────────────────────────────────── */

  const canAdd = !readOnly && currentDocument.items.length < CANVAS_MAX_ITEMS

  const handleExport = async (format: 'png' | 'svg') => {
    if (!svgRef.current) return
    try {
      await exportCanvas(svgRef.current, currentDocument, undefined, format)
      toast.success(t('agent.preview_pane.canvas.export_success'))
    } catch (error) {
      logger.error('Failed to export canvas', { format, error })
      toast.error(t('agent.preview_pane.canvas.export_failed'))
    }
  }

  const addRectangle = () => {
    if (!canAdd) return
    const item = {
      ...placeInsideFrame(createRectangleItem(documentRef.current), activeFrame),
      ...(activeFrameId && { frameId: activeFrameId })
    }
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
  }

  const addText = () => {
    if (!canAdd) return
    const item = {
      ...placeInsideFrame(createTextItem(documentRef.current, t('agent.preview_pane.canvas.text')), activeFrame),
      ...(activeFrameId && { frameId: activeFrameId })
    }
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
  }

  const addDiagramNode = (variant: 'flowchart' | 'mindmap') => {
    if (!canAdd) return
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
    if (!canAdd || !workspacePath) return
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
    if (!canAdd || !workspacePath) return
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
    if (!canAdd) return
    const item = createFrameItem(
      documentRef.current,
      t('agent.preview_pane.canvas.frame_title', { index: frames.length + 1 })
    )
    commit(addCanvasItem(documentRef.current, item))
    setSelectedId(item.id)
    setActiveFrameId(item.id)
    focusRect({ x: item.x, y: item.y, width: item.width, height: item.height })
  }

  const addSvg = async () => {
    if (!canAdd || !workspacePath) return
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

  /* ── Item editing ──────────────────────────────────────────────────────── */

  const deleteSelected = useCallback(() => {
    if (readOnly || !selectedId) return
    commit(removeCanvasItem(documentRef.current, selectedId))
    setSelectedId(null)
  }, [commit, readOnly, selectedId])

  const duplicateSelected = useCallback(() => {
    if (readOnly || !selectedId) return
    const duplicated = duplicateCanvasItem(documentRef.current, selectedId)
    if (!duplicated) {
      toast.warning(t('agent.preview_pane.canvas.duplicate_failed'))
      return
    }
    commit(duplicated.document)
    setSelectedId(duplicated.id)
  }, [commit, readOnly, selectedId, t])

  const reorderSelected = useCallback(
    (direction: 'front' | 'back') => {
      if (readOnly || !selectedId) return
      commit(reorderCanvasItem(documentRef.current, selectedId, direction))
    },
    [commit, readOnly, selectedId]
  )

  const tidyLayout = () => {
    if (readOnly) return
    const next = layoutCanvasDocument(documentRef.current)
    if (next === documentRef.current) return
    commit(next)
  }

  const nudgeSelected = (dx: number, dy: number) => {
    if (readOnly || !selectedId) return
    const next = nudgeCanvasItem(documentRef.current, selectedId, dx, dy)
    if (next === documentRef.current) return
    commit(next, `nudge:${selectedId}`)
  }

  /* ── Pointer gestures ──────────────────────────────────────────────────── */

  /** The SVG is the board's painted box; the wrapper only exists to host the gesture surface. */
  const measureBoard = () => svgRef.current?.getBoundingClientRect() ?? boardRef.current?.getBoundingClientRect()

  const measureScale = () => {
    const bounds = measureBoard()
    return boardScale({ width: bounds?.width ?? 0, height: bounds?.height ?? 0 }, viewportRef.current)
  }

  /**
   * The board's shortcuts live on the editor root, which only hears keys while focus is inside it.
   * Pointer gestures therefore hand focus back to the root, so `Delete` and `Ctrl+Z` work right
   * after clicking a shape or the empty canvas.
   */
  const focusBoard = () => rootRef.current?.focus({ preventScroll: true })

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<SVGGElement>, item: PositionedItem) => {
      // A pan gesture owns the pointer; let it bubble to the board instead of starting a drag.
      if (panMode || spacePressed || event.button === 1) return
      if (readOnly) {
        // Viewers cannot edit, but they still need to inspect an item's properties.
        setSelectedId(item.id)
        if (item.type === 'frame') setActiveFrameId(item.id)
        return
      }
      focusBoard()
      if ((event.target as Element).closest('audio, video')) {
        setSelectedId(item.id)
        return
      }
      event.preventDefault()
      event.stopPropagation()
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
        setConnectPointer(null)
        return
      }
      const { scaleX, scaleY } = measureScale()
      dragRef.current = {
        mode: 'move',
        itemId: item.id,
        originX: item.x,
        originY: item.y,
        originWidth: item.width,
        originHeight: item.height,
        startClientX: event.clientX,
        startClientY: event.clientY,
        scaleX,
        scaleY,
        before: documentRef.current,
        moved: false
      }
      setSelectedId(item.id)
      if (item.type === 'frame') setActiveFrameId(item.id)
      event.currentTarget.setPointerCapture?.(event.pointerId)
    },
    [panMode, spacePressed, readOnly, focusBoard, connectMode, connectingFrom, commit, measureScale]
  )

  const selectFrame = useCallback((id: string) => {
    setSelectedId(id)
    setActiveFrameId(id)
  }, [])

  const beginResize = (event: ReactPointerEvent<SVGRectElement>, item: PositionedItem) => {
    if (readOnly) return
    event.preventDefault()
    event.stopPropagation()
    const { scaleX, scaleY } = measureScale()
    dragRef.current = {
      mode: 'resize',
      itemId: item.id,
      originX: item.x,
      originY: item.y,
      originWidth: item.width,
      originHeight: item.height,
      startClientX: event.clientX,
      startClientY: event.clientY,
      scaleX,
      scaleY,
      before: documentRef.current,
      moved: false
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handleBoardPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    focusBoard()
    const isPanGesture = panMode || spacePressed || event.button === 1
    if (!isPanGesture) return
    event.preventDefault()
    const { scaleX, scaleY } = measureScale()
    panRef.current = {
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: viewportRef.current.x,
      originY: viewportRef.current.y,
      scaleX,
      scaleY
    }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (pan) {
      setViewport((current) => ({
        ...current,
        x: pan.originX - (event.clientX - pan.startClientX) * pan.scaleX,
        y: pan.originY - (event.clientY - pan.startClientY) * pan.scaleY
      }))
      return
    }
    if (connectMode && connectingFrom) {
      const bounds = measureBoard()
      if (bounds) setConnectPointer(viewportPoint(viewportRef.current, bounds, event.clientX, event.clientY))
    }
    const drag = dragRef.current
    if (!drag || readOnly) return
    const dx = (event.clientX - drag.startClientX) * drag.scaleX
    const dy = (event.clientY - drag.startClientY) * drag.scaleY
    if (!drag.moved) {
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return
      drag.moved = true
      recordSnapshot(drag.before)
    }
    if (drag.mode === 'resize') {
      const next = resizeCanvasItem(documentRef.current, drag.itemId, drag.originWidth + dx, drag.originHeight + dy)
      documentRef.current = next
      setCurrentDocument(next)
      return
    }
    const candidate = {
      x: drag.originX + dx,
      y: drag.originY + dy,
      width: drag.originWidth,
      height: drag.originHeight
    }
    // Frames are containers, not alignment targets: snapping to one would pin every child to it.
    const others = documentRef.current.items.filter(
      (item): item is PositionedItem => isCanvasPositionedItem(item) && item.id !== drag.itemId && item.type !== 'frame'
    )
    const snapped = snapCanvasRect(candidate, others)
    setGuides(snapped.guides)
    const next = moveCanvasItem(documentRef.current, drag.itemId, snapped.x, snapped.y)
    documentRef.current = next
    setCurrentDocument(next)
  }

  const finishGesture = () => {
    panRef.current = null
    setGuides([])
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.moved) onChange(documentRef.current)
  }

  /* ── Import ────────────────────────────────────────────────────────────── */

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
      const bounds = svgRef.current?.getBoundingClientRect()
      setViewport(fitViewport(boardBounds(), { width: bounds?.width ?? 0, height: bounds?.height ?? 0 }))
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

  /* ── Render ────────────────────────────────────────────────────────────── */

  const selectedPositioned = selectedItem && isCanvasPositionedItem(selectedItem) ? selectedItem : undefined
  const canTidy = !readOnly && currentDocument.items.filter((item) => item.type === 'node').length > 1
  const history = historyRef.current

  return (
    <div
      ref={rootRef}
      className={cn('flex h-full min-h-0 flex-col bg-background-subtle', className)}
      tabIndex={-1}
      onKeyDown={(event) => {
        const target = event.target as Element
        // Typing in a field, or a toolbar button handling its own keys, is not a board shortcut.
        if (target.closest('input, textarea') || target.tagName === 'BUTTON') return
        if (event.defaultPrevented) return
        if (event.key === ' ') {
          event.preventDefault()
          setSpacePressed(true)
          return
        }
        const command = event.metaKey || event.ctrlKey
        if (command && event.key.toLowerCase() === 'z') {
          event.preventDefault()
          if (event.shiftKey) redo()
          else undo()
          return
        }
        if (command && event.key.toLowerCase() === 'y') {
          event.preventDefault()
          redo()
          return
        }
        if (command && event.key.toLowerCase() === 'd') {
          event.preventDefault()
          duplicateSelected()
          return
        }
        if (command && (event.key === '+' || event.key === '=')) {
          event.preventDefault()
          zoomBy(1.2)
          return
        }
        if (command && event.key === '-') {
          event.preventDefault()
          zoomBy(1 / 1.2)
          return
        }
        if (event.key === 'Escape') {
          setConnectMode(false)
          setConnectingFrom(null)
          setConnectPointer(null)
          setSelectedId(null)
          return
        }
        if (!selectedId) return
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          deleteSelected()
          return
        }
        const step = event.shiftKey ? CANVAS_NUDGE_STEP_LARGE : CANVAS_NUDGE_STEP
        if (event.key === 'ArrowLeft') {
          event.preventDefault()
          nudgeSelected(-step, 0)
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          nudgeSelected(step, 0)
        } else if (event.key === 'ArrowUp') {
          event.preventDefault()
          nudgeSelected(0, -step)
        } else if (event.key === 'ArrowDown') {
          event.preventDefault()
          nudgeSelected(0, step)
        }
      }}
      onKeyUp={(event) => {
        if (event.key === ' ') setSpacePressed(false)
      }}>
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle px-2">
        {frames.length ? (
          <>
            <ToolButton
              label={t('agent.preview_pane.canvas.previous_frame')}
              disabled={!activeFrameId}
              onClick={() => {
                const index = frames.findIndex((item) => item.id === activeFrameId)
                const frame = frames[index <= 0 ? 0 : index - 1]
                setActiveFrameId(frame.id)
                focusRect({ x: frame.x, y: frame.y, width: frame.width, height: frame.height })
              }}>
              <ChevronLeft size={16} />
            </ToolButton>
            <Button
              type="button"
              variant={activeFrameId ? 'secondary' : 'ghost'}
              size="sm"
              onClick={() => {
                if (activeFrameId) {
                  setActiveFrameId(undefined)
                  fitView()
                } else if (frames[0]) {
                  setActiveFrameId(frames[0].id)
                  focusRect(frames[0])
                }
              }}>
              {activeFrame?.title ?? t('agent.preview_pane.canvas.all_frames')}
            </Button>
            <ToolButton
              label={t('agent.preview_pane.canvas.next_frame')}
              disabled={!activeFrameId || activeFrameId === frames.at(-1)?.id}
              onClick={() => {
                const index = frames.findIndex((item) => item.id === activeFrameId)
                const frame = frames[Math.min(frames.length - 1, index + 1)]
                setActiveFrameId(frame.id)
                focusRect({ x: frame.x, y: frame.y, width: frame.width, height: frame.height })
              }}>
              <ChevronRight size={16} />
            </ToolButton>
            <span aria-hidden className="mx-1 h-5 w-px bg-border-subtle" />
          </>
        ) : null}
        <ToolButton label={t('agent.preview_pane.canvas.add_frame')} disabled={!canAdd} onClick={addFrame}>
          <PanelsTopLeft size={16} />
        </ToolButton>
        <ToolButton label={t('agent.preview_pane.canvas.add_rectangle')} disabled={!canAdd} onClick={addRectangle}>
          <Square size={16} />
        </ToolButton>
        <ToolButton label={t('agent.preview_pane.canvas.add_text')} disabled={!canAdd} onClick={addText}>
          <Type size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.add_image')}
          disabled={!canAdd || !workspacePath}
          onClick={() => void addImage()}>
          <ImagePlus size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.add_svg')}
          disabled={!canAdd || !workspacePath}
          onClick={() => void addSvg()}>
          <FileCode2 size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.add_audio')}
          disabled={!canAdd || !workspacePath}
          onClick={() => void addMedia('audio')}>
          <Music2 size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.add_video')}
          disabled={!canAdd || !workspacePath}
          onClick={() => void addMedia('video')}>
          <Video size={16} />
        </ToolButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-border-subtle" />
        <ToolButton
          label={t('agent.preview_pane.canvas.add_flowchart_node')}
          disabled={!canAdd}
          onClick={() => addDiagramNode('flowchart')}>
          <GitBranch size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.add_mindmap_node')}
          disabled={!canAdd}
          onClick={() => addDiagramNode('mindmap')}>
          <Network size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.import_mermaid')}
          disabled={!canAdd}
          onClick={() => {
            setMermaidError(null)
            setMermaidOpen(true)
          }}>
          <Workflow size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.connect_nodes')}
          active={connectMode}
          disabled={readOnly || nodeCount < 2}
          onClick={() => {
            setConnectMode((value) => !value)
            setConnectingFrom(null)
            setConnectPointer(null)
          }}>
          <Link2 size={16} />
        </ToolButton>
        <ToolButton label={t('agent.preview_pane.canvas.tidy')} disabled={!canTidy} onClick={tidyLayout}>
          <Wand2 size={16} />
        </ToolButton>
        <ToolButton label={t('common.search')} active={searchOpen} onClick={() => setSearchOpen((open) => !open)}>
          <Search size={16} />
        </ToolButton>
        <span aria-hidden className="mx-1 h-5 w-px bg-border-subtle" />
        <ToolButton
          label={t('agent.preview_pane.canvas.pan')}
          active={panMode}
          disabled={readOnly}
          onClick={() => setPanMode((value) => !value)}>
          <Hand size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.undo')}
          disabled={readOnly || !history.past.length}
          onClick={undo}>
          <Undo2 size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.redo')}
          disabled={readOnly || !history.future.length}
          onClick={redo}>
          <Redo2 size={16} />
        </ToolButton>
        <ToolButton label={t('agent.preview_pane.canvas.export_png')} onClick={() => void handleExport('png')}>
          <Download size={16} />
        </ToolButton>
        <ToolButton label={t('agent.preview_pane.canvas.export_svg')} onClick={() => void handleExport('svg')}>
          <FileCode2 size={16} />
        </ToolButton>
        <ToolButton
          label={t('agent.preview_pane.canvas.delete')}
          disabled={readOnly || !selectedItem}
          onClick={deleteSelected}>
          <Trash2 size={16} />
        </ToolButton>
      </div>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="relative min-h-0 min-w-0 flex-1">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <div
                ref={boardRef}
                data-testid="canvas-board-surface"
                className={cn('h-full w-full touch-none', panMode || spacePressed ? 'cursor-grab' : undefined)}
                onPointerDown={handleBoardPointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={finishGesture}
                onPointerCancel={finishGesture}>
                <svg
                  ref={svgRef}
                  data-testid="canvas-editor-board"
                  role="img"
                  aria-label={t('agent.preview_pane.canvas.board')}
                  viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
                  className="h-full w-full overflow-hidden bg-background">
                  <defs>
                    <marker
                      id="canvas-arrow"
                      markerWidth="8"
                      markerHeight="8"
                      refX="6"
                      refY="3"
                      orient="auto"
                      markerUnits="strokeWidth">
                      <path d="M0,0 L0,6 L6,3 z" className="fill-muted-foreground" />
                    </marker>
                    <pattern id="canvas-grid" width="24" height="24" patternUnits="userSpaceOnUse" data-canvas-grid>
                      <circle cx="1" cy="1" r="1" className="fill-border-subtle" />
                    </pattern>
                  </defs>
                  <rect
                    data-canvas-background
                    width={currentDocument.width}
                    height={currentDocument.height}
                    className="fill-background"
                    onPointerDown={() => {
                      setSelectedId(null)
                      if (readOnly) return
                      setConnectMode(false)
                      setConnectingFrom(null)
                      setConnectPointer(null)
                    }}
                  />
                  <rect
                    aria-hidden
                    width={currentDocument.width}
                    height={currentDocument.height}
                    fill="url(#canvas-grid)"
                    className="pointer-events-none"
                  />
                  {currentDocument.items.map((item, index) =>
                    item.type === 'frame' ? (
                      <CanvasItem
                        key={item.id}
                        index={index}
                        item={item}
                        workspacePath={workspacePath}
                        selected={selectedId === item.id}
                        connectSource={connectingFrom === item.id}
                        readOnly={readOnly}
                        onSelect={selectFrame}
                        onPointerDown={handlePointerDown}
                        onContextMenu={setSelectedId}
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
                        onContextMenu={setSelectedId}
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
                        connectSource={connectingFrom === item.id}
                        readOnly={readOnly}
                        onSelect={setSelectedId}
                        onPointerDown={handlePointerDown}
                        onContextMenu={setSelectedId}
                      />
                    ) : null
                  )}
                  {connectOrigin && connectPointer ? (
                    <line
                      aria-hidden
                      data-canvas-connect-preview
                      x1={connectOrigin.x}
                      y1={connectOrigin.y}
                      x2={connectPointer.x}
                      y2={connectPointer.y}
                      className="pointer-events-none stroke-primary stroke-2"
                      strokeDasharray="8 6"
                      markerEnd="url(#canvas-arrow)"
                    />
                  ) : null}
                  {guides.map((guide, index) => (
                    <line
                      key={`${guide.axis}-${index}`}
                      aria-hidden
                      data-canvas-guide
                      x1={guide.axis === 'x' ? guide.position : guide.start}
                      x2={guide.axis === 'x' ? guide.position : guide.end}
                      y1={guide.axis === 'x' ? guide.start : guide.position}
                      y2={guide.axis === 'x' ? guide.end : guide.position}
                      strokeWidth={guideStroke}
                      strokeDasharray={`${guideStroke * 4} ${guideStroke * 3}`}
                      className="pointer-events-none stroke-primary"
                    />
                  ))}
                  {selectedPositioned && !readOnly ? (
                    <rect
                      data-testid="canvas-resize-handle"
                      aria-hidden
                      x={selectedPositioned.x + selectedPositioned.width - handleSize / 2}
                      y={selectedPositioned.y + selectedPositioned.height - handleSize / 2}
                      width={handleSize}
                      height={handleSize}
                      rx={handleSize / 4}
                      className="cursor-nwse-resize fill-background stroke-primary"
                      strokeWidth={guideStroke}
                      onPointerDown={(event) => beginResize(event, selectedPositioned)}
                    />
                  ) : null}
                </svg>
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={t('agent.preview_pane.canvas.item_menu')}>
              <ContextMenuItem disabled={readOnly || !selectedItem} onSelect={duplicateSelected}>
                <Copy />
                {t('agent.preview_pane.canvas.duplicate')}
              </ContextMenuItem>
              <ContextMenuItem disabled={readOnly || !selectedItem} onSelect={() => reorderSelected('front')}>
                <BringToFront />
                {t('agent.preview_pane.canvas.bring_to_front')}
              </ContextMenuItem>
              <ContextMenuItem disabled={readOnly || !selectedItem} onSelect={() => reorderSelected('back')}>
                <SendToBack />
                {t('agent.preview_pane.canvas.send_to_back')}
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem variant="destructive" disabled={readOnly || !selectedItem} onSelect={deleteSelected}>
                <Trash2 />
                {t('agent.preview_pane.canvas.delete')}
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
          {searchOpen ? (
            <div className="absolute right-3 top-3 z-10 flex items-center gap-1 rounded-lg border border-border-subtle bg-popover p-1 shadow-sm">
              <Input
                autoFocus
                aria-label={t('common.search')}
                placeholder={t('common.search')}
                value={searchQuery}
                className="h-7 w-44"
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    focusSearchMatch(searchIndex + (event.shiftKey ? -1 : 1))
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setSearchOpen(false)
                  }
                }}
              />
              <span className="min-w-14 text-center text-xs tabular-nums text-muted-foreground">
                {searchQuery.trim() && !searchMatches.length
                  ? t('common.no_results')
                  : `${searchMatches.length ? searchIndex + 1 : 0}/${searchMatches.length}`}
              </span>
              <ToolButton
                label={t('common.previous')}
                disabled={!searchMatches.length}
                onClick={() => focusSearchMatch(searchIndex - 1)}>
                <ChevronUp size={14} />
              </ToolButton>
              <ToolButton
                label={t('common.next')}
                disabled={!searchMatches.length}
                onClick={() => focusSearchMatch(searchIndex + 1)}>
                <ChevronDown size={14} />
              </ToolButton>
              <ToolButton label={t('common.close')} onClick={() => setSearchOpen(false)}>
                <X size={14} />
              </ToolButton>
            </div>
          ) : null}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-end p-3">
            <div className="pointer-events-auto flex items-center gap-0.5 rounded-lg border border-border-subtle bg-popover p-0.5 shadow-sm">
              <ToolButton label={t('agent.preview_pane.canvas.zoom_out')} onClick={() => zoomBy(1 / 1.2)}>
                <Minus size={14} />
              </ToolButton>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('agent.preview_pane.canvas.zoom_reset')}
                className="h-7 min-w-14 px-1 text-xs tabular-nums"
                onClick={() => setViewport(boardViewport(documentRef.current))}>
                {zoom}%
              </Button>
              <ToolButton label={t('agent.preview_pane.canvas.zoom_in')} onClick={() => zoomBy(1.2)}>
                <Plus size={14} />
              </ToolButton>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-border-subtle" />
              <ToolButton label={t('agent.preview_pane.canvas.fit_view')} onClick={fitView}>
                <Maximize2 size={14} />
              </ToolButton>
            </div>
          </div>
          {isBoardEmpty ? (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
              <p className="text-sm font-medium text-foreground">{t('agent.preview_pane.canvas.empty_title')}</p>
              <p className="max-w-sm text-xs text-muted-foreground">{t('agent.preview_pane.canvas.empty_hint')}</p>
              {!readOnly ? (
                <div className="pointer-events-auto flex flex-wrap justify-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`${t('agent.preview_pane.canvas.empty_title')}: ${t('agent.preview_pane.canvas.add_text')}`}
                    onClick={addText}>
                    <Type size={14} />
                    {t('agent.preview_pane.canvas.add_text')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`${t('agent.preview_pane.canvas.empty_title')}: ${t('agent.preview_pane.canvas.import_mermaid')}`}
                    onClick={() => {
                      setMermaidError(null)
                      setMermaidOpen(true)
                    }}>
                    <Workflow size={14} />
                    {t('agent.preview_pane.canvas.import_mermaid')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    aria-label={`${t('agent.preview_pane.canvas.empty_title')}: ${t('agent.preview_pane.canvas.add_rectangle')}`}
                    onClick={addRectangle}>
                    <Square size={14} />
                    {t('agent.preview_pane.canvas.add_rectangle')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        {selectedItem && (
          <aside className="w-60 shrink-0 overflow-auto border-l border-border-subtle bg-card p-3">
            {selectedPositioned ? (
              <div className="mb-2 grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t('agent.preview_pane.canvas.position_x')}</span>
                  <Input
                    aria-label={t('agent.preview_pane.canvas.position_x')}
                    type="number"
                    min={0}
                    value={Math.round(selectedPositioned.x)}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        moveCanvasItem(
                          documentRef.current,
                          selectedPositioned.id,
                          event.currentTarget.valueAsNumber,
                          selectedPositioned.y
                        ),
                        `x:${selectedPositioned.id}`
                      )
                    }
                  />
                </label>
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t('agent.preview_pane.canvas.position_y')}</span>
                  <Input
                    aria-label={t('agent.preview_pane.canvas.position_y')}
                    type="number"
                    min={0}
                    value={Math.round(selectedPositioned.y)}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        moveCanvasItem(
                          documentRef.current,
                          selectedPositioned.id,
                          selectedPositioned.x,
                          event.currentTarget.valueAsNumber
                        ),
                        `y:${selectedPositioned.id}`
                      )
                    }
                  />
                </label>
              </div>
            ) : null}
            {selectedPositioned ? (
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1 text-xs text-muted-foreground">
                  <span>{t('agent.preview_pane.canvas.width')}</span>
                  <Input
                    aria-label={t('agent.preview_pane.canvas.width')}
                    type="number"
                    min={1}
                    value={selectedPositioned.width}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        resizeCanvasItem(
                          documentRef.current,
                          selectedPositioned.id,
                          event.currentTarget.valueAsNumber,
                          selectedPositioned.height
                        ),
                        `w:${selectedPositioned.id}`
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
                    value={selectedPositioned.height}
                    disabled={readOnly}
                    onChange={(event) =>
                      commit(
                        resizeCanvasItem(
                          documentRef.current,
                          selectedPositioned.id,
                          selectedPositioned.width,
                          event.currentTarget.valueAsNumber
                        ),
                        `h:${selectedPositioned.id}`
                      )
                    }
                  />
                </label>
              </div>
            ) : null}
            {selectedItem.type === 'text' || selectedItem.type === 'node' || selectedItem.type === 'connector' ? (
              <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.text')}</span>
                <Textarea.Input
                  aria-label={t('agent.preview_pane.canvas.text')}
                  rows={8}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.text ?? ''}
                  disabled={readOnly}
                  onChange={(event) =>
                    commit(
                      updateCanvasText(documentRef.current, selectedItem.id, event.currentTarget.value),
                      `text:${selectedItem.id}`
                    )
                  }
                />
              </label>
            ) : null}
            {selectedItem.type === 'image' ? (
              <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.alt_text')}</span>
                <Textarea.Input
                  aria-label={t('agent.preview_pane.canvas.alt_text')}
                  rows={4}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.alt ?? ''}
                  disabled={readOnly}
                  onChange={(event) =>
                    commit(
                      {
                        ...documentRef.current,
                        items: documentRef.current.items.map((item) =>
                          item.id === selectedItem.id && item.type === 'image'
                            ? { ...item, alt: event.currentTarget.value }
                            : item
                        )
                      },
                      `alt:${selectedItem.id}`
                    )
                  }
                />
              </label>
            ) : null}
            {selectedItem.type === 'audio' || selectedItem.type === 'video' ? (
              <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.media_title')}</span>
                <Input
                  aria-label={t('agent.preview_pane.canvas.media_title')}
                  maxLength={CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.title ?? ''}
                  disabled={readOnly}
                  onChange={(event) =>
                    commit(
                      {
                        ...documentRef.current,
                        items: documentRef.current.items.map((item) =>
                          item.id === selectedItem.id && (item.type === 'audio' || item.type === 'video')
                            ? { ...item, title: event.currentTarget.value }
                            : item
                        )
                      },
                      `title:${selectedItem.id}`
                    )
                  }
                />
              </label>
            ) : null}
            {selectedItem.type === 'frame' || selectedItem.type === 'svg' ? (
              <label className="mt-2 block space-y-1 text-xs text-muted-foreground">
                <span>{t('agent.preview_pane.canvas.title')}</span>
                <Input
                  aria-label={t('agent.preview_pane.canvas.title')}
                  maxLength={selectedItem.type === 'frame' ? 200 : CANVAS_MAX_TEXT_LENGTH}
                  value={selectedItem.title ?? ''}
                  disabled={readOnly}
                  onChange={(event) => {
                    if (selectedItem.type === 'frame' && !event.currentTarget.value.trim()) return
                    commit(
                      {
                        ...documentRef.current,
                        items: documentRef.current.items.map((item) =>
                          item.id === selectedItem.id && (item.type === 'frame' || item.type === 'svg')
                            ? { ...item, title: event.currentTarget.value }
                            : item
                        )
                      },
                      `title:${selectedItem.id}`
                    )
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
