import { mkdir } from 'node:fs/promises'
import path from 'node:path'

import { application } from '@application'
import type { AndroidDeviceFile, AndroidNetworkProfile, AndroidSensorType } from '@shared/ipc/schemas/android'

import { execBinaryText } from '../adb/adbClient'

export const ANDROID_SHARED_DIR = '/sdcard/Download/CherryShared'

export function validateRemotePath(remotePath: string): string {
  const trimmed = remotePath.trim().replace(/\\/g, '/')
  if (!trimmed.startsWith('/') || trimmed.includes('..') || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid Android remote path: ${remotePath}`)
  }
  return trimmed
}

export function parseLsOutput(stdout: string, baseDir: string): AndroidDeviceFile[] {
  const cleanDir = baseDir.endsWith('/') ? baseDir.slice(0, -1) : baseDir
  const entries: AndroidDeviceFile[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('total ')) continue
    // Match standard Android toybox/toolbox `ls -la` lines:
    // drwxrwx--- 2 root everybody 4096 2026-12-06 10:00 subdir
    // -rw-rw---- 1 root everybody 12345 2026-12-06 10:00 file.apk
    const match = /^([dl\-cbps])[^\s]+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/.exec(line)
    if (!match) continue
    const [, kind, sizeStr, rawName] = match
    const name = rawName.split(' -> ')[0].trim()
    if (!name || name === '.' || name === '..') continue
    const isDirectory = kind === 'd'
    entries.push({
      name,
      path: `${cleanDir}/${name}`,
      isDirectory,
      size: isDirectory ? undefined : Number(sizeStr)
    })
  }
  return entries
}

export async function setGpsLocation(
  adbPath: string,
  deviceId: string,
  latitude: number,
  longitude: number,
  altitude?: number,
  signal?: AbortSignal
): Promise<void> {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new Error('Latitude must be between -90 and 90')
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new Error('Longitude must be between -180 and 180')
  }
  const args = ['-s', deviceId, 'emu', 'geo', 'fix', String(longitude), String(latitude)]
  if (altitude !== undefined && Number.isFinite(altitude)) {
    args.push(String(altitude))
  }
  await execBinaryText(adbPath, args, { timeoutMs: 8_000, signal })
}

export async function setBatteryState(
  adbPath: string,
  deviceId: string,
  level: number,
  charging: boolean,
  signal?: AbortSignal
): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(level)))
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'battery', 'set', 'level', String(clamped)], {
    timeoutMs: 8_000,
    signal
  })
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'battery', 'set', 'ac', charging ? '1' : '0'], {
    timeoutMs: 8_000,
    signal
  })
  await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'dumpsys', 'battery', 'set', 'status', charging ? '2' : '3'],
    { timeoutMs: 8_000, signal }
  )
}

export async function resetBatteryState(adbPath: string, deviceId: string, signal?: AbortSignal): Promise<void> {
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'battery', 'reset'], {
    timeoutMs: 8_000,
    signal
  })
}

export async function setNetworkProfile(
  adbPath: string,
  deviceId: string,
  speed: AndroidNetworkProfile,
  delay: string = 'none',
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(adbPath, ['-s', deviceId, 'emu', 'network', 'speed', speed], {
    timeoutMs: 8_000,
    signal
  })
  await execBinaryText(adbPath, ['-s', deviceId, 'emu', 'network', 'delay', delay], {
    timeoutMs: 8_000,
    signal
  })
}

export async function setHttpProxy(
  adbPath: string,
  deviceId: string,
  host?: string,
  port?: number,
  signal?: AbortSignal
): Promise<void> {
  const cleanHost = host?.trim()
  if (!cleanHost) {
    await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'settings', 'put', 'global', 'http_proxy', ':0'], {
      timeoutMs: 8_000,
      signal
    })
    return
  }
  if (/[\s/\\;|&$`<>]/.test(cleanHost)) {
    throw new Error('Invalid proxy host')
  }
  const targetPort = port ?? 8888
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error('Invalid proxy port')
  }
  await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'settings', 'put', 'global', 'http_proxy', `${cleanHost}:${targetPort}`],
    { timeoutMs: 8_000, signal }
  )
}

export async function setSensorValue(
  adbPath: string,
  deviceId: string,
  sensor: AndroidSensorType,
  x: number,
  y: number,
  z: number,
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(adbPath, ['-s', deviceId, 'emu', 'sensor', 'set', sensor, `${x}:${y}:${z}`], {
    timeoutMs: 8_000,
    signal
  })
}

export async function syncClipboardToDevice(
  adbPath: string,
  deviceId: string,
  text: string,
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'cmd', 'clipboard', 'set', 'text', text], {
    timeoutMs: 8_000,
    signal
  })
}

export async function listDeviceFiles(
  adbPath: string,
  deviceId: string,
  remoteDir: string = ANDROID_SHARED_DIR,
  signal?: AbortSignal
): Promise<AndroidDeviceFile[]> {
  const safeDir = validateRemotePath(remoteDir)
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'mkdir', '-p', safeDir], {
    timeoutMs: 8_000,
    signal
  })
  const { stdout } = await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'ls', '-la', safeDir], {
    timeoutMs: 8_000,
    signal
  })
  return parseLsOutput(stdout, safeDir)
}

export async function pushToSharedFolder(
  adbPath: string,
  deviceId: string,
  localPath: string,
  signal?: AbortSignal
): Promise<string> {
  const fileName = path.basename(localPath)
  const remotePath = `${ANDROID_SHARED_DIR}/${fileName}`
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'mkdir', '-p', ANDROID_SHARED_DIR], {
    timeoutMs: 8_000,
    signal
  })
  await execBinaryText(adbPath, ['-s', deviceId, 'push', localPath, remotePath], {
    timeoutMs: 60_000,
    signal
  })
  return remotePath
}

export async function pullFromSharedFolder(
  adbPath: string,
  deviceId: string,
  remotePath: string,
  signal?: AbortSignal
): Promise<string> {
  const safeRemote = validateRemotePath(remotePath)
  const sharedDir = path.join(application.getPath('feature.android.temp'), 'shared')
  await mkdir(sharedDir, { recursive: true })
  const localPath = path.join(sharedDir, path.basename(safeRemote))
  await execBinaryText(adbPath, ['-s', deviceId, 'pull', safeRemote, localPath], {
    timeoutMs: 60_000,
    signal
  })
  return localPath
}
