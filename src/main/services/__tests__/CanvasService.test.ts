import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { agentSessionTable } from '@data/db/schemas/agentSession'
import { canvasTable } from '@data/db/schemas/canvas'
import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { canvasService } from '@main/services/CanvasService'
import { parseCanvasDocument } from '@shared/types/canvas'
import { AbsoluteFilePathSchema } from '@shared/types/file'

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
})
