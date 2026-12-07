/**
 * Free-space probe for the Android data root.
 *
 * A managed SDK, a system image and an AVD together are measured in gigabytes,
 * and `setup_environment` writes all of it in one go. Finding out the volume is
 * full *after* a 1.5 GB download is the worst possible first run, so the UI asks
 * this before offering the setup button.
 *
 * Kept free of service dependencies: the IPC handler and tests are the only
 * callers.
 */

import fs from 'node:fs'
import path from 'node:path'

const GIGABYTE = 1024 ** 3

/** Below this the first setup cannot finish: it would run out mid-download. */
export const ANDROID_SETUP_MINIMUM_BYTES = 4 * GIGABYTE

/** Below this the setup fits, but leaves the volume uncomfortably full. */
export const ANDROID_SETUP_RECOMMENDED_BYTES = 10 * GIGABYTE

export type AndroidStorageLevel = 'ok' | 'low' | 'critical' | 'unknown'

export interface AndroidStorageReport {
  /** Directory the figures were taken from (nearest existing ancestor). */
  root: string
  freeBytes: number | null
  totalBytes: number | null
  recommendedBytes: number
  minimumBytes: number
  level: AndroidStorageLevel
}

function levelFor(freeBytes: number): AndroidStorageLevel {
  if (freeBytes < ANDROID_SETUP_MINIMUM_BYTES) return 'critical'
  if (freeBytes < ANDROID_SETUP_RECOMMENDED_BYTES) return 'low'
  return 'ok'
}

/**
 * `statfs` throws on a path that does not exist, and on a first launch the
 * Android root has not been created yet. Climb to the nearest ancestor that
 * does exist — it is on the same volume, which is all the probe needs.
 */
function nearestExistingAncestor(pathname: string): string {
  let current = path.resolve(pathname)
  for (;;) {
    if (fs.existsSync(current)) return current
    const parent = path.dirname(current)
    if (parent === current) return current
    current = parent
  }
}

export async function probeAndroidStorage(root: string): Promise<AndroidStorageReport> {
  const base = {
    root,
    recommendedBytes: ANDROID_SETUP_RECOMMENDED_BYTES,
    minimumBytes: ANDROID_SETUP_MINIMUM_BYTES
  }
  try {
    const probe = nearestExistingAncestor(root)
    const stats = await fs.promises.statfs(probe)
    // `bavail`, not `bfree`: the blocks an unprivileged process may actually
    // claim. On Windows libuv maps this to the caller's free-space quota.
    const freeBytes = Number(stats.bavail) * Number(stats.bsize)
    const totalBytes = Number(stats.blocks) * Number(stats.bsize)
    if (!Number.isFinite(freeBytes) || !Number.isFinite(totalBytes)) {
      return { ...base, freeBytes: null, totalBytes: null, level: 'unknown' }
    }
    return { ...base, root: probe, freeBytes, totalBytes, level: levelFor(freeBytes) }
  } catch {
    return { ...base, freeBytes: null, totalBytes: null, level: 'unknown' }
  }
}
