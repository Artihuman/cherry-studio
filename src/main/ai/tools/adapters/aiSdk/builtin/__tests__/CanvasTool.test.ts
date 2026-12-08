import type { ToolExecutionOptions } from '@ai-sdk/provider-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CANVAS_MAX_ITEMS } from '@shared/types/canvas'
import { CANVAS_SKILLS } from '@shared/types/canvasSkills'

// `vi.hoisted` is required: the factory below is hoisted above the module body, so a
// plain `const` would still be in its temporal dead zone when the mock is first imported.
const canvasServiceMock = vi.hoisted(() => ({
  listForSession: vi.fn(),
  openForSession: vi.fn(),
  createForSession: vi.fn(),
  insertForSession: vi.fn(),
  composeForSession: vi.fn(),
  applyPatchForSession: vi.fn(),
  importImage: vi.fn(),
  importMedia: vi.fn(),
  importSvg: vi.fn()
}))

const agentSessionMock = vi.hoisted(() => ({ getById: vi.fn() }))

vi.mock('@main/services/CanvasService', () => ({ canvasService: canvasServiceMock }))
vi.mock('@data/services/AgentSessionService', () => ({ agentSessionService: agentSessionMock }))

const canvasServiceListForSession = canvasServiceMock.listForSession
const canvasServiceOpenForSession = canvasServiceMock.openForSession
const canvasServiceCreateForSession = canvasServiceMock.createForSession
const canvasServiceInsertForSession = canvasServiceMock.insertForSession
const canvasServiceComposeForSession = canvasServiceMock.composeForSession
const canvasServiceApplyPatchForSession = canvasServiceMock.applyPatchForSession
const agentSessionServiceGetById = agentSessionMock.getById

/** Native-looking workspace root: `import` resolves relative sources against it. */
const WORKSPACE_PATH = 'D:/code/canvas-ws'

import {
  CANVAS_LIST_TOOL_NAME,
  CANVAS_OPEN_TOOL_NAME,
  CANVAS_TOOL_NAME,
  canvasListModelOutput,
  canvasWriteModelOutput,
  createCanvasToolEntries
} from '../CanvasTool'

const entries = createCanvasToolEntries()
const openEntry = entries.find((entry) => entry.name === CANVAS_OPEN_TOOL_NAME)!
const editEntry = entries.find((entry) => entry.name === CANVAS_TOOL_NAME)!

type ExecuteFn = (input: unknown, options: ToolExecutionOptions) => Promise<unknown>

const SESSION_ID = 'session-1'

/**
 * Call the tool's `execute` with the per-call Agent context the tools require.
 * Omitting `agentSessionId` models an ordinary (non-Agent) request.
 */
function callEdit(input: unknown, agentSessionId?: string): Promise<unknown> {
  const execute = editEntry.tool.execute as ExecuteFn
  return execute(input, {
    toolCallId: 'tc-1',
    messages: [],
    experimental_context: {
      requestId: 'req-1',
      ...(agentSessionId ? { agentSessionId } : {}),
      abortSignal: new AbortController().signal
    }
  })
}

function makeNodes(count: number) {
  return Array.from({ length: count }, (_, index) => ({ id: `n${index}`, label: `Node ${index}` }))
}

function makeEdges(count: number) {
  return Array.from({ length: count }, (_, index) => ({ from: `n${index}`, to: `n${index + 1}` }))
}

/** A `CanvasIpcResult`-shaped value: the projection only reads relativePath/revision/document.items. */
function makeResult(items: Array<{ id: string; type: string }>, revision = 3) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    workspacePath: '/workspace',
    relativePath: 'deck.canvas.json',
    absolutePath: '/workspace/deck.canvas.json',
    revision,
    document: { kind: 'cherry-canvas', schemaVersion: 2, revision, width: 1200, height: 800, items },
    mirrorPending: false
  }
}

function makeItems(count: number): Array<{ id: string; type: string }> {
  return Array.from({ length: count }, (_, index) => ({
    id: `item-${index}`,
    type: index % 2 === 0 ? 'frame' : 'text'
  }))
}

describe('canvas tool entries', () => {
  beforeEach(() => {
    canvasServiceListForSession.mockReset()
    canvasServiceOpenForSession.mockReset()
    canvasServiceCreateForSession.mockReset()
    canvasServiceInsertForSession.mockReset()
    canvasServiceComposeForSession.mockReset()
    canvasServiceApplyPatchForSession.mockReset()
    canvasServiceComposeForSession.mockResolvedValue(makeResult([]))
    canvasServiceApplyPatchForSession.mockResolvedValue(makeResult([]))
    canvasServiceInsertForSession.mockResolvedValue(makeResult([]))
    canvasServiceCreateForSession.mockResolvedValue(makeResult([], 0))
    canvasServiceListForSession.mockReturnValue([])
  })

  it('exposes list, open and edit under the canvas namespace', () => {
    expect(entries.map((entry) => entry.name)).toEqual([CANVAS_LIST_TOOL_NAME, CANVAS_OPEN_TOOL_NAME, CANVAS_TOOL_NAME])
    expect(entries.every((entry) => entry.namespace === 'canvas')).toBe(true)
  })

  it('is offered only inside an Agent canvas workspace', () => {
    for (const entry of entries) {
      expect(entry.applies!({ hasCanvasWorkspace: true, mcpToolIds: new Set() })).toBe(true)
      expect(entry.applies!({ mcpToolIds: new Set() })).toBe(false)
    }
  })

  it('keeps canvas_open returning the full document (the only read path)', () => {
    const execute = openEntry.tool.execute as ExecuteFn
    canvasServiceOpenForSession.mockReturnValue(makeResult(makeItems(2)))
    const result = execute(
      { relativePath: 'deck.canvas.json' },
      {
        toolCallId: 'tc-1',
        messages: [],
        experimental_context: { requestId: 'req-1', agentSessionId: 'session-1' }
      }
    ) as Promise<{ document: { items: unknown[] } }>
    return result.then((value) => {
      expect(canvasServiceOpenForSession).toHaveBeenCalledWith('session-1', 'deck.canvas.json')
      expect(value.document.items).toHaveLength(2)
    })
  })
})

describe('canvas diagram limits', () => {
  beforeEach(() => {
    canvasServiceComposeForSession.mockReset()
    canvasServiceComposeForSession.mockResolvedValue(makeResult([]))
  })

  it('accepts a diagram whose nodes and edges together fill the canvas item cap', async () => {
    const nodes = makeNodes(300)
    const edges = makeEdges(CANVAS_MAX_ITEMS - 300)
    expect(nodes.length + edges.length).toBe(CANVAS_MAX_ITEMS)

    await callEdit(
      {
        action: 'compose',
        relativePath: 'deck.canvas.json',
        baseRevision: 7,
        diagram: { variant: 'flowchart', nodes, edges }
      },
      SESSION_ID
    )

    expect(canvasServiceComposeForSession).toHaveBeenCalledWith(SESSION_ID, {
      relativePath: 'deck.canvas.json',
      baseRevision: 7,
      diagram: { variant: 'flowchart', nodes, edges }
    })
  })

  it('rejects a diagram with too many nodes', async () => {
    await expect(
      callEdit({
        action: 'compose',
        relativePath: 'deck.canvas.json',
        baseRevision: 7,
        diagram: { variant: 'flowchart', nodes: makeNodes(301) }
      })
    ).rejects.toThrow()
    expect(canvasServiceComposeForSession).not.toHaveBeenCalled()
  })

  it('rejects the edge count that would push the diagram past the item cap', async () => {
    // 300 nodes is inside its own limit; 201 edges is what makes the sum exceed the
    // 500-item document cap, so the combination must never reach the service.
    await expect(
      callEdit({
        action: 'compose',
        relativePath: 'deck.canvas.json',
        baseRevision: 7,
        diagram: { variant: 'flowchart', nodes: makeNodes(300), edges: makeEdges(201) }
      })
    ).rejects.toThrow()
    expect(canvasServiceComposeForSession).not.toHaveBeenCalled()
  })

  it('documents both maxima in the tool description', () => {
    expect(editEntry.tool.description).toContain(`at most ${CANVAS_MAX_ITEMS} items`)
    expect(editEntry.tool.description).toContain('at most 300 nodes and 200 edges')
  })
})

describe('canvas write baseRevision handling', () => {
  beforeEach(() => {
    canvasServiceApplyPatchForSession.mockReset()
    canvasServiceApplyPatchForSession.mockResolvedValue(makeResult([]))
    canvasServiceInsertForSession.mockReset()
    canvasServiceInsertForSession.mockResolvedValue(makeResult([]))
  })

  it('forwards baseRevision to insert (CAS is enforced in the service)', async () => {
    await callEdit(
      {
        action: 'insert',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        items: [{ id: 't1', type: 'text', content: 'hello' }]
      },
      SESSION_ID
    )
    expect(canvasServiceInsertForSession).toHaveBeenCalledWith(SESSION_ID, {
      relativePath: 'deck.canvas.json',
      baseRevision: 4,
      items: [{ id: 't1', type: 'text', content: 'hello' }]
    })
  })

  it('forwards baseRevision to patch (CAS is enforced in the service)', async () => {
    await callEdit(
      {
        action: 'patch',
        relativePath: 'deck.canvas.json',
        baseRevision: 9,
        operations: [{ op: 'remove', id: 'item-1' }]
      },
      SESSION_ID
    )
    expect(canvasServiceApplyPatchForSession).toHaveBeenCalledWith(SESSION_ID, {
      relativePath: 'deck.canvas.json',
      baseRevision: 9,
      operations: [{ op: 'remove', id: 'item-1' }]
    })
  })

  it('refuses to run outside an Agent session', async () => {
    await expect(callEdit({ action: 'create' })).rejects.toThrow('Canvas is available only inside an Agent session')
    expect(canvasServiceCreateForSession).not.toHaveBeenCalled()
  })
})

describe('canvasWriteModelOutput', () => {
  it('summarises the write instead of returning the whole document', () => {
    const items = makeItems(6)
    const result = canvasWriteModelOutput(makeResult(items, 5))

    expect(result.type).toBe('json')
    const value = result.value as unknown as Record<string, unknown>
    expect(value.revision).toBe(5)
    expect(value.itemCount).toBe(6)
    expect(value.itemIds).toEqual(items.map((item) => item.id))
    expect(value.itemIdsTruncated).toBe(false)
    expect(value.itemTypeCounts).toEqual({ frame: 3, text: 3 })
    expect(value.summary).toContain('revision 5')
    // The document itself — and therefore every item body — must not reach the model.
    expect(value).not.toHaveProperty('document')
    expect(JSON.stringify(value)).not.toContain('cherry-canvas')
  })

  it('caps the echoed ids on a full board', () => {
    const items = makeItems(CANVAS_MAX_ITEMS)
    const value = canvasWriteModelOutput(makeResult(items, 12)).value as unknown as Record<string, unknown>

    expect(value.itemCount).toBe(CANVAS_MAX_ITEMS)
    expect((value.itemIds as string[]).length).toBe(40)
    expect(value.itemIdsTruncated).toBe(true)
    // The most recent items are the ones just added, so the tail is what the model needs.
    expect((value.itemIds as string[]).at(-1)).toBe(`item-${CANVAS_MAX_ITEMS - 1}`)
  })

  it('falls back to text when the result does not look like a canvas write', () => {
    const result = canvasWriteModelOutput({ unexpected: true })
    expect(result.type).toBe('text')
    expect(result.value).toContain('unexpected')
  })
})

describe('canvasListModelOutput', () => {
  it('drops storage-only columns from the list', () => {
    const rows = [
      {
        id: 'canvas-1',
        workspaceId: 'ws-1',
        relativePath: 'deck.canvas.json',
        title: 'Deck',
        revision: 2,
        contentHash: 'deadbeef',
        itemCount: 4,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z'
      }
    ]
    const value = canvasListModelOutput(rows).value as unknown as Array<Record<string, unknown>>
    expect(value).toEqual([
      {
        id: 'canvas-1',
        relativePath: 'deck.canvas.json',
        title: 'Deck',
        revision: 2,
        itemCount: 4,
        updatedAt: '2024-01-02T00:00:00.000Z'
      }
    ])
  })

  it('falls back to text for an unexpected payload', () => {
    const result = canvasListModelOutput({ not: 'a list' })
    expect(result.type).toBe('text')
  })
})

type PatchItem = {
  id: string
  frameId?: string
  type?: string
  relativePath?: string
  x?: number
  y?: number
  width?: number
  height?: number
}

type PatchInput = {
  relativePath: string
  baseRevision: number
  operations: Array<{ op: string; item: PatchItem }>
}

/** The patch input handed to `applyPatchForSession` by the most recent call. */
function lastPatchInput(): PatchInput {
  const calls = canvasServiceApplyPatchForSession.mock.calls
  return calls[calls.length - 1][1] as PatchInput
}

describe('canvas skill action', () => {
  beforeEach(() => {
    canvasServiceOpenForSession.mockReset()
    canvasServiceApplyPatchForSession.mockReset()
    canvasServiceOpenForSession.mockResolvedValue(makeResult([], 2))
    canvasServiceApplyPatchForSession.mockResolvedValue(makeResult([], 3))
  })

  it('applies a recipe as additive patch operations at the revision it was read at', async () => {
    await callEdit(
      {
        action: 'skill',
        relativePath: 'deck.canvas.json',
        baseRevision: 2,
        skillId: 'poster',
        params: { title: 'Summer Sale', body: 'Up to 50% off' }
      },
      SESSION_ID
    )

    expect(canvasServiceOpenForSession).toHaveBeenCalledWith(SESSION_ID, 'deck.canvas.json')
    const patch = lastPatchInput()
    expect(patch.relativePath).toBe('deck.canvas.json')
    // CAS is delegated to the service, so the model's own revision must survive the hop.
    expect(patch.baseRevision).toBe(2)
    // poster = frame + hero image + headline + subtitle.
    expect(patch.operations).toHaveLength(4)
    expect(patch.operations.every((operation) => operation.op === 'add')).toBe(true)
    const frameId = patch.operations[0].item.id
    expect(patch.operations.slice(1).every((operation) => operation.item.frameId === frameId)).toBe(true)
  })

  it('applies every skill id the shared registry publishes', async () => {
    for (const skill of CANVAS_SKILLS) {
      canvasServiceApplyPatchForSession.mockClear()
      canvasServiceOpenForSession.mockResolvedValue(makeResult([], 1))
      await callEdit(
        { action: 'skill', relativePath: 'deck.canvas.json', baseRevision: 1, skillId: skill.id },
        SESSION_ID
      )
      expect(lastPatchInput().operations.length).toBeGreaterThan(0)
    }
  })

  it('refuses a stale baseRevision instead of laying out against an unread board', async () => {
    // The document on disk moved on; boxes computed from it would not match what the model saw.
    canvasServiceOpenForSession.mockResolvedValue(makeResult([], 8))

    await expect(
      callEdit({ action: 'skill', relativePath: 'deck.canvas.json', baseRevision: 7, skillId: 'poster' }, SESSION_ID)
    ).rejects.toThrow('Canvas changed since it was read')
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('refuses a layout that would push the board past the canvas item cap', async () => {
    canvasServiceOpenForSession.mockResolvedValue(makeResult(makeItems(495), 3))

    await expect(
      callEdit(
        {
          action: 'skill',
          relativePath: 'deck.canvas.json',
          baseRevision: 3,
          skillId: 'grid-comic',
          // 9 panels with captions = 27 items, so 495 + 27 breaks the 500-item cap.
          params: { columns: 9, body: 'Panel' }
        },
        SESSION_ID
      )
    ).rejects.toThrow(`at most ${CANVAS_MAX_ITEMS} items`)
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('rejects an unknown skill id at the schema level without touching the canvas', async () => {
    await expect(
      callEdit({ action: 'skill', relativePath: 'deck.canvas.json', baseRevision: 1, skillId: 'collage' }, SESSION_ID)
    ).rejects.toThrow()
    expect(canvasServiceOpenForSession).not.toHaveBeenCalled()
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('appends a skill layout below the existing content instead of on top of it', async () => {
    // A board that already holds one 400x100 frame; the recipe lays out from the origin.
    canvasServiceOpenForSession.mockResolvedValue({
      ...makeResult([], 4),
      document: {
        kind: 'cherry-canvas',
        schemaVersion: 2,
        revision: 4,
        width: 1200,
        height: 800,
        items: [{ id: 'existing', type: 'frame', title: 'Old', x: 0, y: 300, width: 400, height: 100 }]
      }
    })

    await callEdit({ action: 'skill', relativePath: 'deck.canvas.json', baseRevision: 4, skillId: 'poster' }, SESSION_ID)

    const patch = lastPatchInput()
    // Existing content ends at y=400, so the whole recipe is translated by 400 + the 96px gap.
    const appendedTop = Math.min(...patch.operations.map((operation) => operation.item.y ?? 0))
    expect(appendedTop).toBeGreaterThanOrEqual(400 + 96)
  })

  it('warns the model when slots still point at a placeholder asset', async () => {
    canvasServiceOpenForSession.mockResolvedValue(makeResult([], 2))

    const result = (await callEdit(
      { action: 'skill', relativePath: 'deck.canvas.json', baseRevision: 2, skillId: 'poster' },
      SESSION_ID
    )) as { notices?: string[] }

    expect(result.notices?.[0]).toContain('placeholder')
    // The notice survives the model projection.
    const projected = canvasWriteModelOutput(result).value as unknown as { notices?: string[] }
    expect(projected.notices?.[0]).toContain('placeholder')
  })
})

describe('canvas import action', () => {
  beforeEach(() => {
    agentSessionServiceGetById.mockReset()
    canvasServiceOpenForSession.mockReset()
    canvasServiceApplyPatchForSession.mockReset()
    canvasServiceMock.importImage.mockReset()
    canvasServiceMock.importMedia.mockReset()
    canvasServiceMock.importSvg.mockReset()
    agentSessionServiceGetById.mockReturnValue({ workspace: { path: WORKSPACE_PATH } })
    canvasServiceOpenForSession.mockResolvedValue(makeResult([], 4))
    canvasServiceApplyPatchForSession.mockResolvedValue(makeResult([], 5))
  })

  it('imports an image at its intrinsic size and adds it in one patch', async () => {
    canvasServiceMock.importImage.mockResolvedValue({
      relativePath: '.canvas-assets/image-1.png',
      width: 800,
      height: 600
    })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'D:/photos/hero.png',
        kind: 'image'
      },
      SESSION_ID
    )

    expect(agentSessionServiceGetById).toHaveBeenCalledWith(SESSION_ID)
    expect(canvasServiceMock.importImage).toHaveBeenCalledWith(expect.any(String), 'D:/photos/hero.png')
    const patch = lastPatchInput()
    expect(patch.baseRevision).toBe(4)
    expect(patch.operations).toHaveLength(1)
    const item = patch.operations[0].item as {
      type: string
      relativePath: string
      width: number
      height: number
    }
    expect(item.type).toBe('image')
    expect(item.relativePath).toBe('.canvas-assets/image-1.png')
    expect(item.width).toBe(800)
    expect(item.height).toBe(600)
  })

  it('resolves a workspace-relative source against the Agent workspace', async () => {
    canvasServiceMock.importImage.mockResolvedValue({ relativePath: '.canvas-assets/image-2.png' })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'pics/hero.png',
        kind: 'image'
      },
      SESSION_ID
    )

    expect(canvasServiceMock.importImage).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringMatching(/pics[\\/]hero\.png$/)
    )
  })

  it('imports audio through importMedia with the audio kind', async () => {
    canvasServiceMock.importMedia.mockResolvedValue({ relativePath: '.canvas-assets/audio-1.mp3', kind: 'audio' })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'D:/media/clip.mp3',
        kind: 'audio'
      },
      SESSION_ID
    )

    expect(canvasServiceMock.importMedia).toHaveBeenCalledWith(expect.any(String), 'D:/media/clip.mp3', 'audio')
    expect((lastPatchInput().operations[0].item as { type: string }).type).toBe('audio')
  })

  it('imports an SVG through importSvg', async () => {
    canvasServiceMock.importSvg.mockResolvedValue({ relativePath: '.canvas-assets/vector-1.svg' })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'D:/media/chart.svg',
        kind: 'svg'
      },
      SESSION_ID
    )

    expect(canvasServiceMock.importSvg).toHaveBeenCalledWith(expect.any(String), 'D:/media/chart.svg')
    const item = lastPatchInput().operations[0].item as { type: string; relativePath: string }
    expect(item.type).toBe('svg')
    expect(item.relativePath).toBe('.canvas-assets/vector-1.svg')
  })

  it('honours an explicit placement box', async () => {
    canvasServiceMock.importImage.mockResolvedValue({ relativePath: '.canvas-assets/image-3.png' })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'D:/photos/hero.png',
        kind: 'image',
        placement: { x: 10, y: 20, width: 100, height: 50 }
      },
      SESSION_ID
    )

    const item = lastPatchInput().operations[0].item as Record<string, number>
    expect(item).toMatchObject({ x: 10, y: 20, width: 100, height: 50 })
  })

  it('appends an unplaced import below the existing content', async () => {
    canvasServiceMock.importImage.mockResolvedValue({ relativePath: '.canvas-assets/image-4.png' })
    canvasServiceOpenForSession.mockResolvedValue({
      ...makeResult([], 4),
      document: {
        kind: 'cherry-canvas',
        schemaVersion: 2,
        revision: 4,
        width: 1200,
        height: 800,
        items: [{ id: 'existing', type: 'frame', title: 'Old', x: 0, y: 300, width: 400, height: 100 }]
      }
    })

    await callEdit(
      {
        action: 'import',
        relativePath: 'deck.canvas.json',
        baseRevision: 4,
        sourcePath: 'D:/photos/hero.png',
        kind: 'image'
      },
      SESSION_ID
    )

    // Factory puts the image at y=80; appended group starts below 400 with the 96px gap.
    expect((lastPatchInput().operations[0].item as { y: number }).y).toBe(80 + 400 + 96)
  })

  it('surfaces the service sentence when the source file is not a usable image', async () => {
    canvasServiceMock.importImage.mockRejectedValue(new Error('Unsupported canvas image'))

    await expect(
      callEdit(
        {
          action: 'import',
          relativePath: 'deck.canvas.json',
          baseRevision: 4,
          sourcePath: 'D:/photos/notes.txt',
          kind: 'image'
        },
        SESSION_ID
      )
    ).rejects.toThrow('Unsupported canvas image')
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('refuses a stale baseRevision before copying anything into the workspace', async () => {
    canvasServiceOpenForSession.mockResolvedValue(makeResult([], 9))

    await expect(
      callEdit(
        {
          action: 'import',
          relativePath: 'deck.canvas.json',
          baseRevision: 4,
          sourcePath: 'D:/photos/hero.png',
          kind: 'image'
        },
        SESSION_ID
      )
    ).rejects.toThrow('Canvas changed since it was read')
    expect(canvasServiceMock.importImage).not.toHaveBeenCalled()
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('refuses an import that would exceed the canvas item cap', async () => {
    canvasServiceMock.importImage.mockResolvedValue({ relativePath: '.canvas-assets/image-5.png' })
    canvasServiceOpenForSession.mockResolvedValue(makeResult(makeItems(CANVAS_MAX_ITEMS), 4))

    await expect(
      callEdit(
        {
          action: 'import',
          relativePath: 'deck.canvas.json',
          baseRevision: 4,
          sourcePath: 'D:/photos/hero.png',
          kind: 'image'
        },
        SESSION_ID
      )
    ).rejects.toThrow(`at most ${CANVAS_MAX_ITEMS} items`)
    expect(canvasServiceApplyPatchForSession).not.toHaveBeenCalled()
  })

  it('rejects an unknown asset kind at the schema level', async () => {
    await expect(
      callEdit(
        {
          action: 'import',
          relativePath: 'deck.canvas.json',
          baseRevision: 4,
          sourcePath: 'D:/photos/hero.png',
          kind: 'media'
        },
        SESSION_ID
      )
    ).rejects.toThrow()
    expect(canvasServiceOpenForSession).not.toHaveBeenCalled()
  })
})
