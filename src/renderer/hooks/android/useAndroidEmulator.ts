import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'

import { ipcApi, useIpcOn } from '@renderer/ipc'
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
  AndroidSensorType,
  AndroidSetupProgress
} from '@shared/ipc/schemas/android'
import type { AndroidStorageStatus } from '@shared/ipc/schemas/androidStorage'

export interface UseAndroidEmulatorOptions {
  active: boolean
}

export function useAndroidEmulator({ active }: UseAndroidEmulatorOptions) {
  const viewerId = useId()
  const [environment, setEnvironment] = useState<AndroidEnvironmentStatus | null>(null)
  const [devices, setDevices] = useState<AndroidDeviceInfo[]>([])
  const [avds, setAvds] = useState<AndroidAvdInfo[]>([])
  const [remoteEndpoints, setRemoteEndpoints] = useState<AndroidRemoteEndpoint[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('')
  const [frame, setFrame] = useState<AndroidFrame | null>(null)
  const [packages, setPackages] = useState<AndroidPackageInfo[]>([])
  const [controls, setControls] = useState<AndroidControlState[]>([])
  const [loading, setLoading] = useState(false)
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [setupProgress, setSetupProgress] = useState<AndroidSetupProgress | null>(null)
  const [mediaStatus, setMediaStatus] = useState<AndroidMediaStatus>({ recording: false, liveStreaming: false })
  const [sharedFiles, setSharedFiles] = useState<AndroidDeviceFile[]>([])
  const [lastSavedPath, setLastSavedPath] = useState<string | null>(null)
  const [storageStatus, setStorageStatus] = useState<AndroidStorageStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const selectedDevice = useMemo(
    () =>
      devices.find((d) => d.id === selectedDeviceId) ?? devices.find((d) => d.state === 'device') ?? devices[0] ?? null,
    [devices, selectedDeviceId]
  )
  const activeDeviceId = selectedDevice?.id ?? ''

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [env, list, ctrl, storage] = await Promise.all([
        ipcApi.request('android.get_environment'),
        ipcApi.request('android.list_devices'),
        ipcApi.request('android.get_controls'),
        // A full first-time setup writes gigabytes; the pane warns before the
        // user starts one on a volume that cannot hold it.
        ipcApi.request('android.get_storage_status')
      ])
      if (!mountedRef.current) return
      setEnvironment(env)
      setDevices(list.devices)
      setAvds(list.avds)
      setRemoteEndpoints(list.remoteEndpoints)
      setControls(ctrl)
      if (storage) setStorageStatus(storage)
      setSelectedDeviceId((prev) => {
        if (prev && list.devices.some((d) => d.id === prev)) return prev
        return list.devices.find((d) => d.state === 'device')?.id ?? list.devices[0]?.id ?? ''
      })
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useIpcOn('android.devices_changed', (payload) => {
    setDevices(payload.devices)
    setAvds(payload.avds)
    setSelectedDeviceId((prev) => {
      if (prev && payload.devices.some((d) => d.id === prev)) return prev
      return payload.devices.find((d) => d.state === 'device')?.id ?? payload.devices[0]?.id ?? ''
    })
  })

  useIpcOn('android.controls_changed', (nextControls) => {
    setControls(nextControls)
  })

  useIpcOn('android.setup_progress', (progress) => {
    setSetupProgress(progress)
  })

  useIpcOn('android.frame', (incoming) => {
    if (!active || incoming.deviceId !== activeDeviceId) return
    setFrame(incoming)
  })

  // A frame belongs to the device that produced it. Keeping it across a device
  // switch would render another device's screen as if it were live; keeping it
  // across an offline transition would freeze the last picture with no hint
  // that it is stale.
  useEffect(() => {
    setFrame(null)
  }, [activeDeviceId])

  useEffect(() => {
    if (selectedDevice?.state !== 'device') setFrame(null)
  }, [selectedDevice?.state])

  useEffect(() => {
    if (!active || !activeDeviceId || selectedDevice?.state !== 'device') {
      return
    }
    void ipcApi.request('android.start_stream', { deviceId: activeDeviceId, viewerId })
    return () => {
      void ipcApi.request('android.stop_stream', { deviceId: activeDeviceId, viewerId })
    }
  }, [active, activeDeviceId, selectedDevice?.state, viewerId])

  const clearError = useCallback(() => setError(null), [])

  const runAction = useCallback(async <T>(label: string, fn: () => Promise<T>): Promise<T | undefined> => {
    setBusyMessage(label)
    setError(null)
    try {
      return await fn()
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      return undefined
    } finally {
      if (mountedRef.current) setBusyMessage(null)
    }
  }, [])

  const installPlatformTools = useCallback(
    () =>
      runAction('install_platform_tools', async () => {
        await ipcApi.request('android.install_platform_tools')
        await refresh()
      }),
    [refresh, runAction]
  )

  const setupEnvironment = useCallback(
    () =>
      runAction('setup_environment', async () => {
        await ipcApi.request('android.setup_environment')
        await refresh()
      }),
    [refresh, runAction]
  )

  const startAvd = useCallback(
    (name: string, options?: AndroidAvdLaunchOptions) =>
      runAction('start_avd', async () => {
        const res = await ipcApi.request('android.start_avd', { name, ...options })
        await refresh()
        if (res.deviceId) setSelectedDeviceId(res.deviceId)
        return res
      }),
    [refresh, runAction]
  )

  const stopEmulator = useCallback(
    (deviceId = activeDeviceId) =>
      runAction('stop_emulator', async () => {
        if (!deviceId) return
        await ipcApi.request('android.stop_emulator', { deviceId })
        setFrame(null)
        await refresh()
      }),
    [activeDeviceId, refresh, runAction]
  )

  const connectRemote = useCallback(
    (host: string, port: number, label?: string, save = true) =>
      runAction('connect_remote', async () => {
        const res = await ipcApi.request('android.connect_remote', { host, port, label, save })
        await refresh()
        setSelectedDeviceId(res.deviceId)
        return res
      }),
    [refresh, runAction]
  )

  const disconnectRemote = useCallback(
    (host: string, port: number, removeSaved = false) =>
      runAction('disconnect_remote', async () => {
        await ipcApi.request('android.disconnect_remote', { host, port, removeSaved })
        await refresh()
      }),
    [refresh, runAction]
  )

  const loadPackages = useCallback(
    async (includeSystem = false) => {
      if (!activeDeviceId) return []
      try {
        const list = await ipcApi.request('android.list_packages', { deviceId: activeDeviceId, includeSystem })
        if (mountedRef.current) setPackages(list)
        return list
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
        return []
      }
    },
    [activeDeviceId]
  )

  const installApk = useCallback(
    (apkPath: string) =>
      runAction('install_apk', async () => {
        if (!activeDeviceId) return
        const res = await ipcApi.request('android.install_apk', { deviceId: activeDeviceId, apkPath })
        await loadPackages()
        return res
      }),
    [activeDeviceId, loadPackages, runAction]
  )

  const pickAndInstallApk = useCallback(async () => {
    if (!activeDeviceId) return
    const picked = await ipcApi.request('android.pick_apk_file')
    if (!picked.path) return
    await installApk(picked.path)
  }, [activeDeviceId, installApk])

  const installApkFromUrl = useCallback(
    (url: string) =>
      runAction('install_apk_url', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.install_apk_url', { deviceId: activeDeviceId, url })
        await loadPackages()
      }),
    [activeDeviceId, loadPackages, runAction]
  )

  const launchApp = useCallback(
    (packageName: string) =>
      runAction('launch_app', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.launch_app', { deviceId: activeDeviceId, packageName })
      }),
    [activeDeviceId, runAction]
  )

  const stopApp = useCallback(
    (packageName: string) =>
      runAction('stop_app', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.stop_app', { deviceId: activeDeviceId, packageName })
      }),
    [activeDeviceId, runAction]
  )

  const clearAppData = useCallback(
    (packageName: string) =>
      runAction('clear_app_data', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.clear_app_data', { deviceId: activeDeviceId, packageName })
      }),
    [activeDeviceId, runAction]
  )

  const openAppInfo = useCallback(
    (packageName: string) =>
      runAction('open_app_info', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.open_app_info', { deviceId: activeDeviceId, packageName })
      }),
    [activeDeviceId, runAction]
  )

  const uninstallApp = useCallback(
    (packageName: string) =>
      runAction('uninstall_app', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.uninstall_app', { deviceId: activeDeviceId, packageName })
        await loadPackages()
      }),
    [activeDeviceId, loadPackages, runAction]
  )

  const sendTap = useCallback(
    async (x: number, y: number) => {
      if (!activeDeviceId) return
      try {
        await ipcApi.request('android.send_tap', { deviceId: activeDeviceId, x, y })
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activeDeviceId]
  )

  const sendLongPress = useCallback(
    async (x: number, y: number, durationMs = 600) => {
      if (!activeDeviceId) return
      try {
        await ipcApi.request('android.send_long_press', { deviceId: activeDeviceId, x, y, durationMs })
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activeDeviceId]
  )

  const sendSwipe = useCallback(
    async (fromX: number, fromY: number, toX: number, toY: number, durationMs = 250) => {
      if (!activeDeviceId) return
      try {
        await ipcApi.request('android.send_swipe', {
          deviceId: activeDeviceId,
          fromX,
          fromY,
          toX,
          toY,
          durationMs
        })
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activeDeviceId]
  )

  const sendText = useCallback(
    async (text: string) => {
      if (!activeDeviceId || !text) return
      try {
        await ipcApi.request('android.send_text', { deviceId: activeDeviceId, text })
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activeDeviceId]
  )

  const sendKey = useCallback(
    async (key: AndroidKeyCode) => {
      if (!activeDeviceId) return
      try {
        await ipcApi.request('android.send_key', { deviceId: activeDeviceId, key })
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
      }
    },
    [activeDeviceId]
  )

  const captureScreenshot = useCallback(async () => {
    if (!activeDeviceId) return
    try {
      const next = await ipcApi.request('android.capture_screenshot', { deviceId: activeDeviceId })
      if (mountedRef.current) setFrame(next)
    } catch (cause) {
      if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [activeDeviceId])

  const stopAgentControl = useCallback(async () => {
    if (!activeDeviceId) return
    await ipcApi.request('android.stop_agent_control', { deviceId: activeDeviceId })
  }, [activeDeviceId])

  const resumeAgentControl = useCallback(async () => {
    if (!activeDeviceId) return
    await ipcApi.request('android.resume_agent_control', { deviceId: activeDeviceId })
  }, [activeDeviceId])

  const refreshMediaStatus = useCallback(async () => {
    if (!activeDeviceId) return
    try {
      const next = await ipcApi.request('android.get_media_status', { deviceId: activeDeviceId })
      if (mountedRef.current && next) setMediaStatus(next)
    } catch {
      // ignore
    }
  }, [activeDeviceId])

  const saveScreenshot = useCallback(
    () =>
      runAction('save_screenshot', async () => {
        if (!activeDeviceId) return null
        const res = await ipcApi.request('android.save_screenshot', { deviceId: activeDeviceId })
        if (mountedRef.current) setLastSavedPath(res.path)
        return res.path
      }),
    [activeDeviceId, runAction]
  )

  const startRecording = useCallback(
    () =>
      runAction('start_recording', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.start_recording', { deviceId: activeDeviceId })
        await refreshMediaStatus()
      }),
    [activeDeviceId, refreshMediaStatus, runAction]
  )

  const stopRecording = useCallback(
    () =>
      runAction('stop_recording', async () => {
        if (!activeDeviceId) return null
        const res = await ipcApi.request('android.stop_recording', { deviceId: activeDeviceId })
        if (mountedRef.current && res.path) setLastSavedPath(res.path)
        await refreshMediaStatus()
        return res.path
      }),
    [activeDeviceId, refreshMediaStatus, runAction]
  )

  const startLiveStream = useCallback(
    (rtmpUrl: string) =>
      runAction('start_live_stream', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.start_live_stream', { deviceId: activeDeviceId, rtmpUrl })
        await refreshMediaStatus()
      }),
    [activeDeviceId, refreshMediaStatus, runAction]
  )

  const stopLiveStream = useCallback(async () => {
    if (!activeDeviceId) return
    await ipcApi.request('android.stop_live_stream', { deviceId: activeDeviceId })
    await refreshMediaStatus()
  }, [activeDeviceId, refreshMediaStatus])

  const setGps = useCallback(
    (latitude: number, longitude: number, altitude?: number) =>
      runAction('set_gps', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.set_gps', { deviceId: activeDeviceId, latitude, longitude, altitude })
      }),
    [activeDeviceId, runAction]
  )

  const setBattery = useCallback(
    (level: number, charging: boolean) =>
      runAction('set_battery', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.set_battery', { deviceId: activeDeviceId, level, charging })
      }),
    [activeDeviceId, runAction]
  )

  const resetBattery = useCallback(
    () =>
      runAction('reset_battery', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.reset_battery', { deviceId: activeDeviceId })
      }),
    [activeDeviceId, runAction]
  )

  const setNetworkProfile = useCallback(
    (speed: AndroidNetworkProfile, delay?: 'none' | 'lte' | 'hsdpa' | 'umts' | 'edge' | 'gprs' | 'gsm') =>
      runAction('set_network_profile', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.set_network_profile', { deviceId: activeDeviceId, speed, delay })
      }),
    [activeDeviceId, runAction]
  )

  const setHttpProxy = useCallback(
    (host?: string, port?: number) =>
      runAction('set_http_proxy', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.set_http_proxy', { deviceId: activeDeviceId, host, port })
      }),
    [activeDeviceId, runAction]
  )

  const setSensor = useCallback(
    (sensor: AndroidSensorType, x: number, y: number, z: number) =>
      runAction('set_sensor', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.set_sensor', { deviceId: activeDeviceId, sensor, x, y, z })
      }),
    [activeDeviceId, runAction]
  )

  const syncClipboard = useCallback(
    (text: string) =>
      runAction('sync_clipboard', async () => {
        if (!activeDeviceId) return
        await ipcApi.request('android.sync_clipboard', { deviceId: activeDeviceId, text })
      }),
    [activeDeviceId, runAction]
  )

  const loadSharedFiles = useCallback(
    async (remoteDir?: string) => {
      if (!activeDeviceId) return []
      try {
        const list = await ipcApi.request('android.list_shared_files', { deviceId: activeDeviceId, remoteDir })
        if (mountedRef.current && Array.isArray(list)) setSharedFiles(list)
        return list ?? []
      } catch (cause) {
        if (mountedRef.current) setError(cause instanceof Error ? cause.message : String(cause))
        return []
      }
    },
    [activeDeviceId]
  )

  const pushSharedFile = useCallback(
    (localPath?: string) =>
      runAction('push_shared_file', async () => {
        if (!activeDeviceId) return null
        const res = await ipcApi.request('android.push_shared_file', { deviceId: activeDeviceId, localPath })
        if (res.remotePath) await loadSharedFiles()
        return res.remotePath
      }),
    [activeDeviceId, loadSharedFiles, runAction]
  )

  const pullSharedFile = useCallback(
    (remotePath: string) =>
      runAction('pull_shared_file', async () => {
        if (!activeDeviceId) return null
        const res = await ipcApi.request('android.pull_shared_file', { deviceId: activeDeviceId, remotePath })
        if (mountedRef.current) setLastSavedPath(res.localPath)
        return res.localPath
      }),
    [activeDeviceId, runAction]
  )

  const runMacro = useCallback(
    (steps: AndroidMacroStep[], repeat = 1) =>
      runAction('run_macro', async () => {
        if (!activeDeviceId) return null
        return ipcApi.request('android.run_macro', { deviceId: activeDeviceId, steps, repeat })
      }),
    [activeDeviceId, runAction]
  )

  const activeControl = useMemo(
    () => controls.find((c) => c.deviceId === activeDeviceId) ?? null,
    [controls, activeDeviceId]
  )

  return {
    environment,
    devices,
    avds,
    remoteEndpoints,
    selectedDeviceId: activeDeviceId,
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
    installPlatformTools,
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
  }
}
