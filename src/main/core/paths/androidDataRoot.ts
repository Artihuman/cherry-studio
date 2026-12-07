/**
 * Preboot resolver for the optional Android data root.
 *
 * Kept dependency-free (node built-ins + CHERRY_HOME only) so pathRegistry can
 * consume it during preboot, before services and IPC exist. The setting is
 * written by the Android storage IPC handler and takes effect after restart.
 */

import fs from 'node:fs'
import path from 'node:path'

import { CHERRY_HOME } from './constants'

const CONFIG_FILENAME = 'android-data-root.json'

function configPath(): string {
  return path.join(CHERRY_HOME, CONFIG_FILENAME)
}

/** Validate a user-selected directory without touching the filesystem. */
export function normalizeAndroidDataRoot(root: string): string {
  const trimmed = root.trim()
  if (!trimmed) throw new Error('Android data root cannot be empty')
  const normalized = path.normalize(trimmed)
  if (!path.isAbsolute(normalized)) throw new Error('Android data root must be an absolute path')
  if (normalized === path.parse(normalized).root) throw new Error('Android data root cannot be the filesystem root')
  return normalized
}

/** Synchronous read for the preboot path registry. Invalid configs are ignored. */
export function resolveAndroidDataRoot(): string | undefined {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !('root' in parsed)) return undefined
    const root = parsed.root
    return typeof root === 'string' ? normalizeAndroidDataRoot(root) : undefined
  } catch {
    return undefined
  }
}

/** Persist a validated root atomically; the next launch will pick it up. */
export function writeAndroidDataRoot(root: string): string {
  const normalized = normalizeAndroidDataRoot(root)
  const target = configPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temporary = `${target}.tmp`
  fs.writeFileSync(temporary, JSON.stringify({ root: normalized }), 'utf8')
  fs.renameSync(temporary, target)
  return normalized
}

/** Remove the override so Android data returns to the application-default location. */
export function clearAndroidDataRoot(): void {
  try {
    fs.rmSync(configPath(), { force: true })
  } catch {
    // A stale config that cannot be removed is harmless: validation rejects it.
  }
}
