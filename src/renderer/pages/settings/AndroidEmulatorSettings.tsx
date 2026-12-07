import { CheckCircle2, Download, Link2, Play, Plus, RefreshCw, Trash2, Wand2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge, Button, HelpTooltip, Input, Progress, Switch } from '@cherrystudio/ui'
import { usePreference } from '@data/hooks/usePreference'
import {
  SettingDescription,
  SettingDivider,
  SettingGroup,
  SettingRow,
  SettingRowTitle,
  SettingsContentColumn,
  SettingsPageHeader,
  SettingTitle
} from '@renderer/components/SettingsPrimitives'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import { formatFileSize } from '@renderer/utils/file'
import type {
  AndroidAvdInfo,
  AndroidDeviceInfo,
  AndroidEnvironmentStatus,
  AndroidSetupProgress
} from '@shared/ipc/schemas/android'
import type { AndroidStorageStatus } from '@shared/ipc/schemas/androidStorage'

export function AndroidEmulatorSettings() {
  const { t } = useTranslation()
  const [enabled, setEnabled] = usePreference('app.android.agent_control.enabled')
  const [sdkPath, setSdkPath] = usePreference('app.android.sdk_path')
  const [adbPath, setAdbPath] = usePreference('app.android.adb_path')
  const [remoteEndpoints] = usePreference('app.android.remote_endpoints')

  const [sdkDraft, setSdkDraft] = useState(sdkPath)
  const [adbDraft, setAdbDraft] = useState(adbPath)
  const [remoteHost, setRemoteHost] = useState('127.0.0.1')
  const [remotePort, setRemotePort] = useState('5555')
  const [remoteLabel, setRemoteLabel] = useState('')
  const [avdNameDraft, setAvdNameDraft] = useState('')
  const [systemImageDraft, setSystemImageDraft] = useState('')
  const [envStatus, setEnvStatus] = useState<AndroidEnvironmentStatus | null>(null)
  const [devices, setDevices] = useState<AndroidDeviceInfo[]>([])
  const [avds, setAvds] = useState<AndroidAvdInfo[]>([])
  const [busy, setBusy] = useState(false)
  const [setupProgress, setSetupProgress] = useState<AndroidSetupProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [storage, setStorage] = useState<{
    root: string | null
    effectiveRoot: string
    requiresRestart: boolean
  } | null>(null)
  const [storageError, setStorageError] = useState<string | null>(null)
  const [storageSpace, setStorageSpace] = useState<AndroidStorageStatus | null>(null)

  useIpcOn('android.setup_progress', (progress) => {
    setSetupProgress(progress)
  })

  useEffect(() => {
    setSdkDraft(sdkPath)
  }, [sdkPath])

  useEffect(() => {
    setAdbDraft(adbPath)
  }, [adbPath])

  const loadStorageSpace = useCallback(async () => {
    try {
      setStorageSpace(await ipcApi.request('android.get_storage_status'))
    } catch {
      setStorageSpace(null)
    }
  }, [])

  useEffect(() => {
    void loadStorageSpace()
  }, [loadStorageSpace])

  useEffect(() => {
    void ipcApi
      .request('android.get_data_root')
      .then(setStorage)
      .catch(() => undefined)
  }, [])

  const chooseStorageRoot = useCallback(async () => {
    setStorageError(null)
    try {
      const selected = await ipcApi.request('file.select_folder', {})
      if (!selected) return
      setStorage(await ipcApi.request('android.set_data_root', { root: selected }))
      // The volume behind the figures changed with the root.
      void loadStorageSpace()
    } catch (cause) {
      setStorageError(String(cause))
    }
  }, [loadStorageSpace])

  const resetStorageRoot = useCallback(async () => {
    setStorageError(null)
    try {
      setStorage(await ipcApi.request('android.clear_data_root'))
      void loadStorageSpace()
    } catch (cause) {
      setStorageError(String(cause))
    }
  }, [loadStorageSpace])

  const refreshStatus = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const [env, list] = await Promise.all([
        ipcApi.request('android.get_environment'),
        ipcApi.request('android.list_devices')
      ])
      setEnvStatus(env)
      setDevices(list.devices)
      setAvds(list.avds)
      setSystemImageDraft((prev) => prev || env.recommendedSystemImage)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  const handleSetupEnvironment = async () => {
    setBusy(true)
    setError(null)
    setSetupProgress({ step: 'checking', message: t('settings.androidEmulator.setup.starting'), percent: 5 })
    try {
      await ipcApi.request('android.setup_environment')
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleInstallPlatformTools = async () => {
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.install_platform_tools')
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleInstallCmdlineTools = async () => {
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.install_cmdline_tools')
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleInstallEmulatorStack = async () => {
    const systemImage = systemImageDraft.trim() || envStatus?.recommendedSystemImage
    if (!systemImage) return
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.install_sdk_packages', {
        packages: ['platform-tools', 'emulator', 'platforms;android-35', systemImage]
      })
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleCreateAvd = async () => {
    const name = avdNameDraft.trim()
    const systemImage = systemImageDraft.trim() || envStatus?.recommendedSystemImage
    if (!name || !systemImage) return
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.create_avd', { name, systemImage, device: 'pixel_7' })
      setAvdNameDraft('')
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleDeleteAvd = async (name: string) => {
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.delete_avd', { name })
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleStartAvd = async (name: string) => {
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.start_avd', { name })
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleSavePaths = async () => {
    setBusy(true)
    setError(null)
    try {
      await Promise.all([setSdkPath(sdkDraft.trim()), setAdbPath(adbDraft.trim())])
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleConnectRemote = async () => {
    const port = Number(remotePort)
    if (!remoteHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) return
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.connect_remote', {
        host: remoteHost.trim(),
        port,
        label: remoteLabel.trim() || undefined,
        save: true
      })
      setRemoteLabel('')
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleRemoveRemote = async (host: string, port: number) => {
    setBusy(true)
    setError(null)
    try {
      await ipcApi.request('android.disconnect_remote', { host, port, removeSaved: true })
      await refreshStatus()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingsContentColumn>
      <SettingsPageHeader
        title={t('settings.androidEmulator.title')}
        description={t('settings.androidEmulator.description')}
      />

      <SettingGroup>
        <SettingRow className="flex-nowrap">
          <div className="min-w-0 flex-1">
            <SettingRowTitle className="flex items-center gap-1.5">
              <span id="android-control-title">{t('settings.androidEmulator.control')}</span>
              <span id="android-control-help" className="sr-only">
                {t('settings.androidEmulator.controlHelp')}
              </span>
              <HelpTooltip content={t('settings.androidEmulator.controlHelp')} />
            </SettingRowTitle>
          </div>
          <Switch
            checked={enabled}
            aria-labelledby="android-control-title"
            aria-describedby="android-control-help"
            onCheckedChange={(value) => void setEnabled(value)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup>
        <div className="flex items-center justify-between gap-2 pb-2">
          <SettingTitle>{t('settings.androidEmulator.environment.title')}</SettingTitle>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void refreshStatus()}>
            <RefreshCw className={`mr-1.5 size-3.5 ${busy ? 'animate-spin' : ''}`} />
            {t('settings.androidEmulator.environment.recheck')}
          </Button>
        </div>

        <SettingRow className="flex-nowrap">
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.setup.title')}</SettingRowTitle>
            <SettingDescription>{t('settings.androidEmulator.setup.description')}</SettingDescription>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {envStatus?.adbPath &&
            envStatus?.emulatorPath &&
            envStatus?.sdkManagerPath &&
            envStatus?.javaAvailable &&
            avds.length > 0 ? (
              <Badge variant="secondary" className="gap-1">
                <CheckCircle2 className="size-3.5 text-success" />
                {t('settings.androidEmulator.setup.ready')}
              </Badge>
            ) : null}
            <Button type="button" size="sm" disabled={busy} onClick={() => void handleSetupEnvironment()}>
              <Wand2 className="mr-1.5 size-3.5" />
              {t('settings.androidEmulator.setup.button')}
            </Button>
          </div>
        </SettingRow>

        {setupProgress && setupProgress.step !== 'error' && (
          <div className="space-y-1.5 py-2">
            <div className="flex items-center justify-between text-muted-foreground text-xs">
              <span className="truncate">{setupProgress.message}</span>
              <span className="shrink-0 font-mono">{setupProgress.percent}%</span>
            </div>
            <Progress value={setupProgress.percent} className="h-1.5" />
          </div>
        )}

        <SettingDivider />

        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.environment.adbLabel')}</SettingRowTitle>
            <SettingDescription className="truncate font-mono">
              {envStatus?.adbPath ?? t('settings.androidEmulator.environment.missingAdb')}
            </SettingDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary">
              {envStatus?.adbVersion
                ? envStatus.adbVersion
                : envStatus?.adbPath
                  ? envStatus.adbSource
                  : t('settings.androidEmulator.environment.notFound')}
            </Badge>
            {!envStatus?.managedPlatformToolsInstalled && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void handleInstallPlatformTools()}>
                <Download className="mr-1.5 size-3.5" />
                {t('settings.androidEmulator.environment.installPlatformTools')}
              </Button>
            )}
          </div>
        </SettingRow>

        <SettingDivider />

        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.environment.emulatorBinary')}</SettingRowTitle>
            <SettingDescription className="truncate font-mono">
              {envStatus?.emulatorPath ?? t('settings.androidEmulator.environment.missingEmulator')}
            </SettingDescription>
          </div>
          <Badge variant="secondary">
            {t('settings.androidEmulator.environment.summaryCounts', {
              devices: devices.length,
              avds: avds.length
            })}
          </Badge>
        </SettingRow>

        <SettingDivider />

        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.environment.sdkToolsLabel')}</SettingRowTitle>
            <SettingDescription className="truncate font-mono">
              {envStatus?.sdkManagerPath ?? t('settings.androidEmulator.environment.missingSdkTools')}
            </SettingDescription>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary">
              {envStatus?.javaAvailable
                ? t('settings.androidEmulator.environment.javaReady')
                : t('settings.androidEmulator.environment.javaMissing')}
            </Badge>
            {!envStatus?.sdkManagerPath ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void handleInstallCmdlineTools()}>
                <Download className="mr-1.5 size-3.5" />
                {t('settings.androidEmulator.environment.installCmdlineTools')}
              </Button>
            ) : (
              !envStatus?.emulatorPath && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy || !envStatus.javaAvailable}
                  onClick={() => void handleInstallEmulatorStack()}>
                  <Download className="mr-1.5 size-3.5" />
                  {t('settings.androidEmulator.environment.installEmulatorStack')}
                </Button>
              )
            )}
          </div>
        </SettingRow>

        {error && (
          <p role="alert" className="mt-2 text-error text-sm">
            {error}
          </p>
        )}
      </SettingGroup>

      <SettingGroup>
        <SettingTitle>{t('settings.androidEmulator.storage.title')}</SettingTitle>
        <SettingDescription className="mb-2">{t('settings.androidEmulator.storage.help')}</SettingDescription>
        <SettingRow className="flex-nowrap">
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.storage.current')}</SettingRowTitle>
            <SettingDescription className="truncate font-mono text-xs">
              {storage?.effectiveRoot ?? t('settings.androidEmulator.storage.default')}
            </SettingDescription>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <Button type="button" size="sm" onClick={() => void chooseStorageRoot()}>
              {t('settings.androidEmulator.storage.choose')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={!storage?.root}
              onClick={() => void resetStorageRoot()}>
              {t('settings.androidEmulator.storage.reset')}
            </Button>
          </div>
        </SettingRow>
        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.storage.freeSpace')}</SettingRowTitle>
            <SettingDescription className="text-xs">
              {storageSpace && storageSpace.freeBytes !== null
                ? t('settings.androidEmulator.storage.freeSpaceValue', {
                    free: formatFileSize(storageSpace.freeBytes),
                    total: formatFileSize(storageSpace.totalBytes)
                  })
                : t('settings.androidEmulator.storage.freeSpaceUnknown')}
            </SettingDescription>
          </div>
        </SettingRow>
        {storageSpace?.level === 'critical' && (
          <p role="status" className="mt-2 text-warning text-xs">
            {t('settings.androidEmulator.storage.spaceCritical', {
              free: formatFileSize(storageSpace.freeBytes),
              required: formatFileSize(storageSpace.recommendedBytes)
            })}
          </p>
        )}
        {storageSpace?.level === 'low' && (
          <p role="status" className="mt-2 text-warning text-xs">
            {t('settings.androidEmulator.storage.spaceLow', {
              free: formatFileSize(storageSpace.freeBytes),
              required: formatFileSize(storageSpace.recommendedBytes)
            })}
          </p>
        )}
        {storage?.requiresRestart && (
          <p role="status" className="mt-2 text-warning text-xs">
            {t('settings.androidEmulator.storage.restartHint')}
          </p>
        )}
        {storageError && (
          <p role="alert" className="mt-2 text-error text-xs">
            {storageError}
          </p>
        )}
      </SettingGroup>

      <SettingGroup>
        <SettingTitle>{t('settings.androidEmulator.paths.title')}</SettingTitle>
        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.paths.sdkLabel')}</SettingRowTitle>
            <SettingDescription>{t('settings.androidEmulator.paths.sdkHelp')}</SettingDescription>
          </div>
          <Input
            value={sdkDraft}
            onChange={(e) => setSdkDraft(e.target.value)}
            placeholder={t('settings.androidEmulator.paths.sdkPlaceholder')}
            className="w-72 text-xs"
          />
        </SettingRow>
        <SettingDivider />
        <SettingRow>
          <div className="min-w-0 flex-1">
            <SettingRowTitle>{t('settings.androidEmulator.paths.adbLabel')}</SettingRowTitle>
            <SettingDescription>{t('settings.androidEmulator.paths.adbHelp')}</SettingDescription>
          </div>
          <Input
            value={adbDraft}
            onChange={(e) => setAdbDraft(e.target.value)}
            placeholder={t('settings.androidEmulator.paths.adbPlaceholder')}
            className="w-72 text-xs"
          />
        </SettingRow>
        <div className="flex justify-end pt-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void handleSavePaths()}>
            {t('common.save')}
          </Button>
        </div>
      </SettingGroup>

      <SettingGroup>
        <SettingTitle>{t('settings.androidEmulator.remote.title')}</SettingTitle>
        <SettingDescription className="mb-2">{t('settings.androidEmulator.remote.help')}</SettingDescription>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={remoteLabel}
            onChange={(e) => setRemoteLabel(e.target.value)}
            placeholder={t('settings.androidEmulator.remote.labelPlaceholder')}
            className="w-36 text-xs"
          />
          <Input
            value={remoteHost}
            onChange={(e) => setRemoteHost(e.target.value)}
            placeholder="127.0.0.1"
            className="w-40 text-xs"
          />
          <Input
            value={remotePort}
            onChange={(e) => setRemotePort(e.target.value)}
            placeholder="5555"
            className="w-24 text-xs"
          />
          <Button type="button" size="sm" disabled={busy} onClick={() => void handleConnectRemote()}>
            <Link2 className="mr-1.5 size-3.5" />
            {t('androidEmulator.remote.connect')}
          </Button>
        </div>

        {(remoteEndpoints?.length ?? 0) > 0 && (
          <div className="mt-3 divide-y divide-border-subtle rounded-lg border border-border">
            {remoteEndpoints.map((ep) => (
              <div key={ep.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {ep.label}{' '}
                  <span className="font-mono font-normal text-muted-foreground">
                    ({ep.host}:{ep.port})
                  </span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={busy}
                  aria-label={t('common.delete')}
                  onClick={() => void handleRemoveRemote(ep.host, ep.port)}>
                  <Trash2 className="size-3.5 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </SettingGroup>

      <SettingGroup>
        <SettingTitle>{t('settings.androidEmulator.avds.title')}</SettingTitle>
        <SettingDescription className="mb-2">{t('settings.androidEmulator.avds.help')}</SettingDescription>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={avdNameDraft}
            onChange={(e) => setAvdNameDraft(e.target.value)}
            placeholder={t('settings.androidEmulator.avds.namePlaceholder')}
            className="w-44 text-xs"
          />
          <Input
            value={systemImageDraft}
            onChange={(e) => setSystemImageDraft(e.target.value)}
            placeholder={envStatus?.recommendedSystemImage ?? 'system-images;android-35;google_apis;x86_64'}
            className="min-w-64 flex-1 font-mono text-xs"
          />
          <Button
            type="button"
            size="sm"
            disabled={busy || !envStatus?.avdManagerPath || !envStatus?.javaAvailable || !avdNameDraft.trim()}
            onClick={() => void handleCreateAvd()}>
            <Plus className="mr-1.5 size-3.5" />
            {t('settings.androidEmulator.avds.createButton')}
          </Button>
        </div>

        {avds.length > 0 && (
          <div className="mt-3 divide-y divide-border-subtle rounded-lg border border-border">
            {avds.map((avd) => (
              <div key={avd.name} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {avd.name}
                  {avd.runningDeviceId && (
                    <span className="ml-2 font-mono font-normal text-muted-foreground">({avd.runningDeviceId})</span>
                  )}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={busy || Boolean(avd.runningDeviceId)}
                    onClick={() => void handleStartAvd(avd.name)}>
                    <Play className="mr-1 size-3" />
                    {t('androidEmulator.avds.start')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy || !envStatus?.avdManagerPath || !envStatus?.javaAvailable}
                    aria-label={t('settings.androidEmulator.avds.deleteButton', { name: avd.name })}
                    onClick={() => void handleDeleteAvd(avd.name)}>
                    <Trash2 className="size-3.5 text-destructive" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </SettingGroup>
    </SettingsContentColumn>
  )
}
