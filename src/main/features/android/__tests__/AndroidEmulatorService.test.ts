import { MockApplicationUtils } from '@test-mocks/main/application'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { BaseService } from '@main/core/lifecycle'
import { androidHandlers } from '@main/ipc/handlers/android'
import { IpcRouter } from '@main/ipc/IpcRouter'
import { androidRequestSchemas } from '@shared/ipc/schemas/android'

import type * as AndroidActionsModule from '../actions/androidActions'
import type * as AdbClientModule from '../adb/adbClient'
import { AndroidEmulatorService } from '../AndroidEmulatorService'
import type * as SdkManagerModule from '../sdk/sdkManager'

const mocks = vi.hoisted(() => ({
  execBinaryText: vi.fn(),
  captureScreenFrame: vi.fn(),
  dumpUiHierarchy: vi.fn(),
  sendTap: vi.fn(),
  resolveAndroidBinaries: vi.fn(),
  installManagedJdk: vi.fn(),
  installManagedCmdlineTools: vi.fn(),
  listInstalledSdkPackages: vi.fn(),
  installSdkPackages: vi.fn(),
  createAndroidAvd: vi.fn(),
  spawnDetachedEmulator: vi.fn(),
  openScrcpy: vi.fn(),
  broadcast: vi.fn()
}))

vi.mock('../stream/scrcpyVideoSession', () => ({
  ScrcpyVideoSession: { open: mocks.openScrcpy }
}))

vi.mock('../adb/adbLocator', () => ({
  resolveAndroidBinaries: mocks.resolveAndroidBinaries,
  installManagedPlatformTools: vi.fn()
}))

vi.mock('../sdk/sdkManager', async (original) => ({
  ...(await original<typeof SdkManagerModule>()),
  installManagedJdk: mocks.installManagedJdk,
  installManagedCmdlineTools: mocks.installManagedCmdlineTools,
  listInstalledSdkPackages: mocks.listInstalledSdkPackages,
  installSdkPackages: mocks.installSdkPackages,
  createAndroidAvd: mocks.createAndroidAvd
}))

vi.mock('../adb/adbClient', async (original) => ({
  ...(await original<typeof AdbClientModule>()),
  execBinaryText: mocks.execBinaryText,
  spawnDetachedEmulator: mocks.spawnDetachedEmulator
}))

vi.mock('../observation/screenCapture', () => ({
  captureScreenFrame: mocks.captureScreenFrame
}))

vi.mock('../observation/uiHierarchy', () => ({
  dumpUiHierarchy: mocks.dumpUiHierarchy
}))

vi.mock('../actions/androidActions', async (original) => ({
  ...(await original<typeof AndroidActionsModule>()),
  sendTap: mocks.sendTap
}))

const OWNER = { ownerId: 'topic:1', label: 'Test Chat' }

describe('AndroidEmulatorService & IPC contract', () => {
  let service: AndroidEmulatorService

  beforeEach(() => {
    vi.clearAllMocks()
    BaseService.resetInstances()
    MockApplicationUtils.resetServices()
    MockMainPreferenceServiceUtils.resetMocks()
    MockMainPreferenceServiceUtils.setPreferenceValue('app.android.agent_control.enabled', true)
    MockMainPreferenceServiceUtils.setPreferenceValue('app.android.remote_endpoints', [])

    mocks.resolveAndroidBinaries.mockResolvedValue({
      adbPath: '/sdk/platform-tools/adb',
      adbSource: 'setting',
      emulatorPath: '/sdk/emulator/emulator',
      managedPlatformToolsInstalled: false,
      managedPlatformToolsDir: '/managed/platform-tools',
      sdkRoot: '/sdk',
      sdkManagerPath: '/sdk/cmdline-tools/latest/bin/sdkmanager',
      avdManagerPath: '/sdk/cmdline-tools/latest/bin/avdmanager',
      javaPath: '/jdk/bin/java',
      managedSdkDir: '/managed/sdk'
    })
    mocks.execBinaryText.mockResolvedValue({ stdout: '', stderr: '' })
    mocks.captureScreenFrame.mockResolvedValue({
      mimeType: 'image/png',
      dataBase64: 'ZmFrZQ==',
      width: 540,
      height: 1200,
      deviceWidth: 1080,
      deviceHeight: 2400,
      capturedAt: 1000
    })
    mocks.dumpUiHierarchy.mockResolvedValue({
      elements: [
        {
          elementId: 'e1',
          className: 'android.widget.Button',
          text: 'Open',
          clickable: true,
          editable: false,
          scrollable: false,
          checked: false,
          enabled: true,
          focused: false,
          bounds: { x1: 100, y1: 200, x2: 300, y2: 400, cx: 200, cy: 300 }
        }
      ],
      outline: '[e1] Button text="Open"',
      truncated: false
    })
    mocks.sendTap.mockResolvedValue(undefined)
    mocks.spawnDetachedEmulator.mockResolvedValue(undefined)

    service = new AndroidEmulatorService()
    MockApplicationUtils.setService('AndroidEmulatorService', service)
    MockApplicationUtils.setService('IpcApiService', { broadcast: mocks.broadcast })
  })

  it('observes UI, taps by elementId or scaled pixel coordinates, and invalidates stale snapshots', async () => {
    const obs = await service.observeDevice(OWNER, 'emulator-5554')
    expect(obs.snapshotId).toBeTruthy()
    expect(obs.deviceWidth).toBe(1080)

    await service.actOnDevice(OWNER, {
      deviceId: 'emulator-5554',
      action: 'tap',
      snapshotId: obs.snapshotId,
      elementId: 'e1'
    })
    expect(mocks.sendTap).toHaveBeenLastCalledWith(
      '/sdk/platform-tools/adb',
      'emulator-5554',
      200,
      300,
      expect.anything()
    )

    // Image is 540x1200 while device is 1080x2400 -> pixel (250, 500) scales 2x to (500, 1000).
    await service.actOnDevice(OWNER, {
      deviceId: 'emulator-5554',
      action: 'tap',
      x: 250,
      y: 500
    })
    expect(mocks.sendTap).toHaveBeenLastCalledWith(
      '/sdk/platform-tools/adb',
      'emulator-5554',
      500,
      1000,
      expect.anything()
    )

    // Stale snapshotId is rejected.
    await expect(
      service.actOnDevice(OWNER, {
        deviceId: 'emulator-5554',
        action: 'tap',
        snapshotId: 'stale-id',
        elementId: 'e1'
      })
    ).rejects.toThrow(/stale/i)

    // Action failure invalidates the active snapshot.
    mocks.sendTap.mockRejectedValueOnce(new Error('device offline'))
    await expect(
      service.actOnDevice(OWNER, {
        deviceId: 'emulator-5554',
        action: 'tap',
        snapshotId: obs.snapshotId,
        elementId: 'e1'
      })
    ).rejects.toThrow('device offline')
    await expect(
      service.actOnDevice(OWNER, {
        deviceId: 'emulator-5554',
        action: 'tap',
        snapshotId: obs.snapshotId,
        elementId: 'e1'
      })
    ).rejects.toThrow(/missing or stale/i)
  })

  it('enforces sticky user stop and preference disablement', async () => {
    await service.observeDevice(OWNER, 'emulator-5554')
    service.stopAgentControl('emulator-5554')
    expect(service.getControls()).toEqual([
      { deviceId: 'emulator-5554', ownerId: 'topic:1', label: 'Test Chat', status: 'stopped' }
    ])

    await expect(service.observeDevice(OWNER, 'emulator-5554')).rejects.toThrow(/stopped AI control/i)

    service.resumeAgentControl('emulator-5554')
    await expect(service.observeDevice(OWNER, 'emulator-5554')).resolves.toMatchObject({ deviceId: 'emulator-5554' })

    MockMainPreferenceServiceUtils.setPreferenceValue('app.android.agent_control.enabled', false)
    await expect(service.observeDevice(OWNER, 'emulator-5554')).rejects.toThrow(/disabled in Settings/i)
  })

  it('connects/disconnects remote ADB endpoints and validates IPC route inputs', async () => {
    const router = new IpcRouter(androidRequestSchemas, androidHandlers)
    const dispatch = (route: string, input?: unknown) => router.dispatch(route, input, { senderId: null })

    mocks.execBinaryText.mockResolvedValueOnce({ stdout: 'connected to 10.0.0.5:5555', stderr: '' })
    const res = await dispatch('android.connect_remote', {
      host: '10.0.0.5',
      port: 5555,
      label: 'Redroid',
      save: true
    })
    expect(res).toMatchObject({ deviceId: '10.0.0.5:5555', connected: true })
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('app.android.remote_endpoints')).toEqual([
      { id: '10.0.0.5:5555', label: 'Redroid', host: '10.0.0.5', port: 5555 }
    ])

    await expect(
      dispatch('android.launch_app', { deviceId: '10.0.0.5:5555', packageName: 'bad;cmd' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED'
    })

    await dispatch('android.disconnect_remote', { host: '10.0.0.5', port: 5555, removeSaved: true })
    expect(MockMainPreferenceServiceUtils.getPreferenceValue('app.android.remote_endpoints')).toEqual([])
  })

  it('orchestrates one-click setupEnvironment for missing JDK, cmdline-tools, SDK packages, and default AVD', async () => {
    const emptyEnv = {
      adbPath: null,
      adbSource: 'missing',
      emulatorPath: null,
      managedPlatformToolsInstalled: false,
      managedPlatformToolsDir: '/managed/platform-tools',
      sdkRoot: null,
      sdkManagerPath: null,
      avdManagerPath: null,
      javaPath: null,
      managedSdkDir: '/managed/sdk'
    }
    const readyEnv = {
      ...emptyEnv,
      adbPath: '/managed/sdk/platform-tools/adb',
      adbSource: 'managed',
      emulatorPath: '/managed/sdk/emulator/emulator',
      sdkRoot: '/managed/sdk',
      sdkManagerPath: '/managed/sdk/cmdline-tools/latest/bin/sdkmanager',
      avdManagerPath: '/managed/sdk/cmdline-tools/latest/bin/avdmanager',
      javaPath: '/managed/jdk/bin/java'
    }
    mocks.resolveAndroidBinaries
      .mockResolvedValueOnce(emptyEnv)
      .mockResolvedValueOnce({ ...emptyEnv, javaPath: '/managed/jdk/bin/java' })
      .mockResolvedValue(readyEnv)
    mocks.installManagedJdk.mockResolvedValue('/managed/jdk/bin/java')
    mocks.installManagedCmdlineTools.mockResolvedValue({
      sdkRoot: '/managed/sdk',
      sdkManagerPath: readyEnv.sdkManagerPath,
      avdManagerPath: readyEnv.avdManagerPath
    })
    mocks.listInstalledSdkPackages.mockResolvedValue([])
    mocks.installSdkPackages.mockResolvedValue({ installed: ['platform-tools'], output: 'done' })
    mocks.createAndroidAvd.mockResolvedValue({ name: 'Cherry_Pixel_API_35', created: true })

    const res = await service.setupEnvironment()
    expect(mocks.installManagedJdk).toHaveBeenCalledTimes(1)
    expect(mocks.installManagedCmdlineTools).toHaveBeenCalledWith('/managed/sdk', undefined)
    expect(mocks.installSdkPackages).toHaveBeenCalledTimes(1)
    expect(mocks.createAndroidAvd).toHaveBeenCalledWith(
      readyEnv.avdManagerPath,
      '/managed/sdk',
      expect.objectContaining({ name: 'Cherry_Pixel_API_35' }),
      '/managed/jdk/bin/java',
      undefined
    )
    expect(res.defaultAvdName).toBe('Cherry_Pixel_API_35')
    expect(mocks.broadcast).toHaveBeenCalledWith(
      'android.setup_progress',
      expect.objectContaining({ step: 'done', percent: 100 })
    )
  })

  it('surfaces emulator spawn failures instead of reporting a started AVD', async () => {
    mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
      if (args[0] === '-list-avds') return { stdout: 'Pixel_Test\n', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    mocks.spawnDetachedEmulator.mockRejectedValueOnce(new Error('Failed to execute "emulator": spawn ENOENT'))

    await expect(service.startAvd('Pixel_Test')).rejects.toThrow(/Failed to launch Android emulator "Pixel_Test"/)
  })

  it('answers with pendingBoot while the guest boots and broadcasts when it appears', async () => {
    vi.useFakeTimers()
    try {
      let deviceOnline = false
      mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
        if (args[0] === '-list-avds') return { stdout: 'Pixel_Slow\n', stderr: '' }
        if (args[0] === 'devices') {
          const listed = deviceOnline
            ? 'List of devices attached\nemulator-5554\tdevice transport_id:1'
            : 'List of devices attached\n'
          return { stdout: listed, stderr: '' }
        }
        return { stdout: '', stderr: '' }
      })

      const started = service.startAvd('Pixel_Slow')
      await vi.advanceTimersByTimeAsync(21_000)
      await expect(started).resolves.toEqual({ started: true, pendingBoot: true })

      deviceOnline = true
      await vi.advanceTimersByTimeAsync(4_000)
      expect(mocks.broadcast).toHaveBeenCalledWith(
        'android.devices_changed',
        expect.objectContaining({
          devices: expect.arrayContaining([expect.objectContaining({ id: 'emulator-5554', state: 'device' })])
        })
      )
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('launches the AVD windowless by default and asks the renderer to open the Android pane', async () => {
    vi.useFakeTimers()
    try {
      let listedOnce = false
      mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
        if (args[0] === '-list-avds') return { stdout: 'Pixel_Embedded\n', stderr: '' }
        if (args[0] === 'devices') {
          const listed = listedOnce
            ? 'List of devices attached\nemulator-5554\tdevice transport_id:1'
            : 'List of devices attached\n'
          listedOnce = true
          return { stdout: listed, stderr: '' }
        }
        if (args.includes('sys.boot_completed')) return { stdout: '1\n', stderr: '' }
        return { stdout: '', stderr: '' }
      })

      const started = service.startAvd('Pixel_Embedded')
      await vi.advanceTimersByTimeAsync(3_000)
      await expect(started).resolves.toEqual({ deviceId: 'emulator-5554', started: true, bootCompleted: true })
      expect(mocks.spawnDetachedEmulator).toHaveBeenCalledWith(
        expect.any(String),
        expect.arrayContaining(['-no-window']),
        expect.anything()
      )
      expect(mocks.broadcast).toHaveBeenCalledWith('android.pane.open_requested', { deviceId: 'emulator-5554' })
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('keeps the emulator window when the caller explicitly opts out of headless', async () => {
    vi.useFakeTimers()
    try {
      mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
        if (args[0] === '-list-avds') return { stdout: 'Pixel_Windowed\n', stderr: '' }
        if (args[0] === 'devices') return { stdout: 'List of devices attached\n', stderr: '' }
        return { stdout: '', stderr: '' }
      })

      const started = service.startAvd('Pixel_Windowed', { headless: false })
      await vi.advanceTimersByTimeAsync(21_000)
      await expect(started).resolves.toEqual({ started: true, pendingBoot: true })
      const spawnArgs = mocks.spawnDetachedEmulator.mock.calls.at(-1)?.[1] as string[]
      expect(spawnArgs).not.toContain('-no-window')
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('reports bootCompleted only after the guest sets sys.boot_completed', async () => {
    vi.useFakeTimers()
    try {
      let listedOnce = false
      mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
        if (args[0] === '-list-avds') return { stdout: 'Pixel_Ready\n', stderr: '' }
        if (args[0] === 'devices') {
          const listed = listedOnce
            ? 'List of devices attached\nemulator-5554\tdevice transport_id:1'
            : 'List of devices attached\n'
          listedOnce = true
          return { stdout: listed, stderr: '' }
        }
        if (args.includes('sys.boot_completed')) return { stdout: '1\n', stderr: '' }
        return { stdout: '', stderr: '' }
      })

      const started = service.startAvd('Pixel_Ready')
      await vi.advanceTimersByTimeAsync(3_000)
      await expect(started).resolves.toEqual({ deviceId: 'emulator-5554', started: true, bootCompleted: true })
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('keeps watching in the background when the device is online but not booted', async () => {
    vi.useFakeTimers()
    try {
      let booted = false
      let listedOnce = false
      mocks.execBinaryText.mockImplementation(async (_binary: string, args: readonly string[]) => {
        if (args[0] === '-list-avds') return { stdout: 'Pixel_Late\n', stderr: '' }
        if (args[0] === 'devices') {
          const listed = listedOnce
            ? 'List of devices attached\nemulator-5554\tdevice transport_id:1'
            : 'List of devices attached\n'
          listedOnce = true
          return { stdout: listed, stderr: '' }
        }
        if (args.includes('sys.boot_completed')) return { stdout: booted ? '1\n' : '0\n', stderr: '' }
        return { stdout: '', stderr: '' }
      })

      const started = service.startAvd('Pixel_Late')
      await vi.advanceTimersByTimeAsync(70_000)
      await expect(started).resolves.toEqual({ deviceId: 'emulator-5554', started: true, pendingBoot: true })

      const broadcastsBefore = mocks.broadcast.mock.calls.length
      booted = true
      await vi.advanceTimersByTimeAsync(4_000)
      expect(mocks.broadcast.mock.calls.length).toBeGreaterThan(broadcastsBefore)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })

  it('detaches the abort listener after a macro wait step finishes', async () => {
    const removeSpy = vi.spyOn(AbortSignal.prototype, 'removeEventListener')
    try {
      const result = await service.runMacro(OWNER, 'emulator-5554', [{ type: 'wait', ms: 60 }])
      expect(result).toEqual({ executedSteps: 1 })
      expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    } finally {
      removeSpy.mockRestore()
    }
  })

  describe('stream transport', () => {
    const packet = {
      deviceId: 'emulator-5554',
      kind: 'data' as const,
      keyframe: true,
      pts: 4200,
      data: new Uint8Array([0, 0, 0, 1, 0x65])
    }

    function collectPackets(broadcast: { mock: { calls: unknown[][] } }): { epoch: number; seq: number }[] {
      return broadcast.mock.calls
        .filter(([channel]) => channel === 'android.video_packet')
        .map(([, value]) => value as { epoch: number; seq: number })
    }

    function fakeScrcpySession() {
      let handlers: { onPacket: (value: unknown) => void; onFailure: (error: Error) => void } | null = null
      return {
        session: {
          size: { width: 720, height: 1600 },
          hasControl: true,
          on: vi.fn((next: typeof handlers) => {
            handlers = next
          }),
          stop: vi.fn(async () => undefined),
          setDeviceSize: vi.fn(),
          tap: vi.fn(async () => true),
          longPress: vi.fn(async () => true),
          swipe: vi.fn(async () => true),
          text: vi.fn(async () => true),
          key: vi.fn(async () => true),
          requestKeyFrame: vi.fn(async () => true),
          emitPacket: () => handlers?.onPacket(packet),
          fail: (error: Error) => handlers?.onFailure(error)
        }
      }
    }

    it('relays H.264 packets to the viewer and closes scrcpy when the last viewer leaves', async () => {
      const { session } = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValue(session)

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'video', width: 720, height: 1600 })
        )
      )

      session.emitPacket()
      expect(mocks.broadcast).toHaveBeenCalledWith(
        'android.video_packet',
        expect.objectContaining({ ...packet, epoch: 1, seq: 0 })
      )

      service.stopStream('viewer-1')
      await vi.waitFor(() => expect(session.stop).toHaveBeenCalled())
    })

    it('stamps every packet with the session epoch and a monotonic sequence', async () => {
      const { session } = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValue(session)

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'video' })
        )
      )

      session.emitPacket()
      session.emitPacket()
      session.emitPacket()

      const packets = mocks.broadcast.mock.calls
        .filter(([channel]) => channel === 'android.video_packet')
        .map(([, value]) => value as { epoch: number; seq: number })
      expect(packets.map((p) => p.seq)).toEqual([0, 1, 2])
      expect(new Set(packets.map((p) => p.epoch)).size).toBe(1)

      service.stopStream('viewer-1')
    })

    it('gives a restarted session a new epoch so old packets cannot be mistaken for new ones', async () => {
      const first = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValueOnce(first.session)

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'video' })
        )
      )
      first.session.emitPacket()
      const firstPackets = collectPackets(mocks.broadcast)
      const firstEpoch = firstPackets[0]?.epoch ?? -1

      service.stopStream('viewer-1')

      const second = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValueOnce(second.session)
      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast.mock.calls.filter(([channel]) => channel === 'android.stream_mode')).toHaveLength(2)
      )
      second.session.emitPacket()
      const lastPacket = collectPackets(mocks.broadcast).at(-1)

      expect(lastPacket?.epoch).toBeGreaterThan(firstEpoch)
      expect(lastPacket?.seq).toBe(0)

      service.stopStream('viewer-1')
    })

    it('stops relaying when no viewer is visible and asks for a keyframe on resume', async () => {
      const { session } = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValue(session)

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'video' })
        )
      )
      mocks.broadcast.mockClear()

      expect(service.setStreamVisibility('emulator-5554', 'viewer-1', false)).toEqual({ paused: true })
      session.emitPacket()
      expect(collectPackets(mocks.broadcast)).toHaveLength(0)
      // The control socket stays up: a paused session is still interactive.
      expect(session.stop).not.toHaveBeenCalled()

      expect(service.setStreamVisibility('emulator-5554', 'viewer-1', true)).toEqual({ paused: false })
      expect(session.requestKeyFrame).toHaveBeenCalled()
      session.emitPacket()
      expect(collectPackets(mocks.broadcast)).toHaveLength(1)

      service.stopStream('viewer-1')
    })

    it('keeps relaying while at least one viewer is visible', async () => {
      const { session } = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValue(session)

      service.startStream('emulator-5554', 'viewer-1')
      service.startStream('emulator-5554', 'viewer-2')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'video' })
        )
      )
      mocks.broadcast.mockClear()

      expect(service.setStreamVisibility('emulator-5554', 'viewer-1', false)).toEqual({ paused: false })
      session.emitPacket()
      expect(collectPackets(mocks.broadcast)).toHaveLength(1)

      service.stopStream('viewer-1', 'emulator-5554')
      service.stopStream('viewer-2', 'emulator-5554')
    })

    it('falls back to snapshot polling when the scrcpy session cannot start', async () => {
      mocks.openScrcpy.mockRejectedValue(new Error('device does not support app_process'))

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ deviceId: 'emulator-5554', mode: 'snapshot', width: 0, height: 0 })
        )
      )
      // The JPEG safety net keeps painting after the fallback.
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.frame',
          expect.objectContaining({ deviceId: 'emulator-5554' })
        )
      )

      service.stopStream('viewer-1')
    })

    it('drops back to snapshot polling when the device side dies mid-stream', async () => {
      const { session } = fakeScrcpySession()
      mocks.openScrcpy.mockResolvedValue(session)

      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith('android.stream_mode', expect.objectContaining({ mode: 'video' }))
      )

      mocks.broadcast.mockClear()
      session.fail(new Error('server exited'))
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith(
          'android.stream_mode',
          expect.objectContaining({ mode: 'snapshot' })
        )
      )
      expect(session.stop).toHaveBeenCalled()

      service.stopStream('viewer-1')
    })
  })

  describe('scrcpy control fast path', () => {
    function fakeControlSession() {
      let handlers: { onPacket: (value: unknown) => void; onFailure: (error: Error) => void } | null = null
      return {
        size: { width: 720, height: 1600 },
        hasControl: true,
        on: vi.fn((next: typeof handlers) => {
          handlers = next
        }),
        stop: vi.fn(async () => undefined),
        setDeviceSize: vi.fn(),
        tap: vi.fn(async () => true),
        longPress: vi.fn(async () => true),
        swipe: vi.fn(async () => true),
        text: vi.fn(async () => true),
        key: vi.fn(async () => true)
      }
    }

    async function startVideoSession() {
      const session = fakeControlSession()
      mocks.openScrcpy.mockResolvedValue(session)
      service.startStream('emulator-5554', 'viewer-1')
      await vi.waitFor(() =>
        expect(mocks.broadcast).toHaveBeenCalledWith('android.stream_mode', expect.objectContaining({ mode: 'video' }))
      )
      return session
    }

    it('injects taps over the control socket instead of shelling out to adb', async () => {
      const session = await startVideoSession()
      mocks.execBinaryText.mockClear()

      await service.sendTapDirect('emulator-5554', 540, 1200)

      expect(session.tap).toHaveBeenCalledWith(540, 1200)
      expect(mocks.sendTap).not.toHaveBeenCalled()
      expect(mocks.execBinaryText).not.toHaveBeenCalled()
      service.stopStream('viewer-1')
    })

    it('falls back to adb input when the control socket refuses the gesture', async () => {
      const session = await startVideoSession()
      session.tap.mockResolvedValue(false)

      await service.sendTapDirect('emulator-5554', 540, 1200)

      expect(mocks.sendTap).toHaveBeenCalledWith('/sdk/platform-tools/adb', 'emulator-5554', 540, 1200, undefined)
      service.stopStream('viewer-1')
    })

    it('sends swipes, text and key events over the control socket', async () => {
      const session = await startVideoSession()
      mocks.execBinaryText.mockClear()

      await service.sendSwipeDirect('emulator-5554', 100, 200, 100, 900, 300)
      await service.sendTextDirect('emulator-5554', 'hi there')
      await service.sendKeyDirect('emulator-5554', 'BACK')

      expect(session.swipe).toHaveBeenCalledWith(100, 200, 100, 900, 300)
      expect(session.text).toHaveBeenCalledWith('hi there')
      expect(session.key).toHaveBeenCalledWith('BACK')
      expect(mocks.execBinaryText).not.toHaveBeenCalled()
      service.stopStream('viewer-1')
    })

    it('hands the captured device size to the session so pointer coordinates can be rescaled', async () => {
      const session = await startVideoSession()

      await vi.waitFor(() => expect(session.setDeviceSize).toHaveBeenCalledWith(1080, 2400))
      service.stopStream('viewer-1')
    })
  })
})
