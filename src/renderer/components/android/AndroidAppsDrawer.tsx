import { Eraser, Info, Link2, Package, Play, RefreshCw, Square, Trash2, Upload } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge, Button, EmptyState, Input, ScrollArea, SearchInput, SegmentedControl } from '@cherrystudio/ui'
import type { AndroidPackageInfo } from '@shared/ipc/schemas/android'

export interface AndroidAppsDrawerProps {
  packages: AndroidPackageInfo[]
  busy: boolean
  onRefresh: (includeSystem: boolean) => Promise<unknown>
  onLaunch: (packageName: string) => Promise<unknown>
  onStop: (packageName: string) => Promise<unknown>
  onUninstall: (packageName: string) => Promise<unknown>
  onClearData?: (packageName: string) => Promise<unknown>
  onOpenAppInfo?: (packageName: string) => Promise<unknown>
  onInstallApk?: () => Promise<unknown>
  onInstallApkUrl?: (url: string) => Promise<unknown>
}

export function AndroidAppsDrawer({
  packages,
  busy,
  onRefresh,
  onLaunch,
  onStop,
  onUninstall,
  onClearData,
  onOpenAppInfo,
  onInstallApk,
  onInstallApkUrl
}: AndroidAppsDrawerProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [includeSystem, setIncludeSystem] = useState(false)
  const [showUrlInstall, setShowUrlInstall] = useState(false)
  const [apkUrl, setApkUrl] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return packages.filter((pkg) => {
      if (!includeSystem && pkg.isSystem) return false
      if (!q) return true
      return pkg.packageName.toLowerCase().includes(q)
    })
  }, [packages, query, includeSystem])

  const handleInstallUrl = async () => {
    const trimmed = apkUrl.trim()
    if (!trimmed || !onInstallApkUrl) return
    await onInstallApkUrl(trimmed)
    setApkUrl('')
    setShowUrlInstall(false)
  }

  return (
    <div
      data-ui="android-emulator.apps-drawer"
      className="android-sheet android-sheet-in flex h-64 shrink-0 flex-col border-border-subtle border-t">
      <div className="flex flex-wrap items-center gap-1.5 border-border-subtle border-b px-3 py-1.5">
        <Package className="size-3.5 text-muted-foreground" />
        <span className="font-medium text-foreground text-xs">{t('androidEmulator.apps.title')}</span>
        <Badge variant="secondary" className="px-1.5 py-0 text-xs">
          {filtered.length}
        </Badge>
        <SegmentedControl
          size="sm"
          value={includeSystem ? 'system' : 'user'}
          onValueChange={(value) => {
            const next = value === 'system'
            if (next === includeSystem) return
            setIncludeSystem(next)
            void onRefresh(next)
          }}
          options={[
            { value: 'user', label: t('androidEmulator.apps.userTab') },
            { value: 'system', label: t('androidEmulator.apps.system') }
          ]}
        />
        <div className="ml-auto min-w-28 max-w-44 flex-1">
          <SearchInput
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
            clearLabel={t('common.clear')}
            placeholder={t('androidEmulator.apps.searchPlaceholder')}
            className="h-6 text-xs"
          />
        </div>
        {onInstallApk && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={busy}
            title={t('androidEmulator.toolbar.installApk')}
            aria-label={t('androidEmulator.toolbar.installApk')}
            onClick={() => void onInstallApk()}>
            <Upload className="size-3.5 text-muted-foreground" />
          </Button>
        )}
        {onInstallApkUrl && (
          <Button
            type="button"
            variant={showUrlInstall ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={busy}
            title={t('androidEmulator.apps.installFromUrl')}
            aria-label={t('androidEmulator.apps.installFromUrl')}
            onClick={() => setShowUrlInstall((v) => !v)}>
            <Link2 className="size-3.5 text-muted-foreground" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          disabled={busy}
          aria-label={t('androidEmulator.apps.refresh')}
          onClick={() => void onRefresh(includeSystem)}>
          <RefreshCw className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
      {showUrlInstall && onInstallApkUrl && (
        <div className="flex items-center gap-1.5 border-border-subtle border-b bg-background/60 px-3 py-1.5">
          <Input
            value={apkUrl}
            onChange={(e) => setApkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleInstallUrl()
            }}
            placeholder={t('androidEmulator.apps.apkUrlPlaceholder')}
            className="h-6 flex-1 text-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy || !apkUrl.trim()}
            className="h-6 px-2 text-xs"
            onClick={() => void handleInstallUrl()}>
            {t('androidEmulator.apps.installAction')}
          </Button>
        </div>
      )}
      <ScrollArea className="min-h-0 flex-1">
        {filtered.length === 0 ? (
          <EmptyState compact illustration="inbox" title={t('androidEmulator.apps.empty')} />
        ) : (
          <div className="divide-y divide-border-subtle">
            {filtered.map((pkg) => (
              <div key={pkg.packageName} className="flex items-center gap-1 px-3 py-1.5 text-xs">
                <span className="min-w-0 flex-1 truncate font-mono text-foreground">{pkg.packageName}</span>
                {pkg.isSystem && (
                  <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[10px]">
                    {t('androidEmulator.apps.systemBadge')}
                  </Badge>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  title={t('androidEmulator.apps.launch', { packageName: pkg.packageName })}
                  aria-label={t('androidEmulator.apps.launch', { packageName: pkg.packageName })}
                  onClick={() => void onLaunch(pkg.packageName)}>
                  <Play className="size-3 text-muted-foreground" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  title={t('androidEmulator.apps.stop', { packageName: pkg.packageName })}
                  aria-label={t('androidEmulator.apps.stop', { packageName: pkg.packageName })}
                  onClick={() => void onStop(pkg.packageName)}>
                  <Square className="size-3 text-muted-foreground" />
                </Button>
                {onClearData && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy}
                    title={t('androidEmulator.apps.clearData', { packageName: pkg.packageName })}
                    aria-label={t('androidEmulator.apps.clearData', { packageName: pkg.packageName })}
                    onClick={() => void onClearData(pkg.packageName)}>
                    <Eraser className="size-3 text-muted-foreground" />
                  </Button>
                )}
                {onOpenAppInfo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy}
                    title={t('androidEmulator.apps.appInfo', { packageName: pkg.packageName })}
                    aria-label={t('androidEmulator.apps.appInfo', { packageName: pkg.packageName })}
                    onClick={() => void onOpenAppInfo(pkg.packageName)}>
                    <Info className="size-3 text-muted-foreground" />
                  </Button>
                )}
                {!pkg.isSystem && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy}
                    title={t('androidEmulator.apps.uninstall', { packageName: pkg.packageName })}
                    aria-label={t('androidEmulator.apps.uninstall', { packageName: pkg.packageName })}
                    onClick={() => void onUninstall(pkg.packageName)}>
                    <Trash2 className="size-3 text-destructive" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
