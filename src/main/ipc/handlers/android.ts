import { dialog } from 'electron'

import { application } from '@application'
import type { androidRequestSchemas } from '@shared/ipc/schemas/android'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const androidHandlers: IpcHandlersFor<typeof androidRequestSchemas> = {
  'android.get_environment': async () => application.get('AndroidEmulatorService').getEnvironmentStatus(),
  'android.install_platform_tools': async () => application.get('AndroidEmulatorService').installPlatformTools(),
  'android.install_cmdline_tools': async () => application.get('AndroidEmulatorService').installCmdlineTools(),
  'android.setup_environment': async () => application.get('AndroidEmulatorService').setupEnvironment(),
  'android.list_sdk_packages': async () => application.get('AndroidEmulatorService').listSdkPackages(),
  'android.install_sdk_packages': async ({ packages }) =>
    application.get('AndroidEmulatorService').installSdkPackages(packages),
  'android.create_avd': async ({ name, systemImage, device }) =>
    application.get('AndroidEmulatorService').createAvd(name, systemImage, device),
  'android.delete_avd': async ({ name }) => application.get('AndroidEmulatorService').deleteAvd(name),
  'android.list_devices': async () => application.get('AndroidEmulatorService').listDevicesAndAvds(),
  'android.start_avd': async ({ name, ...options }) =>
    application.get('AndroidEmulatorService').startAvd(name, options),
  'android.stop_emulator': async ({ deviceId }) => application.get('AndroidEmulatorService').stopEmulator(deviceId),
  'android.connect_remote': async ({ host, port, label, save }) =>
    application.get('AndroidEmulatorService').connectRemote(host, port, { label, save }),
  'android.disconnect_remote': async ({ host, port, removeSaved }) =>
    application.get('AndroidEmulatorService').disconnectRemote(host, port, removeSaved),
  'android.pick_apk_file': async (_input, { senderId }) => {
    const window = senderId ? application.get('WindowManager').getWindow(senderId) : undefined
    const dialogOptions: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'Android Package', extensions: ['apk'] }]
    }
    const result = window
      ? await dialog.showOpenDialog(window, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    return { path: result.canceled ? null : (result.filePaths[0] ?? null) }
  },
  'android.list_packages': async ({ deviceId, includeSystem }) =>
    application.get('AndroidEmulatorService').listPackagesDirect(deviceId, includeSystem),
  'android.install_apk': async ({ deviceId, apkPath, expectedSha256, allowDowngrade }) =>
    application.get('AndroidEmulatorService').installApkDirect(deviceId, apkPath, { expectedSha256, allowDowngrade }),
  'android.install_apk_url': async ({ deviceId, url, expectedSha256, allowDowngrade }) =>
    application
      .get('AndroidEmulatorService')
      .installApkFromUrlDirect(deviceId, url, { expectedSha256, allowDowngrade }),
  'android.launch_app': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').launchAppDirect(deviceId, packageName),
  'android.stop_app': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').stopAppDirect(deviceId, packageName),
  'android.clear_app_data': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').clearAppDataDirect(deviceId, packageName),
  'android.open_app_info': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').openAppInfoDirect(deviceId, packageName),
  'android.uninstall_app': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').uninstallAppDirect(deviceId, packageName),
  'android.send_tap': async ({ deviceId, x, y }) =>
    application.get('AndroidEmulatorService').sendTapDirect(deviceId, x, y),
  'android.send_long_press': async ({ deviceId, x, y, durationMs }) =>
    application.get('AndroidEmulatorService').sendLongPressDirect(deviceId, x, y, durationMs),
  'android.send_swipe': async ({ deviceId, fromX, fromY, toX, toY, durationMs }) =>
    application.get('AndroidEmulatorService').sendSwipeDirect(deviceId, fromX, fromY, toX, toY, durationMs),
  'android.send_text': async ({ deviceId, text }) =>
    application.get('AndroidEmulatorService').sendTextDirect(deviceId, text),
  'android.send_key': async ({ deviceId, key }) =>
    application.get('AndroidEmulatorService').sendKeyDirect(deviceId, key),
  'android.capture_screenshot': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').captureScreenshotDirect(deviceId),
  'android.start_stream': async ({ deviceId, viewerId, intervalMs }) =>
    application.get('AndroidEmulatorService').startStream(deviceId, viewerId, intervalMs),
  'android.stop_stream': async ({ deviceId, viewerId }) =>
    application.get('AndroidEmulatorService').stopStream(viewerId, deviceId),
  'android.set_stream_visibility': async ({ deviceId, viewerId, visible }) =>
    application.get('AndroidEmulatorService').setStreamVisibility(deviceId, viewerId, visible),
  'android.get_controls': async () => application.get('AndroidEmulatorService').getControls(),
  'android.stop_agent_control': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').stopAgentControl(deviceId),
  'android.resume_agent_control': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').resumeAgentControl(deviceId),
  'android.save_screenshot': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').saveScreenshotDirect(deviceId),
  'android.start_recording': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').startRecordingDirect(deviceId),
  'android.stop_recording': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').stopRecordingDirect(deviceId),
  'android.start_live_stream': async ({ deviceId, rtmpUrl }) =>
    application.get('AndroidEmulatorService').startLiveStreamDirect(deviceId, rtmpUrl),
  'android.stop_live_stream': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').stopLiveStreamDirect(deviceId),
  'android.get_media_status': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').getMediaStatusDirect(deviceId),
  'android.set_gps': async ({ deviceId, latitude, longitude, altitude }) =>
    application.get('AndroidEmulatorService').setGpsDirect(deviceId, latitude, longitude, altitude),
  'android.set_battery': async ({ deviceId, level, charging }) =>
    application.get('AndroidEmulatorService').setBatteryDirect(deviceId, level, charging),
  'android.reset_battery': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').resetBatteryDirect(deviceId),
  'android.set_network_profile': async ({ deviceId, speed, delay }) =>
    application.get('AndroidEmulatorService').setNetworkProfileDirect(deviceId, speed, delay),
  'android.set_http_proxy': async ({ deviceId, host, port }) =>
    application.get('AndroidEmulatorService').setHttpProxyDirect(deviceId, host, port),
  'android.set_sensor': async ({ deviceId, sensor, x, y, z }) =>
    application.get('AndroidEmulatorService').setSensorDirect(deviceId, sensor, x, y, z),
  'android.sync_clipboard': async ({ deviceId, text }) =>
    application.get('AndroidEmulatorService').syncClipboardDirect(deviceId, text),
  'android.list_shared_files': async ({ deviceId, remoteDir }) =>
    application.get('AndroidEmulatorService').listSharedFilesDirect(deviceId, remoteDir),
  'android.push_shared_file': async ({ deviceId, localPath }, { senderId }) => {
    let targetPath = localPath
    if (!targetPath) {
      const window = senderId ? application.get('WindowManager').getWindow(senderId) : undefined
      const dialogOptions: Electron.OpenDialogOptions = { properties: ['openFile'] }
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions)
      targetPath = result.canceled ? undefined : result.filePaths[0]
    }
    if (!targetPath) return { remotePath: null }
    return application.get('AndroidEmulatorService').pushSharedFileDirect(deviceId, targetPath)
  },
  'android.pull_shared_file': async ({ deviceId, remotePath }) =>
    application.get('AndroidEmulatorService').pullSharedFileDirect(deviceId, remotePath),
  'android.open_file': async ({ deviceId, remotePath, mimeType }) =>
    application.get('AndroidEmulatorService').openFileDirect(deviceId, remotePath, mimeType),
  'android.run_macro': async ({ deviceId, steps, repeat }) =>
    application.get('AndroidEmulatorService').runMacroDirect(deviceId, steps, repeat),
  'android.open_url_safe': async ({ deviceId, url, timeoutMs }) =>
    application.get('AndroidEmulatorService').openUrlSafeDirect(deviceId, url, { timeoutMs }),
  'android.get_url_guard': async () => application.get('AndroidEmulatorService').getUrlGuardStatus(),
  'android.stop_url_guard': async ({ deviceId }) =>
    application.get('AndroidEmulatorService').stopUrlGuardDirect(deviceId),
  'android.store_index': async ({ refresh, locale }) =>
    application.get('AndroidEmulatorService').getStoreIndex({ refresh, locale }),
  'android.store_install': async ({ deviceId, packageName }) =>
    application.get('AndroidEmulatorService').installFromStoreDirect(deviceId, packageName),
  'android.tunnel_probe': async () => application.get('AndroidEmulatorService').probeTunnel(),
  'android.tunnel_status': async () => application.get('AndroidEmulatorService').getTunnelStatus(),
  'android.tunnel_start': async ({ kind, upstreamPort, upstreamHost, ttlMs, remote }) =>
    application.get('AndroidEmulatorService').startTunnel({ kind, upstreamPort, upstreamHost, ttlMs, remote }),
  'android.tunnel_stop': async () => application.get('AndroidEmulatorService').stopTunnel()
}
