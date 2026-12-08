import {
  BatteryCharging,
  Camera,
  ClipboardPaste,
  Download,
  ExternalLink,
  FolderUp,
  Gamepad2,
  Globe,
  MapPin,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  Video,
  Wifi
} from 'lucide-react'
import { type KeyboardEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  Badge,
  Button,
  Input,
  ScrollArea,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@cherrystudio/ui'
import type { AndroidKeymapProfile, AndroidMacro, AndroidMacroStep } from '@shared/android/gaming'
import type {
  AndroidDeviceFile,
  AndroidMediaStatus,
  AndroidNetworkProfile,
  AndroidSensorType
} from '@shared/ipc/schemas/android'

export type ToolboxTab = 'gaming' | 'hardware' | 'media'

const TOOLBOX_TABS: readonly ToolboxTab[] = ['gaming', 'hardware', 'media']

export interface AndroidToolboxDrawerProps {
  busy: boolean
  keymapEnabled: boolean
  keymapEditing: boolean
  keymapProfiles: AndroidKeymapProfile[]
  activeProfileId: string
  macros: AndroidMacro[]
  mediaStatus: AndroidMediaStatus
  sharedFiles: AndroidDeviceFile[]
  lastSavedPath: string | null
  onToggleKeymap: () => void
  onToggleKeymapEdit: () => void
  onSelectKeymapProfile: (id: string) => void
  onRunMacro: (steps: AndroidMacroStep[], repeat?: number) => Promise<unknown>
  onAddMacro: (macro: AndroidMacro) => void
  onDeleteMacro: (id: string) => void
  onSetGps: (lat: number, lon: number) => Promise<unknown>
  onSetBattery: (level: number, charging: boolean) => Promise<unknown>
  onResetBattery: () => Promise<unknown>
  onSetNetworkProfile: (speed: AndroidNetworkProfile) => Promise<unknown>
  onSetHttpProxy: (host?: string, port?: number) => Promise<unknown>
  onSetSensor: (sensor: AndroidSensorType, x: number, y: number, z: number) => Promise<unknown>
  onSyncClipboard: (text: string) => Promise<unknown>
  onSaveScreenshot: () => Promise<unknown>
  onStartRecording: () => Promise<unknown>
  onStopRecording: () => Promise<unknown>
  onStartLiveStream: (rtmpUrl: string) => Promise<unknown>
  onStopLiveStream: () => Promise<unknown>
  onRefreshSharedFiles: () => Promise<unknown>
  onPushSharedFile: () => Promise<unknown>
  onPullSharedFile: (remotePath: string) => Promise<unknown>
  onOpenSharedFile: (remotePath: string) => Promise<unknown>
}

export function AndroidToolboxDrawer({
  busy,
  keymapEnabled,
  keymapEditing,
  keymapProfiles,
  activeProfileId,
  macros,
  mediaStatus,
  sharedFiles,
  lastSavedPath,
  onToggleKeymap,
  onToggleKeymapEdit,
  onSelectKeymapProfile,
  onRunMacro,
  onAddMacro,
  onDeleteMacro,
  onSetGps,
  onSetBattery,
  onResetBattery,
  onSetNetworkProfile,
  onSetHttpProxy,
  onSetSensor,
  onSyncClipboard,
  onSaveScreenshot,
  onStartRecording,
  onStopRecording,
  onStartLiveStream,
  onStopLiveStream,
  onRefreshSharedFiles,
  onPushSharedFile,
  onPullSharedFile,
  onOpenSharedFile
}: AndroidToolboxDrawerProps) {
  const { t } = useTranslation()
  const [tab, setTab] = useState<ToolboxTab>('gaming')
  const tabRefs = useRef<Partial<Record<ToolboxTab, HTMLButtonElement | null>>>({})

  // Roving tabindex: the tablist is one tab stop, arrows move between tabs.
  // Without this, `role="tab"` would promise keyboard navigation that is not
  // there, which is worse than leaving them as plain buttons.
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const index = TOOLBOX_TABS.indexOf(tab)
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % TOOLBOX_TABS.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + TOOLBOX_TABS.length) % TOOLBOX_TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TOOLBOX_TABS.length - 1
              : -1
    if (next < 0) return
    event.preventDefault()
    const target = TOOLBOX_TABS[next]
    setTab(target)
    tabRefs.current[target]?.focus()
  }

  // Macro quick builder state
  const [macroName, setMacroName] = useState('')
  const [macroTapX, setMacroTapX] = useState('540')
  const [macroTapY, setMacroTapY] = useState('960')
  const [macroWaitMs, setMacroWaitMs] = useState('500')
  const [macroRepeat, setMacroRepeat] = useState('1')

  // Hardware & network state
  const [gpsLat, setGpsLat] = useState('39.9042')
  const [gpsLon, setGpsLon] = useState('116.4074')
  const [batteryLevel, setBatteryLevel] = useState(85)
  const [batteryCharging, setBatteryCharging] = useState(true)
  const [netSpeed, setNetSpeed] = useState<AndroidNetworkProfile>('full')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('8888')
  const [clipboardDraft, setClipboardDraft] = useState('')

  // Media / live stream state
  const [rtmpUrl, setRtmpUrl] = useState('rtmp://127.0.0.1/live/stream')

  const handleCreateQuickMacro = () => {
    const name = macroName.trim() || `Macro ${macros.length + 1}`
    const x = Math.max(0, Number(macroTapX) || 540)
    const y = Math.max(0, Number(macroTapY) || 960)
    const ms = Math.max(50, Number(macroWaitMs) || 500)
    const repeat = Math.max(1, Math.min(20, Number(macroRepeat) || 1))
    onAddMacro({
      id: `macro-${Date.now()}`,
      name,
      repeat,
      steps: [
        { type: 'tap', x, y },
        { type: 'wait', ms }
      ]
    })
    setMacroName('')
  }

  return (
    <div
      data-ui="android-emulator.toolbox-drawer"
      className="flex h-64 shrink-0 flex-col rounded-t-xl border-border-subtle border-t bg-card">
      <div
        role="tablist"
        aria-label={t('androidEmulator.toolbox.toggleButton')}
        className="flex items-center gap-1 border-border-subtle border-b px-2.5 py-1.5">
        <Button
          type="button"
          role="tab"
          id="android-toolbox-tab-gaming"
          aria-controls="android-toolbox-panel-gaming"
          aria-selected={tab === 'gaming'}
          tabIndex={tab === 'gaming' ? 0 : -1}
          ref={(node) => {
            tabRefs.current.gaming = node
          }}
          onKeyDown={handleTabKeyDown}
          size="sm"
          variant={tab === 'gaming' ? 'secondary' : 'ghost'}
          className="h-6 px-2 text-xs"
          onClick={() => setTab('gaming')}>
          <Gamepad2 className="mr-1 size-3.5" />
          {t('androidEmulator.toolbox.tabs.gaming')}
        </Button>
        <Button
          type="button"
          role="tab"
          id="android-toolbox-tab-hardware"
          aria-controls="android-toolbox-panel-hardware"
          aria-selected={tab === 'hardware'}
          tabIndex={tab === 'hardware' ? 0 : -1}
          ref={(node) => {
            tabRefs.current.hardware = node
          }}
          onKeyDown={handleTabKeyDown}
          size="sm"
          variant={tab === 'hardware' ? 'secondary' : 'ghost'}
          className="h-6 px-2 text-xs"
          onClick={() => setTab('hardware')}>
          <Wifi className="mr-1 size-3.5" />
          {t('androidEmulator.toolbox.tabs.hardware')}
        </Button>
        <Button
          type="button"
          role="tab"
          id="android-toolbox-tab-media"
          aria-controls="android-toolbox-panel-media"
          aria-selected={tab === 'media'}
          tabIndex={tab === 'media' ? 0 : -1}
          ref={(node) => {
            tabRefs.current.media = node
          }}
          onKeyDown={handleTabKeyDown}
          size="sm"
          variant={tab === 'media' ? 'secondary' : 'ghost'}
          className="h-6 px-2 text-xs"
          onClick={() => setTab('media')}>
          <Video className="mr-1 size-3.5" />
          {t('androidEmulator.toolbox.tabs.media')}
        </Button>
      </div>

      <ScrollArea className="min-h-0 flex-1" contentProps={{ className: 'p-2.5' }}>
        {tab === 'gaming' && (
          <div
            role="tabpanel"
            id="android-toolbox-panel-gaming"
            aria-labelledby="android-toolbox-tab-gaming"
            className="space-y-3 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={keymapEnabled ? 'default' : 'outline'}
                className="h-7 px-2.5 text-xs"
                onClick={onToggleKeymap}>
                <Gamepad2 className="mr-1 size-3.5" />
                {keymapEnabled ? t('androidEmulator.gaming.keymapOn') : t('androidEmulator.gaming.keymapOff')}
              </Button>
              <Select value={activeProfileId} onValueChange={onSelectKeymapProfile}>
                <SelectTrigger size="sm" className="h-7 w-40 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {keymapProfiles.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant={keymapEditing ? 'secondary' : 'outline'}
                className="h-7 px-2 text-xs"
                onClick={onToggleKeymapEdit}>
                {keymapEditing ? t('androidEmulator.gaming.doneEditing') : t('androidEmulator.gaming.editKeymap')}
              </Button>
            </div>

            <div className="space-y-1.5 rounded-md border border-border-subtle bg-background p-2">
              <div className="font-medium text-foreground">{t('androidEmulator.macros.title')}</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  value={macroName}
                  onChange={(e) => setMacroName(e.target.value)}
                  placeholder={t('androidEmulator.macros.namePlaceholder')}
                  className="h-6 w-24 text-xs"
                />
                <Input
                  value={macroTapX}
                  onChange={(e) => setMacroTapX(e.target.value)}
                  placeholder="X"
                  className="h-6 w-14 text-xs"
                />
                <Input
                  value={macroTapY}
                  onChange={(e) => setMacroTapY(e.target.value)}
                  placeholder="Y"
                  className="h-6 w-14 text-xs"
                />
                <Input
                  value={macroWaitMs}
                  onChange={(e) => setMacroWaitMs(e.target.value)}
                  placeholder="ms"
                  className="h-6 w-14 text-xs"
                />
                <Input
                  value={macroRepeat}
                  onChange={(e) => setMacroRepeat(e.target.value)}
                  placeholder="×1"
                  className="h-6 w-12 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-6 px-2 text-xs"
                  onClick={handleCreateQuickMacro}>
                  <Plus className="mr-1 size-3" />
                  {t('androidEmulator.macros.add')}
                </Button>
              </div>
              {macros.length === 0 ? (
                <div className="text-muted-foreground">{t('androidEmulator.macros.empty')}</div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {macros.map((macro) => (
                    <div key={macro.id} className="flex items-center gap-1.5 py-1">
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">{macro.name}</span>
                      <Badge variant="secondary" className="px-1 py-0 text-[10px]">
                        {macro.steps.length}×{macro.repeat ?? 1}
                      </Badge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        disabled={busy}
                        aria-label={t('androidEmulator.macros.run', { name: macro.name })}
                        onClick={() => void onRunMacro(macro.steps, macro.repeat)}>
                        <Play className="size-3 text-muted-foreground" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('androidEmulator.macros.delete', { name: macro.name })}
                        onClick={() => onDeleteMacro(macro.id)}>
                        <Trash2 className="size-3 text-destructive" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'hardware' && (
          <div
            role="tabpanel"
            id="android-toolbox-panel-hardware"
            aria-labelledby="android-toolbox-tab-hardware"
            className="space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <MapPin className="size-3.5 text-muted-foreground" />
              <span className="w-14 text-muted-foreground">{t('androidEmulator.hardware.gps')}</span>
              <Input value={gpsLat} onChange={(e) => setGpsLat(e.target.value)} className="h-6 w-22 text-xs" />
              <Input value={gpsLon} onChange={(e) => setGpsLon(e.target.value)} className="h-6 w-22 text-xs" />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => void onSetGps(Number(gpsLat) || 0, Number(gpsLon) || 0)}>
                {t('androidEmulator.hardware.apply')}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <BatteryCharging className="size-3.5 text-muted-foreground" />
              <span className="w-14 text-muted-foreground">{t('androidEmulator.hardware.battery')}</span>
              <input
                type="range"
                min={0}
                max={100}
                value={batteryLevel}
                onChange={(e) => setBatteryLevel(Number(e.target.value))}
                className="w-24 accent-primary"
              />
              <span className="w-8 font-mono">{batteryLevel}%</span>
              <Button
                type="button"
                size="sm"
                variant={batteryCharging ? 'secondary' : 'outline'}
                className="h-6 px-2 text-xs"
                onClick={() => setBatteryCharging((c) => !c)}>
                {batteryCharging ? 'AC' : 'BAT'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => void onSetBattery(batteryLevel, batteryCharging)}>
                {t('androidEmulator.hardware.apply')}
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                aria-label={t('androidEmulator.hardware.resetBattery')}
                onClick={() => void onResetBattery()}>
                <RotateCcw className="size-3 text-muted-foreground" />
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Wifi className="size-3.5 text-muted-foreground" />
              <span className="w-14 text-muted-foreground">{t('androidEmulator.hardware.network')}</span>
              <Select value={netSpeed} onValueChange={(v) => setNetSpeed(v as AndroidNetworkProfile)}>
                <SelectTrigger size="sm" className="h-6 w-24 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="full">5G / Full</SelectItem>
                  <SelectItem value="lte">4G LTE</SelectItem>
                  <SelectItem value="hsdpa">3G+</SelectItem>
                  <SelectItem value="umts">3G</SelectItem>
                  <SelectItem value="edge">2G EDGE</SelectItem>
                  <SelectItem value="gsm">GSM</SelectItem>
                </SelectContent>
              </Select>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => void onSetNetworkProfile(netSpeed)}>
                {t('androidEmulator.hardware.apply')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => void onSetSensor('acceleration', 18, 0, 9.8)}>
                {t('androidEmulator.hardware.shake')}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Globe className="size-3.5 text-muted-foreground" />
              <span className="w-14 text-muted-foreground">{t('androidEmulator.hardware.proxy')}</span>
              <Input
                value={proxyHost}
                onChange={(e) => setProxyHost(e.target.value)}
                placeholder="127.0.0.1"
                className="h-6 w-24 text-xs"
              />
              <Input
                value={proxyPort}
                onChange={(e) => setProxyPort(e.target.value)}
                placeholder="8888"
                className="h-6 w-16 text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => void onSetHttpProxy(proxyHost, Number(proxyPort) || 8888)}>
                {t('androidEmulator.hardware.apply')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                className="h-6 px-2 text-xs"
                onClick={() => {
                  setProxyHost('')
                  void onSetHttpProxy('')
                }}>
                {t('androidEmulator.hardware.clearProxy')}
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <ClipboardPaste className="size-3.5 text-muted-foreground" />
              <Input
                value={clipboardDraft}
                onChange={(e) => setClipboardDraft(e.target.value)}
                placeholder={t('androidEmulator.hardware.clipboardPlaceholder')}
                className="h-6 flex-1 text-xs"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy || !clipboardDraft}
                className="h-6 px-2 text-xs"
                onClick={() => {
                  void onSyncClipboard(clipboardDraft)
                  setClipboardDraft('')
                }}>
                {t('androidEmulator.hardware.syncClipboard')}
              </Button>
            </div>
          </div>
        )}

        {tab === 'media' && (
          <div
            role="tabpanel"
            id="android-toolbox-panel-media"
            aria-labelledby="android-toolbox-tab-media"
            className="space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                className="h-7 px-2.5 text-xs"
                onClick={() => void onSaveScreenshot()}>
                <Camera className="mr-1 size-3.5" />
                {t('androidEmulator.media.saveScreenshot')}
              </Button>
              {mediaStatus.recording ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="h-7 px-2.5 text-xs"
                  onClick={() => void onStopRecording()}>
                  <Square className="mr-1 size-3.5" />
                  {t('androidEmulator.media.stopRecording')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-7 px-2.5 text-xs"
                  onClick={() => void onStartRecording()}>
                  <Video className="mr-1 size-3.5" />
                  {t('androidEmulator.media.startRecording')}
                </Button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Radio className="size-3.5 shrink-0 text-muted-foreground" />
              <Input
                value={rtmpUrl}
                onChange={(e) => setRtmpUrl(e.target.value)}
                placeholder="rtmp://127.0.0.1/live/stream"
                className="h-6 flex-1 text-xs"
              />
              {mediaStatus.liveStreaming ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2 text-xs"
                  onClick={() => void onStopLiveStream()}>
                  {t('androidEmulator.media.stopLive')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy || !rtmpUrl.trim()}
                  className="h-6 px-2 text-xs"
                  onClick={() => void onStartLiveStream(rtmpUrl.trim())}>
                  {t('androidEmulator.media.startLive')}
                </Button>
              )}
            </div>

            {lastSavedPath && (
              <div className="truncate rounded bg-background px-2 py-1 font-mono text-[11px] text-muted-foreground">
                {t('androidEmulator.media.savedTo', { path: lastSavedPath })}
              </div>
            )}

            <div className="space-y-1.5 rounded-md border border-border-subtle bg-background p-2">
              <div className="flex items-center gap-1.5">
                <span className="font-medium text-foreground">{t('androidEmulator.sharedFolder.title')}</span>
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    className="h-6 px-2 text-xs"
                    onClick={() => void onPushSharedFile()}>
                    <FolderUp className="mr-1 size-3" />
                    {t('androidEmulator.sharedFolder.push')}
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={t('androidEmulator.sharedFolder.refresh')}
                    onClick={() => void onRefreshSharedFiles()}>
                    <RefreshCw className="size-3 text-muted-foreground" />
                  </Button>
                </div>
              </div>
              {sharedFiles.length === 0 ? (
                <div className="text-muted-foreground">{t('androidEmulator.sharedFolder.empty')}</div>
              ) : (
                <div className="divide-y divide-border-subtle">
                  {sharedFiles.map((file) => (
                    <div key={file.path} className="flex items-center gap-1.5 py-1">
                      <span className="min-w-0 flex-1 truncate font-mono text-foreground">{file.name}</span>
                      {!file.isDirectory && (
                        <>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={t('androidEmulator.sharedFolder.open', { name: file.name })}
                            onClick={() => void onOpenSharedFile(file.path)}>
                            <ExternalLink className="size-3 text-muted-foreground" />
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={t('androidEmulator.sharedFolder.pull', { name: file.name })}
                            onClick={() => void onPullSharedFile(file.path)}>
                            <Download className="size-3 text-muted-foreground" />
                          </Button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
