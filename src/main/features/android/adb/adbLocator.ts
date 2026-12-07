import { createWriteStream, existsSync, readdirSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'

import { net } from 'electron'
import StreamZip from 'node-stream-zip'

import { application } from '@application'
import { loggerService } from '@logger'
import { isMac, isWin } from '@main/core/platform'
import { findExecutableInEnv } from '@main/utils/commandResolver'
import type { AndroidEnvironmentStatus } from '@shared/ipc/schemas/android'

const logger = loggerService.withContext('AndroidAdbLocator')

const PLATFORM_TOOLS_MIRROR_BASES = [
  'https://mirrors.cloud.tencent.com/AndroidSDK',
  'https://dl.google.com/android/repository'
] as const

const PLATFORM_TOOLS_ARCHIVE_FILES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'platform-tools-latest-windows.zip',
  darwin: 'platform-tools-latest-darwin.zip',
  linux: 'platform-tools-latest-linux.zip'
}

const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024
const S_IFMT = 0xf000
const S_IFLNK = 0xa000

export type AdbSource = AndroidEnvironmentStatus['adbSource']

export interface ResolvedAndroidBinaries {
  adbPath: string | null
  adbSource: AdbSource
  emulatorPath: string | null
  managedPlatformToolsInstalled: boolean
  managedPlatformToolsDir: string
  sdkRoot: string | null
  sdkManagerPath: string | null
  avdManagerPath: string | null
  javaPath: string | null
  managedSdkDir: string
}

function adbBinaryName(): string {
  return isWin ? 'adb.exe' : 'adb'
}

function emulatorBinaryName(): string {
  return isWin ? 'emulator.exe' : 'emulator'
}

function sdkToolBinaryName(base: 'sdkmanager' | 'avdmanager'): string {
  return isWin ? `${base}.bat` : base
}

function existingFile(candidate: string | undefined | null): string | null {
  const trimmed = candidate?.trim()
  if (!trimmed) return null
  return existsSync(trimmed) ? trimmed : null
}

function resolveSdkCandidate(sdkRoot: string | undefined | null, subPath: string[]): string | null {
  const trimmed = sdkRoot?.trim()
  if (!trimmed) return null
  return existingFile(path.join(trimmed, ...subPath))
}

export function getManagedAdbPath(): string {
  const dir = application.getPath('feature.android.platform_tools')
  const nested = path.join(dir, 'platform-tools', adbBinaryName())
  if (existsSync(nested)) return nested
  return path.join(dir, adbBinaryName())
}

function findCmdlineTool(sdkRoot: string | undefined | null, tool: 'sdkmanager' | 'avdmanager'): string | null {
  const trimmed = sdkRoot?.trim()
  if (!trimmed) return null
  const binName = sdkToolBinaryName(tool)
  const latest = existingFile(path.join(trimmed, 'cmdline-tools', 'latest', 'bin', binName))
  if (latest) return latest
  const cmdlineDir = path.join(trimmed, 'cmdline-tools')
  if (!existsSync(cmdlineDir)) return null
  try {
    for (const entry of readdirSync(cmdlineDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = existingFile(path.join(cmdlineDir, entry.name, 'bin', binName))
      if (candidate) return candidate
    }
  } catch {
    return null
  }
  return null
}

function resolveJavaExecutableSync(): string | null {
  const javaHome = process.env.JAVA_HOME?.trim()
  if (javaHome) {
    const found = existingFile(path.join(javaHome, 'bin', isWin ? 'java.exe' : 'java'))
    if (found) return found
  }
  const managedJdk = application.getPath('feature.android.jdk')
  const binName = isWin ? 'java.exe' : 'java'
  return (
    existingFile(path.join(managedJdk, 'bin', binName)) ??
    existingFile(path.join(managedJdk, 'Contents', 'Home', 'bin', binName))
  )
}

function getSdkRootsFromEnv(): string[] {
  const sysHome = application.getPath('sys.home')
  const roots = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT]
  if (isWin) {
    const localAppData = process.env.LOCALAPPDATA || path.join(sysHome, 'AppData', 'Local')
    roots.push(path.join(localAppData, 'Android', 'Sdk'))
  } else if (isMac) {
    roots.push(path.join(sysHome, 'Library', 'Android', 'sdk'))
  } else {
    roots.push(path.join(sysHome, 'Android', 'Sdk'))
  }
  return roots.filter((item): item is string => Boolean(item?.trim()))
}

/**
 * Resolve `adb` and `emulator` executables across Settings overrides, environment/standard SDK
 * directories, PATH, and Cherry-managed `platform-tools`.
 */
export async function resolveAndroidBinaries(signal?: AbortSignal): Promise<ResolvedAndroidBinaries> {
  const preferences = application.get('PreferenceService')
  const customAdb = preferences.get('app.android.adb_path')
  const customSdk = preferences.get('app.android.sdk_path')
  const managedDir = application.getPath('feature.android.platform_tools')
  const managedSdkDir = application.getPath('feature.android.sdk')
  const managedAdb = existingFile(getManagedAdbPath())

  let adbPath = existingFile(customAdb)
  let adbSource: AdbSource = adbPath ? 'setting' : 'missing'

  if (!adbPath && customSdk?.trim()) {
    adbPath = resolveSdkCandidate(customSdk, ['platform-tools', adbBinaryName()])
    if (adbPath) adbSource = 'setting'
  }

  const sdkRoots = [customSdk, ...getSdkRootsFromEnv(), managedSdkDir]
  const resolvedSdkRoot = sdkRoots.find((root) => Boolean(root?.trim() && existsSync(root.trim())))?.trim() ?? null

  if (!adbPath) {
    for (const root of sdkRoots) {
      adbPath = resolveSdkCandidate(root, ['platform-tools', adbBinaryName()])
      if (adbPath) {
        adbSource = root === managedSdkDir ? 'managed' : 'env'
        break
      }
    }
  }

  if (!adbPath) {
    adbPath = await findExecutableInEnv('adb', { signal })
    if (adbPath) adbSource = 'env'
  }

  if (!adbPath && managedAdb) {
    adbPath = managedAdb
    adbSource = 'managed'
  }

  let emulatorPath: string | null = null
  for (const root of sdkRoots) {
    emulatorPath = resolveSdkCandidate(root, ['emulator', emulatorBinaryName()])
    if (emulatorPath) break
  }
  if (!emulatorPath) {
    emulatorPath = await findExecutableInEnv('emulator', { signal })
  }

  let sdkManagerPath: string | null = null
  let avdManagerPath: string | null = null
  for (const root of sdkRoots) {
    sdkManagerPath ??= findCmdlineTool(root, 'sdkmanager')
    avdManagerPath ??= findCmdlineTool(root, 'avdmanager')
  }
  sdkManagerPath ??= await findExecutableInEnv('sdkmanager', { signal })
  avdManagerPath ??= await findExecutableInEnv('avdmanager', { signal })

  const javaPath = (await findExecutableInEnv('java', { signal })) ?? resolveJavaExecutableSync()

  return {
    adbPath,
    adbSource,
    emulatorPath,
    managedPlatformToolsInstalled: Boolean(managedAdb),
    managedPlatformToolsDir: managedDir,
    sdkRoot: resolvedSdkRoot,
    sdkManagerPath,
    avdManagerPath,
    javaPath,
    managedSdkDir
  }
}

export async function extractZipSafely(zipPath: string, destDir: string): Promise<void> {
  const zip = new StreamZip.async({ file: zipPath })
  let totalBytes = 0
  try {
    const entries = await zip.entries()
    const resolvedRoot = path.resolve(destDir)
    for (const entry of Object.values(entries)) {
      if ((entry.attr >>> 16) & S_IFMT && ((entry.attr >>> 16) & S_IFMT) === S_IFLNK) {
        throw new Error(`Refusing symlink entry in archive: ${entry.name}`)
      }
      const target = path.resolve(resolvedRoot, entry.name)
      if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
        throw new Error(`Archive path traversal detected: ${entry.name}`)
      }
      if (entry.isDirectory) {
        await mkdir(target, { recursive: true })
        continue
      }
      totalBytes += entry.size
      if (totalBytes > MAX_EXTRACTED_BYTES) {
        throw new Error('Archive exceeds maximum extracted size')
      }
      await mkdir(path.dirname(target), { recursive: true })
      await zip.extract(entry.name, target)
      if (!isWin && (entry.attr >>> 16) & 0o111) {
        await chmod(target, 0o755)
      }
    }
  } finally {
    await zip.close()
  }
}

/**
 * Download and extract Google's official `platform-tools` into Cherry's managed toolchain path.
 */
export async function installManagedPlatformTools(signal?: AbortSignal): Promise<string> {
  const fileName = PLATFORM_TOOLS_ARCHIVE_FILES[process.platform]
  if (!fileName) {
    throw new Error(`Managed ADB installation is not supported on platform: ${process.platform}`)
  }
  const urls = PLATFORM_TOOLS_MIRROR_BASES.map((base) => `${base}/${fileName}`)
  const installDir = application.getPath('feature.android.platform_tools')
  const tempParent = application.getPath('feature.android.temp')
  await mkdir(tempParent, { recursive: true })
  const stageDir = await mkdtemp(path.join(tempParent, 'pt-'))
  const zipFile = path.join(stageDir, 'platform-tools.zip')
  const extractDir = path.join(stageDir, 'extract')

  try {
    let downloaded = false
    let lastError: Error | null = null
    for (const url of urls) {
      try {
        logger.info('Downloading Android platform-tools', { url })
        const response = await net.fetch(url, { signal })
        if (!response.ok || !response.body) {
          throw new Error(`Failed to download platform-tools (HTTP ${response.status})`)
        }
        await pipeline(
          Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>),
          createWriteStream(zipFile)
        )
        downloaded = true
        break
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
      }
    }
    if (!downloaded) {
      throw lastError ?? new Error('Failed to download platform-tools')
    }
    await extractZipSafely(zipFile, extractDir)

    const extractedAdb = path.join(extractDir, 'platform-tools', adbBinaryName())
    if (!existsSync(extractedAdb)) {
      throw new Error('Downloaded platform-tools archive is missing adb executable')
    }
    if (!isWin) await chmod(extractedAdb, 0o755)

    await mkdir(path.dirname(installDir), { recursive: true })
    await rm(installDir, { recursive: true, force: true })
    await rename(path.join(extractDir, 'platform-tools'), installDir)
    const installedAdb = path.join(installDir, adbBinaryName())
    logger.info('Installed Android platform-tools', { installedAdb })
    return installedAdb
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
