import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { agentWorkspaceService } from '@data/services/AgentWorkspaceService'
import { canvasService } from '@main/services/CanvasService'
import { createEmptyCanvasDocument, serializeCanvasDocument } from '@shared/types/canvas'

import { callBuiltinTool, toolText } from '../../__tests__/builtinMcpClient'
import { createFileSystemServer } from '../server'
import { handleWriteTool } from '../tools/write'

/**
 * The filesystem MCP server is one of the write paths that can put a canvas
 * document on disk. It must refuse a document that does not parse (the mirror
 * would be dropped and the canvas would vanish from every list) and must sync
 * the mirror afterwards (otherwise a canvas written here never appears in the
 * canvas list at all).
 */
describe('filesystem MCP write of canvas documents', () => {
  setupTestDatabase()

  let workspacePath: string
  let workspace: ReturnType<typeof agentWorkspaceService.findOrCreateByPath>

  beforeEach(async () => {
    workspacePath = await mkdtemp(path.join(tmpdir(), 'fs-canvas-'))
    workspace = agentWorkspaceService.findOrCreateByPath(workspacePath, { name: 'Filesystem canvas test' })
  })

  afterEach(async () => {
    await rm(workspacePath, { recursive: true, force: true })
  })

  it('rejects a canvas document that does not parse and leaves no file behind', async () => {
    const error = await handleWriteTool(
      { file_path: 'broken.canvas.json', content: '{ not json' },
      workspacePath
    ).catch((thrown) => thrown)

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('not valid JSON')
    await expect(readFile(path.join(workspacePath, 'broken.canvas.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('rejects a canvas document whose shape is invalid and leaves no file behind', async () => {
    const invalid = JSON.stringify({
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

    const error = await handleWriteTool({ file_path: 'duplicate.canvas.json', content: invalid }, workspacePath).catch(
      (thrown) => thrown
    )

    expect(error).toBeInstanceOf(Error)
    expect(error.message).toContain('Canvas item id must be unique')
    await expect(readFile(path.join(workspacePath, 'duplicate.canvas.json'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('writes a valid canvas document and mirrors it into the canvas list', async () => {
    const content = serializeCanvasDocument(createEmptyCanvasDocument())

    await handleWriteTool({ file_path: 'agent-made.canvas.json', content }, workspacePath)

    expect(await readFile(path.join(workspacePath, 'agent-made.canvas.json'), 'utf8')).toBe(content)
    const mirrors = canvasService.list(workspace.id)
    expect(mirrors).toHaveLength(1)
    expect(mirrors[0]).toMatchObject({
      relativePath: 'agent-made.canvas.json',
      revision: 0,
      itemCount: 0
    })
  })

  it('still writes ordinary files without touching the canvas list', async () => {
    await handleWriteTool({ file_path: 'note.txt', content: 'hello' }, workspacePath)

    expect(await readFile(path.join(workspacePath, 'note.txt'), 'utf8')).toBe('hello')
    expect(canvasService.list(workspace.id)).toEqual([])
  })

  it('surfaces the rejection to the model as a readable tool error', async () => {
    const result = await callBuiltinTool(() => createFileSystemServer(workspacePath), 'write', {
      file_path: 'broken.canvas.json',
      content: '{ not json'
    })

    expect(result.isError).toBe(true)
    expect(toolText(result)).toContain('not valid JSON')
  })
})
