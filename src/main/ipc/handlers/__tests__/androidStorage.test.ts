import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  configured: null as string | null,
  getPath: vi.fn()
}))

vi.mock('@application', () => ({
  application: { getPath: mocks.getPath }
}))

vi.mock('@main/core/paths/androidDataRoot', () => ({
  resolveAndroidDataRoot: () => mocks.configured,
  normalizeAndroidDataRoot: (root: string) => {
    if (!root.trim()) throw new Error('Android data root cannot be empty')
    const normalized = path.normalize(root)
    if (!path.isAbsolute(normalized)) throw new Error('Android data root must be an absolute path')
    return normalized
  },
  writeAndroidDataRoot: (root: string) => {
    mocks.configured = root
    return root
  },
  clearAndroidDataRoot: () => {
    mocks.configured = null
  }
}))

import { androidStorageHandlers } from '../androidStorage'

describe('androidStorageHandlers', () => {
  let dir: string

  beforeEach(() => {
    mocks.configured = null
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-android-storage-'))
    mocks.getPath.mockImplementation((key: string) =>
      key === 'feature.android.sdk' ? path.join(dir, 'app', 'sdk') : path.join(dir, 'app', 'platform-tools')
    )
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reports the default root and requires no restart when unconfigured', async () => {
    const status = await androidStorageHandlers['android.get_data_root'](undefined, {} as never)
    expect(status.root).toBeNull()
    expect(status.effectiveRoot).toBe(path.join(dir, 'app'))
    expect(status.requiresRestart).toBe(false)
  })

  it('reports a restart requirement until the process picks up the new root', async () => {
    const custom = path.join(dir, 'custom')
    const status = await androidStorageHandlers['android.set_data_root']({ root: custom }, {} as never)
    expect(status.root).toBe(custom)
    expect(status.effectiveRoot).toBe(custom)
    expect(status.requiresRestart).toBe(true)
  })

  it('creates and validates the directory before persisting it', async () => {
    const custom = path.join(dir, 'new-root')
    await androidStorageHandlers['android.set_data_root']({ root: custom }, {} as never)
    expect(fs.statSync(custom).isDirectory()).toBe(true)
    await expect(
      androidStorageHandlers['android.set_data_root']({ root: 'relative/path' }, {} as never)
    ).rejects.toThrow(/absolute/u)
  })

  it('clears the override', async () => {
    const custom = path.join(dir, 'custom')
    await androidStorageHandlers['android.set_data_root']({ root: custom }, {} as never)
    const status = await androidStorageHandlers['android.clear_data_root'](undefined, {} as never)
    expect(status.root).toBeNull()
    expect(status.requiresRestart).toBe(false)
  })

  it('reports free space for the effective data root', async () => {
    const status = await androidStorageHandlers['android.get_storage_status'](undefined, {} as never)
    expect(status.recommendedBytes).toBeGreaterThan(status.minimumBytes)
    expect(['ok', 'low', 'critical', 'unknown']).toContain(status.level)
    // The managed root has not been created yet, so the probe reports the
    // volume through its nearest existing ancestor.
    expect(status.root).toBe(dir)
  })
})
