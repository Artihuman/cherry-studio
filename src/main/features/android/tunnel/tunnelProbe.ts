/**
 * Tunnel binary detection for the Android remote-access feature.
 *
 * v1 does NOT ship any tunnel binary (cloudflared / frpc) inside the app package.
 * This module only detects whether the user already has one installed on PATH
 * (or in configured extra directories) and reports that for UI guidance.
 *
 * Keeping third-party binaries out of the package means the AGPL host does not take
 * on extra distribution obligations for GPL/Apache-licensed bundled binaries, and
 * avoids carrying roughly 53 MiB of executables that most users never run.
 */

import { access } from 'node:fs/promises'
import path from 'node:path'

export type TunnelBinaryKind = 'cloudflared' | 'frpc'

export interface TunnelBinaryInfo {
  name: TunnelBinaryKind
  path: string
  version: string | null
  source: 'path' | 'extra'
}

export interface FindBinaryOptions {
  name: TunnelBinaryKind
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
  extraPaths?: string[]
  fileExists?: (p: string) => Promise<boolean>
}

export interface ProbeTunnelBinariesOptions {
  env?: Record<string, string | undefined>
  platform?: NodeJS.Platform
  extraPaths?: string[]
  fileExists?: (p: string) => Promise<boolean>
}

const VERSION_PATTERN = /\d+\.\d+\.\d+/

async function defaultFileExists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

function pathSeparator(platform: NodeJS.Platform): string {
  return platform === 'win32' ? ';' : ':'
}

function candidateSuffixes(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? ['.exe', '.cmd', ''] : ['']
}

/**
 * Look up a tunnel executable in PATH first, then in extraPaths. Returns the
 * first candidate that exists; version is left null here and resolved later via
 * readBinaryVersion. `fileExists` is injectable so tests do not touch the real
 * filesystem.
 */
export async function findBinary(options: FindBinaryOptions): Promise<TunnelBinaryInfo | null> {
  const { name, env, platform, extraPaths = [], fileExists } = options
  const exists = fileExists ?? defaultFileExists
  const separator = pathSeparator(platform)
  const pathEntries = (env.PATH ?? '').split(separator).filter(Boolean)

  const dirs: Array<{ dir: string; source: 'path' | 'extra' }> = [
    ...pathEntries.map((dir) => ({ dir, source: 'path' as const })),
    ...extraPaths.map((dir) => ({ dir, source: 'extra' as const }))
  ]
  const suffixes = candidateSuffixes(platform)

  for (const { dir, source } of dirs) {
    for (const suffix of suffixes) {
      const candidate = path.join(dir, `${name}${suffix}`)
      if (await exists(candidate)) {
        return { name, path: candidate, version: null, source }
      }
    }
  }
  return null
}

/**
 * Probe both tunnel binaries independently. Never throws: a failed lookup for
 * either name degrades to null for that name only.
 */
export async function probeTunnelBinaries(
  options: ProbeTunnelBinariesOptions = {}
): Promise<{ cloudflared: TunnelBinaryInfo | null; frpc: TunnelBinaryInfo | null }> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const extraPaths = options.extraPaths
  const fileExists = options.fileExists

  try {
    const [cloudflared, frpc] = await Promise.all([
      findBinary({ name: 'cloudflared', env, platform, extraPaths, fileExists }).catch(() => null),
      findBinary({ name: 'frpc', env, platform, extraPaths, fileExists }).catch(() => null)
    ])
    return { cloudflared, frpc }
  } catch {
    return { cloudflared: null, frpc: null }
  }
}

/**
 * Parse the first `x.y.z` version number out of a `--version` invocation's
 * stdout/stderr. `run` is injected by the caller (production wires it to
 * child_process); any failure returns null.
 */
export async function readBinaryVersion(
  binaryPath: string,
  run: (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>
): Promise<string | null> {
  try {
    const output = await run(binaryPath, ['--version'])
    const match = `${output.stdout}\n${output.stderr}`.match(VERSION_PATTERN)
    return match ? match[0] : null
  } catch {
    return null
  }
}
