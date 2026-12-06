import { Plus } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip
} from '@cherrystudio/ui'
import { EmptyState, LoadingState } from '@renderer/components/chat/primitives'
import { useQuery } from '@renderer/data/hooks/useDataApi'
import { useFileEditSession } from '@renderer/hooks/useFileEditSession'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { toast } from '@renderer/services/toast'
import { joinPath } from '@renderer/utils/path'
import { bumpCanvasRevision, parseCanvasDocument, serializeCanvasDocument } from '@shared/types/canvas'
import { AbsoluteFilePathSchema } from '@shared/types/file'
import { createFilePathHandle } from '@shared/utils/file'

const CanvasEditor = lazy(() => import('@renderer/components/chat/panes/CanvasEditor/CanvasEditor'))

export default function CanvasPage() {
  const { t } = useTranslation()
  const workspaces = useQuery('/agent-workspaces')
  const [workspaceId, setWorkspaceId] = useState<string>()
  const [relativePath, setRelativePath] = useState<string>()
  const workspace = useMemo(
    () => workspaces.data?.find((candidate) => candidate.id === workspaceId),
    [workspaceId, workspaces.data]
  )
  const canvases = useQuery('/canvases', {
    query: { workspaceId: workspaceId ?? '' },
    enabled: Boolean(workspaceId)
  })

  useEffect(() => {
    if (!workspaceId && workspaces.data?.[0]) setWorkspaceId(workspaces.data[0].id)
  }, [workspaceId, workspaces.data])

  useEffect(() => {
    if (!relativePath && canvases.data?.[0]) setRelativePath(canvases.data[0].relativePath)
  }, [canvases.data, relativePath])

  const absolutePath = workspace && relativePath ? joinPath(workspace.path, relativePath) : undefined
  const parsedPath = absolutePath ? AbsoluteFilePathSchema.safeParse(absolutePath) : undefined
  const fileSession = useFileEditSession(
    parsedPath?.success ? createFilePathHandle(parsedPath.data) : undefined,
    `canvas-page:${workspaceId ?? 'none'}`
  )
  const parsedDocument = useMemo(
    () => (fileSession.status === 'ready' ? parseCanvasDocument(fileSession.draft) : undefined),
    [fileSession.draft, fileSession.status]
  )

  useIpcOn('canvas.changed', (event) => {
    if (event.workspacePath !== workspace?.path) return
    void canvases.refetch()
    if (
      event.relativePath === relativePath &&
      !fileSession.isDirty &&
      parsedDocument?.ok &&
      event.revision > parsedDocument.document.revision
    ) {
      void fileSession.refresh()
    }
  })
  useIpcOn('canvas.invalidated', (event) => {
    if (event.workspacePath === workspace?.path) void canvases.refetch()
  })

  const createCanvas = useCallback(async () => {
    try {
      const created = await ipcApi.request('canvas.create', {
        ...(workspace ? { workspacePath: AbsoluteFilePathSchema.parse(workspace.path) } : {})
      })
      setRelativePath(created.relativePath)
      await Promise.all([workspaces.refetch(), canvases.refetch()])
    } catch {
      toast.error(t('agent.preview_pane.canvas.create_failed'))
    }
  }, [canvases, t, workspace, workspaces])

  return (
    <main data-ui="canvas.view" className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border-subtle px-3">
        <h1 className="text-sm font-semibold">{t('agent.preview_pane.canvas.board')}</h1>
        <Select
          value={workspaceId}
          onValueChange={(value) => {
            setWorkspaceId(value)
            setRelativePath(undefined)
          }}>
          <SelectTrigger aria-label={t('agent.preview_pane.canvas.board')} className="ml-3 w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {workspaces.data?.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {item.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="ml-auto">
          <Tooltip content={t('agent.preview_pane.canvas.new')} delay={800}>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('agent.preview_pane.canvas.new')}
              onClick={() => void createCanvas()}>
              <Plus size={16} />
            </Button>
          </Tooltip>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <ScrollArea className="w-56 shrink-0 border-r border-border-subtle" contentProps={{ className: 'p-2' }}>
          {(canvases.data ?? []).map((canvas) => (
            <Button
              key={canvas.id}
              type="button"
              variant={relativePath === canvas.relativePath ? 'secondary' : 'ghost'}
              className="mb-1 w-full justify-start truncate"
              onClick={() => setRelativePath(canvas.relativePath)}>
              {canvas.title}
            </Button>
          ))}
        </ScrollArea>
        <section className="min-w-0 flex-1">
          {!parsedPath?.success ? (
            <EmptyState
              title={t('agent.preview_pane.empty.title')}
              description={t('agent.preview_pane.empty.description')}
            />
          ) : fileSession.status === 'loading' ? (
            <LoadingState label={t('common.loading')} />
          ) : fileSession.status === 'ready' && parsedDocument?.ok ? (
            <Suspense fallback={<LoadingState label={t('common.loading')} />}>
              <CanvasEditor
                key={`${fileSession.sessionId}:${fileSession.documentEpoch}`}
                document={parsedDocument.document}
                workspacePath={workspace ? AbsoluteFilePathSchema.parse(workspace.path) : undefined}
                readOnly={fileSession.readOnly}
                onChange={(document) => fileSession.setDraft(serializeCanvasDocument(bumpCanvasRevision(document)))}
              />
            </Suspense>
          ) : (
            <EmptyState
              title={t('agent.preview_pane.edit.paused')}
              description={t('agent.preview_pane.edit.save_failed')}
            />
          )}
        </section>
      </div>
    </main>
  )
}
