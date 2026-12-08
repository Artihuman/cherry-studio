/**
 * File-backed cache for the parsed store index.
 *
 * Kept free of electron and service dependencies: the caller owns the directory,
 * this module only writes, reads back, and clears a single JSON file inside it.
 */

import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import type { StoreAppEntry, StoreIndexMeta } from './storeIndex'

const CACHE_FILE_NAME = 'store-index-v2.json'

/** Shape persisted to disk: the parsed entries together with their metadata. */
export interface StoreIndexCachePayload {
  meta: StoreIndexMeta
  entries: StoreAppEntry[]
}

export interface LoadedStoreIndexCache {
  data: StoreIndexCachePayload
  ageMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPayload(value: unknown): value is StoreIndexCachePayload {
  return isRecord(value) && isRecord(value.meta) && Array.isArray(value.entries)
}

/**
 * Write the index to `<dir>/store-index-v2.json` atomically: a temporary file
 * in the same directory is renamed over the destination so a crash mid-write
 * cannot leave a half-written cache behind.
 *
 * @returns the absolute path of the written cache file
 */
export async function saveStoreIndexCache(dir: string, data: StoreIndexCachePayload): Promise<string> {
  await mkdir(dir, { recursive: true })
  const finalPath = path.resolve(dir, CACHE_FILE_NAME)
  const tmpPath = `${finalPath}.tmp`
  await writeFile(tmpPath, JSON.stringify(data), 'utf8')
  await rename(tmpPath, finalPath)
  return finalPath
}

/**
 * Read the cached index. Returns `null` when the directory or file is missing,
 * the JSON is corrupted, or the structure does not match the expected payload.
 */
export async function loadStoreIndexCache(dir: string): Promise<LoadedStoreIndexCache | null> {
  const cachePath = path.resolve(dir, CACHE_FILE_NAME)

  let info
  try {
    info = await stat(cachePath)
  } catch {
    return null
  }

  let raw: string
  try {
    raw = await readFile(cachePath, 'utf8')
  } catch {
    return null
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isPayload(parsed)) return null

  const ageMs = Math.max(0, Date.now() - info.mtimeMs)
  return { data: parsed, ageMs }
}

/** Remove the cached index file if it exists; missing files are not an error. */
export async function clearStoreIndexCache(dir: string): Promise<void> {
  await rm(path.resolve(dir, CACHE_FILE_NAME), { force: true })
}
