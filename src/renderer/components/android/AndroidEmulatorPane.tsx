import {
  ArrowLeft,
  Camera,
  Gamepad2,
  HardDrive,
  Home,
  LayoutGrid,
  Link2,
  Maximize2,
  Package,
  Play,
  Power,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Smartphone,
  Square,
  Trash2,
  Unplug,
  Upload,
  Volume1,
  Volume2,
  Wand2,
  Wrench,
  X
} from 'lucide-react'
import {
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type WheelEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'

import {
  Badge,
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Progress,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tooltip
} from '@cherrystudio/ui'
import { useAndroidEmulator } from '@renderer/hooks/android'
import { useAndroidVideoSurface } from '@renderer/hooks/android/useAndroidVideoSurface'
import { openSettingsTab } from '@renderer/services/mainWindowNavigation'
import { formatFileSize } from '@renderer/utils/file'
import { type AndroidKeymapProfile, type AndroidMacro, DEFAULT_KEYMAP_PRESETS } from '@shared/android/gaming'
import type { AndroidAvdCameraMode, AndroidAvdGpuMode } from '@shared/ipc/schemas/android'

import { AndroidAppsDrawer } from './AndroidAppsDrawer'
import { AndroidGamingOverlay } from './AndroidGamingOverlay'
import { AndroidToolboxDrawer } from './AndroidToolboxDrawer'

export interface AndroidEmulatorPaneProps {
  active: boolean
  toolbarActions?: ReactNode
}

interface PointerGestureStart {
  clientX: number
  clientY: number
  devX: number
  devY: number
  startedAt: number
}

const BUSY_MESSAGE_KEYS: Record<string, string> = {
  clear_app_data: 'androidEmulator.busy.clear_app_data',
  connect_remote: 'androidEmulator.busy.connect_remote',
  install_apk: 'androidEmulator.busy.install_apk',
  install_apk_url: 'androidEmulator.busy.install_apk_url',
  install_platform_tools: 'androidEmulator.busy.install_platform_tools',
  launch_app: 'androidEmulator.busy.launch_app',
  open_app_info: 'androidEmulator.busy.open_app_info',
  pull_shared_file: 'androidEmulator.busy.pull_shared_file',
  push_shared_file: 'androidEmulator.busy.push_shared_file',
  reset_battery: 'androidEmulator.busy.reset_battery',
  run_macro: 'androidEmulator.busy.run_macro',
  save_screenshot: 'androidEmulator.busy.save_screenshot',
  set_battery: 'androidEmulator.busy.set_battery',
  set_gps: 'androidEmulator.busy.set_gps',
  set_http_proxy: 'androidEmulator.busy.set_http_proxy',
  set_network_profile: 'androidEmulator.busy.set_network_profile',
  set_sensor: 'androidEmulator.busy.set_sensor',
  start_avd: 'androidEmulator.busy.start_avd',
  start_live_stream: 'androidEmulator.busy.start_live_stream',
  start_recording: 'androidEmulator.busy.start_recording',
  stop_app: 'androidEmulator.busy.stop_app',
  stop_emulator: 'androidEmulator.busy.stop_emulator',
  stop_recording: 'androidEmulator.busy.stop_recording',
  sync_clipboard: 'androidEmulator.busy.sync_clipboard',
  uninstall_app: 'androidEmulator.busy.uninstall_app',
  setup_environment: 'settings.androidEmulator.setup.starting'
}

export function AndroidEmulatorPane({ active, toolbarActions }: AndroidEmulatorPaneProps) {
  const { t } = useTranslation()
  const {
    environment,
    devices,
    avds,
    remoteEndpoints,
    selectedDeviceId,
    selectedDevice,
    frame,
    packages,
    activeControl,
    loading,
    busyMessage,
    setupProgress,
    mediaStatus,
    sharedFiles,
    lastSavedPath,
    storageStatus,
    error,
    clearError,
    setSelectedDeviceId,
    refresh,
    setupEnvironment,
    startAvd,
    stopEmulator,
    connectRemote,
    disconnectRemote,
    installApk,
    pickAndInstallApk,
    installApkFromUrl,
    loadPackages,
    launchApp,
    stopApp,
    clearAppData,
    openAppInfo,
    uninstallApp,
    sendTap,
    sendLongPress,
    sendSwipe,
    sendText,
    sendKey,
    captureScreenshot,
    stopAgentControl,
    resumeAgentControl,
    refreshMediaStatus,
    saveScreenshot,
    startRecording,
    stopRecording,
    startLiveStream,
    stopLiveStream,
    setGps,
    setBattery,
    resetBattery,
    setNetworkProfile,
    setHttpProxy,
    setSensor,
    syncClipboard,
    loadSharedFiles,
    pushSharedFile,
    pullSharedFile,
    runMacro
  } = useAndroidEmulator({ active })

  const [appsOpen, setAppsOpen] = useState(false)
  const [toolboxOpen, setToolboxOpen] = useState(false)
  const [keymapEnabled, setKeymapEnabled] = useState(false)
  const [keymapEditing, setKeymapEditing] = useState(false)
  const [keymapProfiles, setKeymapProfiles] = useState<AndroidKeymapProfile[]>(DEFAULT_KEYMAP_PRESETS)
  const [activeProfileId, setActiveProfileId] = useState<string>(DEFAULT_KEYMAP_PRESETS[0].id)
  const [activeKeys, setActiveKeys] = useState<Set<string>>(() => new Set())
  const [macros, setMacros] = useState<AndroidMacro[]>([])
  const [launchGpu, setLaunchGpu] = useState<AndroidAvdGpuMode>('host')
  const [launchReadOnly, setLaunchReadOnly] = useState(false)
  const [launchAudio, setLaunchAudio] = useState(true)
  const [launchCamera, setLaunchCamera] = useState<AndroidAvdCameraMode>('webcam0')
  const [launchEmbedded, setLaunchEmbedded] = useState(true)
  const [scaleMode, setScaleMode] = useState<'fit' | 'fill'>('fit')
  const [screenSizePx, setScreenSizePx] = useState<{ width: number; height: number } | null>(null)
  const [textDraft, setTextDraft] = useState('')
  const [remoteHost, setRemoteHost] = useState('127.0.0.1')
  const [remotePort, setRemotePort] = useState('5555')
  const [remoteOpen, setRemoteOpen] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  const video = useAndroidVideoSurface(selectedDevice?.id ?? null, active && selectedDevice?.state === 'device')

  // The interactive surface: wraps the still screenshot and/or the live canvas so pointer,
  // wheel and keyboard input keep working whichever transport is currently painting.
  const surfaceRef = useRef<HTMLImageElement | null>(null)
  const gestureStartRef = useRef<PointerGestureStart | null>(null)
  const lastWheelAtRef = useRef(0)
  const screenHintId = useId()

  useEffect(() => {
    if (appsOpen && selectedDevice?.state === 'device') {
      void loadPackages(false)
    }
  }, [appsOpen, loadPackages, selectedDevice?.state])

  const mapEventToDevicePoint = useCallback(
    (clientX: number, clientY: number): { devX: number; devY: number } | null => {
      const surface = surfaceRef.current
      if (!surface) return null
      const rect = surface.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      const deviceWidth = selectedDevice?.screenSize?.width ?? frame?.width ?? 1080
      const deviceHeight = selectedDevice?.screenSize?.height ?? frame?.height ?? 1920
      const rx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const ry = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
      return {
        devX: Math.round(rx * deviceWidth),
        devY: Math.round(ry * deviceHeight)
      }
    },
    [frame?.height, frame?.width, selectedDevice?.screenSize?.height, selectedDevice?.screenSize?.width]
  )

  const handlePointerDown = (event: PointerEvent<HTMLImageElement>) => {
    if (event.button !== 0) return
    const point = mapEventToDevicePoint(event.clientX, event.clientY)
    if (!point) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    gestureStartRef.current = {
      clientX: event.clientX,
      clientY: event.clientY,
      devX: point.devX,
      devY: point.devY,
      startedAt: Date.now()
    }
  }

  const handlePointerUp = (event: PointerEvent<HTMLImageElement>) => {
    const start = gestureStartRef.current
    gestureStartRef.current = null
    if (!start) return
    const end = mapEventToDevicePoint(event.clientX, event.clientY)
    if (!end) return
    const distance = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY)
    const elapsed = Date.now() - start.startedAt
    if (distance < 8) {
      if (elapsed >= 450) {
        void sendLongPress(start.devX, start.devY, Math.min(1500, elapsed))
      } else {
        void sendTap(start.devX, start.devY)
      }
    } else {
      const durationMs = Math.min(1500, Math.max(150, elapsed))
      void sendSwipe(start.devX, start.devY, end.devX, end.devY, durationMs)
    }
  }

  const handleScreenWheel = (event: WheelEvent<HTMLImageElement>) => {
    if (Math.abs(event.deltaY) < 4) return
    const now = Date.now()
    if (now - lastWheelAtRef.current < 80) return
    lastWheelAtRef.current = now

    const deviceWidth = selectedDevice?.screenSize?.width ?? frame?.width ?? 1080
    const deviceHeight = selectedDevice?.screenSize?.height ?? frame?.height ?? 1920
    const point = mapEventToDevicePoint(event.clientX, event.clientY) ?? {
      devX: Math.round(deviceWidth / 2),
      devY: Math.round(deviceHeight / 2)
    }
    const delta = Math.min(Math.round(deviceHeight * 0.35), Math.max(180, Math.abs(Math.round(event.deltaY * 2))))
    const direction = event.deltaY > 0 ? -1 : 1
    const fromY = Math.max(40, Math.min(deviceHeight - 40, point.devY))
    const toY = Math.max(40, Math.min(deviceHeight - 40, fromY + direction * delta))
    if (fromY !== toY) {
      void sendSwipe(point.devX, fromY, point.devX, toY, 160)
    }
  }

  useEffect(() => {
    if (toolboxOpen && selectedDevice?.state === 'device') {
      void refreshMediaStatus()
      void loadSharedFiles()
    }
  }, [loadSharedFiles, refreshMediaStatus, selectedDevice?.state, toolboxOpen])

  const activeKeymapProfile = keymapProfiles.find((p) => p.id === activeProfileId) ?? keymapProfiles[0]

  const handleAddTapBinding = (xRatio: number, yRatio: number, key: string) => {
    setKeymapProfiles((prev) =>
      prev.map((profile) =>
        profile.id !== activeKeymapProfile.id
          ? profile
          : {
              ...profile,
              bindings: [
                ...profile.bindings,
                {
                  id: `tap-${Date.now()}`,
                  type: 'tap',
                  key,
                  label: key === ' ' ? 'Space' : key.toUpperCase(),
                  xRatio,
                  yRatio
                }
              ]
            }
      )
    )
  }

  const handleRemoveBinding = (bindingId: string) => {
    setKeymapProfiles((prev) =>
      prev.map((profile) =>
        profile.id !== activeKeymapProfile.id
          ? profile
          : {
              ...profile,
              bindings: profile.bindings.filter((b) => b.id !== bindingId)
            }
      )
    )
  }

  const handleScreenKeyDown = (event: KeyboardEvent<HTMLImageElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    if (keymapEnabled && !keymapEditing) {
      const pressed = event.key.toLowerCase()
      const deviceWidth = selectedDevice?.screenSize?.width ?? frame?.width ?? 1080
      const deviceHeight = selectedDevice?.screenSize?.height ?? frame?.height ?? 1920
      for (const binding of activeKeymapProfile.bindings) {
        if (binding.type === 'tap' && binding.key.toLowerCase() === pressed) {
          event.preventDefault()
          setActiveKeys((prev) => new Set(prev).add(pressed))
          setTimeout(() => {
            setActiveKeys((prev) => {
              const next = new Set(prev)
              next.delete(pressed)
              return next
            })
          }, 150)
          void sendTap(Math.round(binding.xRatio * deviceWidth), Math.round(binding.yRatio * deviceHeight))
          return
        }
        if (binding.type === 'dpad') {
          let dx = 0
          let dy = 0
          if (pressed === binding.upKey.toLowerCase()) dy = -1
          else if (pressed === binding.downKey.toLowerCase()) dy = 1
          else if (pressed === binding.leftKey.toLowerCase()) dx = -1
          else if (pressed === binding.rightKey.toLowerCase()) dx = 1
          if (dx !== 0 || dy !== 0) {
            event.preventDefault()
            setActiveKeys((prev) => new Set(prev).add(pressed))
            setTimeout(() => {
              setActiveKeys((prev) => {
                const next = new Set(prev)
                next.delete(pressed)
                return next
              })
            }, 150)
            const cx = Math.round(binding.centerXRatio * deviceWidth)
            const cy = Math.round(binding.centerYRatio * deviceHeight)
            const radius = Math.round(binding.radiusRatio * Math.min(deviceWidth, deviceHeight))
            void sendSwipe(cx, cy, cx + dx * radius, cy + dy * radius, 140)
            return
          }
        }
      }
    }
    if (event.key === 'Backspace') {
      event.preventDefault()
      void sendKey('DEL')
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      void sendKey('ENTER')
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      void sendKey('BACK')
      return
    }
    if (event.key.length === 1) {
      event.preventDefault()
      void sendText(event.key)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragOver(false)
    if (selectedDevice?.state !== 'device') return
    const file = Array.from(event.dataTransfer.files).find((item) => item.name.toLowerCase().endsWith('.apk'))
    if (!file) return
    const filePath = window.api?.file?.getPathForFile?.(file)
    if (filePath) {
      void installApk(filePath)
    }
  }

  const handleSubmitText = () => {
    const trimmed = textDraft.trim()
    if (!trimmed) return
    setTextDraft('')
    void sendText(trimmed)
  }

  const handleConnectRemote = async () => {
    const port = Number(remotePort)
    if (!remoteHost.trim() || !Number.isInteger(port) || port < 1 || port > 65535) return
    await connectRemote(remoteHost.trim(), port, undefined, true)
    setRemoteOpen(false)
  }

  const online = selectedDevice?.state === 'device'
  const busy = Boolean(busyMessage)
  // `!online` lumps three different situations together, and only one of them
  // is "no device at all". Telling the owner of an unauthorized phone to start
  // an AVD sends them down the wrong path.
  const deviceNotice =
    selectedDevice?.state === 'unauthorized'
      ? {
          title: t('androidEmulator.noDevice.unauthorizedTitle'),
          description: t('androidEmulator.noDevice.unauthorizedDescription')
        }
      : selectedDevice?.state === 'offline'
        ? {
            title: t('androidEmulator.noDevice.offlineTitle'),
            description: t('androidEmulator.noDevice.offlineDescription')
          }
        : null

  return (
    <div data-ui="android-emulator.pane" className="flex h-full min-h-0 flex-col bg-background">
      {/* Top Toolbar */}
      <div className="flex shrink-0 items-center gap-1.5 border-border-subtle border-b px-2.5 py-1.5">
        <Smartphone className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <Select value={selectedDeviceId} onValueChange={setSelectedDeviceId} disabled={devices.length === 0}>
            <SelectTrigger size="sm" className="h-7 w-full text-xs">
              <SelectValue placeholder={t('androidEmulator.device.selectPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {devices.map((device) => (
                <SelectItem key={device.id} value={device.id}>
                  <span className="truncate">{device.model ? `${device.model} (${device.id})` : device.id}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <Popover open={remoteOpen} onOpenChange={setRemoteOpen}>
          <Tooltip content={t('androidEmulator.remote.connectButton')}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('androidEmulator.remote.connectButton')}>
                <Link2 className="size-3.5 text-muted-foreground" />
              </Button>
            </PopoverTrigger>
          </Tooltip>
          <PopoverContent align="end" className="w-64 space-y-2.5 p-3">
            <div className="font-medium text-foreground text-xs">{t('androidEmulator.remote.title')}</div>
            <div className="flex gap-1.5">
              <Input
                value={remoteHost}
                onChange={(e) => setRemoteHost(e.target.value)}
                placeholder="127.0.0.1"
                className="h-7 flex-1 text-xs"
              />
              <Input
                value={remotePort}
                onChange={(e) => setRemotePort(e.target.value)}
                placeholder="5555"
                className="h-7 w-18 text-xs"
              />
            </div>
            <Button
              type="button"
              size="sm"
              className="h-7 w-full text-xs"
              disabled={busy}
              onClick={() => void handleConnectRemote()}>
              {t('androidEmulator.remote.connect')}
            </Button>
          </PopoverContent>
        </Popover>

        <Tooltip content={t('androidEmulator.apk.installButton')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!online || busy}
            aria-label={t('androidEmulator.apk.installButton')}
            onClick={() => void pickAndInstallApk()}>
            <Upload className="size-3.5 text-muted-foreground" />
          </Button>
        </Tooltip>

        <Tooltip content={t('androidEmulator.apps.toggleButton')}>
          <Button
            type="button"
            variant={appsOpen ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={!online}
            aria-label={t('androidEmulator.apps.toggleButton')}
            aria-pressed={appsOpen}
            onClick={() => {
              setAppsOpen((prev) => !prev)
              setToolboxOpen(false)
            }}>
            <Package className="size-3.5 text-muted-foreground" />
          </Button>
        </Tooltip>

        <Tooltip content={t('androidEmulator.gaming.toggleButton')}>
          <Button
            type="button"
            variant={keymapEnabled ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={!online}
            aria-label={t('androidEmulator.gaming.toggleButton')}
            aria-pressed={keymapEnabled}
            onClick={() => setKeymapEnabled((prev) => !prev)}>
            <Gamepad2 className="size-3.5 text-muted-foreground" />
          </Button>
        </Tooltip>

        <Tooltip content={t('androidEmulator.toolbox.toggleButton')}>
          <Button
            type="button"
            variant={toolboxOpen ? 'secondary' : 'ghost'}
            size="icon-sm"
            disabled={!online}
            aria-label={t('androidEmulator.toolbox.toggleButton')}
            aria-pressed={toolboxOpen}
            onClick={() => {
              setToolboxOpen((prev) => !prev)
              setAppsOpen(false)
            }}>
            <Wrench className="size-3.5 text-muted-foreground" />
          </Button>
        </Tooltip>

        <Tooltip content={t('androidEmulator.refresh')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={loading}
            aria-label={t('androidEmulator.refresh')}
            onClick={() => void refresh()}>
            <RefreshCw className={`size-3.5 text-muted-foreground ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </Tooltip>

        <Tooltip content={t('settings.title')}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t('settings.title')}
            onClick={() => openSettingsTab('/settings/android-emulator')}>
            <Settings className="size-3.5 text-muted-foreground" />
          </Button>
        </Tooltip>

        {toolbarActions}
      </div>

      {/* Agent Control Banner */}
      {activeControl && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-border-subtle border-b bg-background-subtle px-3 py-1.5 text-xs">
          <ShieldAlert className="size-3.5 shrink-0 text-warning" />
          <span className="min-w-0 flex-1 truncate text-foreground">
            {activeControl.status === 'active'
              ? t('androidEmulator.control.active', { label: activeControl.label })
              : t('androidEmulator.control.stopped')}
          </span>
          {activeControl.status === 'active' ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => void stopAgentControl()}>
              {t('androidEmulator.control.stopButton')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => void resumeAgentControl()}>
              {t('androidEmulator.control.resumeButton')}
            </Button>
          )}
        </div>
      )}

      {/* Error / Busy Status */}
      {(error || busyMessage) && (
        <div
          role={error ? 'alert' : 'status'}
          className={`flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs ${
            error
              ? 'border-error-border bg-error-subtle text-error-subtle-foreground'
              : 'border-border-subtle bg-background-subtle text-muted-foreground'
          }`}>
          {busyMessage && <Spinner text="" className="size-3 shrink-0" />}
          <span className="min-w-0 flex-1 truncate">
            {error ?? (busyMessage && BUSY_MESSAGE_KEYS[busyMessage] ? t(BUSY_MESSAGE_KEYS[busyMessage]) : busyMessage)}
          </span>
          {error && (
            <Tooltip content={t('androidEmulator.error.dismiss')}>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('androidEmulator.error.dismiss')}
                onClick={clearError}>
                <X className="size-3" />
              </Button>
            </Tooltip>
          )}
        </div>
      )}

      {/* Main Screen Viewport */}
      <div
        onDragOver={(e) => {
          e.preventDefault()
          if (online) setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={`relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto overscroll-contain bg-background-subtle p-3 ${
          dragOver ? 'ring-2 ring-primary ring-inset' : ''
        }`}>
        {!environment?.adbPath ? (
          <div className="flex max-w-xs flex-col items-center gap-3 text-center">
            <Smartphone className="size-8 text-muted-foreground" />
            <div className="space-y-1">
              <div className="font-medium text-foreground text-sm">{t('androidEmulator.missingAdb.title')}</div>
              <p className="text-muted-foreground text-xs">{t('androidEmulator.missingAdb.description')}</p>
            </div>
            {setupProgress && setupProgress.step !== 'error' && (
              <div className="w-full space-y-1">
                <div className="flex items-center justify-between text-muted-foreground text-xs">
                  <span className="truncate">{setupProgress.message}</span>
                  <span className="shrink-0 font-mono">{setupProgress.percent}%</span>
                </div>
                <Progress value={setupProgress.percent} className="h-1.5" />
              </div>
            )}
            {storageStatus && (storageStatus.level === 'critical' || storageStatus.level === 'low') && (
              <div
                role="status"
                className="flex w-full items-start gap-1.5 rounded-md border border-warning-border bg-warning-subtle px-2 py-1.5 text-left text-[11px] text-warning-subtle-foreground">
                <HardDrive className="mt-0.5 size-3 shrink-0" />
                <span>
                  {t('androidEmulator.storageWarning', {
                    free: formatFileSize(storageStatus.freeBytes),
                    required: formatFileSize(storageStatus.recommendedBytes)
                  })}
                </span>
              </div>
            )}
            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" size="sm" disabled={busy} onClick={() => void setupEnvironment()}>
                <Wand2 className="mr-1.5 size-3.5" />
                {t('settings.androidEmulator.setup.button')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => openSettingsTab('/settings/android-emulator')}>
                {t('settings.title')}
              </Button>
            </div>
          </div>
        ) : !online ? (
          <div className="flex w-full max-w-xs flex-col gap-3">
            <div className="flex flex-col items-center gap-2 text-center">
              {deviceNotice && <ShieldAlert className="size-6 text-warning" />}
              <div>
                <div className="font-medium text-foreground text-sm">
                  {deviceNotice?.title ?? t('androidEmulator.noDevice.title')}
                </div>
                <p className="mt-1 text-muted-foreground text-xs">
                  {deviceNotice?.description ?? t('androidEmulator.noDevice.description')}
                </p>
              </div>
            </div>
            {avds.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-border bg-card p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-muted-foreground text-xs">{t('androidEmulator.avds.title')}</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Select value={launchGpu} onValueChange={(v) => setLaunchGpu(v as AndroidAvdGpuMode)}>
                      <SelectTrigger size="sm" className="h-6 w-20 text-[11px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="host">GPU: Host</SelectItem>
                        <SelectItem value="auto">GPU: Auto</SelectItem>
                        <SelectItem value="swiftshader_indirect">GPU: Soft</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={launchCamera} onValueChange={(v) => setLaunchCamera(v as AndroidAvdCameraMode)}>
                      <SelectTrigger size="sm" className="h-6 w-22 text-[11px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="webcam0">{t('androidEmulator.avds.cameraWebcam')}</SelectItem>
                        <SelectItem value="emulated">{t('androidEmulator.avds.cameraEmulated')}</SelectItem>
                        <SelectItem value="none">{t('androidEmulator.avds.cameraNone')}</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      size="sm"
                      variant={launchAudio ? 'secondary' : 'ghost'}
                      className="h-6 px-2 text-[11px]"
                      aria-pressed={launchAudio}
                      onClick={() => setLaunchAudio((v) => !v)}>
                      {t('androidEmulator.avds.audio')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={launchEmbedded ? 'secondary' : 'ghost'}
                      className="h-6 px-2 text-[11px]"
                      aria-pressed={launchEmbedded}
                      onClick={() => setLaunchEmbedded((v) => !v)}>
                      {t('androidEmulator.avds.embedded')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={launchReadOnly ? 'secondary' : 'ghost'}
                      className="h-6 px-2 text-[11px]"
                      aria-pressed={launchReadOnly}
                      onClick={() => setLaunchReadOnly((v) => !v)}>
                      {t('androidEmulator.avds.multiInstance')}
                    </Button>
                  </div>
                </div>
                {avds.map((avd) => (
                  <div key={avd.name} className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate text-foreground">{avd.name}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-xs"
                      disabled={busy}
                      onClick={() =>
                        void startAvd(avd.name, {
                          headless: launchEmbedded,
                          gpu: launchGpu,
                          readOnly: launchReadOnly,
                          enableAudio: launchAudio,
                          cameraMode: launchCamera
                        })
                      }>
                      <Play className="mr-1 size-3" />
                      {t('androidEmulator.avds.start')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
            {remoteEndpoints.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-border bg-card p-2.5">
                <div className="font-medium text-muted-foreground text-xs">{t('androidEmulator.remote.saved')}</div>
                {remoteEndpoints.map((ep) => (
                  <div key={ep.id} className="flex items-center justify-between gap-2 text-xs">
                    <span className="min-w-0 truncate text-foreground">
                      {ep.label} ({ep.host}:{ep.port})
                    </span>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-6 px-2 text-xs"
                        disabled={busy}
                        onClick={() => void connectRemote(ep.host, ep.port, ep.label, false)}>
                        {t('androidEmulator.remote.connect')}
                      </Button>
                      <Tooltip content={t('androidEmulator.remote.disconnect')}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={t('androidEmulator.remote.disconnect')}
                          onClick={() => void disconnectRemote(ep.host, ep.port, false)}>
                          <Unplug className="size-3.5 text-muted-foreground" />
                        </Button>
                      </Tooltip>
                      <Tooltip content={t('androidEmulator.remote.remove')}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          disabled={busy}
                          aria-label={t('androidEmulator.remote.remove')}
                          onClick={() => void disconnectRemote(ep.host, ep.port, true)}>
                          <Trash2 className="size-3.5 text-muted-foreground" />
                        </Button>
                      </Tooltip>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : frame || video.mode === 'video' ? (
          <div
            data-ui="android-emulator.screen-frame"
            style={
              screenSizePx
                ? { width: `${screenSizePx.width}px`, height: `${screenSizePx.height}px` }
                : scaleMode === 'fill'
                  ? { width: '100%', height: '100%' }
                  : frame
                    ? undefined
                    : { aspectRatio: `${video.size?.width ?? 1080} / ${video.size?.height ?? 2400}` }
            }
            className={`relative flex items-center justify-center ${
              screenSizePx || scaleMode === 'fill' ? 'shrink-0' : 'max-h-full max-w-full'
            }`}>
            <img
              tabIndex={0}
              role="application"
              aria-label={t('androidEmulator.screen.surfaceLabel', {
                device: selectedDevice.model ?? selectedDevice.id
              })}
              aria-describedby={screenHintId}
              src={
                frame
                  ? `data:${frame.mimeType};base64,${frame.dataBase64}`
                  : 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
              }
              alt={selectedDevice.model ?? selectedDevice.id}
              draggable={false}
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUp}
              onWheel={handleScreenWheel}
              onKeyDown={handleScreenKeyDown}
              ref={surfaceRef}
              className={`cursor-crosshair select-none rounded-lg border border-border bg-card object-contain shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
                screenSizePx || scaleMode === 'fill' || !frame ? 'h-full w-full' : 'max-h-full max-w-full'
              } ${
                // Faded out, never `invisible`: `visibility:hidden` would also swallow the pointer,
                // wheel and keyboard events this element is the only handler for.
                video.mode === 'video' ? 'opacity-0' : ''
              }`}
            />
            {/*
              The live H.264 surface. It overlays the still image so layout, pointer mapping
              and keyboard handling stay on the <img> (which always has a rendered frame);
              the canvas is purely visual and never receives events.
            */}
            <canvas
              ref={video.canvasRef}
              aria-hidden
              data-ui="android-emulator.screen-video"
              className={`pointer-events-none absolute inset-0 h-full w-full rounded-lg object-contain ${
                video.mode === 'video' ? '' : 'hidden'
              }`}
            />
            <span id={screenHintId} className="sr-only">
              {t('androidEmulator.screen.keyboardHint')}
            </span>
            {keymapEnabled && (
              <AndroidGamingOverlay
                profile={activeKeymapProfile}
                editing={keymapEditing}
                activeKeys={activeKeys}
                onAddTapBinding={handleAddTapBinding}
                onRemoveBinding={handleRemoveBinding}
              />
            )}
            <div
              role="separator"
              tabIndex={0}
              aria-label={t('androidEmulator.screen.dragResize')}
              title={t('androidEmulator.screen.dragResize')}
              onDoubleClick={() => {
                setScreenSizePx(null)
                setScaleMode('fit')
              }}
              onKeyDown={(e) => {
                // Keyboard users get the same resize affordance as the drag
                // handle, in 10px steps (40px with Shift), Escape resets.
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setScreenSizePx(null)
                  setScaleMode('fit')
                  return
                }
                const step = e.shiftKey ? 40 : 10
                const delta =
                  e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : e.key === 'ArrowDown' ? step : 0
                if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'ArrowDown' && e.key !== 'ArrowUp')
                  return
                e.preventDefault()
                const rect = surfaceRef.current?.getBoundingClientRect()
                const baseW = screenSizePx?.width ?? rect?.width ?? 320
                const baseH = screenSizePx?.height ?? rect?.height ?? 640
                const aspect = baseH > 0 ? baseW / baseH : 9 / 16
                const nextW = Math.max(180, Math.round(baseW + delta))
                setScaleMode('fill')
                setScreenSizePx({ width: nextW, height: Math.max(240, Math.round(nextW / aspect)) })
              }}
              onPointerDown={(e) => {
                e.preventDefault()
                e.stopPropagation()
                const rect = surfaceRef.current?.getBoundingClientRect()
                const startW = screenSizePx?.width ?? rect?.width ?? 320
                const startH = screenSizePx?.height ?? rect?.height ?? 640
                const startX = e.clientX
                const startY = e.clientY
                // Lock the device aspect ratio: an emulator screen stretched to
                // whatever the pointer did makes tap coordinates look wrong.
                const aspect = startH > 0 ? startW / startH : 9 / 16
                setScaleMode('fill')
                const onMove = (moveEv: globalThis.PointerEvent) => {
                  const dx = moveEv.clientX - startX
                  const dy = moveEv.clientY - startY
                  const deltaW = Math.abs(dx) >= Math.abs(dy) ? dx : dy * aspect
                  const nextW = Math.max(180, Math.round(startW + deltaW))
                  setScreenSizePx({ width: nextW, height: Math.max(240, Math.round(nextW / aspect)) })
                }
                const onUp = () => {
                  window.removeEventListener('pointermove', onMove)
                  window.removeEventListener('pointerup', onUp)
                }
                window.addEventListener('pointermove', onMove)
                window.addEventListener('pointerup', onUp)
              }}
              className="absolute right-0.5 bottom-0.5 z-10 flex size-4 cursor-nwse-resize items-center justify-center rounded-sm bg-card/85 text-muted-foreground shadow-sm outline-none hover:bg-primary hover:text-primary-foreground focus-visible:ring-2 focus-visible:ring-primary/60">
              <span className="size-1.5 border-r-2 border-b-2 border-current" />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 text-muted-foreground text-xs">
            <Spinner text="" className="size-5" />
            <span>{t('androidEmulator.loadingScreen')}</span>
          </div>
        )}

        {dragOver && (
          <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-lg border-2 border-primary border-dashed bg-background/80 font-medium text-primary text-xs">
            {t('androidEmulator.apk.dropHint')}
          </div>
        )}
      </div>

      {/* Text Input & Hardware Controls */}
      {online && (
        <div className="shrink-0 space-y-1.5 border-border-subtle border-t bg-card px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <Input
              value={textDraft}
              onChange={(e) => setTextDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleSubmitText()
                }
              }}
              placeholder={t('androidEmulator.inputPlaceholder')}
              className="h-7 flex-1 text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={t('androidEmulator.sendText')}
              onClick={handleSubmitText}>
              <Send className="size-3.5 text-muted-foreground" />
            </Button>
          </div>
          <div className="flex items-center justify-between gap-1">
            <div className="flex items-center gap-1">
              <Tooltip content={t('androidEmulator.keys.back')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.back')}
                  onClick={() => void sendKey('BACK')}>
                  <ArrowLeft className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.keys.home')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.home')}
                  onClick={() => void sendKey('HOME')}>
                  <Home className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.keys.recents')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.recents')}
                  onClick={() => void sendKey('APP_SWITCH')}>
                  <LayoutGrid className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.keys.power')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.power')}
                  onClick={() => void sendKey('POWER')}>
                  <Power className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.screenshot')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.screenshot')}
                  onClick={() => void captureScreenshot()}>
                  <Camera className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.keys.volumeUp')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.volumeUp')}
                  onClick={() => void sendKey('VOLUME_UP')}>
                  <Volume2 className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.keys.volumeDown')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('androidEmulator.keys.volumeDown')}
                  onClick={() => void sendKey('VOLUME_DOWN')}>
                  <Volume1 className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
              <Tooltip content={t('androidEmulator.screen.toggleScaleMode')}>
                <Button
                  type="button"
                  variant={scaleMode === 'fill' || screenSizePx ? 'secondary' : 'ghost'}
                  size="icon-sm"
                  aria-label={t('androidEmulator.screen.toggleScaleMode')}
                  onClick={() => {
                    if (screenSizePx || scaleMode === 'fill') {
                      setScreenSizePx(null)
                      setScaleMode('fit')
                    } else {
                      setScaleMode('fill')
                    }
                  }}>
                  <Maximize2 className="size-3.5 text-muted-foreground" />
                </Button>
              </Tooltip>
            </div>
            <div className="flex items-center gap-1.5">
              {selectedDevice.isEmulator && (
                <Tooltip content={t('androidEmulator.stopEmulator')}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy}
                    aria-label={t('androidEmulator.stopEmulator')}
                    onClick={() => void stopEmulator()}>
                    <Square className="size-3.5 text-muted-foreground" />
                  </Button>
                </Tooltip>
              )}
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                {selectedDevice.screenSize
                  ? `${selectedDevice.screenSize.width}×${selectedDevice.screenSize.height}`
                  : selectedDevice.id}
              </Badge>
            </div>
          </div>
        </div>
      )}

      {appsOpen && online && (
        <AndroidAppsDrawer
          packages={packages}
          busy={busy}
          onRefresh={loadPackages}
          onLaunch={launchApp}
          onStop={stopApp}
          onClearData={clearAppData}
          onOpenAppInfo={openAppInfo}
          onUninstall={uninstallApp}
          onInstallApk={pickAndInstallApk}
          onInstallApkUrl={installApkFromUrl}
        />
      )}

      {toolboxOpen && online && (
        <AndroidToolboxDrawer
          busy={busy}
          keymapEnabled={keymapEnabled}
          keymapEditing={keymapEditing}
          keymapProfiles={keymapProfiles}
          activeProfileId={activeProfileId}
          macros={macros}
          mediaStatus={mediaStatus}
          sharedFiles={sharedFiles}
          lastSavedPath={lastSavedPath}
          onToggleKeymap={() => setKeymapEnabled((v) => !v)}
          onToggleKeymapEdit={() => setKeymapEditing((v) => !v)}
          onSelectKeymapProfile={setActiveProfileId}
          onRunMacro={runMacro}
          onAddMacro={(macro) => setMacros((prev) => [...prev, macro])}
          onDeleteMacro={(id) => setMacros((prev) => prev.filter((m) => m.id !== id))}
          onSetGps={setGps}
          onSetBattery={setBattery}
          onResetBattery={resetBattery}
          onSetNetworkProfile={setNetworkProfile}
          onSetHttpProxy={setHttpProxy}
          onSetSensor={setSensor}
          onSyncClipboard={syncClipboard}
          onSaveScreenshot={saveScreenshot}
          onStartRecording={startRecording}
          onStopRecording={stopRecording}
          onStartLiveStream={startLiveStream}
          onStopLiveStream={stopLiveStream}
          onRefreshSharedFiles={() => loadSharedFiles()}
          onPushSharedFile={() => pushSharedFile()}
          onPullSharedFile={pullSharedFile}
        />
      )}
    </div>
  )
}
