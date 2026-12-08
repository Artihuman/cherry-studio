import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { mockMainLoggerService } from '@test-mocks/MainLoggerService'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { agentSessionTable } from '@data/db/schemas/agentSession'
import { canvasTable } from '@data/db/schemas/canvas'
import { agentSessionService } from '@data/services/AgentSessionService'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { canvasService, forEachWithConcurrency, MEDIA_VALIDATION_CONCURRENCY } from '@main/services/CanvasService'
import { setCanvasTelemetrySampleRate } from '@main/services/CanvasTelemetryService'
import type { CanvasPatchOperation } from '@shared/types/canvas'
import {
  CANVAS_SCHEMA_VERSION,
  createEmptyCanvasDocument,
  MAX_OPS_PER_PATCH,
  parseCanvasDocument,
  serializeCanvasDocument
} from '@shared/types/canvas'
import { AbsoluteFilePathSchema } from '@shared/types/file'

/** Telemetry payloads logged so far, in emission order. */
function canvasTelemetryEvents(): Record<string, unknown>[] {
  return mockMainLoggerService.debug.mock.calls
    .filter(([message]) => message === 'canvas_telemetry')
    .map(([, payload]) => payload as Record<string, unknown>)
}

describe('CanvasService', () => {
  setupTestDatabase()

  let workspacePath: string
  let workspace: ReturnType<typeof agentWorkspaceService.findOrCreateByPath>
  const broadcast = vi.mocked(application.get('IpcApiService').broadcast)

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-'))
    workspace = agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Canvas test' })
    broadcast.mockClear()
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('keeps the file authoritative and repairs a missing SQLite mirror on open', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    const stored = await readFile(created.absolutePath, 'utf8')
    expect(parseCanvasDocument(stored)).toMatchObject({
      ok: true,
      document: { revision: 0, items: [] }
    })

    const db = application.get('DbService').getDb()
    db.delete(canvasTable).where(eq(canvasTable.id, created.id)).run()

    const reopened = await canvasService.open(created.workspacePath, created.relativePath)
    const [mirror] = db.select().from(canvasTable).where(eq(canvasTable.workspaceId, workspace.id)).all()

    expect(reopened.document.revision).toBe(0)
    expect(mirror).toMatchObject({
      workspaceId: workspace.id,
      relativePath: created.relativePath,
      revision: 0,
      itemCount: 0
    })
    expect(broadcast).toHaveBeenCalledWith(
      'canvas.changed',
      expect.objectContaining({ source: 'ui', relativePath: created.relativePath })
    )
  })

  it('rejects stale revisions without changing file or mirror', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    const patched = await canvasService.applyPatch(
      {
        workspacePath: created.workspacePath,
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [
          {
            op: 'add',
            item: { id: 'shape', type: 'rectangle', x: 20, y: 20, width: 100, height: 80 }
          }
        ]
      },
      'agent'
    )

    const beforeStale = await readFile(created.absolutePath, 'utf8')
    await expect(
      canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [
            {
              op: 'add',
              item: { id: 'stale', type: 'rectangle', x: 200, y: 20, width: 100, height: 80 }
            }
          ]
        },
        'agent'
      )
    ).rejects.toMatchObject({ code: 'CANVAS_REVISION_CONFLICT' })

    expect(await readFile(created.absolutePath, 'utf8')).toBe(beforeStale)
    expect(canvasService.list(workspace.id)[0]).toMatchObject({
      revision: 1,
      itemCount: 1
    })
    expect(patched.document.items).toHaveLength(1)
    expect(broadcast).toHaveBeenCalledTimes(1)
    expect(broadcast).toHaveBeenCalledWith('canvas.changed', expect.objectContaining({ source: 'agent', revision: 1 }))
  })

  it('applies only one of two concurrent patches that share a baseRevision', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    const patch = (id: string) =>
      canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [{ op: 'add', item: { id, type: 'rectangle', x: 20, y: 20, width: 100, height: 80 } }]
        },
        'agent'
      )

    // Both requests read revision 0 before either commits. Without per-file
    // serialisation both pass the revision check and the later commit silently
    // overwrites the earlier one — this assertion is what catches that.
    const results = await Promise.allSettled([patch('first'), patch('second')])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter<PromiseRejectedResult>((result) => result.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(['CANVAS_FILE_CONFLICT', 'CANVAS_REVISION_CONFLICT']).toContain(rejected[0].reason?.code)

    // The winner's document must be the one on disk, whichever promise won.
    const winnerId = results[0].status === 'fulfilled' ? 'first' : 'second'

    const stored = parseCanvasDocument(await readFile(created.absolutePath, 'utf8'))
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    // Exactly one item committed, and it is the one the winner reported: no
    // lost update, no double-apply, and the returned document matches the disk.
    expect(stored.document.revision).toBe(1)
    expect(stored.document.items.map((item) => item.id)).toEqual([winnerId])
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 1, itemCount: 1 })
    expect(broadcast).toHaveBeenCalledTimes(1)
  })

  it('rejects a second patch that carries the already-committed baseRevision', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    const patch = (id: string) =>
      canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [{ op: 'add', item: { id, type: 'rectangle', x: 20, y: 20, width: 100, height: 80 } }]
        },
        'agent'
      )

    // Two write requests present the same baseRevision 0. The first commits; the
    // second must be rejected on its stale revision and leave no second write.
    const first = await patch('first')
    expect(first.document.items.map((item) => item.id)).toEqual(['first'])

    await expect(patch('second')).rejects.toMatchObject({ code: 'CANVAS_REVISION_CONFLICT' })

    const stored = parseCanvasDocument(await readFile(created.absolutePath, 'utf8'))
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    // Only the winner landed: no double-apply and no lost first update.
    expect(stored.document.revision).toBe(1)
    expect(stored.document.items.map((item) => item.id)).toEqual(['first'])
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 1, itemCount: 1 })
    expect(broadcast).toHaveBeenCalledTimes(1)
  })

  it('announces a canvas created in an Agent session as an Agent change', async () => {
    application
      .get('DbService')
      .getDb()
      .insert(agentSessionTable)
      .values({ id: 'canvas-session', workspaceId: workspace.id, name: 'Canvas session', orderKey: 'a0' })
      .run()

    const created = await canvasService.createForSession('canvas-session')

    expect(await readFile(created.absolutePath, 'utf8')).toContain('"kind": "cherry-canvas"')
    expect(broadcast).toHaveBeenCalledWith(
      'canvas.changed',
      expect.objectContaining({ source: 'agent', absolutePath: created.absolutePath })
    )

    broadcast.mockClear()
    const patched = await canvasService.applyPatchForSession('canvas-session', {
      relativePath: created.relativePath,
      baseRevision: 0,
      operations: [
        {
          op: 'add',
          item: {
            id: 'root',
            type: 'node',
            variant: 'mindmap',
            shape: 'rounded',
            x: 20,
            y: 20,
            width: 200,
            height: 100,
            text: 'Root'
          }
        },
        {
          op: 'add',
          item: {
            id: 'child',
            type: 'node',
            variant: 'mindmap',
            shape: 'rounded',
            x: 300,
            y: 20,
            width: 200,
            height: 100,
            text: 'Child'
          }
        },
        {
          op: 'add',
          item: { id: 'edge', type: 'connector', fromId: 'root', toId: 'child', style: 'line', text: 'relates' }
        }
      ]
    })

    expect(patched.document.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'root', type: 'node' }),
        expect.objectContaining({ id: 'child', type: 'node' }),
        expect.objectContaining({ id: 'edge', type: 'connector', fromId: 'root', toId: 'child' })
      ])
    )
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(
      'canvas.changed',
      expect.objectContaining({ source: 'agent', revision: 1, relativePath: created.relativePath })
    )
  })

  it('imports an image into the workspace and allows an Agent to reference it', async () => {
    application
      .get('DbService')
      .getDb()
      .insert(agentSessionTable)
      .values({ id: 'image-session', workspaceId: workspace.id, name: 'Image session', orderKey: 'a0' })
      .run()
    const sourcePath = AbsoluteFilePathSchema.parse(path.join(tmpdir(), `canvas-source-${crypto.randomUUID()}.png`))
    await writeFile(sourcePath, Buffer.from([137, 80, 78, 71]))
    try {
      const imported = await canvasService.importImage(AbsoluteFilePathSchema.parse(workspacePath), sourcePath)
      const created = await canvasService.createForSession('image-session')

      await expect(
        canvasService.applyPatchForSession('image-session', {
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [
            {
              op: 'add',
              item: {
                id: 'image',
                type: 'image',
                relativePath: imported.relativePath,
                x: 20,
                y: 20,
                width: 320,
                height: 180
              }
            }
          ]
        })
      ).resolves.toMatchObject({
        document: { items: [expect.objectContaining({ type: 'image', relativePath: imported.relativePath })] }
      })
      await expect(
        readFile(path.join(workspacePath, imported.relativePath.replaceAll('/', path.sep)))
      ).resolves.toEqual(Buffer.from([137, 80, 78, 71]))
      const beforeMissingImage = await readFile(created.absolutePath, 'utf8')
      await expect(
        canvasService.applyPatchForSession('image-session', {
          relativePath: created.relativePath,
          baseRevision: 1,
          operations: [
            {
              op: 'add',
              item: {
                id: 'missing',
                type: 'image',
                relativePath: '.canvas-assets/missing.png',
                x: 20,
                y: 20,
                width: 100,
                height: 100
              }
            }
          ]
        })
      ).rejects.toMatchObject({ code: 'CANVAS_IMAGE_INVALID' })
      await expect(readFile(created.absolutePath, 'utf8')).resolves.toBe(beforeMissingImage)
    } finally {
      await rm(sourcePath, { force: true })
    }
  })

  it('imports audio and video into the workspace for Agent patches', async () => {
    application
      .get('DbService')
      .getDb()
      .insert(agentSessionTable)
      .values({ id: 'media-session', workspaceId: workspace.id, name: 'Media session', orderKey: 'a0' })
      .run()
    const audioPath = AbsoluteFilePathSchema.parse(path.join(tmpdir(), `canvas-audio-${crypto.randomUUID()}.mp3`))
    const videoPath = AbsoluteFilePathSchema.parse(path.join(tmpdir(), `canvas-video-${crypto.randomUUID()}.mp4`))
    await Promise.all([writeFile(audioPath, 'audio'), writeFile(videoPath, 'video')])
    try {
      const [audio, video] = await Promise.all([
        canvasService.importMedia(AbsoluteFilePathSchema.parse(workspacePath), audioPath, 'audio'),
        canvasService.importMedia(AbsoluteFilePathSchema.parse(workspacePath), videoPath, 'video')
      ])
      const created = await canvasService.createForSession('media-session')

      const patched = await canvasService.applyPatchForSession('media-session', {
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [
          {
            op: 'add',
            item: {
              id: 'audio',
              type: 'audio',
              relativePath: audio.relativePath,
              x: 20,
              y: 20,
              width: 420,
              height: 88
            }
          },
          {
            op: 'add',
            item: {
              id: 'video',
              type: 'video',
              relativePath: video.relativePath,
              x: 20,
              y: 140,
              width: 480,
              height: 270
            }
          }
        ]
      })

      expect(patched.document.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: 'audio', relativePath: audio.relativePath }),
          expect.objectContaining({ type: 'video', relativePath: video.relativePath })
        ])
      )
    } finally {
      await Promise.all([rm(audioPath, { force: true }), rm(videoPath, { force: true })])
    }
  })

  it('imports a safe SVG reference and keeps frames connected to their contents', async () => {
    application
      .get('DbService')
      .getDb()
      .insert(agentSessionTable)
      .values({ id: 'slide-session', workspaceId: workspace.id, name: 'Slide session', orderKey: 'a0' })
      .run()
    const sourcePath = AbsoluteFilePathSchema.parse(path.join(tmpdir(), `canvas-vector-${crypto.randomUUID()}.svg`))
    await writeFile(sourcePath, '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>')
    try {
      const imported = await canvasService.importSvg(AbsoluteFilePathSchema.parse(workspacePath), sourcePath)
      const created = await canvasService.createForSession('slide-session')
      const patched = await canvasService.applyPatchForSession('slide-session', {
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [
          {
            op: 'add',
            item: {
              id: 'slide',
              type: 'frame',
              title: 'Launch',
              x: 80,
              y: 80,
              width: 960,
              height: 540
            }
          },
          {
            op: 'add',
            item: {
              id: 'vector',
              type: 'svg',
              relativePath: imported.relativePath,
              frameId: 'slide',
              x: 120,
              y: 140,
              width: 420,
              height: 280
            }
          }
        ]
      })

      expect(patched.document.items).toEqual([
        expect.objectContaining({ id: 'slide', type: 'frame' }),
        expect.objectContaining({ id: 'vector', type: 'svg', frameId: 'slide' })
      ])
    } finally {
      await rm(sourcePath, { force: true })
    }
  })

  it('invalidates the mirror when a valid canvas is replaced by malformed text', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    canvasService.syncFileWrite(created.absolutePath, new TextEncoder().encode('{'))

    expect(canvasService.list(workspace.id)).toEqual([])
    expect(broadcast).toHaveBeenCalledExactlyOnceWith('canvas.invalidated', {
      workspacePath,
      relativePath: created.relativePath
    })
  })

  describe('write-time guard', () => {
    it('accepts a valid canvas document', async () => {
      const target = AbsoluteFilePathSchema.parse(path.join(workspacePath, 'valid.canvas.json'))

      await expect(
        canvasService.assertWritableCanvasContent(target, serializeCanvasDocument(createEmptyCanvasDocument()))
      ).resolves.toBeUndefined()
    })

    it('rejects an invalid canvas document with a readable message', async () => {
      const target = AbsoluteFilePathSchema.parse(path.join(workspacePath, 'broken.canvas.json'))

      const error = await canvasService.assertWritableCanvasContent(target, '{ not json').catch((thrown) => thrown)

      expect(error).toMatchObject({ code: 'CANVAS_INVALID_DOCUMENT' })
      expect(error.message).toContain('not valid JSON')
      expect(error.message).not.toMatch(/^\s*[[{]/)
    })

    it('rejects a document whose shape is invalid with a readable message', async () => {
      const target = AbsoluteFilePathSchema.parse(path.join(workspacePath, 'duplicate.canvas.json'))
      const duplicate = JSON.stringify({
        kind: 'cherry-canvas',
        schemaVersion: 1,
        revision: 0,
        width: 1200,
        height: 800,
        items: [
          { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 },
          { id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }
        ]
      })

      const error = await canvasService.assertWritableCanvasContent(target, duplicate).catch((thrown) => thrown)

      expect(error).toMatchObject({ code: 'CANVAS_INVALID_DOCUMENT' })
      expect(error.message).toContain('Canvas item id must be unique')
      expect(error.message).not.toContain('"code"')
    })

    it('ignores paths that are not canvas documents', async () => {
      const target = AbsoluteFilePathSchema.parse(path.join(workspacePath, 'note.md'))

      await expect(canvasService.assertWritableCanvasContent(target, 'anything at all')).resolves.toBeUndefined()
    })
  })

  describe('patch failure messages', () => {
    it('reports a document-level violation in plain language instead of the Zod issues JSON', async () => {
      const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))

      const error = await canvasService
        .applyPatch(
          {
            workspacePath: created.workspacePath,
            relativePath: created.relativePath,
            baseRevision: 0,
            operations: [
              {
                op: 'add',
                item: {
                  id: 'orphan',
                  type: 'node',
                  variant: 'flowchart',
                  shape: 'rectangle',
                  text: 'Dangling',
                  x: 20,
                  y: 20,
                  width: 120,
                  height: 60,
                  frameId: 'missing-frame'
                }
              }
            ]
          },
          'agent'
        )
        .catch((thrown) => thrown)

      expect(error).toMatchObject({ code: 'CANVAS_INVALID_PATCH' })
      expect(error.message).toContain('Frame reference must point to a distinct existing frame')
      expect(error.message).not.toMatch(/^\s*[[{]/)
      expect(error.message).not.toContain('"code"')
    })

    it('keeps the existing plain-language message for a duplicate item id', async () => {
      const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))

      const error = await canvasService
        .applyPatch(
          {
            workspacePath: created.workspacePath,
            relativePath: created.relativePath,
            baseRevision: 0,
            operations: [
              {
                op: 'add',
                item: { id: 'twin', type: 'rectangle', x: 20, y: 20, width: 100, height: 80 }
              },
              {
                op: 'add',
                item: { id: 'twin', type: 'rectangle', x: 200, y: 20, width: 100, height: 80 }
              }
            ]
          },
          'agent'
        )
        .catch((thrown) => thrown)

      expect(error).toMatchObject({ code: 'CANVAS_INVALID_PATCH' })
      expect(error.message).toBe('Canvas item already exists: twin')
    })
  })

  describe('file management', () => {
    it('renames the file, moves the mirror, and never clobbers a sibling', async () => {
      const first = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
      const second = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))

      const renamed = await canvasService.rename(first.workspacePath, first.relativePath, 'Launch plan')
      expect(renamed.relativePath).toBe('Launch plan.canvas.json')
      expect(parseCanvasDocument(await readFile(renamed.absolutePath, 'utf8'))).toMatchObject({ ok: true })

      // The same title now has to pick a free name instead of overwriting the first file.
      const collided = await canvasService.rename(second.workspacePath, second.relativePath, 'Launch plan')
      expect(collided.relativePath).toBe('Launch plan-2.canvas.json')

      const titles = canvasService
        .list(workspace.id)
        .map((entity) => entity.title)
        .sort()
      expect(titles).toEqual(['Launch plan', 'Launch plan-2'])
      await expect(readFile(first.absolutePath, 'utf8')).rejects.toThrow()
    })

    it('rejects a rename whose title leaves no usable file name', async () => {
      const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
      const error = await canvasService
        .rename(created.workspacePath, created.relativePath, '   ///   ')
        .catch((thrown) => thrown)
      expect(error).toMatchObject({ code: 'CANVAS_TITLE_INVALID' })
    })

    it('duplicates the document bytes into a copy the user can keep editing', async () => {
      const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
      const patched = await canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [{ op: 'add', item: { id: 'shape', type: 'rectangle', x: 20, y: 20, width: 100, height: 80 } }]
        },
        'ui'
      )

      const copy = await canvasService.duplicate(patched.workspacePath, patched.relativePath)
      expect(copy.relativePath).toBe(`${created.relativePath.replace(/\.canvas\.json$/u, '')}-copy.canvas.json`)
      expect(copy.id).not.toBe(patched.id)
      expect(parseCanvasDocument(await readFile(copy.absolutePath, 'utf8'))).toMatchObject({
        ok: true,
        document: { revision: 1, items: [expect.objectContaining({ id: 'shape' })] }
      })
      expect(canvasService.list(workspace.id)).toHaveLength(2)
    })

    it('deletes the file and drops its mirror row', async () => {
      const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
      await canvasService.remove(created.workspacePath, created.relativePath)

      await expect(readFile(created.absolutePath, 'utf8')).rejects.toThrow()
      expect(canvasService.list(workspace.id)).toHaveLength(0)
      expect(broadcast).toHaveBeenCalledWith('canvas.invalidated', {
        workspacePath: workspace.path,
        relativePath: created.relativePath
      })
    })
  })
})

describe('CanvasService agent insertion', () => {
  setupTestDatabase()

  let workspacePath: string
  let workspace: ReturnType<typeof agentWorkspaceService.findOrCreateByPath>

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-insert-'))
    workspace = agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Insert test' })
    vi.spyOn(agentSessionService, 'getById').mockReturnValue({
      id: 'sess-insert',
      workspace: { id: workspace.id, path: workspacePath }
    } as ReturnType<typeof agentSessionService.getById>)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('batch-inserts agent content with auto layout and bumps the revision once', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await mkdir(path.join(workspacePath, '.canvas-assets'), { recursive: true })
    await writeFile(path.join(workspacePath, '.canvas-assets', 'shot.png'), Buffer.from('89504e470d0a1a0a', 'hex'))
    const result = await canvasService.insertForSession('sess-insert', {
      relativePath: created.relativePath,
      baseRevision: 0,
      items: [
        { id: 'note', type: 'text', content: 'Result', groupId: 'batch' },
        { id: 'shot', type: 'image', content: '.canvas-assets/shot.png', label: 'Screenshot', groupId: 'batch' }
      ]
    })

    expect(result.document.revision).toBe(1)
    expect(result.document.items).toHaveLength(2)
    expect(result.document.items[0]).toMatchObject({ x: 80, y: 80, text: 'Result' })
    expect(result.document.items[1]).toMatchObject({ x: 424, y: 80, alt: 'Screenshot' })
  })

  it('rejects a stale revision instead of appending to a changed canvas', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await expect(
      canvasService.insertForSession('sess-insert', {
        relativePath: created.relativePath,
        baseRevision: 9,
        items: [{ id: 'note', type: 'text', content: 'Result' }]
      })
    ).rejects.toMatchObject({ code: 'CANVAS_REVISION_CONFLICT' })
  })
})

describe('CanvasService batched patches', () => {
  setupTestDatabase()

  let workspacePath: string
  let workspace: ReturnType<typeof agentWorkspaceService.findOrCreateByPath>
  const broadcast = vi.mocked(application.get('IpcApiService').broadcast)

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-batch-'))
    workspace = agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Batch test' })
    broadcast.mockClear()
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  const rectangle = (id: string, x: number): CanvasPatchOperation => ({
    op: 'add',
    item: { id, type: 'rectangle', x, y: 20, width: 100, height: 80 }
  })

  it('applies every batch in one commit and announces the change once', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    const result = await canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [
      [rectangle('a', 20), rectangle('b', 200)],
      [rectangle('c', 400), { op: 'update', id: 'a', patch: { x: 40 } }]
    ])

    // Each batch bumps the revision, but the file is written once.
    expect(result.revision).toBe(2)
    expect(result.document.items.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(result.document.items[0]).toMatchObject({ id: 'a', x: 40 })

    const stored = parseCanvasDocument(await readFile(created.absolutePath, 'utf8'))
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    expect(stored.document.revision).toBe(2)
    expect(stored.document.items.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 2, itemCount: 3 })
    expect(broadcast).toHaveBeenCalledExactlyOnceWith(
      'canvas.changed',
      expect.objectContaining({ source: 'agent', revision: 2 })
    )
  })

  it('rejects a batch above the per-batch operation limit without touching the canvas', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()
    const before = await readFile(created.absolutePath, 'utf8')
    const oversize: CanvasPatchOperation[] = Array.from({ length: MAX_OPS_PER_PATCH + 1 }, (_, index) => ({
      op: 'add',
      item: { id: `bulk-${index}`, type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }
    }))

    await expect(
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [oversize])
    ).rejects.toMatchObject({ code: 'CANVAS_INVALID_PATCH' })

    expect(await readFile(created.absolutePath, 'utf8')).toBe(before)
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 0, itemCount: 0 })
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('rejects an empty batch list before it reaches the write queue', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))

    await expect(
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [])
    ).rejects.toMatchObject({ code: 'CANVAS_INVALID_PATCH' })
    await expect(
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [[]])
    ).rejects.toMatchObject({ code: 'CANVAS_INVALID_PATCH' })
  })

  it('writes nothing when a later batch fails', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()
    const before = await readFile(created.absolutePath, 'utf8')

    // The second batch adds an id the first one already produced: the whole call
    // has to fail, so the first batch must not survive on disk.
    await expect(
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [
        [rectangle('kept', 20)],
        [rectangle('kept', 200)]
      ])
    ).rejects.toMatchObject({ code: 'CANVAS_INVALID_PATCH' })

    expect(await readFile(created.absolutePath, 'utf8')).toBe(before)
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 0, itemCount: 0 })
    expect(broadcast).not.toHaveBeenCalled()
  })

  it('shares one write queue with single patches, so a racing writer conflicts', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    broadcast.mockClear()

    const results = await Promise.allSettled([
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [
        [rectangle('batch-first', 20)],
        [rectangle('batch-second', 200)]
      ]),
      canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [rectangle('single', 400)]
        },
        'ui'
      )
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter<PromiseRejectedResult>((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason?.code).toBe('CANVAS_REVISION_CONFLICT')

    const winner =
      results[0].status === 'fulfilled' ? results[0].value : (results[1] as PromiseFulfilledResult<any>).value
    const stored = parseCanvasDocument(await readFile(created.absolutePath, 'utf8'))
    expect(stored.ok).toBe(true)
    if (!stored.ok) return
    // The bytes on disk are exactly the winner's document: no lost update and no
    // interleaved halves of two commits.
    expect(stored.document.revision).toBe(winner.revision)
    expect(stored.document.items.map((item: { id: string }) => item.id)).toEqual(
      winner.document.items.map((item: { id: string }) => item.id)
    )
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: winner.revision })
    expect(broadcast).toHaveBeenCalledTimes(1)
  })
})

describe('CanvasService schema v2 write path', () => {
  setupTestDatabase()

  let workspacePath: string

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-v2-'))
    agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'V2 test' })
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('persists appearance and media segments through a reopen', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await mkdir(path.join(workspacePath, '.canvas-assets'), { recursive: true })
    await writeFile(path.join(workspacePath, '.canvas-assets', 'clip.mp3'), 'audio')

    const patched = await canvasService.applyPatch(
      {
        workspacePath: created.workspacePath,
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [
          {
            op: 'add',
            item: {
              id: 'start',
              type: 'node',
              variant: 'flowchart',
              shape: 'rounded',
              text: 'Start',
              x: 20,
              y: 20,
              width: 200,
              height: 80,
              appearance: {
                fill: '#ff0000',
                stroke: '#000000',
                strokeWidth: 2,
                fontSize: 14,
                fontColor: '#111111',
                opacity: 0.8
              }
            }
          },
          {
            op: 'add',
            item: {
              id: 'clip',
              type: 'audio',
              relativePath: '.canvas-assets/clip.mp3',
              title: 'Intro',
              x: 20,
              y: 200,
              width: 300,
              height: 88,
              segments: [{ start: 0, end: 1.5, label: 'intro' }]
            }
          },
          { op: 'add', item: { id: 'end', type: 'rectangle', x: 400, y: 20, width: 100, height: 80 } },
          { op: 'add', item: { id: 'edge', type: 'connector', fromId: 'start', toId: 'end', style: 'arrow' } }
        ]
      },
      'ui'
    )

    expect(patched.document.schemaVersion).toBe(CANVAS_SCHEMA_VERSION)
    const reopened = await canvasService.open(created.workspacePath, created.relativePath)
    expect(reopened.document.items).toEqual([
      expect.objectContaining({
        id: 'start',
        appearance: {
          fill: '#ff0000',
          stroke: '#000000',
          strokeWidth: 2,
          fontSize: 14,
          fontColor: '#111111',
          opacity: 0.8
        }
      }),
      expect.objectContaining({ id: 'clip', segments: [{ start: 0, end: 1.5, label: 'intro' }] }),
      expect.objectContaining({ id: 'end' }),
      // A connector may point at any positioned item, not only at diagram nodes.
      expect.objectContaining({ id: 'edge', fromId: 'start', toId: 'end' })
    ])

    // Appearance is editable in place and survives another round trip.
    const restyled = await canvasService.applyPatch(
      {
        workspacePath: created.workspacePath,
        relativePath: created.relativePath,
        baseRevision: 1,
        operations: [{ op: 'update', id: 'start', patch: { appearance: { fill: '#00ff00' } } }]
      },
      'ui'
    )
    expect(restyled.document.items[0]).toMatchObject({ appearance: { fill: '#00ff00' } })
  })
})

describe('CanvasService media reference gate', () => {
  setupTestDatabase()

  let workspacePath: string
  let workspace: ReturnType<typeof agentWorkspaceService.findOrCreateByPath>

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-media-'))
    workspace = agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Media gate test' })
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('keeps at most MEDIA_VALIDATION_CONCURRENCY lookups in flight', async () => {
    let inFlight = 0
    let peak = 0
    const visited: number[] = []

    await forEachWithConcurrency([...Array(40).keys()], MEDIA_VALIDATION_CONCURRENCY, async (index) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      visited.push(index)
      inFlight -= 1
    })

    expect(peak).toBe(MEDIA_VALIDATION_CONCURRENCY)
    expect(visited.sort((left, right) => left - right)).toEqual([...Array(40).keys()])
  })

  it('surfaces a failure from the bounded run instead of leaking a rejection', async () => {
    const visited: number[] = []

    await expect(
      forEachWithConcurrency([0, 1, 2, 3, 4], 2, async (index) => {
        visited.push(index)
        if (index === 1) throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(visited).toContain(1)
  })

  it('validates many assets in bounded windows and still fails the whole write on one bad path', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await mkdir(path.join(workspacePath, '.canvas-assets'), { recursive: true })
    const names = Array.from({ length: 12 }, (_, index) => `asset-${index}.png`)
    await Promise.all(
      names.map((name) => writeFile(path.join(workspacePath, '.canvas-assets', name), Buffer.from([137, 80, 78, 71])))
    )
    const image = (id: string, relativePath: string, x: number, y: number): CanvasPatchOperation => ({
      op: 'add',
      item: { id, type: 'image', relativePath, x, y, width: 100, height: 100 }
    })
    const valid = names.map((name, index) =>
      image(`asset-${index}`, `.canvas-assets/${name}`, (index % 6) * 120, index < 6 ? 20 : 200)
    )

    await expect(
      canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [
        [...valid, image('missing', '.canvas-assets/missing.png', 0, 400)]
      ])
    ).rejects.toMatchObject({ code: 'CANVAS_IMAGE_INVALID' })
    expect(canvasService.list(workspace.id)[0]).toMatchObject({ revision: 0, itemCount: 0 })

    // The same assets without the broken reference commit normally.
    const committed = await canvasService.applyPatchBatch(created.workspacePath, created.relativePath, 0, [valid])
    expect(committed.document.items).toHaveLength(12)
  })
})

describe('CanvasService telemetry', () => {
  setupTestDatabase()

  let workspacePath: string

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'cherry-canvas-telemetry-'))
    agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Telemetry test' })
    mockMainLoggerService.debug.mockClear()
    setCanvasTelemetrySampleRate(1)
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('records create, open, patch and import as metrics only', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await canvasService.open(created.workspacePath, created.relativePath)
    await canvasService.applyPatch(
      {
        workspacePath: created.workspacePath,
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [{ op: 'add', item: { id: 'shape', type: 'rectangle', x: 20, y: 20, width: 100, height: 80 } }]
      },
      'agent'
    )
    const sourcePath = AbsoluteFilePathSchema.parse(path.join(tmpdir(), `canvas-telemetry-${crypto.randomUUID()}.png`))
    await writeFile(sourcePath, Buffer.from([137, 80, 78, 71]))
    try {
      await canvasService.importImage(AbsoluteFilePathSchema.parse(workspacePath), sourcePath)
    } finally {
      await rm(sourcePath, { force: true })
    }

    const events = canvasTelemetryEvents()
    expect(events.map((payload) => payload.event)).toEqual(['create', 'open', 'patch', 'import'])
    expect(events[1]).toMatchObject({ itemCount: 0 })
    expect(events[2]).toMatchObject({ itemCount: 1, opCount: 1 })
    expect(events[3]).toMatchObject({ format: 'image' })
    for (const payload of events) {
      expect(payload).not.toHaveProperty('absolutePath')
      expect(payload).not.toHaveProperty('relativePath')
      expect(payload).not.toHaveProperty('title')
      expect(JSON.stringify(payload)).not.toContain(workspacePath)
    }
  })

  it('records a revision conflict and a rejected document, never the path', async () => {
    const created = await canvasService.create(AbsoluteFilePathSchema.parse(workspacePath))
    await canvasService.applyPatch(
      {
        workspacePath: created.workspacePath,
        relativePath: created.relativePath,
        baseRevision: 0,
        operations: [{ op: 'add', item: { id: 'shape', type: 'rectangle', x: 20, y: 20, width: 100, height: 80 } }]
      },
      'agent'
    )
    await expect(
      canvasService.applyPatch(
        {
          workspacePath: created.workspacePath,
          relativePath: created.relativePath,
          baseRevision: 0,
          operations: [{ op: 'add', item: { id: 'late', type: 'rectangle', x: 200, y: 20, width: 100, height: 80 } }]
        },
        'agent'
      )
    ).rejects.toMatchObject({ code: 'CANVAS_REVISION_CONFLICT' })
    await expect(
      canvasService.assertWritableCanvasContent(
        AbsoluteFilePathSchema.parse(path.join(workspacePath, 'broken.canvas.json')),
        '{'
      )
    ).rejects.toMatchObject({ code: 'CANVAS_INVALID_DOCUMENT' })

    const events = canvasTelemetryEvents()
    expect(events.map((payload) => payload.event)).toEqual(['create', 'patch', 'conflict', 'invalid_document'])
    expect(JSON.stringify(events)).not.toContain('broken.canvas.json')
  })
})
