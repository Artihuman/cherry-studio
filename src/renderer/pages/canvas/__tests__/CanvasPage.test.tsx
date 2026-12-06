import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  canvasRefetch: vi.fn(),
  canvasRows: [] as Array<{
    id: string
    workspaceId: string
    relativePath: string
    title: string
    revision: number
    contentHash: string
    itemCount: number
    createdAt: string
    updatedAt: string
  }>,
  changedListener: undefined as undefined | ((event: any) => void),
  fileSession: {
    status: 'idle',
    documentEpoch: 0,
    draft: '',
    readOnly: true,
    isDirty: false,
    refresh: vi.fn()
  },
  request: vi.fn(),
  workspaceRows: [] as Array<{
    id: string
    name: string
    path: string
    type: 'user'
    orderKey: string
    createdAt: string
    updatedAt: string
  }>,
  workspaceRefetch: vi.fn()
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

vi.mock('@renderer/data/hooks/useDataApi', () => ({
  useQuery: (path: string) =>
    path === '/agent-workspaces'
      ? { data: mocks.workspaceRows, isLoading: false, isRefreshing: false, refetch: mocks.workspaceRefetch }
      : { data: mocks.canvasRows, isLoading: false, isRefreshing: false, refetch: mocks.canvasRefetch }
}))

vi.mock('@renderer/hooks/useFileEditSession', () => ({
  useFileEditSession: () => mocks.fileSession
}))

vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: mocks.request },
  useIpcOn: (event: string, listener: (event: any) => void) => {
    if (event === 'canvas.changed') mocks.changedListener = listener
  }
}))

import CanvasPage from '../CanvasPage'

describe('CanvasPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.workspaceRows.length = 0
    mocks.canvasRows.length = 0
    mocks.fileSession.status = 'idle'
    mocks.fileSession.documentEpoch = 0
    mocks.fileSession.draft = ''
    mocks.fileSession.readOnly = true
    mocks.fileSession.isDirty = false
    mocks.request.mockResolvedValue({
      id: '12345678-1234-1234-1234-123456789abc',
      workspacePath: '/data/Canvas',
      relativePath: 'canvas-new.canvas.json',
      absolutePath: '/data/Canvas/canvas-new.canvas.json',
      revision: 0,
      document: {
        kind: 'cherry-canvas',
        schemaVersion: 1,
        revision: 0,
        width: 1200,
        height: 800,
        items: []
      },
      mirrorPending: false
    })
  })

  it('creates a standalone canvas without an existing workspace or Agent session', async () => {
    const user = userEvent.setup()
    render(<CanvasPage />)

    await user.click(screen.getByRole('button', { name: 'agent.preview_pane.canvas.new' }))

    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith('canvas.create', {}))
    expect(mocks.workspaceRefetch).toHaveBeenCalled()
    expect(mocks.canvasRefetch).toHaveBeenCalled()
  })

  it('refreshes a clean open canvas after an Agent change', async () => {
    const workspace = {
      id: 'workspace-1',
      name: 'Workspace',
      path: '/workspace',
      type: 'user' as const,
      orderKey: 'a0',
      createdAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z'
    }
    mocks.workspaceRows.push(workspace)
    mocks.canvasRows.push({
      id: 'canvas-1',
      workspaceId: workspace.id,
      relativePath: 'live.canvas.json',
      title: 'live',
      revision: 0,
      contentHash: 'hash',
      itemCount: 0,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt
    })
    mocks.fileSession.status = 'ready'
    mocks.fileSession.readOnly = false
    mocks.fileSession.draft = JSON.stringify({
      kind: 'cherry-canvas',
      schemaVersion: 1,
      revision: 0,
      width: 1200,
      height: 800,
      items: []
    })
    render(<CanvasPage />)

    await waitFor(() => expect(mocks.changedListener).toBeDefined())
    mocks.changedListener?.({
      workspacePath: '/workspace',
      relativePath: 'live.canvas.json',
      revision: 1,
      source: 'agent'
    })

    expect(mocks.fileSession.refresh).toHaveBeenCalled()
  })
})
