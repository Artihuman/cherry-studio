import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

import { Mutex } from 'async-mutex'
import { net } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import type { BuiltinMcpEndpoint } from '@main/ai/mcp/servers/factory'
import { BaseService, Injectable, Phase, ServicePhase } from '@main/core/lifecycle'
import type { AndroidMacroStep } from '@shared/android/gaming'
import type { AndroidRemoteEndpoint } from '@shared/data/preference/preferenceTypes'
import type {
  AndroidAvdInfo,
  AndroidAvdLaunchOptions,
  AndroidControlState,
  AndroidDeviceFile,
  AndroidDeviceInfo,
  AndroidEnvironmentStatus,
  AndroidFrame,
  AndroidKeyCode,
  AndroidMediaStatus,
  AndroidNetworkProfile,
  AndroidPackageInfo,
  AndroidSdkPackage,
  AndroidSensorType,
  AndroidSetupProgress
} from '@shared/ipc/schemas/android'

import {
  classifyShellCommand,
  clearAppData,
  installApk,
  installApkFromUrl,
  launchApp,
  listPackages,
  openAppInfo,
  openFileOnDevice,
  pullFile,
  pushFile,
  runDeviceShell,
  sendKeyEvent,
  sendLongPress,
  sendSwipe,
  sendTap,
  sendText,
  stopApp,
  uninstallApp
} from './actions/androidActions'
import {
  buildEmulatorLaunchArgs,
  execBinaryText,
  isRemoteSerial,
  parseAdbDevices,
  parseAdbVersion,
  parseAvdList,
  parseScreenSize,
  spawnDetachedEmulator,
  validateRemoteHostPort
} from './adb/adbClient'
import { installManagedPlatformTools, resolveAndroidBinaries } from './adb/adbLocator'
import {
  listDeviceFiles,
  pullFromSharedFolder,
  pushToSharedFolder,
  resetBatteryState,
  setBatteryState,
  setGpsLocation,
  setHttpProxy,
  setNetworkProfile,
  setSensorValue,
  syncClipboardToDevice
} from './hardware/virtualHardware'
import { createAndroidMcpServer } from './mcp/androidMcpServer'
import { AndroidMediaManager } from './media/mediaManager'
import { captureScreenFrame } from './observation/screenCapture'
import { dumpUiHierarchy, type UiElementNode } from './observation/uiHierarchy'
import { UrlGuard, type UrlGuardAudit } from './safety/urlGuard'
import {
  buildSdkEnv,
  createAndroidAvd,
  deleteAndroidAvd,
  getRecommendedSystemImage,
  installManagedCmdlineTools,
  installManagedJdk,
  installSdkPackages as runInstallSdkPackages,
  listInstalledSdkPackages
} from './sdk/sdkManager'
import { saveStoreIndexCache, loadStoreIndexCache } from './store/storeCache'
import { parseStoreIndex, selectInstallTarget, type StoreAppEntry, type StoreIndexMeta } from './store/storeIndex'
import { ScrcpyVideoSession } from './stream/scrcpyVideoSession'
import { probeTunnelBinaries, readBinaryVersion, type TunnelBinaryInfo } from './tunnel/tunnelProbe'
import { TUNNEL_SAFETY_DEFAULTS, TunnelSessionManager, type TunnelStatus } from './tunnel/tunnelSession'

const logger = loggerService.withContext('AndroidEmulatorService')

const AI_OBSERVE_MAX_WIDTH = 720
const STREAM_MAX_WIDTH = 540
/** The official F-Droid repository index. The store is a viewer for this file, nothing more. */
const STORE_INDEX_URL = 'https://f-droid.org/repo/index-v2.json'
const STORE_REPO_ADDRESS = 'https://f-droid.org/repo'
const STORE_INDEX_TIMEOUT_MS = 20_000
/** Audit lines keep enough of the command to be useful and none of a possible credential. */
const AUDIT_COMMAND_CHARS = 400

function truncateForAudit(command: string): string {
  const oneLine = command.replace(/\s+/g, ' ').trim()
  const redacted = oneLine.replace(/((?:token|password|passwd|secret|api[_-]?key)\s*[=:]\s*)(\S+)/gi, '$1***')
  return redacted.length <= AUDIT_COMMAND_CHARS ? redacted : `${redacted.slice(0, AUDIT_COMMAND_CHARS)}…`
}
const DEFAULT_STREAM_INTERVAL_MS = 120
const MAX_SHELL_OUTPUT_CHARS = 32_000
// How long startAvd waits for the guest before answering with `pendingBoot`.
const AVD_BOOT_WAIT_MS = 20_000
// How long the background watcher keeps polling after that, and its poll interval.
const AVD_BOOT_WATCH_MS = 180_000
const AVD_BOOT_POLL_MS = 3_000
// adb reports the device as "device" long before the guest finishes booting; screenshots taken
// in that window are blank. startAvd waits for `sys.boot_completed` for this long, then hands
// over to the background watcher.
const AVD_BOOT_COMPLETE_WAIT_MS = 45_000
const AVD_BOOT_COMPLETE_POLL_MS = 2_000
// Consecutive frame capture failures before a live stream gives up on a device.
const MAX_STREAM_FAILURES = 20
// Longest edge the scrcpy server scales to before encoding. 720p keeps text legible while
// costing ~5 KB/frame; the pane never displays more than ~540 CSS px anyway.
const VIDEO_STREAM_MAX_SIZE = 720
const VIDEO_STREAM_BIT_RATE = 4_000_000
// The scrcpy session has to push the jar and start `app_process`; if that has not produced
// a stream by then the device is not going to cooperate and the pane falls back to polling.
const VIDEO_STREAM_START_TIMEOUT_MS = 15_000

function withTimeout<T>(task: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    timer.unref?.()
    task.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

export interface AndroidControlOwner {
  ownerId: string
  label: string
  signal?: AbortSignal
}

interface DeviceSnapshot {
  snapshotId: string
  elements: Map<string, UiElementNode>
  deviceWidth: number
  deviceHeight: number
  imageWidth: number
  imageHeight: number
}

interface DeviceControlRecord {
  deviceId: string
  ownerId: string
  label: string
  status: 'active' | 'stopped'
  abort: AbortController
}

interface StreamSession {
  deviceId: string
  viewers: Set<string>
  intervalMs: number
  /**
   * Stream session id. Allocated once when the session is created and stamped on every
   * frame, packet and mode change, so the renderer can drop output from an older session
   * instead of painting it into the new one.
   */
  epoch: number
  /** Packet counter within `epoch`; resets when the session starts. */
  seq: number
  timer?: ReturnType<typeof setTimeout>
  inFlight: boolean
  stopped: boolean
  failures: number
  /** `starting` until the scrcpy transport either comes up (`video`) or gives up (`snapshot`). */
  mode: 'starting' | 'video' | 'snapshot'
  /** Viewers that reported themselves hidden; when all of them are, relaying stops. */
  hidden: Set<string>
  /** True while every viewer is hidden: packets are dropped at the source, not buffered. */
  paused: boolean
  /** Packets not relayed because the session was paused; diagnostics only. */
  gatedPackets: number
  video?: ScrcpyVideoSession
  /** Device pixels, learned from the seed capture; input needs it to rescale coordinates. */
  deviceSize?: { width: number; height: number }
}

export interface AndroidObserveResult {
  snapshotId: string
  deviceId: string
  outline: string
  truncated: boolean
  width: number
  height: number
  deviceWidth: number
  deviceHeight: number
  mimeType: 'image/png' | 'image/jpeg'
  screenshotBase64: string
  hierarchyError?: string
}

/** Result of a store list request: where the data came from, and whether it is current. */
export interface StoreIndexResponse {
  entries: StoreAppEntry[]
  meta: StoreIndexMeta
  source: 'network' | 'cache' | 'none'
  ageMs: number | null
  stale: boolean
  warning: 'INDEX_NOT_UPDATED' | 'INDEX_UNAVAILABLE' | null
  error: string | null
}

/** What binary detection found, plus the hardcoded safety defaults the UI must echo back. */
export interface TunnelProbeSummary {
  cloudflared: TunnelBinaryInfo | null
  frpc: TunnelBinaryInfo | null
  bundled: false
  safety: {
    upstreamHost: '127.0.0.1'
    defaultTtlMs: number
    maxTtlMs: number
    blockedPorts: number[]
    exposeAdbByDefault: false
    sessionMode: 'one-shot'
  }
  guidance: { cloudflared: string; frpc: string }
}

export type AndroidActInput =
  | { deviceId: string; action: 'tap'; snapshotId?: string; elementId?: string; x?: number; y?: number }
  | {
      deviceId: string
      action: 'long_press'
      snapshotId?: string
      elementId?: string
      x?: number
      y?: number
      durationMs?: number
    }
  | {
      deviceId: string
      action: 'swipe'
      direction?: 'up' | 'down' | 'left' | 'right'
      fromX?: number
      fromY?: number
      toX?: number
      toY?: number
      durationMs?: number
    }
  | { deviceId: string; action: 'type_text'; text: string; snapshotId?: string; elementId?: string }
  | { deviceId: string; action: 'key_event'; key: AndroidKeyCode }
  | { deviceId: string; action: 'open_url'; url: string; timeoutMs?: number }

export type AndroidAppInput =
  | { deviceId: string; action: 'list_packages'; includeSystem?: boolean }
  | { deviceId: string; action: 'install_apk'; apkPath: string }
  | { deviceId: string; action: 'uninstall'; packageName: string }
  | { deviceId: string; action: 'launch'; packageName: string }
  | { deviceId: string; action: 'stop'; packageName: string }
  | { deviceId: string; action: 'push_file'; localPath: string; remotePath: string }
  | { deviceId: string; action: 'pull_file'; remotePath: string; localPath: string }

@Injectable('AndroidEmulatorService')
@ServicePhase(Phase.WhenReady)
export class AndroidEmulatorService extends BaseService {
  private readonly deviceMutexes = new Map<string, Mutex>()
  private readonly snapshots = new Map<string, DeviceSnapshot>()
  private readonly controls = new Map<string, DeviceControlRecord>()
  private readonly streams = new Map<string, StreamSession>()
  /** Monotonic stream-session id; never reused, so a stale epoch is always older. */
  private streamEpoch = 0
  /** Per-device result of "is ADBKeyboard installed", used to pick the CJK text route. */
  private readonly adbKeyboardCache = new Map<string, boolean>()
  private readonly bootWatchers = new Map<string, ReturnType<typeof setTimeout>>()
  private installPromise: Promise<{ adbPath: string; adbVersion: string | null }> | null = null
  private cmdlineInstallPromise: Promise<{ sdkRoot: string; sdkManagerPath: string; avdManagerPath: string }> | null =
    null
  private readonly mediaManager = new AndroidMediaManager()
  private setupPromise: Promise<{ status: AndroidEnvironmentStatus; defaultAvdName: string | null }> | null = null
  private destroyed = false

  protected onInit(): void {
    this.destroyed = false
    this.registerDisposable(
      application.get('PreferenceService').subscribeChange('app.android.agent_control.enabled', (enabled) => {
        if (!enabled) this.stopAllAgentControls()
      })
    )
  }

  protected async onDestroy(): Promise<void> {
    this.destroyed = true
    this.mediaManager.dispose()
    for (const timer of this.bootWatchers.values()) {
      clearTimeout(timer)
    }
    this.bootWatchers.clear()
    for (const session of this.streams.values()) {
      session.stopped = true
      if (session.timer) clearTimeout(session.timer)
      if (session.video) void session.video.stop()
    }
    this.streams.clear()
    for (const record of this.controls.values()) {
      record.abort.abort()
    }
    this.controls.clear()
    this.snapshots.clear()
    // Quit must not leave the guest behind a dead proxy port, and must not leave a tunnel process
    // running: L4 restore and the one-shot session rule both apply on shutdown.
    if (this.urlGuardInstance) {
      await this.urlGuardInstance.dispose().catch((error: Error) => {
        logger.warn('android url guard restore failed on shutdown', { error: error.message })
      })
    }
    if (this.tunnelManager) {
      await this.tunnelManager.stop('quit').catch(() => undefined)
    }
  }

  private getMutex(deviceId: string): Mutex {
    let mutex = this.deviceMutexes.get(deviceId)
    if (!mutex) {
      mutex = new Mutex()
      this.deviceMutexes.set(deviceId, mutex)
    }
    return mutex
  }

  private async requireAdbPath(signal?: AbortSignal): Promise<string> {
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.adbPath) {
      throw new Error(
        'Android ADB executable was not found. Configure Android SDK/ADB in Settings -> Android Emulator or install platform-tools.'
      )
    }
    return resolved.adbPath
  }

  async getEnvironmentStatus(signal?: AbortSignal): Promise<AndroidEnvironmentStatus> {
    const resolved = await resolveAndroidBinaries(signal)
    let adbVersion: string | null = null
    if (resolved.adbPath) {
      try {
        const result = await execBinaryText(resolved.adbPath, ['version'], { timeoutMs: 5_000, signal })
        adbVersion = parseAdbVersion(result.stdout)
      } catch (error) {
        logger.warn('Failed to query adb version', { error })
      }
    }
    return {
      adbPath: resolved.adbPath,
      adbSource: resolved.adbSource,
      emulatorPath: resolved.emulatorPath,
      adbVersion,
      managedPlatformToolsInstalled: resolved.managedPlatformToolsInstalled,
      managedPlatformToolsDir: resolved.managedPlatformToolsDir,
      sdkRoot: resolved.sdkRoot,
      sdkManagerPath: resolved.sdkManagerPath,
      avdManagerPath: resolved.avdManagerPath,
      javaAvailable: Boolean(resolved.javaPath),
      managedSdkDir: resolved.managedSdkDir,
      recommendedSystemImage: getRecommendedSystemImage()
    }
  }

  async installCmdlineTools(
    signal?: AbortSignal
  ): Promise<{ sdkRoot: string; sdkManagerPath: string; avdManagerPath: string }> {
    if (this.cmdlineInstallPromise) return this.cmdlineInstallPromise
    this.cmdlineInstallPromise = (async () => {
      const resolved = await resolveAndroidBinaries(signal)
      const targetRoot = resolved.sdkRoot ?? resolved.managedSdkDir
      const result = await installManagedCmdlineTools(targetRoot, signal)
      await this.broadcastDevicesChanged().catch(() => undefined)
      return result
    })().finally(() => {
      this.cmdlineInstallPromise = null
    })
    return this.cmdlineInstallPromise
  }

  async listSdkPackages(signal?: AbortSignal): Promise<AndroidSdkPackage[]> {
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.sdkManagerPath || !resolved.sdkRoot) {
      throw new Error('Android sdkmanager was not found. Install SDK cmdline-tools first.')
    }
    return listInstalledSdkPackages(resolved.sdkManagerPath, resolved.sdkRoot, resolved.javaPath, signal)
  }

  async installSdkPackages(
    packages: readonly string[],
    signal?: AbortSignal
  ): Promise<{ installed: string[]; output: string }> {
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.sdkManagerPath || !resolved.sdkRoot) {
      throw new Error('Android sdkmanager was not found. Install SDK cmdline-tools first.')
    }
    if (!resolved.javaPath) {
      throw new Error('Java (JDK) is required to run Android sdkmanager.')
    }
    const result = await runInstallSdkPackages(
      resolved.sdkManagerPath,
      resolved.sdkRoot,
      packages,
      resolved.javaPath,
      signal
    )
    await this.broadcastDevicesChanged().catch(() => undefined)
    return result
  }

  async createAvd(
    name: string,
    systemImage: string,
    device?: string,
    signal?: AbortSignal
  ): Promise<{ name: string; created: boolean }> {
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.avdManagerPath || !resolved.sdkRoot) {
      throw new Error('Android avdmanager was not found. Install SDK cmdline-tools first.')
    }
    if (!resolved.javaPath) {
      throw new Error('Java (JDK) is required to run Android avdmanager.')
    }
    const result = await createAndroidAvd(
      resolved.avdManagerPath,
      resolved.sdkRoot,
      { name, systemImage, device },
      resolved.javaPath,
      signal
    )
    await this.broadcastDevicesChanged().catch(() => undefined)
    return result
  }

  async deleteAvd(name: string, signal?: AbortSignal): Promise<void> {
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.avdManagerPath || !resolved.sdkRoot) {
      throw new Error('Android avdmanager was not found. Install SDK cmdline-tools first.')
    }
    if (!resolved.javaPath) {
      throw new Error('Java (JDK) is required to run Android avdmanager.')
    }
    await deleteAndroidAvd(resolved.avdManagerPath, resolved.sdkRoot, name, resolved.javaPath, signal)
    await this.broadcastDevicesChanged().catch(() => undefined)
  }

  private emitSetupProgress(progress: AndroidSetupProgress): void {
    if (this.destroyed) return
    application.get('IpcApiService').broadcast('android.setup_progress', progress)
  }

  /**
   * One-click end-to-end environment setup: ensures JDK 17+, SDK cmdline-tools, platform-tools,
   * emulator, system image, and a default AVD are installed and ready.
   */
  async setupEnvironment(
    signal?: AbortSignal
  ): Promise<{ status: AndroidEnvironmentStatus; defaultAvdName: string | null }> {
    if (this.setupPromise) return this.setupPromise
    this.setupPromise = (async () => {
      try {
        this.emitSetupProgress({ step: 'checking', message: 'Checking Android environment...', percent: 5 })
        let resolved = await resolveAndroidBinaries(signal)

        if (!resolved.javaPath) {
          this.emitSetupProgress({ step: 'jdk', message: 'Downloading & installing JDK 17...', percent: 15 })
          await installManagedJdk(application.getPath('feature.android.jdk'), signal)
          resolved = await resolveAndroidBinaries(signal)
        }

        if (!resolved.sdkManagerPath || !resolved.avdManagerPath) {
          this.emitSetupProgress({
            step: 'cmdline_tools',
            message: 'Downloading & installing Android SDK CLI (cmdline-tools)...',
            percent: 35
          })
          const targetRoot = resolved.sdkRoot ?? resolved.managedSdkDir
          await installManagedCmdlineTools(targetRoot, signal)
          resolved = await resolveAndroidBinaries(signal)
        }

        if (!resolved.sdkManagerPath || !resolved.avdManagerPath || !resolved.sdkRoot) {
          throw new Error('Failed to locate Android SDK cmdline-tools after installation')
        }

        const recommendedImage = getRecommendedSystemImage()
        const requiredPackages = ['platform-tools', 'emulator', recommendedImage]
        const installed = await listInstalledSdkPackages(
          resolved.sdkManagerPath,
          resolved.sdkRoot,
          resolved.javaPath,
          signal
        ).catch(() => [] as AndroidSdkPackage[])
        const installedIds = new Set(installed.map((pkg) => pkg.id))
        const missingPackages = requiredPackages.filter((pkg) => !installedIds.has(pkg))

        if (missingPackages.length > 0) {
          this.emitSetupProgress({
            step: 'sdk_packages',
            message: `Installing SDK packages (${missingPackages.join(', ')})...`,
            percent: 40
          })
          await runInstallSdkPackages(
            resolved.sdkManagerPath,
            resolved.sdkRoot,
            missingPackages,
            resolved.javaPath,
            signal,
            ({ percent, line }) => {
              const mappedPercent = percent !== undefined ? 40 + Math.round((percent / 100) * 44) : 55
              this.emitSetupProgress({
                step: 'sdk_packages',
                message: line,
                percent: mappedPercent
              })
            }
          )
          resolved = await resolveAndroidBinaries(signal)
        }

        const list = await this.listDevicesAndAvds(signal)
        let defaultAvdName = list.avds[0]?.name ?? null
        if (list.avds.length === 0 && resolved.avdManagerPath && resolved.sdkRoot) {
          defaultAvdName = 'Cherry_Pixel_API_35'
          this.emitSetupProgress({
            step: 'avd',
            message: `Creating default AVD (${defaultAvdName})...`,
            percent: 85
          })
          await createAndroidAvd(
            resolved.avdManagerPath,
            resolved.sdkRoot,
            { name: defaultAvdName, systemImage: recommendedImage, device: 'pixel_7' },
            resolved.javaPath,
            signal
          )
        }

        await this.broadcastDevicesChanged().catch(() => undefined)
        const status = await this.getEnvironmentStatus(signal)
        this.emitSetupProgress({ step: 'done', message: 'Android environment is ready.', percent: 100 })
        return { status, defaultAvdName }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.emitSetupProgress({ step: 'error', message, percent: 0 })
        throw error
      }
    })().finally(() => {
      this.setupPromise = null
    })
    return this.setupPromise
  }

  async installPlatformTools(signal?: AbortSignal): Promise<{ adbPath: string; adbVersion: string | null }> {
    if (this.installPromise) return this.installPromise
    this.installPromise = (async () => {
      const adbPath = await installManagedPlatformTools(signal)
      let adbVersion: string | null = null
      try {
        const result = await execBinaryText(adbPath, ['version'], { timeoutMs: 5_000, signal })
        adbVersion = parseAdbVersion(result.stdout)
      } catch {
        adbVersion = null
      }
      await this.broadcastDevicesChanged().catch(() => undefined)
      return { adbPath, adbVersion }
    })().finally(() => {
      this.installPromise = null
    })
    return this.installPromise
  }

  async listDevicesAndAvds(signal?: AbortSignal): Promise<{
    devices: AndroidDeviceInfo[]
    avds: AndroidAvdInfo[]
    remoteEndpoints: AndroidRemoteEndpoint[]
  }> {
    const resolved = await resolveAndroidBinaries(signal)
    const remoteEndpoints = application.get('PreferenceService').get('app.android.remote_endpoints') ?? []
    let devices: AndroidDeviceInfo[] = []
    if (resolved.adbPath) {
      const result = await execBinaryText(resolved.adbPath, ['devices', '-l'], { timeoutMs: 8_000, signal })
      devices = parseAdbDevices(result.stdout)
      await Promise.all(
        devices.map(async (device) => {
          if (device.state !== 'device') return
          try {
            const sizeResult = await execBinaryText(resolved.adbPath!, ['-s', device.id, 'shell', 'wm', 'size'], {
              timeoutMs: 4_000,
              signal
            })
            device.screenSize = parseScreenSize(sizeResult.stdout)
          } catch {
            // Keep screenSize optional if wm size fails during boot.
          }
        })
      )
    }

    let avds: AndroidAvdInfo[] = []
    if (resolved.emulatorPath) {
      try {
        const sdkEnv = resolved.sdkRoot ? buildSdkEnv(resolved.sdkRoot, resolved.javaPath) : undefined
        const avdResult = await execBinaryText(resolved.emulatorPath, ['-list-avds'], {
          timeoutMs: 8_000,
          signal,
          env: sdkEnv
        })
        avds = parseAvdList(avdResult.stdout)
        await this.matchRunningAvds(resolved.adbPath, devices, avds, signal)
      } catch (error) {
        logger.warn('Failed to list Android AVDs', { error })
      }
    }

    return { devices, avds, remoteEndpoints }
  }

  private async matchRunningAvds(
    adbPath: string | null,
    devices: AndroidDeviceInfo[],
    avds: AndroidAvdInfo[],
    signal?: AbortSignal
  ): Promise<void> {
    if (!adbPath || avds.length === 0) return
    const emulators = devices.filter((d) => d.id.startsWith('emulator-') && d.state === 'device')
    await Promise.all(
      emulators.map(async (device) => {
        try {
          const result = await execBinaryText(adbPath, ['-s', device.id, 'emu', 'avd', 'name'], {
            timeoutMs: 3_000,
            signal
          })
          const avdName = result.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find((line) => line.length > 0 && line !== 'OK')
          const match = avdName ? avds.find((item) => item.name === avdName) : undefined
          if (match) match.runningDeviceId = device.id
        } catch {
          // Ignore devices that do not support `emu avd name`.
        }
      })
    )
  }

  private async broadcastDevicesChanged(): Promise<void> {
    if (this.destroyed) return
    const { devices, avds } = await this.listDevicesAndAvds()
    application.get('IpcApiService').broadcast('android.devices_changed', { devices, avds })
  }

  /** Ask the renderer to surface the Android pane in the conversation's right column. */
  private requestPaneOpen(deviceId?: string): void {
    if (this.destroyed) return
    application.get('IpcApiService').broadcast('android.pane.open_requested', { deviceId: deviceId ?? null })
  }

  async startAvd(
    name: string,
    optionsOrHeadless: boolean | AndroidAvdLaunchOptions = {},
    signal?: AbortSignal
  ): Promise<{ deviceId?: string; started: boolean; pendingBoot?: boolean; bootCompleted?: boolean }> {
    const trimmed = name.trim()
    if (!trimmed) throw new Error('AVD name is required')
    const launchOptions: AndroidAvdLaunchOptions =
      typeof optionsOrHeadless === 'boolean' ? { headless: optionsOrHeadless } : { ...optionsOrHeadless }
    // The emulator screen is rendered inside the app's Android pane, so an app-launched AVD must
    // not open its own OS window. Callers opt out explicitly with `headless: false`.
    if (launchOptions.headless === undefined) {
      launchOptions.headless = true
    }
    const resolved = await resolveAndroidBinaries(signal)
    if (!resolved.emulatorPath) {
      throw new Error('Android emulator binary was not found. Configure Android SDK path in Settings.')
    }
    const { devices, avds } = await this.listDevicesAndAvds(signal)
    const existing = avds.find((a) => a.name === trimmed)
    if (!existing) {
      throw new Error(`AVD "${trimmed}" was not found`)
    }
    if (existing.runningDeviceId && !launchOptions.readOnly && launchOptions.port === undefined) {
      // Nothing to launch, but the renderer still needs the (possibly stale) device list refreshed.
      await this.broadcastDevicesChanged().catch(() => undefined)
      const bootCompleted = await this.isDeviceBooted(existing.runningDeviceId, signal)
      this.requestPaneOpen(existing.runningDeviceId)
      return { deviceId: existing.runningDeviceId, started: true, bootCompleted }
    }

    const args = buildEmulatorLaunchArgs(trimmed, launchOptions)
    const sdkEnv = resolved.sdkRoot ? buildSdkEnv(resolved.sdkRoot, resolved.javaPath) : undefined
    await spawnDetachedEmulator(resolved.emulatorPath, args, sdkEnv).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`Failed to launch Android emulator "${trimmed}": ${message}`)
    })

    const knownIds = new Set(devices.map((d) => d.id))
    const deviceId = await this.waitForAvdDevice(trimmed, knownIds, AVD_BOOT_WAIT_MS, signal)
    if (deviceId) {
      this.requestPaneOpen(deviceId)
      // adb lists the device as soon as the guest kernel is up; the launcher is still minutes
      // away. Wait for the boot flag so callers do not screenshot a blank screen.
      const bootCompleted = await this.waitForDeviceBoot(deviceId, AVD_BOOT_COMPLETE_WAIT_MS, signal)
      await this.broadcastDevicesChanged().catch(() => undefined)
      if (bootCompleted) {
        return { deviceId, started: true, bootCompleted: true }
      }
      this.watchAvdBoot(trimmed, knownIds, deviceId)
      return { deviceId, started: true, pendingBoot: true }
    }

    // The process is running but the guest has not finished booting yet. Keep watching in
    // the background and broadcast once it shows up instead of pretending the device is ready.
    this.watchAvdBoot(trimmed, knownIds)
    return { started: true, pendingBoot: true }
  }

  private async waitForAvdDevice(
    avdName: string,
    knownIds: ReadonlySet<string>,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<string | null> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      const next = await this.listDevicesAndAvds(signal).catch(() => null)
      const matchedAvd = next?.avds.find((a) => a.name === avdName && a.runningDeviceId)
      if (matchedAvd?.runningDeviceId) return matchedAvd.runningDeviceId
      const newEmulator = this.findNewEmulator(next?.devices ?? [], knownIds)
      if (newEmulator) return newEmulator
    }
    return null
  }

  private findNewEmulator(devices: readonly AndroidDeviceInfo[], knownIds: ReadonlySet<string>): string | null {
    const device = devices.find((d) => d.id.startsWith('emulator-') && d.state === 'device' && !knownIds.has(d.id))
    return device?.id ?? null
  }

  private async isDeviceBooted(deviceId: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const adbPath = await this.requireAdbPath(signal)
      const { stdout } = await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'getprop', 'sys.boot_completed'], {
        timeoutMs: 5_000,
        signal
      })
      return stdout.trim() === '1'
    } catch {
      return false
    }
  }

  private async waitForDeviceBoot(deviceId: string, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline && !signal?.aborted) {
      if (await this.isDeviceBooted(deviceId, signal)) return true
      await new Promise((resolve) => setTimeout(resolve, AVD_BOOT_COMPLETE_POLL_MS))
    }
    return false
  }

  private watchAvdBoot(avdName: string, knownIds: ReadonlySet<string>, deviceId?: string): void {
    if (this.destroyed) return
    const previous = this.bootWatchers.get(avdName)
    if (previous) clearTimeout(previous)

    const deadline = Date.now() + AVD_BOOT_WATCH_MS
    let announced = false
    const tick = async (): Promise<void> => {
      this.bootWatchers.delete(avdName)
      if (this.destroyed) return
      const next = await this.listDevicesAndAvds().catch(() => null)
      const attached = next?.devices ?? []
      const matchedAvd = next?.avds.find((a) => a.name === avdName && a.runningDeviceId)
      const online =
        matchedAvd?.runningDeviceId ??
        this.findNewEmulator(attached, knownIds) ??
        (deviceId && attached.some((d) => d.id === deviceId && d.state === 'device') ? deviceId : null)
      if (online) {
        if (!announced) {
          announced = true
          this.requestPaneOpen(online)
        }
        const bootCompleted = await this.isDeviceBooted(online)
        await this.broadcastDevicesChanged().catch(() => undefined)
        if (bootCompleted) return
        if (Date.now() >= deadline) {
          logger.warn('AVD stayed online but never reported boot_completed', { avdName, deviceId: online })
          return
        }
        this.scheduleBootWatch(avdName, tick)
        return
      }
      if (Date.now() >= deadline) {
        logger.warn('AVD did not come online before the boot watch timed out', { avdName })
        await this.broadcastDevicesChanged().catch(() => undefined)
        return
      }
      this.scheduleBootWatch(avdName, tick)
    }
    this.scheduleBootWatch(avdName, tick)
  }

  private scheduleBootWatch(avdName: string, tick: () => Promise<void>): void {
    const timer = setTimeout(() => {
      void tick()
    }, AVD_BOOT_POLL_MS)
    timer.unref?.()
    this.bootWatchers.set(avdName, timer)
  }

  async stopEmulator(deviceId: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    this.stopDeviceStream(deviceId)
    this.snapshots.delete(deviceId)
    if (isRemoteSerial(deviceId)) {
      await execBinaryText(adbPath, ['disconnect', deviceId], { timeoutMs: 8_000, signal })
    } else {
      await execBinaryText(adbPath, ['-s', deviceId, 'emu', 'kill'], { timeoutMs: 8_000, signal })
    }
    await this.broadcastDevicesChanged().catch(() => undefined)
  }

  async connectRemote(
    host: string,
    port: number,
    options: { label?: string; save?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ deviceId: string; connected: boolean; endpoint: AndroidRemoteEndpoint }> {
    const validated = validateRemoteHostPort(host, port)
    const adbPath = await this.requireAdbPath(options.signal)
    const target = `${validated.host}:${validated.port}`
    const result = await execBinaryText(adbPath, ['connect', target], { timeoutMs: 12_000, signal: options.signal })
    const output = `${result.stdout}\n${result.stderr}`.trim()
    const connected = /connected to|already connected to/i.test(output)
    if (!connected) {
      throw new Error(output || `Failed to connect to ${target}`)
    }

    const endpoint: AndroidRemoteEndpoint = {
      id: target,
      label: options.label?.trim() || target,
      host: validated.host,
      port: validated.port
    }
    if (options.save) {
      const prefs = application.get('PreferenceService')
      const current = prefs.get('app.android.remote_endpoints') ?? []
      const next = [...current.filter((item) => item.id !== endpoint.id), endpoint]
      await prefs.set('app.android.remote_endpoints', next)
    }

    await this.broadcastDevicesChanged().catch(() => undefined)
    return { deviceId: target, connected: true, endpoint }
  }

  async disconnectRemote(host: string, port: number, removeSaved = false, signal?: AbortSignal): Promise<void> {
    const validated = validateRemoteHostPort(host, port)
    const target = `${validated.host}:${validated.port}`
    this.stopDeviceStream(target)
    this.snapshots.delete(target)
    const resolved = await resolveAndroidBinaries(signal)
    if (resolved.adbPath) {
      await execBinaryText(resolved.adbPath, ['disconnect', target], { timeoutMs: 8_000, signal }).catch(
        () => undefined
      )
    }
    if (removeSaved) {
      const prefs = application.get('PreferenceService')
      const current = prefs.get('app.android.remote_endpoints') ?? []
      await prefs.set(
        'app.android.remote_endpoints',
        current.filter((item) => item.id !== target)
      )
    }
    await this.broadcastDevicesChanged().catch(() => undefined)
  }

  getControls(): AndroidControlState[] {
    return [...this.controls.values()].map(({ deviceId, ownerId, label, status }) => ({
      deviceId,
      ownerId,
      label,
      status
    }))
  }

  private broadcastControlsChanged(): void {
    if (this.destroyed) return
    application.get('IpcApiService').broadcast('android.controls_changed', this.getControls())
  }

  stopAgentControl(deviceId: string): void {
    const existing = this.controls.get(deviceId)
    if (existing) {
      existing.abort.abort()
      existing.status = 'stopped'
    } else {
      const controller = new AbortController()
      controller.abort()
      this.controls.set(deviceId, {
        deviceId,
        ownerId: 'user',
        label: 'Stopped by user',
        status: 'stopped',
        abort: controller
      })
    }
    this.broadcastControlsChanged()
  }

  resumeAgentControl(deviceId: string): void {
    const existing = this.controls.get(deviceId)
    if (existing?.status === 'stopped') {
      this.controls.delete(deviceId)
      this.broadcastControlsChanged()
    }
  }

  private stopAllAgentControls(): void {
    let changed = false
    for (const [deviceId, record] of this.controls.entries()) {
      record.abort.abort()
      if (record.status !== 'stopped') {
        record.status = 'stopped'
        changed = true
      } else {
        this.controls.delete(deviceId)
        changed = true
      }
    }
    if (changed) this.broadcastControlsChanged()
  }

  private assertAgentControlAllowed(deviceId: string, owner: AndroidControlOwner): AbortSignal {
    if (this.destroyed) throw new Error('AndroidEmulatorService is shut down')
    const enabled = application.get('PreferenceService').get('app.android.agent_control.enabled')
    if (!enabled) {
      throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
    }
    const existing = this.controls.get(deviceId)
    if (existing?.status === 'stopped') {
      throw new Error(
        'The user stopped AI control for this Android device. Only the user can resume it from the emulator panel.'
      )
    }
    if (existing && existing.ownerId !== owner.ownerId) {
      existing.ownerId = owner.ownerId
      existing.label = owner.label
      this.broadcastControlsChanged()
    } else if (!existing) {
      this.controls.set(deviceId, {
        deviceId,
        ownerId: owner.ownerId,
        label: owner.label,
        status: 'active',
        abort: new AbortController()
      })
      this.broadcastControlsChanged()
    }
    const record = this.controls.get(deviceId)!
    return owner.signal ? AbortSignal.any([record.abort.signal, owner.signal]) : record.abort.signal
  }

  async resolveTargetDeviceId(requestedDeviceId?: string, signal?: AbortSignal): Promise<string> {
    if (requestedDeviceId?.trim()) return requestedDeviceId.trim()
    const { devices } = await this.listDevicesAndAvds(signal)
    const online = devices.filter((d) => d.state === 'device')
    if (online.length === 0) {
      throw new Error('No online Android device or emulator found. Start an AVD or connect an ADB device first.')
    }
    if (online.length > 1) {
      throw new Error(
        `Multiple Android devices are online (${online.map((d) => d.id).join(', ')}). Specify deviceId explicitly.`
      )
    }
    return online[0].id
  }

  async observeDevice(owner: AndroidControlOwner, requestedDeviceId?: string): Promise<AndroidObserveResult> {
    const deviceId = await this.resolveTargetDeviceId(requestedDeviceId, owner.signal)
    const signal = this.assertAgentControlAllowed(deviceId, owner)
    const adbPath = await this.requireAdbPath(signal)

    return this.getMutex(deviceId).runExclusive(async () => {
      const frame = await captureScreenFrame(adbPath, deviceId, { maxWidth: AI_OBSERVE_MAX_WIDTH, signal })
      const hierarchy = await dumpUiHierarchy(adbPath, deviceId, signal)
      const snapshotId = randomUUID()
      const elements = new Map<string, UiElementNode>()
      for (const node of hierarchy.elements) {
        elements.set(node.elementId, node)
      }
      this.snapshots.set(deviceId, {
        snapshotId,
        elements,
        deviceWidth: frame.deviceWidth,
        deviceHeight: frame.deviceHeight,
        imageWidth: frame.width,
        imageHeight: frame.height
      })
      return {
        snapshotId,
        deviceId,
        outline: hierarchy.outline,
        truncated: hierarchy.truncated,
        width: frame.width,
        height: frame.height,
        deviceWidth: frame.deviceWidth,
        deviceHeight: frame.deviceHeight,
        mimeType: frame.mimeType,
        screenshotBase64: frame.dataBase64,
        hierarchyError: hierarchy.error
      }
    })
  }

  private resolveCoordinates(
    deviceId: string,
    snapshotId: string | undefined,
    elementId: string | undefined,
    x: number | undefined,
    y: number | undefined
  ): { x: number; y: number } {
    const snapshot = this.snapshots.get(deviceId)
    if (elementId !== undefined) {
      if (!snapshot || !snapshotId || snapshot.snapshotId !== snapshotId) {
        throw new Error('Snapshot is missing or stale. Call android_observe again before acting on elementId.')
      }
      const node = snapshot.elements.get(elementId)
      if (!node) {
        throw new Error(`Element "${elementId}" not found in snapshot ${snapshotId}. Call android_observe again.`)
      }
      return { x: node.bounds.cx, y: node.bounds.cy }
    }
    if (x === undefined || y === undefined) {
      throw new Error('Provide either elementId (with snapshotId) or both x and y coordinates.')
    }
    if (snapshot && snapshot.imageWidth > 0 && snapshot.imageHeight > 0) {
      return {
        x: Math.round((x * snapshot.deviceWidth) / snapshot.imageWidth),
        y: Math.round((y * snapshot.deviceHeight) / snapshot.imageHeight)
      }
    }
    return { x: Math.round(x), y: Math.round(y) }
  }

  async actOnDevice(owner: AndroidControlOwner, input: AndroidActInput): Promise<string> {
    const signal = this.assertAgentControlAllowed(input.deviceId, owner)
    const adbPath = await this.requireAdbPath(signal)

    // Opening a URL takes the device mutex inside the guard's own path; handling it out here
    // avoids taking the same non-reentrant mutex twice.
    if (input.action === 'open_url') {
      const result = await this.openUrlSafeDirect(input.deviceId, input.url, {
        signal,
        timeoutMs: input.timeoutMs
      })
      return JSON.stringify(result, null, 2)
    }

    return this.getMutex(input.deviceId).runExclusive(async () => {
      const resolvedTap =
        input.action === 'tap' || input.action === 'long_press'
          ? this.resolveCoordinates(input.deviceId, input.snapshotId, input.elementId, input.x, input.y)
          : input.action === 'type_text' && input.elementId !== undefined
            ? this.resolveCoordinates(input.deviceId, input.snapshotId, input.elementId, undefined, undefined)
            : undefined
      const resolvedSwipe = input.action === 'swipe' ? this.resolveSwipeCoordinates(input) : undefined

      try {
        switch (input.action) {
          case 'tap': {
            await sendTap(adbPath, input.deviceId, resolvedTap!.x, resolvedTap!.y, signal)
            return `Tapped (${resolvedTap!.x}, ${resolvedTap!.y}) on ${input.deviceId}`
          }
          case 'long_press': {
            await sendLongPress(
              adbPath,
              input.deviceId,
              resolvedTap!.x,
              resolvedTap!.y,
              input.durationMs ?? 800,
              signal
            )
            return `Long-pressed (${resolvedTap!.x}, ${resolvedTap!.y}) on ${input.deviceId}`
          }
          case 'swipe': {
            await sendSwipe(
              adbPath,
              input.deviceId,
              resolvedSwipe!.fromX,
              resolvedSwipe!.fromY,
              resolvedSwipe!.toX,
              resolvedSwipe!.toY,
              input.durationMs ?? 300,
              signal
            )
            return `Swiped (${resolvedSwipe!.fromX}, ${resolvedSwipe!.fromY}) -> (${resolvedSwipe!.toX}, ${resolvedSwipe!.toY}) on ${input.deviceId}`
          }
          case 'type_text': {
            if (resolvedTap) {
              await sendTap(adbPath, input.deviceId, resolvedTap.x, resolvedTap.y, signal)
            }
            await sendText(adbPath, input.deviceId, input.text, signal)
            return `Typed text (${input.text.length} chars) on ${input.deviceId}`
          }
          case 'key_event': {
            await sendKeyEvent(adbPath, input.deviceId, input.key, signal)
            return `Sent key ${input.key} on ${input.deviceId}`
          }
        }
      } catch (error) {
        this.snapshots.delete(input.deviceId)
        throw error
      }
    })
  }

  private resolveSwipeCoordinates(input: Extract<AndroidActInput, { action: 'swipe' }>): {
    fromX: number
    fromY: number
    toX: number
    toY: number
  } {
    const snapshot = this.snapshots.get(input.deviceId)
    if (input.fromX !== undefined && input.fromY !== undefined && input.toX !== undefined && input.toY !== undefined) {
      if (snapshot && snapshot.imageWidth > 0 && snapshot.imageHeight > 0) {
        return {
          fromX: Math.round((input.fromX * snapshot.deviceWidth) / snapshot.imageWidth),
          fromY: Math.round((input.fromY * snapshot.deviceHeight) / snapshot.imageHeight),
          toX: Math.round((input.toX * snapshot.deviceWidth) / snapshot.imageWidth),
          toY: Math.round((input.toY * snapshot.deviceHeight) / snapshot.imageHeight)
        }
      }
      return { fromX: input.fromX, fromY: input.fromY, toX: input.toX, toY: input.toY }
    }

    const w = snapshot?.deviceWidth ?? 1080
    const h = snapshot?.deviceHeight ?? 1920
    const cx = Math.round(w / 2)
    const cy = Math.round(h / 2)
    switch (input.direction ?? 'up') {
      case 'up':
        return { fromX: cx, fromY: Math.round(h * 0.72), toX: cx, toY: Math.round(h * 0.28) }
      case 'down':
        return { fromX: cx, fromY: Math.round(h * 0.28), toX: cx, toY: Math.round(h * 0.72) }
      case 'left':
        return { fromX: Math.round(w * 0.8), fromY: cy, toX: Math.round(w * 0.2), toY: cy }
      case 'right':
        return { fromX: Math.round(w * 0.2), fromY: cy, toX: Math.round(w * 0.8), toY: cy }
    }
  }

  async manageApp(owner: AndroidControlOwner, input: AndroidAppInput): Promise<unknown> {
    const signal = this.assertAgentControlAllowed(input.deviceId, owner)
    const adbPath = await this.requireAdbPath(signal)
    return this.getMutex(input.deviceId).runExclusive(async () => {
      switch (input.action) {
        case 'list_packages':
          return listPackages(adbPath, input.deviceId, input.includeSystem ?? false, signal)
        case 'install_apk': {
          this.snapshots.delete(input.deviceId)
          return installApk(adbPath, input.deviceId, input.apkPath, signal)
        }
        case 'uninstall': {
          this.snapshots.delete(input.deviceId)
          const output = await uninstallApp(adbPath, input.deviceId, input.packageName, signal)
          return { uninstalled: true, packageName: input.packageName, output }
        }
        case 'launch':
          await launchApp(adbPath, input.deviceId, input.packageName, signal)
          return { launched: true, packageName: input.packageName }
        case 'stop':
          await stopApp(adbPath, input.deviceId, input.packageName, signal)
          return { stopped: true, packageName: input.packageName }
        case 'push_file': {
          const output = await pushFile(adbPath, input.deviceId, input.localPath, input.remotePath, signal)
          return { pushed: true, output }
        }
        case 'pull_file': {
          const output = await pullFile(adbPath, input.deviceId, input.remotePath, input.localPath, signal)
          return { pulled: true, output }
        }
      }
    })
  }

  async runShell(owner: AndroidControlOwner, deviceId: string, command: string): Promise<string> {
    const signal = this.assertAgentControlAllowed(deviceId, owner)
    const adbPath = await this.requireAdbPath(signal)
    return this.getMutex(deviceId).runExclusive(async () => {
      // Device shell runs as a privileged user on emulator images, so every command is audited:
      // what ran, how dangerous it looked, how long it took, and whether it failed.
      const risk = classifyShellCommand(command)
      const startedAt = Date.now()
      const audit = { deviceId, risk, command: truncateForAudit(command) }
      try {
        const output = await runDeviceShell(adbPath, deviceId, command, signal)
        logger.info('device shell executed', { ...audit, ms: Date.now() - startedAt, bytes: output.length })
        if (output.length <= MAX_SHELL_OUTPUT_CHARS) return output
        return `${output.slice(0, MAX_SHELL_OUTPUT_CHARS)}\n... (truncated at ${MAX_SHELL_OUTPUT_CHARS} chars)`
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger.warn('device shell failed', { ...audit, ms: Date.now() - startedAt, error: message })
        throw error
      }
    })
  }

  // -- Direct user UI actions (bypass agent control lock, still serialized per device) --

  async listPackagesDirect(
    deviceId: string,
    includeSystem = false,
    signal?: AbortSignal
  ): Promise<AndroidPackageInfo[]> {
    const adbPath = await this.requireAdbPath(signal)
    return this.getMutex(deviceId).runExclusive(() => listPackages(adbPath, deviceId, includeSystem, signal))
  }

  async installApkDirect(
    deviceId: string,
    apkPath: string,
    options: { expectedSha256?: string; allowDowngrade?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ installed: boolean; apkPath: string; output: string; sha256: string }> {
    const adbPath = await this.requireAdbPath(options.signal)
    return this.getMutex(deviceId).runExclusive(async () => {
      this.snapshots.delete(deviceId)
      const res = await installApk(adbPath, deviceId, apkPath, options)
      return { installed: true, ...res }
    })
  }

  async installApkFromUrlDirect(
    deviceId: string,
    url: string,
    options: { expectedSha256?: string; allowDowngrade?: boolean; signal?: AbortSignal } = {}
  ): Promise<{ installed: boolean; apkPath: string; output: string; sha256: string }> {
    const adbPath = await this.requireAdbPath(options.signal)
    return this.getMutex(deviceId).runExclusive(async () => {
      this.snapshots.delete(deviceId)
      const res = await installApkFromUrl(adbPath, deviceId, url, options)
      return { installed: true, ...res }
    })
  }

  async openFileDirect(
    deviceId: string,
    remotePath: string,
    mimeType?: string,
    signal?: AbortSignal
  ): Promise<{ opened: boolean; message: string }> {
    const adbPath = await this.requireAdbPath(signal)
    return this.getMutex(deviceId).runExclusive(async () => {
      // Opening an app changes the foreground, so any cached hierarchy belongs to the old screen.
      this.snapshots.delete(deviceId)
      return openFileOnDevice(adbPath, deviceId, remotePath, mimeType, signal)
    })
  }

  // -- URL guard (L1 preflight / L2 proxy / L3 post-commit / L4 restore) --

  private urlGuardInstance: UrlGuard | null = null

  private urlGuard(): UrlGuard {
    if (!this.urlGuardInstance) {
      this.urlGuardInstance = new UrlGuard({
        execAdb: async (args, options) => {
          const adbPath = await this.requireAdbPath(options?.signal)
          return execBinaryText(adbPath, args, { timeoutMs: options?.timeoutMs ?? 20_000, signal: options?.signal })
        },
        readAddressBar: (deviceId) => this.readBrowserAddressBar(deviceId),
        onAudit: (entry) => {
          logger.info('android url guard', { ...entry })
        }
      })
    }
    return this.urlGuardInstance
  }

  /**
   * L3 fallback when DevTools is unreachable: the browser's own address bar is an EditText whose
   * text starts with the scheme. Purely additive — a miss makes the guard fail closed, not open.
   */
  private async readBrowserAddressBar(deviceId: string): Promise<string | null> {
    const adbPath = await this.requireAdbPath()
    const parsed = await dumpUiHierarchy(adbPath, deviceId)
    const candidate = parsed.elements
      .filter((element) => element.editable || /EditText|Text Vie?w/i.test(element.className))
      .map((element) => element.text?.trim() ?? '')
      .find((text) => /^https?:\/\//i.test(text))
    return candidate ?? null
  }

  async openUrlSafeDirect(
    deviceId: string,
    url: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{
    opened: boolean
    blocked: boolean
    reason: string | null
    url: string | null
    finalUrl: string | null
    source: 'cdp' | 'address-bar' | 'none'
    commits: number
    proxyPort: number | null
  }> {
    return this.getMutex(deviceId).runExclusive(async () => {
      this.snapshots.delete(deviceId)
      return this.urlGuard().openUrlSafe(deviceId, url, options)
    })
  }

  async stopUrlGuardDirect(deviceId: string): Promise<void> {
    await this.urlGuard().stop(deviceId, 'user')
  }

  getUrlGuardStatus(): {
    active: { deviceId: string; port: number }[]
    log: UrlGuardAudit[]
    policy: {
      schemes: string[]
      maxRedirectHops: number
      denyEntries: number
      shorteners: number
      strictHosts: boolean
    }
  } {
    const guard = this.urlGuard()
    return {
      active: guard.activeDevices(),
      log: guard.getAuditLog().slice(-50),
      policy: {
        schemes: guard.policyConfig.allowedSchemes,
        maxRedirectHops: guard.policyConfig.maxRedirectHops,
        denyEntries: guard.policyConfig.denylist.length,
        shorteners: guard.policyConfig.shortenerHosts.length,
        strictHosts: guard.policyConfig.strictHosts
      }
    }
  }

  // -- Store (F-Droid index-v2, cache first) --

  private storeCache: { entries: StoreAppEntry[]; meta: StoreIndexMeta; ageMs: number } | null = null

  private getStoreCacheDir(): string {
    return application.getPath('feature.android.store_cache')
  }

  /**
   * Cache first, network second, and never a network wait when a usable cache exists. The
   * distinction between "fresh" and "stale" is surfaced so the list can say the index was not
   * refreshed instead of pretending the data is current.
   */
  async getStoreIndex(
    options: { refresh?: boolean; locale?: string; signal?: AbortSignal } = {}
  ): Promise<StoreIndexResponse> {
    if (!this.storeCache) {
      const loaded = await loadStoreIndexCache(this.getStoreCacheDir())
      if (loaded) this.storeCache = { ...loaded.data, ageMs: loaded.ageMs }
    }
    const cached = this.storeCache
    if (cached && !options.refresh) {
      return {
        entries: cached.entries,
        meta: cached.meta,
        source: 'cache',
        ageMs: cached.ageMs,
        stale: false,
        warning: null,
        error: null
      }
    }

    try {
      const timeout = new AbortController()
      const timer = setTimeout(() => timeout.abort(new Error('Index request timed out')), STORE_INDEX_TIMEOUT_MS)
      const forwardAbort = () => timeout.abort(options.signal?.reason)
      options.signal?.addEventListener('abort', forwardAbort, { once: true })
      try {
        const response = await net.fetch(STORE_INDEX_URL, { signal: timeout.signal })
        if (!response.ok) throw new Error(`Index request failed (HTTP ${response.status})`)
        const raw = (await response.json()) as unknown
        const { entries, meta } = parseStoreIndex(raw, {
          address: STORE_REPO_ADDRESS,
          locale: options.locale
        })
        if (entries.length === 0) throw new Error('Index parsed to zero installable entries')
        await saveStoreIndexCache(this.getStoreCacheDir(), { entries, meta })
        this.storeCache = { entries, meta, ageMs: 0 }
        return { entries, meta, source: 'network', ageMs: 0, stale: false, warning: null, error: null }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', forwardAbort)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (cached) {
        return {
          entries: cached.entries,
          meta: cached.meta,
          source: 'cache',
          ageMs: cached.ageMs,
          stale: true,
          warning: 'INDEX_NOT_UPDATED',
          error: message
        }
      }
      return {
        entries: [],
        meta: { address: STORE_REPO_ADDRESS, generatedAt: null, totalApps: 0, entriesWithHash: 0, skipped: 0 },
        source: 'none',
        ageMs: null,
        stale: true,
        warning: 'INDEX_UNAVAILABLE',
        error: message
      }
    }
  }

  async installFromStoreDirect(
    deviceId: string,
    packageName: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<{
    installed: boolean
    reason: string | null
    packageName: string
    versionName: string | null
    versionCode: number | null
    sha256: string | null
    apkPath: string | null
  }> {
    const index = await this.getStoreIndex({ signal: options.signal })
    const entry = index.entries.find((candidate) => candidate.packageName === packageName)
    if (!entry) {
      return {
        installed: false,
        reason: 'NOT_IN_INDEX',
        packageName,
        versionName: null,
        versionCode: null,
        sha256: null,
        apkPath: null
      }
    }
    // No hash, no install: the index is the only source of the expected digest, and an unverifiable
    // APK is exactly the supply-chain hole this feature exists to close.
    const target = selectInstallTarget(entry)
    if (!target.ok) {
      return {
        installed: false,
        reason: target.reason,
        packageName,
        versionName: entry.versionName,
        versionCode: entry.versionCode,
        sha256: entry.apkSha256,
        apkPath: null
      }
    }
    const result = await this.installApkFromUrlDirect(deviceId, target.url, {
      expectedSha256: target.sha256,
      signal: options.signal
    })
    return {
      installed: result.installed,
      reason: null,
      packageName,
      versionName: entry.versionName,
      versionCode: entry.versionCode,
      sha256: result.sha256,
      apkPath: result.apkPath
    }
  }

  // -- Tunnel (detect + guide + one-shot start/stop/kill; nothing is bundled) --

  private tunnelManager: TunnelSessionManager | null = null
  private tunnelProbeCache: { cloudflared: TunnelBinaryInfo | null; frpc: TunnelBinaryInfo | null } | null = null

  private tunnel(): TunnelSessionManager {
    if (!this.tunnelManager) {
      this.tunnelManager = new TunnelSessionManager({
        spawn: (cmd, args) => {
          // The probe may have found the binary off PATH; spawn it by absolute path when we did.
          const resolved =
            cmd === 'cloudflared' ? this.tunnelProbeCache?.cloudflared?.path : this.tunnelProbeCache?.frpc?.path
          const target = resolved ?? cmd
          // A `.cmd`/`.bat` shim found on PATH cannot be executed directly on Windows.
          const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(target)
          const child = spawn(target, args, {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'pipe'],
            ...(needsShell ? { shell: true } : {})
          })
          return {
            stdout: child.stdout ?? undefined,
            stderr: child.stderr ?? undefined,
            onExit: (callback) => child.once('exit', (code) => callback(code)),
            kill: () => child.kill()
          }
        },
        audit: (event) => {
          logger.info('android tunnel', { ...event })
        }
      })
    }
    return this.tunnelManager
  }

  async probeTunnel(): Promise<TunnelProbeSummary> {
    const found = await probeTunnelBinaries()
    for (const info of [found.cloudflared, found.frpc]) {
      if (!info) continue
      info.version = await readBinaryVersion(info.path, async (cmd, args) => {
        // `execBinaryText` runs the file directly, which `.cmd`/`.bat` shims refuse on Windows.
        const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)
        const output = await execBinaryText(cmd, args, { timeoutMs: 5_000, shell })
        return { stdout: output.stdout, stderr: output.stderr }
      }).catch(() => null)
    }
    this.tunnelProbeCache = found
    return {
      ...found,
      bundled: false,
      safety: {
        ...TUNNEL_SAFETY_DEFAULTS,
        blockedPorts: [...TUNNEL_SAFETY_DEFAULTS.blockedPorts]
      },
      guidance: {
        cloudflared:
          'cloudflared is not bundled. Install it (winget install --id Cloudflare.cloudflared) and reopen Settings; the app only drives the binary you installed.',
        frpc: 'frp needs your own server with a public IP. Install frpc from github.com/fatedier/frp and provide serverAddr/serverPort/token; nothing is bundled.'
      }
    }
  }

  getTunnelStatus(): TunnelStatus {
    return this.tunnel().getStatus()
  }

  async startTunnel(options: {
    kind: 'cloudflared' | 'frpc'
    upstreamPort: number
    upstreamHost?: string
    ttlMs?: number
    remote?: { serverAddr: string; serverPort: number; token: string }
  }): Promise<TunnelStatus> {
    const probe = await this.probeTunnel()
    const binary = options.kind === 'cloudflared' ? probe.cloudflared : probe.frpc
    if (!binary) throw new Error(probe.guidance[options.kind])
    return this.tunnel().start(options)
  }

  async stopTunnel(): Promise<TunnelStatus> {
    return this.tunnel().stop('user')
  }

  async killTunnel(): Promise<TunnelStatus> {
    return this.tunnel().kill()
  }

  async launchAppDirect(deviceId: string, packageName: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => launchApp(adbPath, deviceId, packageName, signal))
  }

  async stopAppDirect(deviceId: string, packageName: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => stopApp(adbPath, deviceId, packageName, signal))
  }

  async clearAppDataDirect(deviceId: string, packageName: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(async () => {
      this.snapshots.delete(deviceId)
      await clearAppData(adbPath, deviceId, packageName, signal)
    })
  }

  async openAppInfoDirect(deviceId: string, packageName: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => openAppInfo(adbPath, deviceId, packageName, signal))
  }

  async uninstallAppDirect(deviceId: string, packageName: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(async () => {
      this.snapshots.delete(deviceId)
      await uninstallApp(adbPath, deviceId, packageName, signal)
    })
  }

  async sendTapDirect(deviceId: string, x: number, y: number, signal?: AbortSignal): Promise<void> {
    const video = this.controlSession(deviceId)
    if (video && (await video.tap(x, y))) return
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => sendTap(adbPath, deviceId, x, y, signal))
  }

  async sendLongPressDirect(
    deviceId: string,
    x: number,
    y: number,
    durationMs?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const video = this.controlSession(deviceId)
    if (video && (await video.longPress(x, y, durationMs))) return
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => sendLongPress(adbPath, deviceId, x, y, durationMs, signal))
  }

  async sendSwipeDirect(
    deviceId: string,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const video = this.controlSession(deviceId)
    if (video && (await video.swipe(fromX, fromY, toX, toY, durationMs))) return
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() =>
      sendSwipe(adbPath, deviceId, fromX, fromY, toX, toY, durationMs, signal)
    )
  }

  /**
   * Text has three routes, chosen by what the target can actually accept:
   *
   *  A. ASCII → scrcpy `injectText` (same latency class as a tap), adb `input text` on fallback.
   *  B. Non-ASCII → clipboard set + KEYCODE_PASTE. Works with any editor that has focus and does
   *     not need a third-party IME.
   *  C. Non-ASCII, when ADBKeyboard is installed → its base64 broadcast, which writes straight
   *     into the focused editor.
   *
   * Non-ASCII is never sent with `injectText`: the device IME treats the characters as a
   * composition and they land in the candidate strip instead of the text field.
   */
  async sendTextDirect(deviceId: string, text: string, signal?: AbortSignal): Promise<void> {
    const isAscii = /^[\x20-\x7e]*$/.test(text)
    const video = this.controlSession(deviceId)

    if (isAscii) {
      if (video && (await video.text(text))) return
      const adbPath = await this.requireAdbPath(signal)
      await this.getMutex(deviceId).runExclusive(() => sendText(adbPath, deviceId, text, signal))
      return
    }

    const adbPath = await this.requireAdbPath(signal)
    const hasAdbKeyboard = await this.hasAdbKeyboard(deviceId, signal)
    await this.getMutex(deviceId).runExclusive(async () => {
      if (hasAdbKeyboard) {
        await sendText(adbPath, deviceId, text, signal)
        return
      }
      // Clipboard first, then paste: two shell calls, but no IME dependency. If the paste does
      // not land, the clipboard still holds the text, so the user can paste by hand.
      await syncClipboardToDevice(adbPath, deviceId, text, signal)
      await sendKeyEvent(adbPath, deviceId, 'PASTE', signal)
    })
  }

  /** Cached per device: `ime list` costs a shell round trip and the answer rarely changes. */
  private async hasAdbKeyboard(deviceId: string, signal?: AbortSignal): Promise<boolean> {
    const cached = this.adbKeyboardCache.get(deviceId)
    if (cached !== undefined) return cached
    try {
      const adbPath = await this.requireAdbPath(signal)
      const result = await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'ime', 'list', '-s'], { signal })
      const enabled = /adbkeyboard/i.test(result.stdout)
      this.adbKeyboardCache.set(deviceId, enabled)
      return enabled
    } catch {
      // Treat a failed probe as "not installed": route B still works.
      return false
    }
  }

  async sendKeyDirect(deviceId: string, key: AndroidKeyCode, signal?: AbortSignal): Promise<void> {
    const video = this.controlSession(deviceId)
    if (video && (await video.key(key))) return
    const adbPath = await this.requireAdbPath(signal)
    await this.getMutex(deviceId).runExclusive(() => sendKeyEvent(adbPath, deviceId, key, signal))
  }

  /**
   * The live scrcpy session when it can carry input. Everything it handles skips the per-device
   * mutex: a gesture no longer waits behind a 340 ms screencap round trip.
   */
  private controlSession(deviceId: string): ScrcpyVideoSession | null {
    const session = this.streams.get(deviceId)
    if (!session || session.mode !== 'video' || !session.video?.hasControl) return null
    return session.video
  }

  private async executeMacroSteps(
    adbPath: string,
    deviceId: string,
    steps: readonly AndroidMacroStep[],
    repeat = 1,
    signal?: AbortSignal
  ): Promise<number> {
    const count = Math.max(1, Math.min(20, repeat))
    let executed = 0
    for (let r = 0; r < count; r++) {
      for (const step of steps) {
        if (signal?.aborted) throw new Error('Macro execution aborted')
        switch (step.type) {
          case 'tap':
            await sendTap(adbPath, deviceId, step.x, step.y, signal)
            break
          case 'long_press':
            await sendLongPress(adbPath, deviceId, step.x, step.y, step.durationMs, signal)
            break
          case 'swipe':
            await sendSwipe(adbPath, deviceId, step.fromX, step.fromY, step.toX, step.toY, step.durationMs, signal)
            break
          case 'key':
            await sendKeyEvent(adbPath, deviceId, step.key, signal)
            break
          case 'text':
            await sendText(adbPath, deviceId, step.text, signal)
            break
          case 'wait':
            await new Promise<void>((resolve, reject) => {
              const onAbort = (): void => {
                clearTimeout(timer)
                reject(new Error('Macro execution aborted'))
              }
              const timer = setTimeout(() => {
                // A long-lived control signal would otherwise accumulate one listener per wait step.
                signal?.removeEventListener('abort', onAbort)
                resolve()
              }, step.ms)
              signal?.addEventListener('abort', onAbort, { once: true })
            })
            break
        }
        executed++
      }
    }
    this.snapshots.delete(deviceId)
    return executed
  }

  async runMacro(
    owner: AndroidControlOwner,
    deviceId: string,
    steps: readonly AndroidMacroStep[],
    repeat = 1
  ): Promise<{ executedSteps: number }> {
    const signal = this.assertAgentControlAllowed(deviceId, owner)
    const adbPath = await this.requireAdbPath(signal)
    const executedSteps = await this.getMutex(deviceId).runExclusive(() =>
      this.executeMacroSteps(adbPath, deviceId, steps, repeat, signal)
    )
    return { executedSteps }
  }

  async runMacroDirect(
    deviceId: string,
    steps: readonly AndroidMacroStep[],
    repeat = 1,
    signal?: AbortSignal
  ): Promise<{ executedSteps: number }> {
    const adbPath = await this.requireAdbPath(signal)
    const executedSteps = await this.getMutex(deviceId).runExclusive(() =>
      this.executeMacroSteps(adbPath, deviceId, steps, repeat, signal)
    )
    return { executedSteps }
  }

  async saveScreenshotDirect(deviceId: string, signal?: AbortSignal): Promise<{ path: string }> {
    const adbPath = await this.requireAdbPath(signal)
    const filePath = await this.getMutex(deviceId).runExclusive(() =>
      this.mediaManager.saveScreenshotToFile(adbPath, deviceId, signal)
    )
    return { path: filePath }
  }

  async startRecordingDirect(deviceId: string, signal?: AbortSignal): Promise<{ started: boolean }> {
    const adbPath = await this.requireAdbPath(signal)
    await this.mediaManager.startRecording(adbPath, deviceId)
    return { started: true }
  }

  async stopRecordingDirect(deviceId: string, signal?: AbortSignal): Promise<{ path: string | null }> {
    const adbPath = await this.requireAdbPath(signal)
    const filePath = await this.mediaManager.stopRecording(adbPath, deviceId)
    return { path: filePath }
  }

  async startLiveStreamDirect(deviceId: string, rtmpUrl: string, signal?: AbortSignal): Promise<{ started: boolean }> {
    const adbPath = await this.requireAdbPath(signal)
    await this.mediaManager.startLiveStream(adbPath, deviceId, rtmpUrl)
    return { started: true }
  }

  stopLiveStreamDirect(deviceId: string): void {
    this.mediaManager.stopLiveStream(deviceId)
  }

  getMediaStatusDirect(deviceId: string): AndroidMediaStatus {
    return this.mediaManager.getStatus(deviceId)
  }

  async setGpsDirect(
    deviceId: string,
    latitude: number,
    longitude: number,
    altitude?: number,
    signal?: AbortSignal
  ): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await setGpsLocation(adbPath, deviceId, latitude, longitude, altitude, signal)
  }

  async setBatteryDirect(deviceId: string, level: number, charging: boolean, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await setBatteryState(adbPath, deviceId, level, charging, signal)
  }

  async resetBatteryDirect(deviceId: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await resetBatteryState(adbPath, deviceId, signal)
  }

  async setNetworkProfileDirect(
    deviceId: string,
    speed: AndroidNetworkProfile,
    delay?: string,
    signal?: AbortSignal
  ): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await setNetworkProfile(adbPath, deviceId, speed, delay, signal)
  }

  async setHttpProxyDirect(deviceId: string, host?: string, port?: number, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await setHttpProxy(adbPath, deviceId, host, port, signal)
  }

  async setSensorDirect(
    deviceId: string,
    sensor: AndroidSensorType,
    x: number,
    y: number,
    z: number,
    signal?: AbortSignal
  ): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await setSensorValue(adbPath, deviceId, sensor, x, y, z, signal)
  }

  async syncClipboardDirect(deviceId: string, text: string, signal?: AbortSignal): Promise<void> {
    const adbPath = await this.requireAdbPath(signal)
    await syncClipboardToDevice(adbPath, deviceId, text, signal)
  }

  async listSharedFilesDirect(
    deviceId: string,
    remoteDir?: string,
    signal?: AbortSignal
  ): Promise<AndroidDeviceFile[]> {
    const adbPath = await this.requireAdbPath(signal)
    return listDeviceFiles(adbPath, deviceId, remoteDir, signal)
  }

  async pushSharedFileDirect(
    deviceId: string,
    localPath: string,
    signal?: AbortSignal
  ): Promise<{ remotePath: string }> {
    const adbPath = await this.requireAdbPath(signal)
    const remotePath = await pushToSharedFolder(adbPath, deviceId, localPath, signal)
    return { remotePath }
  }

  async pullSharedFileDirect(
    deviceId: string,
    remotePath: string,
    signal?: AbortSignal
  ): Promise<{ localPath: string }> {
    const adbPath = await this.requireAdbPath(signal)
    const localPath = await pullFromSharedFolder(adbPath, deviceId, remotePath, signal)
    return { localPath }
  }

  async captureScreenshotDirect(
    deviceId: string,
    signal?: AbortSignal,
    format: 'png' | 'jpeg' = 'png'
  ): Promise<AndroidFrame> {
    const adbPath = await this.requireAdbPath(signal)
    const frame = await this.getMutex(deviceId).runExclusive(() =>
      captureScreenFrame(adbPath, deviceId, { maxWidth: STREAM_MAX_WIDTH, format, signal })
    )
    return {
      deviceId,
      mimeType: frame.mimeType,
      dataBase64: frame.dataBase64,
      width: frame.width,
      height: frame.height,
      capturedAt: frame.capturedAt
    }
  }

  startStream(deviceId: string, viewerId: string, intervalMs = DEFAULT_STREAM_INTERVAL_MS): void {
    if (this.destroyed) return
    let session = this.streams.get(deviceId)
    if (!session) {
      session = {
        deviceId,
        viewers: new Set([viewerId]),
        intervalMs,
        epoch: ++this.streamEpoch,
        seq: 0,
        inFlight: false,
        stopped: false,
        failures: 0,
        mode: 'starting',
        hidden: new Set(),
        paused: false,
        gatedPackets: 0
      }
      this.streams.set(deviceId, session)
      void this.startVideoStream(session)
      return
    }
    session.viewers.add(viewerId)
    session.hidden.delete(viewerId)
    session.paused = false
    session.intervalMs = Math.min(session.intervalMs, intervalMs)
  }

  /**
   * Visibility gating. When every viewer of a session is hidden (window minimised, app in the
   * background) there is no one to paint the frames, so relaying stops at the source instead of
   * buffering them. The session and its control socket stay up, so input keeps working and the
   * resume path costs one keyframe rather than a full restart.
   */
  setStreamVisibility(deviceId: string, viewerId: string, visible: boolean): { paused: boolean } {
    const session = this.streams.get(deviceId)
    if (!session) return { paused: false }
    if (visible) session.hidden.delete(viewerId)
    else session.hidden.add(viewerId)

    const paused = session.viewers.size > 0 && [...session.viewers].every((viewer) => session.hidden.has(viewer))
    if (paused === session.paused) return { paused }

    session.paused = paused
    logger.info(paused ? 'Android stream paused (no visible viewer)' : 'Android stream resumed', {
      deviceId,
      viewers: session.viewers.size,
      gatedPackets: session.gatedPackets
    })
    if (!paused) {
      // The decoder has missed the whole pause window, so the next delta frame is useless;
      // ask the encoder for a fresh keyframe instead of waiting up to a GOP for one.
      void session.video?.requestKeyFrame()
      session.gatedPackets = 0
    }
    return { paused }
  }

  /**
   * Preferred transport: the device encodes with MediaCodec and we only relay H.264.
   * When it cannot start (no jar, device without app_process, blocked port) the pane
   * keeps working on the JPEG polling path it had before.
   */
  private async startVideoStream(session: StreamSession): Promise<void> {
    // Seed one still frame immediately: it establishes the pane's layout box and covers the
    // few hundred milliseconds the scrcpy server needs before the first H.264 frame lands.
    void this.broadcastSeedFrame(session)
    try {
      const video = await withTimeout(
        ScrcpyVideoSession.open({
          deviceId: session.deviceId,
          maxSize: VIDEO_STREAM_MAX_SIZE,
          videoBitRate: VIDEO_STREAM_BIT_RATE
        }),
        VIDEO_STREAM_START_TIMEOUT_MS,
        'scrcpy session start timed out'
      )
      if (this.destroyed || session.stopped) {
        await video.stop()
        return
      }
      session.mode = 'video'
      session.video = video
      if (session.deviceSize) {
        video.setDeviceSize(session.deviceSize.width, session.deviceSize.height)
      }
      video.on({
        onPacket: (packet) => {
          if (this.destroyed || session.stopped || session.viewers.size === 0) return
          if (session.paused) {
            // Dropped here rather than buffered: a frame nobody can see is worth nothing, and
            // keeping it would just move the backlog from the renderer into the main process.
            session.gatedPackets += 1
            return
          }
          // Stamp the session onto every chunk: the renderer drops anything whose epoch is
          // older than the one it is decoding, which is what stops a reconnected or
          // dead-session stream from repainting the pane.
          application.get('IpcApiService').broadcast('android.video_packet', {
            ...packet,
            epoch: session.epoch,
            seq: session.seq++
          })
        },
        onSize: (size) => {
          if (this.destroyed || session.stopped) return
          application.get('IpcApiService').broadcast('android.stream_mode', {
            deviceId: session.deviceId,
            mode: 'video',
            epoch: session.epoch,
            width: size.width,
            height: size.height
          })
        },
        onFailure: (error) => {
          logger.warn('Android video stream ended, falling back to snapshot polling', {
            deviceId: session.deviceId,
            error
          })
          void this.fallBackToSnapshot(session)
        }
      })
      application.get('IpcApiService').broadcast('android.stream_mode', {
        deviceId: session.deviceId,
        mode: 'video',
        epoch: session.epoch,
        width: video.size.width,
        height: video.size.height
      })
      logger.info('Android scrcpy stream started', {
        deviceId: session.deviceId,
        width: video.size.width,
        height: video.size.height,
        controlSocket: video.controlSocket,
        controlReady: video.hasControl,
        deviceSize: session.deviceSize ?? null
      })
    } catch (error) {
      logger.info('Android scrcpy stream unavailable, using snapshot polling', {
        deviceId: session.deviceId,
        error
      })
      await this.fallBackToSnapshot(session)
    }
  }

  private async broadcastSeedFrame(session: StreamSession): Promise<void> {
    try {
      const adbPath = await this.requireAdbPath()
      // Raw capture (not `captureScreenshotDirect`) because the device pixel size comes with it
      // and the control fast path needs it to rescale pointer coordinates.
      const raw = await this.getMutex(session.deviceId).runExclusive(() =>
        captureScreenFrame(adbPath, session.deviceId, { maxWidth: STREAM_MAX_WIDTH, format: 'jpeg' })
      )
      session.deviceSize = { width: raw.deviceWidth, height: raw.deviceHeight }
      session.video?.setDeviceSize(raw.deviceWidth, raw.deviceHeight)
      if (this.destroyed || session.stopped || session.viewers.size === 0) return
      application.get('IpcApiService').broadcast('android.frame', {
        deviceId: session.deviceId,
        epoch: session.epoch,
        mimeType: raw.mimeType,
        dataBase64: raw.dataBase64,
        width: raw.width,
        height: raw.height,
        capturedAt: raw.capturedAt
      })
    } catch (error) {
      logger.debug('Android seed frame capture failed', { deviceId: session.deviceId, error })
    }
  }

  private async fallBackToSnapshot(session: StreamSession): Promise<void> {
    if (this.destroyed || session.stopped) return
    if (session.mode === 'snapshot') return
    session.mode = 'snapshot'
    const video = session.video
    session.video = undefined
    if (video) await video.stop()
    application.get('IpcApiService').broadcast('android.stream_mode', {
      deviceId: session.deviceId,
      mode: 'snapshot',
      epoch: session.epoch,
      width: 0,
      height: 0
    })
    this.scheduleNextFrame(session, 0)
  }

  stopStream(viewerId: string, deviceId?: string): void {
    const targets = deviceId ? [deviceId] : [...this.streams.keys()]
    for (const id of targets) {
      const session = this.streams.get(id)
      if (!session) continue
      session.viewers.delete(viewerId)
      if (session.viewers.size === 0) {
        this.stopDeviceStream(id)
      }
    }
  }

  private stopDeviceStream(deviceId: string): void {
    const session = this.streams.get(deviceId)
    if (!session) return
    session.stopped = true
    if (session.timer) clearTimeout(session.timer)
    const video = session.video
    session.video = undefined
    if (video) void video.stop()
    this.streams.delete(deviceId)
  }

  private scheduleNextFrame(session: StreamSession, delayMs: number): void {
    if (this.destroyed || session.stopped || session.viewers.size === 0) return
    if (session.timer) clearTimeout(session.timer)
    session.timer = setTimeout(() => {
      void this.captureAndBroadcastFrame(session)
    }, delayMs)
    session.timer.unref?.()
  }

  private async captureAndBroadcastFrame(session: StreamSession): Promise<void> {
    if (this.destroyed || session.stopped || session.inFlight || session.viewers.size === 0) return
    if (session.paused) {
      // Polling a hidden pane still costs a `screencap` round trip every second; skip the
      // capture and let the timer poll again, so a resume gets a fresh frame quickly.
      session.gatedPackets += 1
      this.scheduleNextFrame(session, session.intervalMs)
      return
    }
    session.inFlight = true
    const started = Date.now()
    try {
      const frame = await this.captureScreenshotDirect(session.deviceId, undefined, 'jpeg')
      session.failures = 0
      if (!this.destroyed && !session.stopped && session.viewers.size > 0) {
        application.get('IpcApiService').broadcast('android.frame', { ...frame, epoch: session.epoch })
      }
    } catch (error) {
      session.failures += 1
      logger.debug('Android stream frame capture failed', { deviceId: session.deviceId, error })
      if (session.failures >= MAX_STREAM_FAILURES) {
        // The device is gone or wedged; polling it forever just burns adb calls.
        logger.warn('Stopping Android stream after repeated frame capture failures', {
          deviceId: session.deviceId,
          failures: session.failures
        })
        this.stopDeviceStream(session.deviceId)
        return
      }
    } finally {
      session.inFlight = false
    }
    const elapsed = Date.now() - started
    const nextDelay = Math.max(40, session.intervalMs - elapsed)
    this.scheduleNextFrame(session, nextDelay)
  }

  createMcpEndpoint(owner: AndroidControlOwner): BuiltinMcpEndpoint {
    return {
      createServer: () => createAndroidMcpServer(this, owner),
      close: async () => undefined
    }
  }
}
