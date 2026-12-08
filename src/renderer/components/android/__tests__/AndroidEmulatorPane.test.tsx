import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import i18n from '@renderer/i18n/resolver'
import { ipcApi } from '@renderer/ipc'
import type { AndroidDeviceInfo } from '@shared/ipc/schemas/android'

import { AndroidEmulatorPane } from '../AndroidEmulatorPane'

const ipcListeners = vi.hoisted(() => new Map<string, (payload: unknown) => void>())

vi.unmock('@cherrystudio/ui')
vi.mock('@renderer/ipc', () => ({
  ipcApi: { request: vi.fn() },
  useIpcOn: (channel: string, handler: (payload: unknown) => void) => {
    ipcListeners.set(channel, handler)
  }
}))
vi.mock('@renderer/services/mainWindowNavigation', () => ({
  openSettingsTab: vi.fn()
}))

const ONLINE_DEVICE = {
  id: 'emulator-5554',
  state: 'device' as const,
  model: 'Pixel 8',
  isEmulator: true,
  isRemote: false,
  screenSize: { width: 1000, height: 2000 }
}

describe('AndroidEmulatorPane', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    ipcListeners.clear()
    await i18n.changeLanguage('en-us')

    vi.mocked(ipcApi.request).mockImplementation((async (route: string) => {
      if (route === 'android.get_environment') {
        return {
          adbPath: '/sdk/adb',
          adbSource: 'setting',
          emulatorPath: '/sdk/emulator',
          adbVersion: '1.0.41',
          managedPlatformToolsInstalled: false,
          managedPlatformToolsDir: '/managed',
          sdkRoot: '/sdk',
          sdkManagerPath: '/sdk/cmdline-tools/latest/bin/sdkmanager',
          avdManagerPath: '/sdk/cmdline-tools/latest/bin/avdmanager',
          javaAvailable: true,
          managedSdkDir: '/managed/sdk',
          recommendedSystemImage: 'system-images;android-35;google_apis;x86_64'
        }
      }
      if (route === 'android.list_devices') {
        return { devices: [ONLINE_DEVICE], avds: [], remoteEndpoints: [] }
      }
      if (route === 'android.get_controls') {
        return [{ deviceId: 'emulator-5554', ownerId: 'agent:1', label: 'Android Agent', status: 'active' }]
      }
      if (route === 'android.list_packages') {
        return [{ packageName: 'com.example.demo', isSystem: false }]
      }
      return undefined
    }) as never)
  })

  afterEach(cleanup)

  it('starts stream when active, maps pointer tap onto device resolution, sends text/keys, and stops AI control', async () => {
    const user = userEvent.setup()
    const { rerender, unmount } = render(<AndroidEmulatorPane active />)

    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.start_stream', {
        deviceId: 'emulator-5554',
        viewerId: expect.any(String)
      })
    })

    act(() => {
      ipcListeners.get('android.frame')?.({
        deviceId: 'emulator-5554',
        mimeType: 'image/png',
        dataBase64: 'ZmFrZQ==',
        width: 500,
        height: 1000,
        capturedAt: 123
      })
    })

    const screenImg = await screen.findByAltText('Pixel 8')
    Object.defineProperty(screenImg, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 250, height: 500, right: 250, bottom: 500 })
    })

    const dispatchPointer = (type: 'pointerdown' | 'pointerup', clientX: number, clientY: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY })
      Object.defineProperty(ev, 'pointerId', { value: 1 })
      act(() => {
        screenImg.dispatchEvent(ev)
      })
    }

    dispatchPointer('pointerdown', 125, 250)
    dispatchPointer('pointerup', 125, 250)
    expect(ipcApi.request).toHaveBeenCalledWith('android.send_tap', {
      deviceId: 'emulator-5554',
      x: 500,
      y: 1000
    })

    // Drag > 8px triggers swipe.
    dispatchPointer('pointerdown', 125, 400)
    dispatchPointer('pointerup', 125, 100)
    await waitFor(() =>
      expect(ipcApi.request).toHaveBeenCalledWith('android.send_swipe', {
        deviceId: 'emulator-5554',
        fromX: 500,
        fromY: 1600,
        toX: 500,
        toY: 400,
        durationMs: expect.any(Number)
      })
    )

    await user.type(screen.getByPlaceholderText('Type text into device...'), 'hello{Enter}')
    expect(ipcApi.request).toHaveBeenCalledWith('android.send_text', {
      deviceId: 'emulator-5554',
      text: 'hello'
    })

    await user.click(screen.getByRole('button', { name: 'Home' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.send_key', {
      deviceId: 'emulator-5554',
      key: 'HOME'
    })

    await user.click(screen.getByRole('button', { name: 'Stop AI Control' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.stop_agent_control', { deviceId: 'emulator-5554' })

    rerender(<AndroidEmulatorPane active={false} />)
    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.stop_stream', {
        deviceId: 'emulator-5554',
        viewerId: expect.any(String)
      })
    })
    unmount()
  })

  it('lays the live H.264 canvas over the still frame and keeps input on the image', async () => {
    const { container } = render(<AndroidEmulatorPane active />)
    await waitFor(() => expect(ipcApi.request).toHaveBeenCalledWith('android.start_stream', expect.anything()))

    act(() => {
      ipcListeners.get('android.frame')?.({
        deviceId: 'emulator-5554',
        mimeType: 'image/png',
        dataBase64: 'ZmFrZQ==',
        width: 500,
        height: 1000,
        capturedAt: 123
      })
    })

    const screenImg = await screen.findByAltText('Pixel 8')
    const canvas = container.querySelector<HTMLCanvasElement>('[data-ui="android-emulator.screen-video"]')!
    expect(canvas).not.toBeNull()
    // Snapshot mode: canvas stays out of the way and the still image is the visible frame.
    expect(canvas.className).toContain('hidden')
    expect(canvas.className).toContain('pointer-events-none')
    expect(screenImg.className).not.toContain('invisible')

    act(() => {
      ipcListeners.get('android.stream_mode')?.({
        deviceId: 'emulator-5554',
        mode: 'video',
        width: 720,
        height: 1600
      })
    })
    expect(canvas.className).not.toContain('hidden')
    // The still image stays hit-testable in video mode: it owns pointer, wheel and key handlers.
    await waitFor(() => expect(screenImg.className).toContain('opacity-0'))
    expect(screenImg.className).not.toContain('invisible')
    expect(screenImg.className).not.toContain('pointer-events-none')

    act(() => {
      ipcListeners.get('android.stream_mode')?.({
        deviceId: 'emulator-5554',
        mode: 'snapshot',
        width: 0,
        height: 0
      })
    })
    await waitFor(() => expect(canvas.className).toContain('hidden'))
    expect(screenImg.className).not.toContain('opacity-0')
  })

  it('installs dropped APK files and manages installed apps in drawer', async () => {
    const user = userEvent.setup()
    const fileApi = window.api.file as typeof window.api.file & { getPathForFile: (file: File) => string }
    fileApi.getPathForFile = vi.fn(() => 'C:/apks/demo.apk')

    const { container } = render(<AndroidEmulatorPane active />)
    await waitFor(() => expect(ipcApi.request).toHaveBeenCalledWith('android.list_devices'))

    const viewport = container.querySelector('[data-ui="android-emulator.pane"] > div:nth-child(3)')!
    const apkFile = new File(['apk'], 'demo.apk', { type: 'application/vnd.android.package-archive' })
    fireEvent.drop(viewport, { dataTransfer: { files: [apkFile] } })

    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.install_apk', {
        deviceId: 'emulator-5554',
        apkPath: 'C:/apks/demo.apk'
      })
    })

    await user.click(screen.getByRole('button', { name: 'Installed apps' }))
    const launchBtn = await screen.findByRole('button', { name: 'Launch com.example.demo' })
    await user.click(launchBtn)
    expect(ipcApi.request).toHaveBeenCalledWith('android.launch_app', {
      deviceId: 'emulator-5554',
      packageName: 'com.example.demo'
    })

    await user.click(screen.getByRole('button', { name: 'Clear data for com.example.demo' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.clear_app_data', {
      deviceId: 'emulator-5554',
      packageName: 'com.example.demo'
    })

    await user.click(screen.getByRole('button', { name: 'App info for com.example.demo' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.open_app_info', {
      deviceId: 'emulator-5554',
      packageName: 'com.example.demo'
    })

    await user.click(screen.getByRole('button', { name: 'Install from URL' }))
    await user.type(screen.getByPlaceholderText('https://example.com/app.apk'), 'https://example.com/test.apk{Enter}')
    expect(ipcApi.request).toHaveBeenCalledWith('android.install_apk_url', {
      deviceId: 'emulator-5554',
      url: 'https://example.com/test.apk'
    })
  })

  it('supports long-press, mouse-wheel scroll, and direct keyboard input on the screen', async () => {
    render(<AndroidEmulatorPane active />)
    await waitFor(() => expect(ipcApi.request).toHaveBeenCalledWith('android.start_stream', expect.anything()))

    act(() => {
      ipcListeners.get('android.frame')?.({
        deviceId: 'emulator-5554',
        mimeType: 'image/jpeg',
        dataBase64: 'ZmFrZQ==',
        width: 540,
        height: 1080,
        capturedAt: 456
      })
    })

    const screenImg = await screen.findByAltText('Pixel 8')
    Object.defineProperty(screenImg, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 250, height: 500, right: 250, bottom: 500 })
    })

    let fakeNow = 1000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)
    const down = new MouseEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 125,
      clientY: 250
    })
    Object.defineProperty(down, 'pointerId', { value: 1 })
    act(() => {
      screenImg.dispatchEvent(down)
    })

    fakeNow = 1600 // 600ms hold -> long press
    const up = new MouseEvent('pointerup', { bubbles: true, cancelable: true, button: 0, clientX: 126, clientY: 250 })
    Object.defineProperty(up, 'pointerId', { value: 1 })
    act(() => {
      screenImg.dispatchEvent(up)
    })

    // Gestures now go through the bounded input queue, so they are dispatched on a microtask
    // after the pointer event rather than inline.
    await waitFor(() =>
      expect(ipcApi.request).toHaveBeenCalledWith('android.send_long_press', {
        deviceId: 'emulator-5554',
        x: 500,
        y: 1000,
        durationMs: 600
      })
    )

    fakeNow = 3000
    fireEvent.wheel(screenImg, { clientX: 125, clientY: 250, deltaY: 120 })
    await waitFor(() =>
      expect(ipcApi.request).toHaveBeenCalledWith('android.send_swipe', {
        deviceId: 'emulator-5554',
        fromX: 500,
        fromY: 1000,
        toX: 500,
        toY: 760,
        durationMs: 160
      })
    )
    nowSpy.mockRestore()

    fireEvent.keyDown(screenImg, { key: 'a' })
    // Keys go through the bounded input queue too, so they land a microtask after the event.
    await waitFor(() =>
      expect(ipcApi.request).toHaveBeenCalledWith('android.send_text', {
        deviceId: 'emulator-5554',
        text: 'a'
      })
    )

    fireEvent.keyDown(screenImg, { key: 'Backspace' })
    await waitFor(() =>
      expect(ipcApi.request).toHaveBeenCalledWith('android.send_key', {
        deviceId: 'emulator-5554',
        key: 'DEL'
      })
    )
  })

  it('supports gaming keymap overlay and toolbox actions (GPS, macro, screenshot)', async () => {
    const user = userEvent.setup()
    render(<AndroidEmulatorPane active />)
    await waitFor(() => expect(ipcApi.request).toHaveBeenCalledWith('android.start_stream', expect.anything()))

    act(() => {
      ipcListeners.get('android.frame')?.({
        deviceId: 'emulator-5554',
        mimeType: 'image/jpeg',
        dataBase64: 'ZmFrZQ==',
        width: 540,
        height: 1080,
        capturedAt: 789
      })
    })

    const screenImg = await screen.findByAltText('Pixel 8')

    // Enable gaming keymap overlay and press 'q' (mapped to 0.74, 0.78 on 1000x2000 -> 740, 1560).
    await user.click(screen.getByRole('button', { name: 'Gaming keymap' }))
    fireEvent.keyDown(screenImg, { key: 'q' })
    expect(ipcApi.request).toHaveBeenCalledWith('android.send_tap', {
      deviceId: 'emulator-5554',
      x: 740,
      y: 1560
    })

    // Open toolbox drawer -> create & run a macro, apply GPS, and save screenshot.
    await user.click(screen.getByRole('button', { name: 'Emulator toolbox' }))
    await user.type(screen.getByPlaceholderText('Macro name'), 'Farm')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await user.click(screen.getByRole('button', { name: 'Run macro Farm' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.run_macro', {
      deviceId: 'emulator-5554',
      repeat: 1,
      steps: [
        { type: 'tap', x: 540, y: 960 },
        { type: 'wait', ms: 500 }
      ]
    })

    await user.click(screen.getByRole('radio', { name: 'Media & Files' }))
    await user.click(screen.getByRole('button', { name: 'Save PNG' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.save_screenshot', { deviceId: 'emulator-5554' })

    // Volume keys and arbitrary aspect ratio / drag-resize handle
    await user.click(screen.getByRole('button', { name: 'Volume up' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.send_key', {
      deviceId: 'emulator-5554',
      key: 'VOLUME_UP'
    })
    await user.click(screen.getByRole('button', { name: 'Toggle free aspect ratio' }))
    // The surface fills its resized box, but keeps `object-contain`: stretching
    // the device screen would put every tap coordinate in the wrong place.
    expect(screenImg.className).toContain('h-full w-full')
    expect(screenImg.className).toContain('object-contain')
  })

  // `!online` covers three situations, and only one of them is "no device".
  // Telling the owner of an unauthorized phone to start an AVD sends them down
  // the wrong path.
  it('explains an unauthorized device instead of claiming no device is online', async () => {
    overrideDevices([{ ...ONLINE_DEVICE, state: 'unauthorized' }], [])
    render(<AndroidEmulatorPane active />)

    expect(await screen.findByText('Device Not Authorized')).toBeInTheDocument()
    expect(screen.getByText(/Approve the USB debugging prompt/u)).toBeInTheDocument()
    expect(screen.queryByText('No Online Device')).toBeNull()
  })

  it('explains an offline device separately from a missing one', async () => {
    overrideDevices([{ ...ONLINE_DEVICE, state: 'offline' }], [])
    render(<AndroidEmulatorPane active />)

    expect(await screen.findByText('Device Offline')).toBeInTheDocument()
    expect(screen.queryByText('Device Not Authorized')).toBeNull()
  })

  it('disconnects and forgets a saved remote endpoint', async () => {
    overrideDevices([], [{ id: 'saved-1', label: 'Pixel over USB', host: '127.0.0.1', port: 5555 }])
    const user = userEvent.setup()
    render(<AndroidEmulatorPane active />)

    await user.click(await screen.findByRole('button', { name: 'Remove saved endpoint' }))
    expect(ipcApi.request).toHaveBeenCalledWith('android.disconnect_remote', {
      host: '127.0.0.1',
      port: 5555,
      removeSaved: true
    })
  })

  // The first setup downloads gigabytes; the user should learn the volume is
  // too small before it starts, not after a half-finished download.
  it('warns about insufficient disk space before the first setup', async () => {
    const base = vi.mocked(ipcApi.request).getMockImplementation() as
      | ((route: string, input: unknown) => unknown)
      | undefined
    const environment = (base?.('android.get_environment', undefined) ?? {}) as Record<string, unknown>
    vi.mocked(ipcApi.request).mockImplementation((async (route: string, input: unknown) => {
      if (route === 'android.get_environment') return { ...environment, adbPath: null, adbSource: 'missing' }
      if (route === 'android.get_storage_status') {
        return {
          root: '/data',
          freeBytes: 2 * 1024 ** 3,
          totalBytes: 100 * 1024 ** 3,
          recommendedBytes: 10 * 1024 ** 3,
          minimumBytes: 4 * 1024 ** 3,
          level: 'critical'
        }
      }
      return base?.(route, input)
    }) as never)

    render(<AndroidEmulatorPane active />)

    expect(await screen.findByText(/Low disk space/u)).toBeInTheDocument()
  })
})

/**
 * Swap only the device list while keeping the default environment/packages
 * responses, so each test states just the situation it cares about.
 */
function overrideDevices(
  devices: AndroidDeviceInfo[],
  remoteEndpoints: Array<{ id: string; label: string; host: string; port: number }>
) {
  const base = vi.mocked(ipcApi.request).getMockImplementation() as
    | ((route: string, input: unknown) => unknown)
    | undefined
  vi.mocked(ipcApi.request).mockImplementation((async (route: string, input: unknown) => {
    if (route === 'android.list_devices') return { devices, avds: [], remoteEndpoints }
    return base?.(route, input)
  }) as never)
}
