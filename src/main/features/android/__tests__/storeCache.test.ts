import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { clearStoreIndexCache, loadStoreIndexCache, saveStoreIndexCache } from '../store/storeCache'
import type { StoreIndexCachePayload } from '../store/storeCache'

const TEMP_PREFIX = path.join(os.tmpdir(), 'store-cache-')
const CACHE_FILE_NAME = 'store-index-v2.json'
const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(TEMP_PREFIX)
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs) {
    await rm(dir, { recursive: true, force: true })
  }
  tempDirs.length = 0
})

function buildPayload(): StoreIndexCachePayload {
  return {
    meta: {
      address: 'https://f-droid.org/repo',
      generatedAt: 1_700_000_000_000,
      totalApps: 1,
      entriesWithHash: 1,
      skipped: 0
    },
    entries: [
      {
        packageName: 'com.example.app',
        name: 'App',
        summary: 'Summary',
        iconUrl: 'https://f-droid.org/repo/icons/ic.png',
        versionName: '1.0',
        versionCode: 1,
        apkUrl: 'https://f-droid.org/repo/app.apk',
        apkSha256: 'a'.repeat(64),
        apkSize: 1000,
        minSdk: 21,
        categories: [],
        antiFeatures: [],
        license: 'MIT',
        source: 'https://f-droid.org/repo',
        addedAt: 1_609_459_200_000,
        lastUpdatedAt: 1_622_505_600_000
      }
    ]
  }
}

describe('storeCache', () => {
  it('writes a cache file and reads the payload back unchanged', async () => {
    const dir = await makeTempDir()
    const payload = buildPayload()

    const filePath = await saveStoreIndexCache(dir, payload)
    expect(path.basename(filePath)).toBe(CACHE_FILE_NAME)

    const loaded = await loadStoreIndexCache(dir)
    expect(loaded).not.toBeNull()
    expect(loaded?.data).toEqual(payload)
    expect(loaded?.ageMs).toBeGreaterThanOrEqual(0)
  })

  it('returns null when the directory or the cache file is missing', async () => {
    const missingDir = path.join(os.tmpdir(), `store-cache-missing-${Date.now()}`)
    await expect(loadStoreIndexCache(missingDir)).resolves.toBeNull()

    const emptyDir = await makeTempDir()
    await expect(loadStoreIndexCache(emptyDir)).resolves.toBeNull()
  })

  it('returns null for a truncated JSON file', async () => {
    const dir = await makeTempDir()
    await writeFile(path.join(dir, CACHE_FILE_NAME), '{', 'utf8')

    await expect(loadStoreIndexCache(dir)).resolves.toBeNull()
  })

  it('reports a non-negative age after a second write', async () => {
    const dir = await makeTempDir()
    await saveStoreIndexCache(dir, buildPayload())
    await saveStoreIndexCache(dir, buildPayload())

    const loaded = await loadStoreIndexCache(dir)
    expect(loaded).not.toBeNull()
    expect(loaded?.ageMs).toBeGreaterThanOrEqual(0)
  })

  it('clears the cache so a subsequent load returns null', async () => {
    const dir = await makeTempDir()
    await saveStoreIndexCache(dir, buildPayload())
    await clearStoreIndexCache(dir)

    await expect(loadStoreIndexCache(dir)).resolves.toBeNull()
  })
})
