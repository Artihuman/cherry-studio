import { execFile, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import path from 'node:path'

import type { AndroidAvdInfo, AndroidAvdLaunchOptions, AndroidDeviceInfo } from '@shared/ipc/schemas/android'

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TEXT_BUFFER_BYTES = 16 * 1024 * 1024
const MAX_BINARY_BUFFER_BYTES = 32 * 1024 * 1024

export interface AdbCommandResult {
  stdout: string
  stderr: string
}

export function execBinaryText(
  executable: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv; shell?: boolean } = {}
): Promise<AdbCommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      [...args],
      {
        shell: options.shell ?? false,
        windowsHide: true,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_TEXT_BUFFER_BYTES,
        signal: options.signal,
        env: options.env ?? process.env,
        encoding: 'utf8'
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr?.trim() || stdout?.trim() || error.message
          reject(new Error(detail))
          return
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
      }
    )
  })
}

export function execBinaryBuffer(
  executable: string,
  args: readonly string[],
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      [...args],
      {
        shell: false,
        windowsHide: true,
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_BINARY_BUFFER_BYTES,
        signal: options.signal,
        encoding: 'buffer'
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr ? stderr.toString('utf8').trim() : error.message
          reject(new Error(detail || error.message))
          return
        }
        resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout))
      }
    )
  })
}

export function buildEmulatorLaunchArgs(avdName: string, options?: AndroidAvdLaunchOptions): string[] {
  const args = ['-avd', avdName]
  if (options?.port !== undefined) args.push('-port', String(options.port))
  if (options?.gpu) args.push('-gpu', options.gpu)
  if (options?.cores !== undefined) args.push('-cores', String(options.cores))
  if (options?.memoryMb !== undefined) args.push('-memory', String(options.memoryMb))
  if (options?.netSpeed) args.push('-netspeed', options.netSpeed)
  if (options?.netDelay) args.push('-netdelay', options.netDelay)
  if (options?.headless) args.push('-no-window')
  if (options?.headless || options?.enableAudio === false) args.push('-no-audio')
  if (options?.cameraMode) {
    args.push('-camera-back', options.cameraMode, '-camera-front', options.cameraMode)
  }
  if (options?.readOnly) args.push('-read-only')
  if (options?.noSnapshot) args.push('-no-snapshot')
  return args
}

/**
 * Launches the emulator detached from the app process.
 *
 * Resolves once the OS has handed the process off to the shell, and rejects when the
 * binary cannot be executed at all (missing emulator, no execute permission, bad path).
 * Errors raised by the detached process *after* it started are intentionally ignored:
 * an unhandled 'error' event would take the whole app down, and the device list is the
 * source of truth for whether the emulator actually came up.
 *
 * Windows note: `detached: true` there means "give the child its own console window", which
 * pops a black console next to the app even with `windowsHide`. The emulator is spawned as a
 * plain child instead (Windows does not reap children when the parent exits) so that neither
 * the emulator nor the qemu process behind it shows a window.
 */
export function spawnDetachedEmulator(
  emulatorPath: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(emulatorPath, [...args], {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
      env: env ?? process.env
    })

    child.once('error', (error) => {
      reject(new Error(`Failed to execute "${emulatorPath}": ${error.message}`))
    })

    child.once('spawn', () => {
      child.removeAllListeners('error')
      child.on('error', () => {})
      child.unref()
      resolve()
    })
  })
}

export function isRemoteSerial(serial: string): boolean {
  return /^[^/\\\s]+:\d{1,5}$/.test(serial)
}

export function parseAdbDevices(stdout: string): AndroidDeviceInfo[] {
  const devices: AndroidDeviceInfo[] = []
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('List of devices attached') || line.startsWith('*')) continue
    const tokens = line.split(/\s+/)
    const id = tokens[0]
    const rawState = tokens[1]
    if (!id || !rawState) continue
    const state = rawState === 'device' || rawState === 'offline' || rawState === 'unauthorized' ? rawState : 'unknown'
    let model: string | undefined
    let product: string | undefined
    let transportId: string | undefined
    for (const token of tokens.slice(2)) {
      if (token.startsWith('model:')) model = token.slice('model:'.length).replaceAll('_', ' ')
      else if (token.startsWith('product:')) product = token.slice('product:'.length)
      else if (token.startsWith('transport_id:')) transportId = token.slice('transport_id:'.length)
    }
    const isRemote = isRemoteSerial(id)
    const isEmulator = id.startsWith('emulator-') || isRemote
    devices.push({ id, state, model, product, transportId, isEmulator, isRemote })
  }
  return devices
}

export function parseAvdList(stdout: string): AndroidAvdInfo[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('INFO') && !line.startsWith('WARNING'))
    .map((name) => ({ name }))
}

export function validateRemoteHostPort(host: string, port: number): { host: string; port: number } {
  const trimmed = host.trim()
  if (!trimmed || trimmed.startsWith('-') || /[\s/\\;|&$`<>]/.test(trimmed)) {
    throw new Error('Invalid remote ADB host')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid remote ADB port (expected 1-65535)')
  }
  return { host: trimmed, port }
}

export function validateApkPath(apkPath: string): string {
  const trimmed = apkPath.trim()
  if (!trimmed) throw new Error('APK path is required')
  const resolved = path.resolve(trimmed)
  if (!resolved.toLowerCase().endsWith('.apk')) {
    throw new Error('Only .apk files can be installed')
  }
  let stat
  try {
    stat = statSync(resolved)
  } catch {
    throw new Error(`APK file not found: ${resolved}`)
  }
  if (!stat.isFile()) {
    throw new Error(`APK path is not a regular file: ${resolved}`)
  }
  return resolved
}

export function parseAdbVersion(stdout: string): string | null {
  const match = /Android Debug Bridge version\s+([^\r\n]+)/i.exec(stdout)
  return match ? match[1].trim() : null
}

export function parseScreenSize(stdout: string): { width: number; height: number } | undefined {
  const override = /Override size:\s*(\d+)x(\d+)/.exec(stdout)
  const physical = /Physical size:\s*(\d+)x(\d+)/.exec(stdout)
  const match = override ?? physical
  if (!match) return undefined
  const width = Number(match[1])
  const height = Number(match[2])
  return width > 0 && height > 0 ? { width, height } : undefined
}
