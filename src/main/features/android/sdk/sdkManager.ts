import { execFile, spawn } from 'node:child_process'
import { createWriteStream, existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web'

import { net } from 'electron'

import { application } from '@application'
import { loggerService } from '@logger'
import { isMac, isWin } from '@main/core/platform'
import type { AndroidSdkPackage } from '@shared/ipc/schemas/android'

import { extractZipSafely } from '../adb/adbLocator'

const logger = loggerService.withContext('AndroidSdkManager')

const SDK_REPO_MIRROR_BASES = [
  'https://mirrors.cloud.tencent.com/AndroidSDK',
  'https://dl.google.com/android/repository'
] as const

const FALLBACK_CMDLINETOOLS_ARCHIVES: Partial<Record<NodeJS.Platform, string>> = {
  win32: 'commandlinetools-win-11076708_latest.zip',
  darwin: 'commandlinetools-mac-11076708_latest.zip',
  linux: 'commandlinetools-linux-11076708_latest.zip'
}

const VALID_PACKAGE_ID_RE = /^[a-zA-Z0-9;._-]+$/
const VALID_AVD_NAME_RE = /^[a-zA-Z0-9._-]+$/

export function getRecommendedSystemImage(arch: string = process.arch): string {
  const abi = arch === 'arm64' ? 'arm64-v8a' : 'x86_64'
  return `system-images;android-35;google_apis;${abi}`
}

function resolveTemurinDownloadUrl(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { url: string; isZip: boolean } {
  const osName =
    platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : null
  const archName = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x64' : null
  if (!osName || !archName) {
    throw new Error(`Managed JDK 17 installation is unsupported on ${platform}/${arch}`)
  }
  return {
    url: `https://api.adoptium.net/v3/binary/latest/17/ga/${osName}/${archName}/jdk/hotspot/normal/eclipse?project=jdk`,
    isZip: platform === 'win32'
  }
}

/**
 * Download and extract Eclipse Temurin JDK 17 LTS into Cherry's managed JDK directory.
 */
export async function installManagedJdk(managedJdkDir: string, signal?: AbortSignal): Promise<string> {
  const { url, isZip } = resolveTemurinDownloadUrl()
  const tempParent = application.getPath('feature.android.temp')
  await mkdir(tempParent, { recursive: true })
  const stageDir = await mkdtemp(path.join(tempParent, 'jdk17-'))
  const archiveFile = path.join(stageDir, isZip ? 'jdk17.zip' : 'jdk17.tar.gz')
  const extractDir = path.join(stageDir, 'extract')

  try {
    logger.info('Downloading Eclipse Temurin JDK 17', { url })
    const response = await net.fetch(url, { signal })
    if (!response.ok || !response.body) {
      throw new Error(`Failed to download JDK 17 (HTTP ${response.status})`)
    }
    await pipeline(
      Readable.fromWeb(response.body as unknown as NodeWebReadableStream<Uint8Array>),
      createWriteStream(archiveFile)
    )
    await mkdir(extractDir, { recursive: true })

    if (isZip) {
      await extractZipSafely(archiveFile, extractDir)
    } else {
      await new Promise<void>((resolve, reject) => {
        execFile('tar', ['-xzf', archiveFile, '-C', extractDir], { shell: false, signal }, (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    }

    const entries = await readdir(extractDir, { withFileTypes: true })
    const innerDir = entries.find((entry) => entry.isDirectory())
    if (!innerDir) {
      throw new Error('Extracted JDK 17 archive is missing top-level directory')
    }

    await mkdir(path.dirname(managedJdkDir), { recursive: true })
    await rm(managedJdkDir, { recursive: true, force: true })
    await rename(path.join(extractDir, innerDir.name), managedJdkDir)

    const binName = isWin ? 'java.exe' : 'java'
    const javaPath = isMac
      ? path.join(managedJdkDir, 'Contents', 'Home', 'bin', binName)
      : path.join(managedJdkDir, 'bin', binName)
    if (!existsSync(javaPath)) {
      throw new Error(`Installed JDK 17 is missing ${binName} at ${javaPath}`)
    }
    logger.info('Installed managed JDK 17', { managedJdkDir, javaPath })
    return javaPath
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function validateSdkPackageId(packageId: string): string {
  const trimmed = packageId.trim()
  if (!VALID_PACKAGE_ID_RE.test(trimmed)) {
    throw new Error(`Invalid Android SDK package id: ${packageId}`)
  }
  return trimmed
}

export function validateAvdName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || !VALID_AVD_NAME_RE.test(trimmed)) {
    throw new Error(`Invalid AVD name "${name}": use only letters, digits, ., _, or -`)
  }
  return trimmed
}

export function parseSdkInstalledPackages(stdout: string): AndroidSdkPackage[] {
  const packages: AndroidSdkPackage[] = []
  let inInstalledSection = false
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('Installed packages:')) {
      inInstalledSection = true
      continue
    }
    if (!inInstalledSection || line.startsWith('Path') || line.startsWith('---')) continue
    if (line.startsWith('Available Packages:') || line.startsWith('Available Updates:')) break
    const parts = line.split('|').map((part) => part.trim())
    if (parts.length < 3 || !parts[0]) continue
    packages.push({
      id: parts[0],
      version: parts[1] ?? '',
      description: parts[2] ?? ''
    })
  }
  return packages
}

export function resolveManagedAvdHome(sdkRoot: string): string {
  return process.env.ANDROID_AVD_HOME?.trim() || path.join(path.dirname(sdkRoot), 'avd')
}

export function buildSdkEnv(sdkRoot: string, javaPath: string | null): NodeJS.ProcessEnv {
  const managedHome = path.join(path.dirname(sdkRoot), 'home')
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANDROID_HOME: sdkRoot,
    ANDROID_SDK_ROOT: sdkRoot,
    ANDROID_AVD_HOME: resolveManagedAvdHome(sdkRoot),
    // Emulator/avdmanager also keep caches and config under ~/.android by default;
    // redirect those to the same user-selected root so nothing lands on C:.
    ANDROID_USER_HOME: managedHome,
    ANDROID_EMULATOR_HOME: managedHome
  }
  if (javaPath && !env.JAVA_HOME) {
    env.JAVA_HOME = path.dirname(path.dirname(javaPath))
  }
  return env
}

export function quoteCmdArg(arg: string): string {
  if (!/[\s"&|<>^;()=]/.test(arg)) return arg
  return `"${arg.replace(/"/g, '\\"')}"`
}

function runSdkTool(
  executable: string,
  args: readonly string[],
  options: {
    sdkRoot: string
    javaPath: string | null
    stdinText?: string
    timeoutMs?: number
    signal?: AbortSignal
    onProgress?: (info: { percent?: number; line: string }) => void
  }
): Promise<string> {
  return new Promise((resolve, reject) => {
    const useCmdWrapper = isWin && executable.toLowerCase().endsWith('.bat')
    const cmd = useCmdWrapper ? 'cmd.exe' : executable
    const cmdArgs = useCmdWrapper
      ? ['/d', '/s', '/c', `"${[executable, ...args].map(quoteCmdArg).join(' ')}"`]
      : [...args]

    const child = spawn(cmd, cmdArgs, {
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: useCmdWrapper,
      env: buildSdkEnv(options.sdkRoot, options.javaPath),
      signal: options.signal
    })

    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`SDK tool timed out after ${options.timeoutMs ?? 60_000}ms`))
    }, options.timeoutMs ?? 60_000)
    timer.unref?.()

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      stdout += text
      if (options.onProgress) {
        const lines = text
          .split(/[\r\n]+/)
          .map((l) => l.trim())
          .filter(Boolean)
        const lastLine = lines.at(-1)
        if (lastLine) {
          const pctMatch = /(\d{1,3})%/.exec(lastLine)
          const percent = pctMatch ? Math.min(100, Math.max(0, Number(pctMatch[1]))) : undefined
          options.onProgress({ percent, line: lastLine.replace(/^\[[=\s]*\]\s*/, '') })
        }
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim() || `Exited with code ${code}`
        reject(new Error(detail))
        return
      }
      resolve(`${stdout}\n${stderr}`.trim())
    })

    if (options.stdinText && child.stdin) {
      child.stdin.write(options.stdinText)
      child.stdin.end()
    }
  })
}

async function resolveCmdlineToolsUrls(
  platform: NodeJS.Platform = process.platform,
  signal?: AbortSignal
): Promise<string[]> {
  const platformTag =
    platform === 'win32' ? 'win' : platform === 'darwin' ? 'mac' : platform === 'linux' ? 'linux' : null
  if (!platformTag) {
    throw new Error(`Managed Android SDK cmdline-tools installation is unsupported on ${platform}`)
  }
  for (const base of SDK_REPO_MIRROR_BASES) {
    try {
      const res = await net.fetch(`${base}/repository2-3.xml`, { signal })
      if (res.ok) {
        const xml = await res.text()
        const matches = [...xml.matchAll(new RegExp(`commandlinetools-${platformTag}-(\\d+)_latest\\.zip`, 'g'))]
        matches.sort((a, b) => Number(a[1]) - Number(b[1]))
        const latest = matches.at(-1)?.[0]
        if (latest) {
          return SDK_REPO_MIRROR_BASES.map((mirror) => `${mirror}/${latest}`)
        }
      }
    } catch {
      // Try next mirror.
    }
  }
  const fallbackFile = FALLBACK_CMDLINETOOLS_ARCHIVES[platform]!
  return SDK_REPO_MIRROR_BASES.map((mirror) => `${mirror}/${fallbackFile}`)
}

/**
 * Download and extract Android SDK `cmdline-tools/latest` into Cherry's managed SDK root.
 */
export async function installManagedCmdlineTools(
  managedSdkRoot: string,
  signal?: AbortSignal
): Promise<{ sdkRoot: string; sdkManagerPath: string; avdManagerPath: string }> {
  const urls = await resolveCmdlineToolsUrls(process.platform, signal)
  const tempParent = application.getPath('feature.android.temp')
  await mkdir(tempParent, { recursive: true })
  const stageDir = await mkdtemp(path.join(tempParent, 'sdk-cli-'))
  const zipFile = path.join(stageDir, 'cmdline-tools.zip')
  const extractDir = path.join(stageDir, 'extract')

  try {
    let downloaded = false
    let lastError: Error | null = null
    for (const url of urls) {
      try {
        logger.info('Downloading Android cmdline-tools', { url })
        const response = await net.fetch(url, { signal })
        if (!response.ok || !response.body) {
          throw new Error(`Failed to download Android cmdline-tools (HTTP ${response.status})`)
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
      throw lastError ?? new Error('Failed to download Android cmdline-tools')
    }
    await extractZipSafely(zipFile, extractDir)

    const binExt = isWin ? '.bat' : ''
    const candidateRoots = [path.join(extractDir, 'cmdline-tools'), path.join(extractDir, 'tools'), extractDir]
    const extractedRoot = candidateRoots.find(
      (root) =>
        existsSync(path.join(root, 'bin', `sdkmanager${binExt}`)) &&
        existsSync(path.join(root, 'bin', `avdmanager${binExt}`))
    )
    if (!extractedRoot) {
      throw new Error('Downloaded cmdline-tools archive is missing sdkmanager or avdmanager')
    }

    if (!isWin) {
      for (const file of await readdir(path.join(extractedRoot, 'bin'))) {
        await chmod(path.join(extractedRoot, 'bin', file), 0o755)
      }
    }

    const latestDir = path.join(managedSdkRoot, 'cmdline-tools', 'latest')
    await mkdir(path.dirname(latestDir), { recursive: true })
    await rm(latestDir, { recursive: true, force: true })
    await rename(extractedRoot, latestDir)

    const sdkManagerPath = path.join(latestDir, 'bin', `sdkmanager${binExt}`)
    const avdManagerPath = path.join(latestDir, 'bin', `avdmanager${binExt}`)
    logger.info('Installed Android cmdline-tools', { sdkRoot: managedSdkRoot, sdkManagerPath })
    return { sdkRoot: managedSdkRoot, sdkManagerPath, avdManagerPath }
  } finally {
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function listInstalledSdkPackages(
  sdkManagerPath: string,
  sdkRoot: string,
  javaPath: string | null,
  signal?: AbortSignal
): Promise<AndroidSdkPackage[]> {
  const output = await runSdkTool(sdkManagerPath, [`--sdk_root=${sdkRoot}`, '--list_installed'], {
    sdkRoot,
    javaPath,
    timeoutMs: 30_000,
    signal
  })
  return parseSdkInstalledPackages(output)
}

export async function installSdkPackages(
  sdkManagerPath: string,
  sdkRoot: string,
  packages: readonly string[],
  javaPath: string | null,
  signal?: AbortSignal,
  onProgress?: (info: { percent?: number; line: string }) => void
): Promise<{ installed: string[]; output: string }> {
  const validated = packages.map(validateSdkPackageId)
  if (validated.length === 0) throw new Error('At least one SDK package id is required')
  const output = await runSdkTool(sdkManagerPath, [`--sdk_root=${sdkRoot}`, ...validated], {
    sdkRoot,
    javaPath,
    stdinText: 'y\n'.repeat(24),
    timeoutMs: 20 * 60_000,
    signal,
    onProgress
  })
  return { installed: validated, output }
}

export async function createAndroidAvd(
  avdManagerPath: string,
  sdkRoot: string,
  input: { name: string; systemImage: string; device?: string },
  javaPath: string | null,
  signal?: AbortSignal
): Promise<{ name: string; created: boolean }> {
  const name = validateAvdName(input.name)
  const systemImage = validateSdkPackageId(input.systemImage)
  const args = ['create', 'avd', '-n', name, '-k', systemImage, '--force']
  if (input.device?.trim()) args.push('-d', input.device.trim())
  await runSdkTool(avdManagerPath, args, {
    sdkRoot,
    javaPath,
    stdinText: 'no\n',
    timeoutMs: 60_000,
    signal
  })
  return { name, created: true }
}

export async function deleteAndroidAvd(
  avdManagerPath: string,
  sdkRoot: string,
  name: string,
  javaPath: string | null,
  signal?: AbortSignal
): Promise<void> {
  const validName = validateAvdName(name)
  await runSdkTool(avdManagerPath, ['delete', 'avd', '-n', validName], {
    sdkRoot,
    javaPath,
    timeoutMs: 30_000,
    signal
  })
}
