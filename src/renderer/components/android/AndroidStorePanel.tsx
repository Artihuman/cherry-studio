import { Download, Package, RefreshCw, Search, ShieldX } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge, Button, Input, ScrollArea } from '@cherrystudio/ui'
import { ipcApi } from '@renderer/ipc'
import type { AndroidStoreEntry, AndroidStoreIndexResult } from '@shared/ipc/schemas/android'

const MAX_ROWS = 400

function formatBytes(bytes: number | null): string {
  if (bytes == null) return ''
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * The store list: a viewer for the F-Droid index, drawn with the pane's existing controls rather
 * than a store framework of its own. An entry without a digest stays listed but cannot be
 * installed — the button explains why instead of disappearing, so the refusal is visible.
 */
export function AndroidStorePanel({ deviceId, busy }: { deviceId: string; busy: boolean }) {
  const { t } = useTranslation()
  const [index, setIndex] = useState<AndroidStoreIndexResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [installing, setInstalling] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(
    async (refresh: boolean) => {
      setLoading(true)
      try {
        const result = await ipcApi.request('android.store_index', { refresh })
        setIndex(result)
        if (result.warning === 'INDEX_NOT_UPDATED') setNotice(t('androidEmulator.store.indexNotUpdated'))
        else if (result.warning === 'INDEX_UNAVAILABLE') setNotice(t('androidEmulator.store.indexUnavailable'))
        else setNotice(null)
      } catch (error) {
        setNotice(error instanceof Error ? error.message : String(error))
      } finally {
        setLoading(false)
      }
    },
    [t]
  )

  useEffect(() => {
    void load(false)
    // The list is loaded once per mount; refresh stays explicit so a large index is not refetched.
  }, [load])

  const filtered = useMemo(() => {
    const entries = index?.entries ?? []
    const keyword = query.trim().toLowerCase()
    if (!keyword) return entries.slice(0, MAX_ROWS)
    return entries
      .filter(
        (entry: AndroidStoreEntry) =>
          entry.packageName.toLowerCase().includes(keyword) || (entry.name ?? '').toLowerCase().includes(keyword)
      )
      .slice(0, MAX_ROWS)
  }, [index, query])

  const install = async (entry: AndroidStoreEntry) => {
    setInstalling(entry.packageName)
    setNotice(null)
    try {
      const result = await ipcApi.request('android.store_install', { deviceId, packageName: entry.packageName })
      if (!result.installed) {
        setNotice(
          result.reason === 'NO_SHA256'
            ? t('androidEmulator.store.refusedNoChecksum')
            : `${entry.name ?? entry.packageName}: ${result.reason}`
        )
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setInstalling(null)
    }
  }

  const ageHours = index?.ageMs != null ? Math.round(index.ageMs / 3_600_000) : null

  return (
    <div data-ui="android-emulator.store-panel" className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1.5 border-border-subtle border-b px-3 py-1.5">
        <Package className="size-3.5 text-muted-foreground" />
        <span className="font-medium text-foreground text-xs">{t('androidEmulator.store.title')}</span>
        <Badge variant="secondary" className="px-1.5 py-0 text-xs">
          {index?.meta.totalApps ?? 0}
        </Badge>
        {index && index.source === 'cache' && (
          <Badge variant={index.stale ? 'secondary' : 'outline'} className="px-1.5 py-0 text-[10px]">
            {index.stale
              ? t('androidEmulator.store.indexNotUpdated')
              : t('androidEmulator.store.indexAge', { hours: ageHours ?? 0 })}
          </Badge>
        )}
        <span className="truncate text-[10px] text-muted-foreground">{index?.meta.address ?? ''}</span>
        <div className="relative ml-auto min-w-28 flex-1 max-w-44">
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('androidEmulator.store.searchPlaceholder')}
            className="h-6 pl-6 text-xs"
          />
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={loading}
          aria-label={t('androidEmulator.store.refresh')}
          onClick={() => void load(true)}>
          <RefreshCw className={`size-3.5 text-muted-foreground ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>
      {notice && (
        <div className="border-border-subtle border-b bg-background/60 px-3 py-1.5 text-[11px] text-muted-foreground">
          {notice}
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">
        {filtered.length === 0 ? (
          <div className="px-3 py-4 text-center text-muted-foreground text-xs">
            {loading ? t('androidEmulator.store.loading') : t('androidEmulator.store.empty')}
          </div>
        ) : (
          <div className="divide-y divide-border-subtle">
            {filtered.map((entry) => (
              <div key={entry.packageName} className="flex items-center gap-1.5 px-3 py-1.5 text-xs">
                <span className="min-w-0 flex-1 truncate text-foreground" title={entry.packageName}>
                  {entry.name ?? entry.packageName}
                </span>
                {entry.versionName && (
                  <span className="shrink-0 text-[10px] text-muted-foreground">{entry.versionName}</span>
                )}
                <span className="shrink-0 text-[10px] text-muted-foreground">{formatBytes(entry.apkSize)}</span>
                {entry.antiFeatures.length > 0 && (
                  <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[10px]">
                    {entry.antiFeatures[0]}
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy || !entry.apkSha256 || installing === entry.packageName}
                  title={
                    entry.apkSha256
                      ? t('androidEmulator.store.install', { packageName: entry.packageName })
                      : t('androidEmulator.store.refusedNoChecksum')
                  }
                  aria-label={
                    entry.apkSha256
                      ? t('androidEmulator.store.install', { packageName: entry.packageName })
                      : t('androidEmulator.store.refusedNoChecksum')
                  }
                  onClick={() => void install(entry)}>
                  {entry.apkSha256 ? (
                    <Download className="size-3 text-muted-foreground" />
                  ) : (
                    <ShieldX className="size-3 text-destructive" />
                  )}
                </Button>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
