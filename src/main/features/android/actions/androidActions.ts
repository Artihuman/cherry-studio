import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'

import { net } from 'electron'

import { application } from '@application'
import type { AndroidKeyCode, AndroidPackageInfo } from '@shared/ipc/schemas/android'

import { execBinaryText, validateApkPath } from '../adb/adbClient'

const ANDROID_KEY_CODES: Record<AndroidKeyCode, string> = {
  HOME: 'KEYCODE_HOME',
  BACK: 'KEYCODE_BACK',
  ENTER: 'KEYCODE_ENTER',
  DEL: 'KEYCODE_DEL',
  APP_SWITCH: 'KEYCODE_APP_SWITCH',
  VOLUME_UP: 'KEYCODE_VOLUME_UP',
  VOLUME_DOWN: 'KEYCODE_VOLUME_DOWN',
  POWER: 'KEYCODE_POWER',
  MENU: 'KEYCODE_MENU',
  // Used by the CJK route: put the text on the device clipboard, then paste it into whatever
  // editor has focus. `input keyevent 279` is the documented shell equivalent.
  PASTE: 'KEYCODE_PASTE'
}

const PACKAGE_NAME_RE = /^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/

export function validatePackageName(packageName: string): string {
  const trimmed = packageName.trim()
  if (!PACKAGE_NAME_RE.test(trimmed)) {
    throw new Error(`Invalid Android package name: ${packageName}`)
  }
  return trimmed
}

/**
 * Encode printable ASCII text for `adb shell input text`. Non-ASCII characters are rejected here so
 * callers can route them through ADBKeyboard or report an explicit constraint.
 */
export function encodeAdbAsciiText(text: string): string {
  if (!text) throw new Error('Text cannot be empty')
  if (/[^\x20-\x7e]/.test(text)) {
    throw new Error('NON_ASCII_TEXT')
  }
  return text.replace(/([\\'"`$&|;<>()*?!~[\]{}])/g, '\\$1').replace(/ /g, '%s')
}

export async function sendTap(
  adbPath: string,
  deviceId: string,
  x: number,
  y: number,
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))],
    {
      signal
    }
  )
}

export async function sendLongPress(
  adbPath: string,
  deviceId: string,
  x: number,
  y: number,
  durationMs = 800,
  signal?: AbortSignal
): Promise<void> {
  const rx = String(Math.round(x))
  const ry = String(Math.round(y))
  await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'input', 'swipe', rx, ry, rx, ry, String(Math.round(durationMs))],
    { signal }
  )
}

export async function sendSwipe(
  adbPath: string,
  deviceId: string,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  durationMs = 300,
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(
    adbPath,
    [
      '-s',
      deviceId,
      'shell',
      'input',
      'swipe',
      String(Math.round(fromX)),
      String(Math.round(fromY)),
      String(Math.round(toX)),
      String(Math.round(toY)),
      String(Math.round(durationMs))
    ],
    { signal }
  )
}

export async function sendText(adbPath: string, deviceId: string, text: string, signal?: AbortSignal): Promise<void> {
  try {
    const encoded = encodeAdbAsciiText(text)
    await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'input', 'text', encoded], { signal })
    return
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'NON_ASCII_TEXT') {
      throw error
    }
  }

  // Fallback for CJK/Unicode when ADBKeyboard is installed on the target emulator.
  const b64 = Buffer.from(text, 'utf8').toString('base64')
  const broadcast = await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'am', 'broadcast', '-a', 'ADB_INPUT_B64', '--es', 'msg', b64],
    { signal }
  )
  if (!broadcast.stdout.includes('result=-1') && !broadcast.stdout.includes('Broadcast completed: result=0')) {
    throw new Error('Non-ASCII text input requires ADBKeyboard installed on the emulator')
  }
  if (broadcast.stdout.includes('result=0')) {
    throw new Error(
      'Non-ASCII text input requires ADBKeyboard enabled on the emulator (only ASCII is supported natively by adb input text)'
    )
  }
}

export async function sendKeyEvent(
  adbPath: string,
  deviceId: string,
  key: AndroidKeyCode,
  signal?: AbortSignal
): Promise<void> {
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'input', 'keyevent', ANDROID_KEY_CODES[key]], { signal })
}

export async function listPackages(
  adbPath: string,
  deviceId: string,
  includeSystem = false,
  signal?: AbortSignal
): Promise<AndroidPackageInfo[]> {
  const thirdPartyResult = await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'pm', 'list', 'packages', '-3'], {
    signal
  })
  const thirdParty = new Set(parsePackageList(thirdPartyResult.stdout))
  if (!includeSystem) {
    return [...thirdParty].sort().map((packageName) => ({ packageName, isSystem: false }))
  }
  const allResult = await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'pm', 'list', 'packages'], { signal })
  return parsePackageList(allResult.stdout)
    .sort()
    .map((packageName) => ({ packageName, isSystem: !thirdParty.has(packageName) }))
}

export function parsePackageList(stdout: string): string[] {
  const packages: string[] = []
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('package:')) continue
    const name = line.slice('package:'.length).trim()
    if (PACKAGE_NAME_RE.test(name)) packages.push(name)
  }
  return packages
}

export async function installApk(
  adbPath: string,
  deviceId: string,
  apkPath: string,
  signal?: AbortSignal
): Promise<{ apkPath: string; output: string }> {
  const resolved = validateApkPath(apkPath)
  const result = await execBinaryText(adbPath, ['-s', deviceId, 'install', '-r', resolved], {
    timeoutMs: 120_000,
    signal
  })
  const output = `${result.stdout}\n${result.stderr}`.trim()
  if (!output.includes('Success')) {
    throw new Error(output || 'APK installation failed')
  }
  return { apkPath: resolved, output }
}

export async function uninstallApp(
  adbPath: string,
  deviceId: string,
  packageName: string,
  signal?: AbortSignal
): Promise<string> {
  const pkg = validatePackageName(packageName)
  const result = await execBinaryText(adbPath, ['-s', deviceId, 'uninstall', pkg], { timeoutMs: 60_000, signal })
  const output = `${result.stdout}\n${result.stderr}`.trim()
  if (!output.includes('Success')) {
    throw new Error(output || `Failed to uninstall ${pkg}`)
  }
  return output
}

export async function launchApp(
  adbPath: string,
  deviceId: string,
  packageName: string,
  signal?: AbortSignal
): Promise<void> {
  const pkg = validatePackageName(packageName)
  // Resolve main launcher activity first; fall back to monkey when package metadata omits it.
  const resolved = await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'cmd', 'package', 'resolve-activity', '--brief', pkg],
    { signal }
  ).catch(() => ({ stdout: '', stderr: '' }))
  const componentLine = resolved.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.includes('/') && !line.startsWith('priority='))
  if (componentLine) {
    await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'am', 'start', '-n', componentLine], { signal })
    return
  }
  await execBinaryText(
    adbPath,
    ['-s', deviceId, 'shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'],
    { signal }
  )
}

export async function stopApp(
  adbPath: string,
  deviceId: string,
  packageName: string,
  signal?: AbortSignal
): Promise<void> {
  const pkg = validatePackageName(packageName)
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'am', 'force-stop', pkg], { signal })
}

export async function clearAppData(
  adbPath: string,
  deviceId: string,
  packageName: string,
  signal?: AbortSignal
): Promise<void> {
  const pkg = validatePackageName(packageName)
  await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'pm', 'clear', pkg], { signal })
}

export async function openAppInfo(
  adbPath: string,
  deviceId: string,
  packageName: string,
  signal?: AbortSignal
): Promise<void> {
  const pkg = validatePackageName(packageName)
  await execBinaryText(
    adbPath,
    [
      '-s',
      deviceId,
      'shell',
      'am',
      'start',
      '-a',
      'android.settings.APPLICATION_DETAILS_SETTINGS',
      '-d',
      `package:${pkg}`
    ],
    { signal }
  )
}

export async function installApkFromUrl(
  adbPath: string,
  deviceId: string,
  rawUrl: string,
  signal?: AbortSignal
): Promise<{ apkPath: string; output: string }> {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// or https:// APK URLs are supported')
  }
  const tempParent = application.getPath('feature.android.temp')
  await mkdir(tempParent, { recursive: true })
  const stageDir = await mkdtemp(path.join(tempParent, 'apk-url-'))
  const fileName = path.basename(parsed.pathname).toLowerCase().endsWith('.apk')
    ? path.basename(parsed.pathname)
    : 'download.apk'
  const localApk = path.join(stageDir, fileName)
  try {
    const response = await net.fetch(parsed.toString(), { signal })
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download APK (HTTP ${response.status})`)
    }
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>),
      createWriteStream(localApk)
    )
    return await installApk(adbPath, deviceId, localApk, signal)
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function pushFile(
  adbPath: string,
  deviceId: string,
  localPath: string,
  remotePath: string,
  signal?: AbortSignal
): Promise<string> {
  const resolved = path.resolve(localPath.trim())
  const result = await execBinaryText(adbPath, ['-s', deviceId, 'push', resolved, remotePath], {
    timeoutMs: 120_000,
    signal
  })
  return `${result.stdout}\n${result.stderr}`.trim()
}

export async function pullFile(
  adbPath: string,
  deviceId: string,
  remotePath: string,
  localPath: string,
  signal?: AbortSignal
): Promise<string> {
  const resolved = path.resolve(localPath.trim())
  const result = await execBinaryText(adbPath, ['-s', deviceId, 'pull', remotePath, resolved], {
    timeoutMs: 120_000,
    signal
  })
  return `${result.stdout}\n${result.stderr}`.trim()
}

export async function runDeviceShell(
  adbPath: string,
  deviceId: string,
  command: string,
  signal?: AbortSignal
): Promise<string> {
  const trimmed = command.trim()
  if (!trimmed) throw new Error('Shell command cannot be empty')
  const result = await execBinaryText(adbPath, ['-s', deviceId, 'shell', trimmed], {
    timeoutMs: 30_000,
    signal
  })
  return `${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`.trim()
}
