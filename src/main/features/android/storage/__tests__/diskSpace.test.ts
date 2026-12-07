import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const statfsMock = vi.hoisted(() => vi.fn())
const existsSyncMock = vi.hoisted(() => vi.fn())

vi.mock('node:fs', () => {
  const fsMock = { existsSync: existsSyncMock, promises: { statfs: statfsMock } }
  return { ...fsMock, default: fsMock }
})

import { ANDROID_SETUP_MINIMUM_BYTES, ANDROID_SETUP_RECOMMENDED_BYTES, probeAndroidStorage } from '../diskSpace'

const GIGABYTE = 1024 ** 3
const BLOCK_SIZE = 4096

/** A `statfs` result for a volume with the given free/total gigabytes. */
function volume(freeGigabytes: number, totalGigabytes = 512) {
  return {
    bsize: BLOCK_SIZE,
    blocks: (totalGigabytes * GIGABYTE) / BLOCK_SIZE,
    bfree: (totalGigabytes * GIGABYTE) / BLOCK_SIZE,
    bavail: (freeGigabytes * GIGABYTE) / BLOCK_SIZE,
    files: 0,
    ffree: 0
  }
}

const TARGET = path.resolve('/android/root')

beforeEach(() => {
  statfsMock.mockReset()
  existsSyncMock.mockReset().mockReturnValue(true)
})

describe('probeAndroidStorage', () => {
  it('reports ok when the volume has room for a comfortable setup', async () => {
    statfsMock.mockResolvedValue(volume(64))
    const report = await probeAndroidStorage(TARGET)
    expect(report.level).toBe('ok')
    expect(report.freeBytes).toBe(64 * GIGABYTE)
    expect(report.totalBytes).toBe(512 * GIGABYTE)
  })

  it('reports low between the recommended and minimum thresholds', async () => {
    statfsMock.mockResolvedValue(volume(6))
    expect((await probeAndroidStorage(TARGET)).level).toBe('low')
  })

  it('reports critical below the minimum, where the setup cannot finish', async () => {
    statfsMock.mockResolvedValue(volume(2))
    const report = await probeAndroidStorage(TARGET)
    expect(report.level).toBe('critical')
    expect(report.minimumBytes).toBe(ANDROID_SETUP_MINIMUM_BYTES)
    expect(report.recommendedBytes).toBe(ANDROID_SETUP_RECOMMENDED_BYTES)
  })

  // `bavail` is the space an unprivileged process may actually claim; `bfree`
  // includes blocks reserved for root and would over-promise.
  it('measures claimable blocks, not the raw free count', async () => {
    statfsMock.mockResolvedValue({ ...volume(64), bfree: (200 * GIGABYTE) / BLOCK_SIZE })
    expect((await probeAndroidStorage(TARGET)).freeBytes).toBe(64 * GIGABYTE)
  })

  // On a first launch the Android root has not been created yet.
  it('falls back to the nearest existing ancestor so a first run can be checked', async () => {
    const parent = path.dirname(TARGET)
    existsSyncMock.mockImplementation((candidate: string) => candidate === parent)
    statfsMock.mockResolvedValue(volume(64))

    const report = await probeAndroidStorage(TARGET)

    expect(report.root).toBe(parent)
    expect(statfsMock).toHaveBeenCalledWith(parent)
    expect(report.level).toBe('ok')
  })

  it('reports unknown instead of throwing when the volume cannot be queried', async () => {
    statfsMock.mockRejectedValue(new Error('EPERM'))
    const report = await probeAndroidStorage(TARGET)
    expect(report.level).toBe('unknown')
    expect(report.freeBytes).toBeNull()
    expect(report.totalBytes).toBeNull()
  })
})
