import { MockUsePreferenceUtils } from '@test-mocks/renderer/usePreference'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import i18n from '@renderer/i18n/resolver'
import { ipcApi } from '@renderer/ipc'

import { AndroidEmulatorSettings } from '../AndroidEmulatorSettings'

vi.unmock('@cherrystudio/ui')
vi.mock('@renderer/ipc', () => ({ ipcApi: { request: vi.fn() }, useIpcOn: vi.fn() }))

describe('AndroidEmulatorSettings', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    MockUsePreferenceUtils.resetMocks()
    MockUsePreferenceUtils.setPreferenceValue('app.android.agent_control.enabled', false)
    MockUsePreferenceUtils.setPreferenceValue('app.android.sdk_path', '')
    MockUsePreferenceUtils.setPreferenceValue('app.android.adb_path', '')
    MockUsePreferenceUtils.setPreferenceValue('app.android.remote_endpoints', [])
    await i18n.changeLanguage('en-us')

    vi.mocked(ipcApi.request).mockImplementation((async (route: string) => {
      if (route === 'android.get_environment') {
        return {
          adbPath: null,
          adbSource: 'missing',
          emulatorPath: null,
          adbVersion: null,
          managedPlatformToolsInstalled: false,
          managedPlatformToolsDir: '/managed/platform-tools',
          sdkRoot: null,
          sdkManagerPath: null,
          avdManagerPath: null,
          javaAvailable: true,
          managedSdkDir: '/managed/sdk',
          recommendedSystemImage: 'system-images;android-35;google_apis;x86_64'
        }
      }
      if (route === 'android.list_devices') {
        return { devices: [], avds: [], remoteEndpoints: [] }
      }
      if (route === 'android.get_data_root') {
        return { root: null, effectiveRoot: '/app/default', requiresRestart: false }
      }
      if (route === 'file.select_folder') return '/data/android'
      if (route === 'android.set_data_root') {
        return { root: '/data/android', effectiveRoot: '/data/android', requiresRestart: true }
      }
      if (route === 'android.clear_data_root') {
        return { root: null, effectiveRoot: '/app/default', requiresRestart: false }
      }
      if (route === 'android.install_platform_tools') {
        return { adbPath: '/managed/platform-tools/adb', adbVersion: '1.0.41' }
      }
      if (route === 'android.connect_remote') {
        return {
          deviceId: '127.0.0.1:5555',
          connected: true,
          endpoint: { id: '127.0.0.1:5555', label: 'Redroid', host: '127.0.0.1', port: 5555 }
        }
      }
      return undefined
    }) as never)
  })

  afterEach(cleanup)

  it('toggles master agent control preference and installs platform-tools when ADB is missing', async () => {
    const user = userEvent.setup()
    render(<AndroidEmulatorSettings />)

    const toggle = screen.getByRole('switch', { name: 'Allow AI to control Android emulators' })
    expect(toggle).not.toBeChecked()
    await user.click(toggle)
    expect(MockUsePreferenceUtils.getPreferenceValue('app.android.agent_control.enabled')).toBe(true)

    const installBtn = await screen.findByRole('button', { name: 'Install platform-tools' })
    await user.click(installBtn)
    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.install_platform_tools')
    })
  })

  it('moves Android data to a directory chosen by the user', async () => {
    const user = userEvent.setup()
    render(<AndroidEmulatorSettings />)

    expect(await screen.findByText('/app/default')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Choose directory' }))

    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.set_data_root', { root: '/data/android' })
    })
    expect(screen.getByRole('status')).toHaveTextContent(/restart/iu)
  })

  it('saves custom SDK/ADB paths and connects remote ADB endpoints', async () => {
    const user = userEvent.setup()
    render(<AndroidEmulatorSettings />)

    await user.type(screen.getByPlaceholderText('/path/to/Android/Sdk'), '/Users/dev/Android/Sdk')
    await user.type(screen.getByPlaceholderText('/path/to/adb'), '/Users/dev/adb')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(MockUsePreferenceUtils.getPreferenceValue('app.android.sdk_path')).toBe('/Users/dev/Android/Sdk')
      expect(MockUsePreferenceUtils.getPreferenceValue('app.android.adb_path')).toBe('/Users/dev/adb')
    })

    await user.type(screen.getByPlaceholderText('Label (optional)'), 'Redroid')
    await user.click(screen.getByRole('button', { name: 'Connect' }))

    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.connect_remote', {
        host: '127.0.0.1',
        port: 5555,
        label: 'Redroid',
        save: true
      })
    })
  })

  it('installs SDK CLI and creates/deletes AVDs when SDK tools are available', async () => {
    const user = userEvent.setup()
    render(<AndroidEmulatorSettings />)

    await user.click(await screen.findByRole('button', { name: 'Install SDK CLI' }))
    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.install_cmdline_tools')
    })

    vi.mocked(ipcApi.request).mockImplementation((async (route: string) => {
      if (route === 'android.get_environment') {
        return {
          adbPath: '/sdk/adb',
          adbSource: 'managed',
          emulatorPath: '/sdk/emulator',
          adbVersion: '1.0.41',
          managedPlatformToolsInstalled: true,
          managedPlatformToolsDir: '/managed/platform-tools',
          sdkRoot: '/managed/sdk',
          sdkManagerPath: '/managed/sdk/cmdline-tools/latest/bin/sdkmanager',
          avdManagerPath: '/managed/sdk/cmdline-tools/latest/bin/avdmanager',
          javaAvailable: true,
          managedSdkDir: '/managed/sdk',
          recommendedSystemImage: 'system-images;android-35;google_apis;x86_64'
        }
      }
      if (route === 'android.list_devices') {
        return { devices: [], avds: [{ name: 'Pixel_8_API_35' }], remoteEndpoints: [] }
      }
      if (route === 'android.create_avd') {
        return { name: 'Test_AVD', created: true }
      }
      return undefined
    }) as never)

    await user.click(screen.getByRole('button', { name: 'Recheck' }))
    await user.type(await screen.findByPlaceholderText('AVD name (e.g. Pixel_8_API_35)'), 'Test_AVD')
    await user.click(screen.getByRole('button', { name: 'Create AVD' }))

    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.create_avd', {
        name: 'Test_AVD',
        systemImage: 'system-images;android-35;google_apis;x86_64',
        device: 'pixel_7'
      })
    })

    await user.click(screen.getByRole('button', { name: 'Delete AVD Pixel_8_API_35' }))
    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.delete_avd', { name: 'Pixel_8_API_35' })
    })

    await user.click(screen.getByRole('button', { name: 'One-Click Install & Setup' }))
    await waitFor(() => {
      expect(ipcApi.request).toHaveBeenCalledWith('android.setup_environment')
    })
  })

  // The first setup writes several gigabytes; saying so before the user starts
  // one is cheaper than failing a download halfway through.
  it('warns when the volume cannot hold a full Android setup', async () => {
    const base = vi.mocked(ipcApi.request).getMockImplementation() as
      | ((route: string, input: unknown) => unknown)
      | undefined
    vi.mocked(ipcApi.request).mockImplementation((async (route: string, input: unknown) => {
      if (route === 'android.get_storage_status') {
        return {
          root: '/app/default',
          freeBytes: 2 * 1024 ** 3,
          totalBytes: 100 * 1024 ** 3,
          recommendedBytes: 10 * 1024 ** 3,
          minimumBytes: 4 * 1024 ** 3,
          level: 'critical'
        }
      }
      return base?.(route, input)
    }) as never)

    render(<AndroidEmulatorSettings />)

    expect(await screen.findByText('Free space')).toBeInTheDocument()
    expect(await screen.findByText(/Only 2\.0 GB free/u)).toBeInTheDocument()
  })
})
