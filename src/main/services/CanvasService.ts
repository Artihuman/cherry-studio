import { randomUUID } from 'node:crypto'
import { access, mkdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'

import { and, desc, eq } from 'drizzle-orm'
import { ZodError } from 'zod'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import { canvasTable, type CanvasRow } from '@data/db/schemas/canvas'
import { agentSessionService } from '@data/services/AgentSessionService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { timestampToISO } from '@data/services/utils/rowMappers'
import { loggerService } from '@logger'
import { validatePath } from '@main/ai/mcp/servers/filesystem'
import { trackCanvasEvent } from '@main/services/CanvasTelemetryService'
import { getMetadataByPath, readEditSnapshot } from '@main/services/file'
import { atomicWriteFile, atomicWriteIfUnchanged, copyNew, hashContent, PathStaleVersionError } from '@main/utils/file'
import { DataApiErrorFactory } from '@shared/data/api/errors'
import type { CanvasEntity } from '@shared/data/api/schemas/canvases'
import { IpcError } from '@shared/ipc/errors/IpcError'
import type { CanvasIpcResult } from '@shared/ipc/schemas/canvas'
import type { CanvasPatchOperation } from '@shared/types/canvas'
import {
  applyCanvasOperations,
  CANVAS_FILE_SUFFIX,
  createEmptyCanvasDocument,
  describeCanvasParseFailure,
  MAX_OPS_PER_PATCH,
  parseCanvasDocument,
  serializeCanvasDocument,
  type CanvasDocument
} from '@shared/types/canvas'
import {
  composeCanvasDiagram,
  layoutCanvasInsertion,
  type CanvasDiagramSpec,
  type CanvasInsertionItemSpec
} from '@shared/types/canvasLayout'
import type { AbsoluteFilePath } from '@shared/types/file'
import { AbsoluteFilePathSchema } from '@shared/types/file'

const logger = loggerService.withContext('CanvasService')

export type CanvasChangeSource = 'ui' | 'agent' | 'external'

/**
 * Readable summary of a rejected patch.
 *
 * `applyCanvasOperations` raises plain errors for the common mistakes — a
 * duplicate id, a missing item, a field that does not belong to the item's
 * type — and those messages are already sentences. Only the document-level
 * violations reach it through `CanvasDocumentSchema.parse`, whose Zod error
 * message is the raw issues array serialized as JSON; that is folded into a
 * sentence here so the model and the user read the same thing.
 */
function describeCanvasPatchFailure(error: unknown): string {
  if (error instanceof ZodError) {
    const detail = error.issues
      .map((issue) => issue.message)
      .filter((message) => Boolean(message))
      .join('; ')
    return `Canvas patch is invalid: ${detail}`
  }
  return error instanceof Error ? error.message : String(error)
}

/** A canvas title doubles as its file name, so it has to survive every supported filesystem. */
function canvasFileStem(title: string): string {
  return title
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, 60)
    .trim()
}

/** Whole milliseconds elapsed since `startedAt`; the only timing value telemetry accepts. */
function elapsedMs(startedAt: number): number {
  const elapsed = performance.now() - startedAt
  return Number.isFinite(elapsed) && elapsed >= 0 ? Math.round(elapsed) : 0
}

/**
 * How many canvas assets are inspected at once while validating media references.
 *
 * A 500-item board may reference 500 assets, and opening them all in a single
 * `Promise.all` exhausts file descriptors on ordinary machines. The lookups are
 * therefore pipelined in small windows; the failure semantics stay the same —
 * one broken reference fails the whole write.
 */
export const MEDIA_VALIDATION_CONCURRENCY = 8

/**
 * Run `task` over `items` with at most `limit` calls in flight.
 *
 * Workers pull from a shared cursor instead of slicing the input into waves, so
 * one slow lookup does not stall a whole window. The first failure is remembered,
 * scheduling stops, and the error is rethrown once every worker has settled —
 * that keeps a partially failed run from leaking an unhandled rejection.
 */
export async function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>
): Promise<void> {
  const width = Math.min(Math.max(1, Math.floor(limit)), items.length)
  let cursor = 0
  let failed = false
  let failure: unknown
  const workers = Array.from({ length: width }, async () => {
    while (!failed && cursor < items.length) {
      const item = items[cursor]
      cursor += 1
      try {
        await task(item)
      } catch (error) {
        if (!failed) {
          failed = true
          failure = error
        }
      }
    }
  })
  await Promise.all(workers)
  if (failed) throw failure
}

/** A canvas item that owns a workspace file which can be validated on write. */
type CanvasAssetItem = Extract<CanvasDocument['items'][number], { type: 'image' | 'audio' | 'video' | 'svg' }>

function isCanvasAssetItem(item: CanvasDocument['items'][number]): item is CanvasAssetItem {
  return item.type === 'image' || item.type === 'audio' || item.type === 'video' || item.type === 'svg'
}

/** Reject a malformed batch list before it enters the per-file write queue. */
function assertPatchBatches(batches: readonly CanvasPatchOperation[][]): void {
  if (batches.length === 0) {
    throw new IpcError('CANVAS_INVALID_PATCH', 'A canvas patch batch is empty')
  }
  for (const batch of batches) {
    if (batch.length === 0) {
      throw new IpcError('CANVAS_INVALID_PATCH', 'A canvas patch batch must hold at least one operation')
    }
    if (batch.length > MAX_OPS_PER_PATCH) {
      throw new IpcError('CANVAS_INVALID_PATCH', `A canvas patch holds at most ${MAX_OPS_PER_PATCH} operations`)
    }
  }
}

export class CanvasService {
  /**
   * Per-file write queues.
   *
   * `atomicWriteIfUnchanged` re-reads the on-disk version before it renames, but
   * that check and the rename are separated by awaits. Two patches that both read
   * revision 0 therefore both pass the check and then commit in turn, silently
   * losing the first update. Serialising the whole read→check→write sequence per
   * file makes the second writer observe what the first one committed, so it
   * fails with a revision conflict instead of overwriting it.
   */
  private readonly writeQueues = new Map<string, Promise<void>>()

  /** Run `task` after every previously queued write to the same file has settled. */
  private serializeWrite<T>(absolutePath: string, task: () => Promise<T>): Promise<T> {
    const previous = this.writeQueues.get(absolutePath) ?? Promise.resolve()
    // Chain off both outcomes: one failed write must not poison the queue.
    const run = previous.then(task, task)
    const settled = run.then(
      () => undefined,
      () => undefined
    )
    this.writeQueues.set(absolutePath, settled)
    void settled.then(() => {
      if (this.writeQueues.get(absolutePath) === settled) this.writeQueues.delete(absolutePath)
    })
    return run
  }

  async createForSession(agentSessionId: string): Promise<CanvasIpcResult> {
    const session = agentSessionService.getById(agentSessionId)
    return this.create(AbsoluteFilePathSchema.parse(session.workspace.path), 'agent')
  }

  async openForSession(agentSessionId: string, relativePath: string): Promise<CanvasIpcResult> {
    const session = agentSessionService.getById(agentSessionId)
    return this.open(AbsoluteFilePathSchema.parse(session.workspace.path), relativePath)
  }

  async applyPatchForSession(
    agentSessionId: string,
    input: { relativePath: string; baseRevision: number; operations: CanvasPatchOperation[] }
  ): Promise<CanvasIpcResult> {
    const session = agentSessionService.getById(agentSessionId)
    return this.applyPatch(
      {
        workspacePath: AbsoluteFilePathSchema.parse(session.workspace.path),
        ...input
      },
      'agent'
    )
  }

  /**
   * Compose a diagram from a node/edge description, laid out and appended in one revision.
   *
   * The layout runs here rather than in the model's head: an agent that has to invent
   * coordinates produces overlapping boxes, while a description of the graph is something
   * it can get right.
   */
  async composeForSession(
    agentSessionId: string,
    input: { relativePath: string; baseRevision: number; diagram: CanvasDiagramSpec }
  ): Promise<CanvasIpcResult> {
    const session = agentSessionService.getById(agentSessionId)
    const workspacePath = AbsoluteFilePathSchema.parse(session.workspace.path)
    const { absolutePath } = await this.resolveFile(workspacePath, input.relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    if (parsed.document.revision !== input.baseRevision) {
      throw new IpcError('CANVAS_REVISION_CONFLICT', 'Canvas changed since it was read', {
        expectedRevision: input.baseRevision,
        currentRevision: parsed.document.revision
      })
    }
    let composed: CanvasDocument
    try {
      composed = composeCanvasDiagram(parsed.document, input.diagram)
    } catch (error) {
      throw new IpcError('CANVAS_INVALID_DIAGRAM', error instanceof Error ? error.message : String(error))
    }
    const known = new Set(parsed.document.items.map((item) => item.id))
    const operations: CanvasPatchOperation[] = composed.items
      .filter((item) => !known.has(item.id))
      .map((item) => ({ op: 'add', item }))
    return this.applyPatch(
      {
        workspacePath,
        relativePath: input.relativePath,
        baseRevision: input.baseRevision,
        operations
      },
      'agent'
    )
  }

  async insertForSession(
    agentSessionId: string,
    input: {
      relativePath: string
      baseRevision: number
      items: readonly CanvasInsertionItemSpec[]
    }
  ): Promise<CanvasIpcResult> {
    const session = agentSessionService.getById(agentSessionId)
    const workspacePath = AbsoluteFilePathSchema.parse(session.workspace.path)
    const { absolutePath } = await this.resolveFile(workspacePath, input.relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    if (parsed.document.revision !== input.baseRevision) {
      throw new IpcError('CANVAS_REVISION_CONFLICT', 'Canvas changed since it was read', {
        expectedRevision: input.baseRevision,
        currentRevision: parsed.document.revision
      })
    }
    let inserted: CanvasDocument
    try {
      inserted = layoutCanvasInsertion(parsed.document, input.items)
    } catch (error) {
      throw new IpcError('CANVAS_INVALID_DIAGRAM', error instanceof Error ? error.message : String(error))
    }
    const known = new Set(parsed.document.items.map((item) => item.id))
    const operations: CanvasPatchOperation[] = inserted.items
      .filter((item) => !known.has(item.id))
      .map((item) => ({ op: 'add', item }))
    return this.applyPatch(
      {
        workspacePath,
        relativePath: input.relativePath,
        baseRevision: input.baseRevision,
        operations
      },
      'agent'
    )
  }

  async create(workspacePath?: AbsoluteFilePath, source: 'ui' | 'agent' = 'ui'): Promise<CanvasIpcResult> {
    const startedAt = performance.now()
    const workspace = workspacePath
      ? this.requireWorkspace(workspacePath)
      : agentWorkspaceService.findOrCreateByPath(application.getPath('feature.canvas.data'), {
          name: 'Canvas'
        })
    const relativePath = `canvas-${randomUUID()}${CANVAS_FILE_SUFFIX}`
    const absolutePath = await validatePath(relativePath, workspace.path)
    const parsedPath = AbsoluteFilePathSchema.parse(absolutePath)
    const document = createEmptyCanvasDocument()
    await atomicWriteFile(parsedPath, serializeCanvasDocument(document))
    const sync = this.syncMirror(parsedPath, document)
    const brandedWorkspacePath = AbsoluteFilePathSchema.parse(workspace.path)
    const result: CanvasIpcResult = {
      id: sync.id ?? randomUUID(),
      workspacePath: brandedWorkspacePath,
      relativePath,
      absolutePath: parsedPath,
      document,
      revision: document.revision,
      mirrorPending: sync.pending
    }
    // Metrics only: the title, the path and the board contents stay in the app.
    trackCanvasEvent('create', { itemCount: document.items.length, durationMs: elapsedMs(startedAt) })
    this.broadcast(result, source)
    return result
  }

  async importImage(
    workspacePath: AbsoluteFilePath,
    sourcePath: AbsoluteFilePath
  ): Promise<{ relativePath: string; width?: number; height?: number }> {
    const startedAt = performance.now()
    const workspace = this.requireWorkspace(workspacePath)
    const extension = path.extname(sourcePath).replace(/^\./, '').toLowerCase()
    if (!['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(extension)) {
      throw new IpcError('CANVAS_IMAGE_UNSUPPORTED', 'Unsupported canvas image')
    }
    const sourceMetadata = await getMetadataByPath(sourcePath)
    if (sourceMetadata.kind !== 'file' || sourceMetadata.type !== 'image') {
      throw new IpcError('CANVAS_IMAGE_INVALID', 'Selected file is not an image')
    }
    const assetDirectory = '.canvas-assets'
    await mkdir(path.join(workspace.path, assetDirectory), { recursive: true })
    const relativePath = `${assetDirectory}/image-${randomUUID()}.${extension}`
    const destination = AbsoluteFilePathSchema.parse(await validatePath(relativePath, workspace.path))
    await copyNew(sourcePath, destination)
    trackCanvasEvent('import', { format: 'image', durationMs: elapsedMs(startedAt) })
    return {
      relativePath,
      ...(sourceMetadata.width !== undefined && { width: sourceMetadata.width }),
      ...(sourceMetadata.height !== undefined && { height: sourceMetadata.height })
    }
  }

  async importMedia(
    workspacePath: AbsoluteFilePath,
    sourcePath: AbsoluteFilePath,
    kind: 'audio' | 'video'
  ): Promise<{ relativePath: string; kind: 'audio' | 'video' }> {
    const startedAt = performance.now()
    const workspace = this.requireWorkspace(workspacePath)
    const extension = path.extname(sourcePath).replace(/^\./, '').toLowerCase()
    const supported = kind === 'audio' ? ['mp3', 'wav', 'ogg', 'flac', 'aac'] : ['mp4', 'webm', 'ogv', 'mov', 'm4v']
    if (!supported.includes(extension)) {
      throw new IpcError('CANVAS_MEDIA_UNSUPPORTED', `Unsupported canvas ${kind}`)
    }
    const sourceMetadata = await getMetadataByPath(sourcePath)
    if (sourceMetadata.kind !== 'file' || sourceMetadata.type !== kind) {
      throw new IpcError('CANVAS_MEDIA_INVALID', `Selected file is not ${kind}`)
    }
    const assetDirectory = '.canvas-assets'
    await mkdir(path.join(workspace.path, assetDirectory), { recursive: true })
    const relativePath = `${assetDirectory}/${kind}-${randomUUID()}.${extension}`
    const destination = AbsoluteFilePathSchema.parse(await validatePath(relativePath, workspace.path))
    await copyNew(sourcePath, destination)
    trackCanvasEvent('import', { format: kind, durationMs: elapsedMs(startedAt) })
    return { relativePath, kind }
  }

  async importSvg(workspacePath: AbsoluteFilePath, sourcePath: AbsoluteFilePath): Promise<{ relativePath: string }> {
    const startedAt = performance.now()
    const workspace = this.requireWorkspace(workspacePath)
    if (path.extname(sourcePath).toLowerCase() !== '.svg') {
      throw new IpcError('CANVAS_SVG_UNSUPPORTED', 'Unsupported canvas SVG')
    }
    const sourceMetadata = await getMetadataByPath(sourcePath)
    if (sourceMetadata.kind !== 'file' || sourceMetadata.mime !== 'image/svg+xml') {
      throw new IpcError('CANVAS_SVG_INVALID', 'Selected file is not an SVG image')
    }
    const assetDirectory = '.canvas-assets'
    await mkdir(path.join(workspace.path, assetDirectory), { recursive: true })
    const relativePath = `${assetDirectory}/vector-${randomUUID()}.svg`
    const destination = AbsoluteFilePathSchema.parse(await validatePath(relativePath, workspace.path))
    await copyNew(sourcePath, destination)
    trackCanvasEvent('import', { format: 'svg', durationMs: elapsedMs(startedAt) })
    return { relativePath }
  }

  async open(workspacePath: AbsoluteFilePath, relativePath: string): Promise<CanvasIpcResult> {
    const startedAt = performance.now()
    const { workspace, absolutePath } = await this.resolveFile(workspacePath, relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) {
      trackCanvasEvent('invalid_document', { durationMs: elapsedMs(startedAt) })
      throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    }
    const sync = this.syncMirror(absolutePath, parsed.document)
    const brandedWorkspacePath = AbsoluteFilePathSchema.parse(workspace.path)
    trackCanvasEvent('open', { itemCount: parsed.document.items.length, durationMs: elapsedMs(startedAt) })
    return {
      id: sync.id ?? randomUUID(),
      workspacePath: brandedWorkspacePath,
      relativePath: this.relativePath(workspace.path, absolutePath),
      absolutePath,
      document: parsed.document,
      revision: parsed.document.revision,
      mirrorPending: sync.pending
    }
  }

  /**
   * Rename a canvas by renaming its file.
   *
   * The file name is the title, so this is the only rename that keeps the mirror row honest —
   * a title-only update would drift from `basename(relativePath)` on the next scan.
   */
  async rename(workspacePath: AbsoluteFilePath, relativePath: string, title: string): Promise<CanvasIpcResult> {
    const { workspace, absolutePath } = await this.resolveFile(workspacePath, relativePath)
    const stem = canvasFileStem(title)
    if (!stem) throw new IpcError('CANVAS_TITLE_INVALID', 'Canvas title must contain a letter or a number')
    const directory = path.posix.dirname(relativePath)
    const nextRelativePath = await this.availableRelativePath(workspace.path, directory === '.' ? '' : directory, stem)
    if (nextRelativePath === relativePath) return this.open(workspacePath, relativePath)
    const nextAbsolutePath = AbsoluteFilePathSchema.parse(await validatePath(nextRelativePath, workspace.path))
    await rename(absolutePath, nextAbsolutePath)
    this.invalidateMirror(absolutePath)
    const result = await this.open(workspacePath, nextRelativePath)
    this.broadcast(result, 'ui')
    return result
  }

  async duplicate(workspacePath: AbsoluteFilePath, relativePath: string): Promise<CanvasIpcResult> {
    const { workspace, absolutePath } = await this.resolveFile(workspacePath, relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    const directory = path.posix.dirname(relativePath)
    const nextRelativePath = await this.availableRelativePath(
      workspace.path,
      directory === '.' ? '' : directory,
      `${path.basename(relativePath, CANVAS_FILE_SUFFIX)}-copy`
    )
    const nextAbsolutePath = AbsoluteFilePathSchema.parse(await validatePath(nextRelativePath, workspace.path))
    await atomicWriteFile(nextAbsolutePath, serializeCanvasDocument(parsed.document))
    const sync = this.syncMirror(nextAbsolutePath, parsed.document)
    const result: CanvasIpcResult = {
      id: sync.id ?? randomUUID(),
      workspacePath: AbsoluteFilePathSchema.parse(workspace.path),
      relativePath: nextRelativePath,
      absolutePath: nextAbsolutePath,
      document: parsed.document,
      revision: parsed.document.revision,
      mirrorPending: sync.pending
    }
    this.broadcast(result, 'ui')
    return result
  }

  async remove(workspacePath: AbsoluteFilePath, relativePath: string): Promise<void> {
    const { absolutePath } = await this.resolveFile(workspacePath, relativePath)
    await rm(absolutePath, { force: true })
    this.invalidateMirror(absolutePath)
  }

  /**
   * Apply one bounded patch to a canvas.
   *
   * Delegates to {@link applyPatchBatch} with a single batch so both entry points
   * share the per-file write queue, the revision check and the telemetry contract.
   */
  async applyPatch(
    input: {
      workspacePath: AbsoluteFilePath
      relativePath: string
      baseRevision: number
      operations: CanvasPatchOperation[]
    },
    source: CanvasChangeSource
  ): Promise<CanvasIpcResult> {
    return this.applyPatchBatch(input.workspacePath, input.relativePath, input.baseRevision, [input.operations], source)
  }

  /**
   * Apply several bounded patches to one canvas in a single commit.
   *
   * High-throughput producers (skills, imports, agent pipelines) would otherwise
   * pay one read→check→write cycle per 100 operations. The batches are applied in
   * order **in memory** and written once, which makes the whole call all-or-nothing:
   * a failure in batch N leaves the file, the mirror and the subscribers exactly as
   * they were. Each batch still bumps the revision, so the returned revision is
   * `baseRevision + batches.length`.
   *
   * `source` defaults to `agent`: this entry point exists for model-driven writers.
   * There is no IPC channel for it yet — that needs a new route in the shared IPC
   * schema, which is owned by another workstream.
   */
  async applyPatchBatch(
    workspacePath: AbsoluteFilePath,
    relativePath: string,
    baseRevision: number,
    batches: CanvasPatchOperation[][],
    source: CanvasChangeSource = 'agent'
  ): Promise<CanvasIpcResult> {
    const startedAt = performance.now()
    // Shape checks run before the queue is entered so a malformed request never
    // holds the slot of a legitimate writer.
    assertPatchBatches(batches)
    const { workspace, absolutePath } = await this.resolveFile(workspacePath, relativePath)
    const operationCount = batches.reduce((total, batch) => total + batch.length, 0)
    // The snapshot read, the revision check and the atomic write have to be one
    // uninterrupted sequence per file, or two in-flight patches both validate
    // against the same revision and the later commit wins silently.
    return this.serializeWrite(absolutePath, async () => {
      const snapshot = await readEditSnapshot(absolutePath)
      const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
      if (!parsed.ok) {
        trackCanvasEvent('invalid_document', { durationMs: elapsedMs(startedAt) })
        throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
      }
      if (parsed.document.revision !== baseRevision) {
        trackCanvasEvent('conflict', { durationMs: elapsedMs(startedAt) })
        throw new IpcError('CANVAS_REVISION_CONFLICT', 'Canvas changed since it was read', {
          expectedRevision: baseRevision,
          currentRevision: parsed.document.revision
        })
      }
      let document: CanvasDocument
      try {
        document = batches.reduce<CanvasDocument>(
          (current, batch) => applyCanvasOperations(current, batch),
          parsed.document
        )
      } catch (error) {
        throw new IpcError('CANVAS_INVALID_PATCH', describeCanvasPatchFailure(error))
      }
      await this.validateMediaReferences(workspace.path, document)
      const encoded = new TextEncoder().encode(serializeCanvasDocument(document))
      try {
        await atomicWriteIfUnchanged(absolutePath, encoded, snapshot.baseline.version, snapshot.baseline.contentHash)
      } catch (error) {
        if (error instanceof PathStaleVersionError) {
          trackCanvasEvent('conflict', { durationMs: elapsedMs(startedAt) })
          throw new IpcError('CANVAS_FILE_CONFLICT', 'Canvas file changed during patch')
        }
        throw error
      }
      const nextRelativePath = this.relativePath(workspace.path, absolutePath)
      const sync = this.syncMirror(absolutePath, document)
      const brandedWorkspacePath = AbsoluteFilePathSchema.parse(workspace.path)
      const result: CanvasIpcResult = {
        id: sync.id ?? randomUUID(),
        workspacePath: brandedWorkspacePath,
        relativePath: nextRelativePath,
        absolutePath,
        document,
        revision: document.revision,
        mirrorPending: sync.pending
      }
      trackCanvasEvent('patch', {
        itemCount: document.items.length,
        opCount: operationCount,
        durationMs: elapsedMs(startedAt)
      })
      this.broadcast(result, source)
      return result
    })
  }

  /**
   * Write-time guard for the canvas document format.
   *
   * A `.canvas.json` that does not parse is worse than a missing file: the
   * mirror row is dropped (`invalidateMirror`), so the canvas disappears from
   * every list and `open()` refuses it — the bytes stay on disk with no way
   * back. Every write path that can land a canvas document calls this before
   * committing, so such a document never reaches the disk.
   *
   * A path that is not a canvas document is not this guard's business and
   * passes through untouched.
   */
  async assertWritableCanvasContent(absolutePath: AbsoluteFilePath, data: string | Uint8Array): Promise<void> {
    if (!absolutePath.toLowerCase().endsWith(CANVAS_FILE_SUFFIX)) return
    const text = typeof data === 'string' ? data : new TextDecoder().decode(data)
    const parsed = parseCanvasDocument(text)
    if (!parsed.ok) {
      trackCanvasEvent('invalid_document')
      throw new IpcError('CANVAS_INVALID_DOCUMENT', describeCanvasParseFailure(parsed))
    }
  }

  /** Called after FileEditSession commits an ordinary editor write. */
  syncFileWrite(absolutePath: AbsoluteFilePath, data: Uint8Array): void {
    if (!absolutePath.toLowerCase().endsWith(CANVAS_FILE_SUFFIX)) return
    const parsed = parseCanvasDocument(new TextDecoder().decode(data))
    if (!parsed.ok) {
      this.invalidateMirror(absolutePath)
      logger.warn('Skipped invalid canvas mirror', { absolutePath, reason: parsed.reason })
      return
    }
    const sync = this.syncMirror(absolutePath, parsed.document)
    const workspace = this.findWorkspaceForPath(absolutePath)
    if (!workspace) return
    const relativePath = this.relativePath(workspace.path, absolutePath)
    const workspacePath = AbsoluteFilePathSchema.parse(workspace.path)
    this.broadcast(
      {
        id: sync.id ?? randomUUID(),
        workspacePath,
        relativePath,
        absolutePath,
        document: parsed.document,
        revision: parsed.document.revision,
        mirrorPending: sync.pending
      },
      'ui'
    )
  }

  list(workspaceId: string): CanvasEntity[] {
    const rows = application
      .get('DbService')
      .getDb()
      .select()
      .from(canvasTable)
      .where(eq(canvasTable.workspaceId, workspaceId))
      .orderBy(desc(canvasTable.updatedAt), desc(canvasTable.id))
      .all()
    return rows.map(this.toEntity)
  }

  /** Canvases the agent may see: the ones mirrored under its own session workspace. */
  listForSession(agentSessionId: string): CanvasEntity[] {
    const session = agentSessionService.getById(agentSessionId)
    const target = path.resolve(session.workspace.path)
    const workspace = agentWorkspaceService
      .list({ includeSystem: true })
      .find((candidate) => path.resolve(candidate.path) === target)
    return workspace ? this.list(workspace.id) : []
  }

  getById(id: string): CanvasEntity {
    const [row] = application
      .get('DbService')
      .getDb()
      .select()
      .from(canvasTable)
      .where(eq(canvasTable.id, id))
      .limit(1)
      .all()
    if (!row) throw DataApiErrorFactory.notFound('Canvas', id)
    return this.toEntity(row)
  }

  /** First free `stem`, `stem-2`, … inside `directory`, so a rename never clobbers a sibling. */
  private async availableRelativePath(workspacePath: string, directory: string, stem: string): Promise<string> {
    const prefix = directory ? `${directory}/` : ''
    for (let attempt = 1; ; attempt += 1) {
      const candidate = `${prefix}${attempt === 1 ? stem : `${stem}-${attempt}`}${CANVAS_FILE_SUFFIX}`
      const absolutePath = AbsoluteFilePathSchema.parse(await validatePath(candidate, workspacePath))
      try {
        await access(absolutePath)
      } catch {
        return candidate
      }
    }
  }

  private async resolveFile(workspacePath: AbsoluteFilePath, relativePath: string) {
    const workspace = this.requireWorkspace(workspacePath)
    if (path.isAbsolute(relativePath)) throw new IpcError('CANVAS_PATH_INVALID', 'Canvas path must be relative')
    const absolutePath = AbsoluteFilePathSchema.parse(await validatePath(relativePath, workspace.path))
    if (!absolutePath.toLowerCase().endsWith(CANVAS_FILE_SUFFIX)) {
      throw new IpcError('CANVAS_PATH_INVALID', 'Path is not a canvas document')
    }
    return { workspace, absolutePath }
  }

  /**
   * Every media item must point at a file that still exists and still matches its kind.
   *
   * A board can reference up to `CANVAS_MAX_ITEMS` assets, so the lookups run
   * through {@link forEachWithConcurrency} — the whole set is still checked and a
   * single bad reference still fails the write, but only
   * {@link MEDIA_VALIDATION_CONCURRENCY} files are open at a time.
   */
  private async validateMediaReferences(workspacePath: string, document: CanvasDocument): Promise<void> {
    const assets = document.items.filter(isCanvasAssetItem)
    await forEachWithConcurrency(assets, MEDIA_VALIDATION_CONCURRENCY, async (item) => {
      try {
        const absolutePath = AbsoluteFilePathSchema.parse(await validatePath(item.relativePath, workspacePath))
        const metadata = await getMetadataByPath(absolutePath)
        const valid =
          item.type === 'svg'
            ? metadata.kind === 'file' && metadata.mime === 'image/svg+xml'
            : metadata.kind === 'file' && metadata.type === item.type
        if (!valid) {
          throw new Error(`Not ${item.type}`)
        }
      } catch {
        throw new IpcError(
          `CANVAS_${item.type.toUpperCase()}_INVALID`,
          `Canvas ${item.type} is missing or invalid: ${item.relativePath}`
        )
      }
    })
  }

  private requireWorkspace(workspacePath: AbsoluteFilePath) {
    const normalized = path.resolve(workspacePath)
    const workspace = agentWorkspaceService
      .list({ includeSystem: true })
      .find((candidate) => path.resolve(candidate.path) === normalized)
    if (!workspace) throw new IpcError('CANVAS_WORKSPACE_UNREGISTERED', 'Workspace is not registered')
    return workspace
  }

  private findWorkspaceForPath(absolutePath: AbsoluteFilePath) {
    const target = path.resolve(absolutePath)
    return agentWorkspaceService
      .list({ includeSystem: true })
      .sort((left, right) => right.path.length - left.path.length)
      .find((workspace) => {
        const root = path.resolve(workspace.path)
        const relative = path.relative(root, target)
        return (
          relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
        )
      })
  }

  private relativePath(workspacePath: string, absolutePath: string): string {
    return path.relative(workspacePath, absolutePath).split(path.sep).join('/')
  }

  private syncMirror(absolutePath: AbsoluteFilePath, document: CanvasDocument): { id?: string; pending: boolean } {
    const workspace = this.findWorkspaceForPath(absolutePath)
    if (!workspace) return { pending: true }
    const relativePath = this.relativePath(workspace.path, absolutePath)
    const contentHash = hashContent(new TextEncoder().encode(serializeCanvasDocument(document)))
    try {
      const row = application.get('DbService').withWriteTx((tx) => {
        const [existing] = tx
          .select()
          .from(canvasTable)
          .where(and(eq(canvasTable.workspaceId, workspace.id), eq(canvasTable.relativePath, relativePath)))
          .limit(1)
          .all()
        if (existing) {
          const [updated] = tx
            .update(canvasTable)
            .set({
              revision: document.revision,
              contentHash,
              itemCount: document.items.length,
              title: path.basename(relativePath, CANVAS_FILE_SUFFIX)
            })
            .where(eq(canvasTable.id, existing.id))
            .returning()
            .all()
          if (!updated) throw new Error('Canvas mirror disappeared during update')
          return updated
        }

        const [inserted] = tx
          .insert(canvasTable)
          .values({
            id: randomUUID(),
            workspaceId: workspace.id,
            relativePath,
            title: path.basename(relativePath, CANVAS_FILE_SUFFIX),
            revision: document.revision,
            contentHash,
            itemCount: document.items.length
          })
          .returning()
          .all()
        return inserted
      })
      notifyDataApiDataChange([
        { endpoint: '/canvases', kind: 'membership', entityIds: [row.id] },
        { endpoint: '/canvases/:id', entityIds: [row.id] }
      ])
      return { id: row.id, pending: false }
    } catch (error) {
      logger.error('Canvas file committed but mirror update failed', error as Error)
      return { pending: true }
    }
  }

  private invalidateMirror(absolutePath: AbsoluteFilePath): void {
    const workspace = this.findWorkspaceForPath(absolutePath)
    if (!workspace) return
    const relativePath = this.relativePath(workspace.path, absolutePath)
    try {
      const [removed] = application
        .get('DbService')
        .getDb()
        .delete(canvasTable)
        .where(and(eq(canvasTable.workspaceId, workspace.id), eq(canvasTable.relativePath, relativePath)))
        .returning({ id: canvasTable.id })
        .all()
      if (removed) {
        notifyDataApiDataChange([
          { endpoint: '/canvases', kind: 'membership', entityIds: [removed.id] },
          { endpoint: '/canvases/:id', entityIds: [removed.id] }
        ])
      }
      application.get('IpcApiService').broadcast('canvas.invalidated', {
        workspacePath: workspace.path,
        relativePath
      })
    } catch (error) {
      logger.error('Failed to invalidate canvas mirror', error as Error)
    }
  }

  private broadcast(result: CanvasIpcResult, source: CanvasChangeSource): void {
    application.get('IpcApiService').broadcast('canvas.changed', { ...result, source })
  }

  private toEntity(row: CanvasRow): CanvasEntity {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      relativePath: row.relativePath,
      title: row.title,
      revision: row.revision,
      contentHash: row.contentHash,
      itemCount: row.itemCount,
      createdAt: timestampToISO(row.createdAt),
      updatedAt: timestampToISO(row.updatedAt)
    }
  }
}

export const canvasService = new CanvasService()
