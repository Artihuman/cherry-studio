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
import { verifyApk } from './apkVerifier'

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

/**
 * Shell commands are executed with the device shell user, which on emulator images is close
 * to root. The audit trail needs to say how dangerous a command looked, not just that one ran.
 */
export type ShellRisk = 'normal' | 'sensitive' | 'destructive'

const DESTRUCTIVE_PATTERNS = [
  /^(?:su|reboot|shutdown)\b/i,
  /\brm\s+-[rf]/i,
  /\bpm\s+(?:clear|uninstall)\b/i,
  /\b(?:mkfs|dd)\b/i,
  /\bfactory\s*reset\b/i,
  /\bsettings\s+put\b/i,
  /\bam\s+(?:force-stop|broadcast)\b/i,
  /[;&|]{1,2}\s*(?:su|rm|reboot)\b/i
]

export function classifyShellCommand(command: string): ShellRisk {
  if (DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(command))) return 'destructive'
  if (/\b(?:pm|am|settings|content|svc|dumpsys|input)\b/i.test(command)) return 'sensitive'
  return 'normal'
}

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

export interface InstallApkOptions {
  /** Default true: keep the existing `-r` (replace, keep data) behaviour. */
  reinstall?: boolean
  /** Default false: allow installing over a newer version (`-d`). */
  allowDowngrade?: boolean
  /** When set, the file on disk must hash to this value before adb is invoked. */
  expectedSha256?: string
  signal?: AbortSignal
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return !!value && typeof (value as AbortSignal).addEventListener === 'function'
}

/** Maps adb's install output onto a stable code so the pane and the AI can explain a failure. */
export function classifyInstallOutput(output: string): string {
  const text = output.toUpperCase()
  if (text.includes('INSTALL_FAILED_VERSION_DOWNGRADE')) return 'VERSION_DOWNGRADE'
  if (text.includes('INSTALL_FAILED_ALREADY_EXISTS')) return 'ALREADY_EXIST'
  if (text.includes('INSTALL_FAILED_UPDATE_INCOMPATIBLE') || text.includes('INSTALL_FAILED_SHARED_USER_INCOMPATIBLE')) {
    return 'SIGNATURE_MISMATCH'
  }
  if (text.includes('INSTALL_FAILED_INSUFFICIENT_STORAGE') || text.includes('NO SPACE LEFT'))
    return 'INSUFFICIENT_STORAGE'
  if (text.includes('INSTALL_PARSE_FAILED')) return 'PARSE_FAILED'
  if (text.includes('INSTALL_FAILED_INVALID_APK') || text.includes('INSTALL_FAILED_INVALID_URI')) return 'INVALID_APK'
  return 'UNKNOWN'
}

export async function installApk(
  adbPath: string,
  deviceId: string,
  apkPath: string,
  optionsOrSignal: InstallApkOptions | AbortSignal = {}
): Promise<{ apkPath: string; output: string; sha256: string }> {
  const options: InstallApkOptions = isAbortSignal(optionsOrSignal) ? { signal: optionsOrSignal } : optionsOrSignal
  const resolved = validateApkPath(apkPath)

  // Verify before touching the device: a truncated or mis-hashed file otherwise costs a 120 s
  // adb round trip and comes back as an opaque parse error.
  const verification = await verifyApk(resolved, options.expectedSha256)
  if (!verification.ok) {
    throw new Error(`APK rejected (${verification.reason}): ${verification.message}`)
  }

  const args = ['-s', deviceId, 'install']
  if (options.reinstall !== false) args.push('-r')
  if (options.allowDowngrade) args.push('-d')
  args.push(resolved)

  // `adb install` exits non-zero on failure with the reason on stderr, so the classification
  // has to read the error as well as a successful run — otherwise a signature clash and a
  // parse error reach the pane as the same opaque string.
  let output = ''
  try {
    const result = await execBinaryText(adbPath, args, { timeoutMs: 120_000, signal: options.signal })
    output = `${result.stdout}\n${result.stderr}`.trim()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (options.signal?.aborted) throw error
    throw new Error(`Install failed (${classifyInstallOutput(message)}): ${message}`)
  }
  if (!output.includes('Success')) {
    throw new Error(`Install failed (${classifyInstallOutput(output)}): ${output || 'adb returned no output'}`)
  }
  return { apkPath: resolved, output, sha256: verification.sha256 }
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
  optionsOrSignal: InstallApkOptions | AbortSignal = {}
): Promise<{ apkPath: string; output: string; sha256: string }> {
  const options: InstallApkOptions = isAbortSignal(optionsOrSignal) ? { signal: optionsOrSignal } : optionsOrSignal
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
    const response = await net.fetch(parsed.toString(), { signal: options.signal })
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download APK (HTTP ${response.status})`)
    }
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>),
      createWriteStream(localApk)
    )
    // The verification inside installApk runs on the downloaded file, so a short read is
    // caught here rather than after a 120 s install attempt.
    return await installApk(adbPath, deviceId, localApk, options)
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.apk': 'application/vnd.android.package-archive'
}

export function guessMimeType(remotePath: string): string | undefined {
  const ext = path.extname(remotePath).toLowerCase()
  return MIME_BY_EXTENSION[ext]
}

/**
 * Asks the device to open a file with whatever app registered for its type.
 *
 * Android 7+ blocks `file://` for apps targeting API 24+, so this can legitimately fail. The
 * return value says whether the VIEW intent was accepted instead of throwing, because "pushed
 * to the shared folder, open it from the device's Files app" is a usable outcome, not an error.
 */
export async function openFileOnDevice(
  adbPath: string,
  deviceId: string,
  remotePath: string,
  mimeType?: string,
  signal?: AbortSignal
): Promise<{ opened: boolean; message: string }> {
  const target = remotePath.startsWith('/') ? remotePath : `/${remotePath}`
  const args = [
    '-s',
    deviceId,
    'shell',
    'am',
    'start',
    '-a',
    'android.intent.action.VIEW',
    '-d',
    `file://${target}`,
    '--grant-read-uri-permission',
    '-f',
    '0x10000000'
  ]
  const mime = mimeType ?? guessMimeType(target)
  if (mime) args.push('-t', mime)

  let output = ''
  try {
    const result = await execBinaryText(adbPath, args, { signal })
    output = `${result.stdout}${result.stderr}`.trim()
  } catch (error) {
    // `am start` exits non-zero with "Error: Activity not started..." when nothing claims the
    // intent; that is the expected outcome on modern Android, not a transport failure.
    if (signal?.aborted) throw error
    output = error instanceof Error ? error.message : String(error)
  }
  if (/Error|Exception|unable to find|No Activity/i.test(output)) {
    return {
      opened: false,
      message: `File is on the device at ${target}, but no app accepted the open request. Open it from the device's Files app.`
    }
  }
  return { opened: true, message: `Opened ${target}` }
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
