import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { and, desc, eq } from 'drizzle-orm'

import { application } from '@application'
import { notifyDataApiDataChange } from '@data/dataApiDataChange'
import { canvasTable, type CanvasRow } from '@data/db/schemas/canvas'
import { agentSessionService } from '@data/services/AgentSessionService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { timestampToISO } from '@data/services/utils/rowMappers'
import { loggerService } from '@logger'
import { validatePath } from '@main/ai/mcp/servers/filesystem'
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
  parseCanvasDocument,
  serializeCanvasDocument,
  type CanvasDocument
} from '@shared/types/canvas'
import type { AbsoluteFilePath } from '@shared/types/file'
import { AbsoluteFilePathSchema } from '@shared/types/file'

const logger = loggerService.withContext('CanvasService')

export type CanvasChangeSource = 'ui' | 'agent' | 'external'

export class CanvasService {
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

  async create(workspacePath?: AbsoluteFilePath, source: 'ui' | 'agent' = 'ui'): Promise<CanvasIpcResult> {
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
    this.broadcast(result, source)
    return result
  }

  async importImage(
    workspacePath: AbsoluteFilePath,
    sourcePath: AbsoluteFilePath
  ): Promise<{ relativePath: string; width?: number; height?: number }> {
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
    return { relativePath, kind }
  }

  async importSvg(workspacePath: AbsoluteFilePath, sourcePath: AbsoluteFilePath): Promise<{ relativePath: string }> {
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
    return { relativePath }
  }

  async open(workspacePath: AbsoluteFilePath, relativePath: string): Promise<CanvasIpcResult> {
    const { workspace, absolutePath } = await this.resolveFile(workspacePath, relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    const sync = this.syncMirror(absolutePath, parsed.document)
    const brandedWorkspacePath = AbsoluteFilePathSchema.parse(workspace.path)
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

  async applyPatch(
    input: {
      workspacePath: AbsoluteFilePath
      relativePath: string
      baseRevision: number
      operations: CanvasPatchOperation[]
    },
    source: CanvasChangeSource
  ): Promise<CanvasIpcResult> {
    const { workspace, absolutePath } = await this.resolveFile(input.workspacePath, input.relativePath)
    const snapshot = await readEditSnapshot(absolutePath)
    const parsed = parseCanvasDocument(new TextDecoder().decode(snapshot.data))
    if (!parsed.ok) throw new IpcError('CANVAS_INVALID_DOCUMENT', parsed.error.message, { reason: parsed.reason })
    if (parsed.document.revision !== input.baseRevision) {
      throw new IpcError('CANVAS_REVISION_CONFLICT', 'Canvas changed since it was read', {
        expectedRevision: input.baseRevision,
        currentRevision: parsed.document.revision
      })
    }
    let document: CanvasDocument
    try {
      document = applyCanvasOperations(parsed.document, input.operations)
    } catch (error) {
      throw new IpcError('CANVAS_INVALID_PATCH', error instanceof Error ? error.message : String(error))
    }
    await this.validateMediaReferences(workspace.path, document)
    const encoded = new TextEncoder().encode(serializeCanvasDocument(document))
    try {
      await atomicWriteIfUnchanged(absolutePath, encoded, snapshot.baseline.version, snapshot.baseline.contentHash)
    } catch (error) {
      if (error instanceof PathStaleVersionError) {
        throw new IpcError('CANVAS_FILE_CONFLICT', 'Canvas file changed during patch')
      }
      throw error
    }
    const relativePath = this.relativePath(workspace.path, absolutePath)
    const sync = this.syncMirror(absolutePath, document)
    const workspacePath = AbsoluteFilePathSchema.parse(workspace.path)
    const result: CanvasIpcResult = {
      id: sync.id ?? randomUUID(),
      workspacePath,
      relativePath,
      absolutePath,
      document,
      revision: document.revision,
      mirrorPending: sync.pending
    }
    this.broadcast(result, source)
    return result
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

  private async resolveFile(workspacePath: AbsoluteFilePath, relativePath: string) {
    const workspace = this.requireWorkspace(workspacePath)
    if (path.isAbsolute(relativePath)) throw new IpcError('CANVAS_PATH_INVALID', 'Canvas path must be relative')
    const absolutePath = AbsoluteFilePathSchema.parse(await validatePath(relativePath, workspace.path))
    if (!absolutePath.toLowerCase().endsWith(CANVAS_FILE_SUFFIX)) {
      throw new IpcError('CANVAS_PATH_INVALID', 'Path is not a canvas document')
    }
    return { workspace, absolutePath }
  }

  private async validateMediaReferences(workspacePath: string, document: CanvasDocument): Promise<void> {
    await Promise.all(
      document.items
        .filter(
          (item): item is Extract<CanvasDocument['items'][number], { type: 'image' | 'audio' | 'video' | 'svg' }> =>
            item.type === 'image' || item.type === 'audio' || item.type === 'video' || item.type === 'svg'
        )
        .map(async (item) => {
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
    )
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
