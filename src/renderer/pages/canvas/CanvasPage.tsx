import { Copy, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  ScrollArea,
  SearchInput,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip
} from '@cherrystudio/ui'
import { cn } from '@cherrystudio/ui/lib/utils'
import { EmptyState, LoadingState } from '@renderer/components/chat/primitives'
import { useQuery } from '@renderer/data/hooks/useDataApi'
import { useFileEditSession } from '@renderer/hooks/useFileEditSession'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { toast } from '@renderer/services/toast'
import { joinPath } from '@renderer/utils/path'
import type { CanvasEntity } from '@shared/data/api/schemas/canvases'
import { bumpCanvasRevision, parseCanvasDocument, serializeCanvasDocument } from '@shared/types/canvas'
import { AbsoluteFilePathSchema } from '@shared/types/file'
import { createFilePathHandle } from '@shared/utils/file'

const CanvasEditor = lazy(() => import('@renderer/components/chat/panes/CanvasEditor/CanvasEditor'))

export default function CanvasPage() {
  const { t } = useTranslation()
  const workspaces = useQuery('/agent-workspaces')
  const [workspaceId, setWorkspaceId] = useState<string>()
  const [relativePath, setRelativePath] = useState<string>()
  const [search, setSearch] = useState('')
  const [renameTarget, setRenameTarget] = useState<CanvasEntity>()
  const [renameTitle, setRenameTitle] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<CanvasEntity>()
  const [busy, setBusy] = useState(false)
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

  const visibleCanvases = useMemo(() => {
    const rows = canvases.data ?? []
    const query = search.trim().toLowerCase()
    return query ? rows.filter((row) => row.title.toLowerCase().includes(query)) : rows
  }, [canvases.data, search])

  const workspacePath = workspace ? AbsoluteFilePathSchema.safeParse(workspace.path) : undefined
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
        ...(workspacePath?.success ? { workspacePath: workspacePath.data } : {})
      })
      setRelativePath(created.relativePath)
      await Promise.all([workspaces.refetch(), canvases.refetch()])
    } catch {
      toast.error(t('agent.preview_pane.canvas.create_failed'))
    }
  }, [canvases, t, workspacePath, workspaces])

  const duplicateCanvas = useCallback(
    async (row: CanvasEntity) => {
      if (!workspacePath?.success) return
      try {
        const created = await ipcApi.request('canvas.duplicate', {
          workspacePath: workspacePath.data,
          relativePath: row.relativePath
        })
        setRelativePath(created.relativePath)
        await canvases.refetch()
      } catch {
        toast.error(t('agent.preview_pane.canvas.duplicate_failed'))
      }
    },
    [canvases, t, workspacePath]
  )

  const confirmRename = useCallback(async () => {
    if (!workspacePath?.success || !renameTarget) return
    const title = renameTitle.trim()
    if (!title) return
    setBusy(true)
    try {
      const renamed = await ipcApi.request('canvas.rename', {
        workspacePath: workspacePath.data,
        relativePath: renameTarget.relativePath,
        title
      })
      // The title is the file name, so the open path moves with it.
      if (relativePath === renameTarget.relativePath) setRelativePath(renamed.relativePath)
      setRenameTarget(undefined)
      await canvases.refetch()
    } catch {
      toast.error(t('agent.preview_pane.canvas.rename_failed'))
    } finally {
      setBusy(false)
    }
  }, [canvases, relativePath, renameTarget, renameTitle, t, workspacePath])

  const confirmDelete = useCallback(async () => {
    if (!workspacePath?.success || !deleteTarget) return
    setBusy(true)
    try {
      await ipcApi.request('canvas.delete', {
        workspacePath: workspacePath.data,
        relativePath: deleteTarget.relativePath
      })
      if (relativePath === deleteTarget.relativePath) setRelativePath(undefined)
      setDeleteTarget(undefined)
      await canvases.refetch()
    } catch {
      toast.error(t('agent.preview_pane.canvas.delete_failed'))
    } finally {
      setBusy(false)
    }
  }, [canvases, deleteTarget, relativePath, t, workspacePath])

  const openRename = (row: CanvasEntity) => {
    setRenameTarget(row)
    setRenameTitle(row.title)
  }

  return (
    <main data-ui="canvas.view" className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border-subtle px-3">
        <h1 className="text-sm font-semibold">{t('agent.preview_pane.canvas.board')}</h1>
        <Select
          value={workspaceId}
          onValueChange={(value) => {
            setWorkspaceId(value)
            setRelativePath(undefined)
            setSearch('')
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
        <aside className="flex w-64 shrink-0 flex-col border-r border-border-subtle">
          <div className="p-2">
            <SearchInput
              size="sm"
              value={search}
              aria-label={t('agent.preview_pane.canvas.search')}
              placeholder={t('agent.preview_pane.canvas.search')}
              onClear={() => setSearch('')}
              clearLabel={t('common.clear')}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
          </div>
          <ScrollArea className="min-h-0 flex-1" contentProps={{ className: 'p-2 pt-0' }}>
            {visibleCanvases.map((row) => {
              const active = relativePath === row.relativePath
              return (
                <div
                  key={row.id}
                  className={cn(
                    'mb-1 flex items-center gap-0.5 rounded-md',
                    active ? 'bg-secondary' : 'hover:bg-accent'
                  )}>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-current={active ? 'true' : undefined}
                    className="h-auto min-w-0 flex-1 flex-col items-start gap-0.5 px-2 py-1.5 hover:bg-transparent"
                    onClick={() => setRelativePath(row.relativePath)}>
                    <span className="w-full truncate text-start text-sm">{row.title}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {t('agent.preview_pane.items', { count: row.itemCount })}
                    </span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('agent.preview_pane.canvas.item_actions', { name: row.title })}>
                        <MoreHorizontal size={16} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => openRename(row)}>
                        <Pencil />
                        {t('common.rename')}
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => void duplicateCanvas(row)}>
                        <Copy />
                        {t('agent.preview_pane.canvas.duplicate')}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(row)}>
                        <Trash2 />
                        {t('common.delete')}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              )
            })}
            {(canvases.data?.length ?? 0) > 0 && !visibleCanvases.length ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">{t('common.no_results')}</p>
            ) : null}
            {workspaceId && canvases.data?.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                {t('agent.preview_pane.canvas.list_empty_description')}
              </p>
            ) : null}
          </ScrollArea>
        </aside>
        <section className="min-w-0 flex-1">
          {!workspaceId || !parsedPath?.success ? (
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
                workspacePath={workspacePath?.success ? workspacePath.data : undefined}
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
      <Dialog open={Boolean(renameTarget)} onOpenChange={(open) => !open && setRenameTarget(undefined)}>
        <DialogContent closeLabel={t('common.close')}>
          <DialogHeader>
            <DialogTitle>{t('agent.preview_pane.canvas.rename_title')}</DialogTitle>
            <DialogDescription>{t('agent.preview_pane.canvas.rename_description')}</DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            aria-label={t('agent.preview_pane.canvas.title')}
            value={renameTitle}
            maxLength={200}
            disabled={busy}
            onChange={(event) => setRenameTitle(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && renameTitle.trim()) void confirmRename()
            }}
          />
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setRenameTarget(undefined)}>
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={busy || !renameTitle.trim()} onClick={() => void confirmRename()}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && setDeleteTarget(undefined)}
        destructive
        confirmLoading={busy}
        title={t('agent.preview_pane.canvas.delete_title')}
        description={t('agent.preview_pane.canvas.delete_description', { name: deleteTarget?.title ?? '' })}
        confirmText={t('common.delete')}
        cancelText={t('common.cancel')}
        onConfirm={confirmDelete}
      />
    </main>
  )
}
