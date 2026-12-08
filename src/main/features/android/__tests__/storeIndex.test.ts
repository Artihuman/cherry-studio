import { describe, expect, it } from 'vitest'

import { parseStoreIndex, selectInstallTarget } from '../store/storeIndex'
import type { StoreAppEntry } from '../store/storeIndex'

const REPO_ADDRESS = 'https://f-droid.org/repo/'
const VALID_SHA256 = 'a'.repeat(64)

/** A minimally valid package the tests can extend per case. */
function validPackage(metadataOverrides: Record<string, unknown> = {}, versions?: unknown) {
  return {
    metadata: {
      name: { en: 'App' },
      summary: { en: 'Summary' },
      license: 'MIT',
      ...metadataOverrides
    },
    versions: versions ?? {
      '1': {
        manifest: { versionName: '1.0', versionCode: 1, usesSdk: { minSdkVersion: 21 } },
        file: { name: 'app.apk', sha256: VALID_SHA256, size: 1000 }
      }
    }
  }
}

function buildIndex(packages: Record<string, unknown>) {
  return {
    repo: { address: REPO_ADDRESS, timestamp: 1_700_000_000_000, version: 2 },
    packages
  }
}

describe('parseStoreIndex', () => {
  it('parses a normal entry and builds apk/icon URLs from the repo address', () => {
    const index = buildIndex({
      'com.example.app1': {
        metadata: {
          name: { 'zh-CN': '示例应用', en: 'Sample App' },
          summary: { en: 'A sample application' },
          icon: { name: 'ic_launcher.png', sha256: 'b'.repeat(64), size: 8192 },
          categories: ['System'],
          license: 'GPL-3.0-only',
          added: '2021-01-01',
          lastUpdated: '2021-06-01',
          antiFeatures: ['Ads']
        },
        versions: {
          '2': {
            manifest: { versionName: '2.0', versionCode: 2, usesSdk: { minSdkVersion: 23 } },
            file: { name: 'app1-2.0.apk', sha256: VALID_SHA256, size: 20_000 }
          },
          '1': {
            manifest: { versionName: '1.0', versionCode: 1, usesSdk: { minSdkVersion: 21 } },
            file: { name: 'app1-1.0.apk', sha256: 'c'.repeat(64), size: 10_000 }
          }
        }
      }
    })

    const { entries, meta } = parseStoreIndex(index, { address: REPO_ADDRESS, locale: 'zh-CN' })

    expect(entries).toHaveLength(1)
    const entry: StoreAppEntry = entries[0]
    expect(entry.packageName).toBe('com.example.app1')
    expect(entry.name).toBe('示例应用')
    expect(entry.summary).toBe('A sample application')
    expect(entry.iconUrl).toBe('https://f-droid.org/repo/icons/ic_launcher.png')
    expect(entry.versionName).toBe('2.0')
    expect(entry.versionCode).toBe(2)
    expect(entry.minSdk).toBe(23)
    expect(entry.apkUrl).toBe('https://f-droid.org/repo/app1-2.0.apk')
    expect(entry.apkSha256).toBe(VALID_SHA256)
    expect(entry.apkSize).toBe(20_000)
    expect(entry.categories).toEqual(['System'])
    expect(entry.antiFeatures).toEqual(['Ads'])
    expect(entry.license).toBe('GPL-3.0-only')
    expect(entry.source).toBe('https://f-droid.org/repo')
    expect(entry.addedAt).toBe(Date.parse('2021-01-01'))
    expect(entry.lastUpdatedAt).toBe(Date.parse('2021-06-01'))

    expect(meta.address).toBe('https://f-droid.org/repo')
    expect(meta.generatedAt).toBe(1_700_000_000_000)
    expect(meta.totalApps).toBe(1)
    expect(meta.entriesWithHash).toBe(1)
    expect(meta.skipped).toBe(0)
  })

  it('matches the requested locale, then primary language, then English', () => {
    const index = buildIndex({
      'com.example.zh': validPackage({ name: { 'zh-CN': '中文应用', en: 'English Name' } }),
      'com.example.en-only': validPackage({ name: { en: 'English Only' } }),
      'com.example.de': validPackage({ name: { de: 'Deutsch' } })
    })

    const zh = parseStoreIndex(index, { address: REPO_ADDRESS, locale: 'zh-CN' })
    const byName = Object.fromEntries(zh.entries.map((entry) => [entry.packageName, entry.name]))
    expect(byName['com.example.zh']).toBe('中文应用')
    expect(byName['com.example.en-only']).toBe('English Only')

    const de = parseStoreIndex(index, { address: REPO_ADDRESS, locale: 'de-DE' })
    expect(de.entries.find((entry) => entry.packageName === 'com.example.de')?.name).toBe('Deutsch')
  })

  it('keeps entries with a missing or malformed sha256 and blocks install preflight', () => {
    const index = buildIndex({
      'com.example.no-hash': {
        metadata: { name: { en: 'No Hash' } },
        versions: {
          '1': {
            manifest: { versionName: '1.0', versionCode: 1 },
            file: { name: 'no-hash.apk', size: 5000 }
          }
        }
      },
      'com.example.bad-hash': {
        metadata: { name: { en: 'Bad Hash' } },
        versions: {
          '1': {
            manifest: { versionName: '1.0', versionCode: 1 },
            file: { name: 'bad-hash.apk', sha256: 'too-short', size: 5000 }
          }
        }
      }
    })

    const { entries, meta } = parseStoreIndex(index, { address: REPO_ADDRESS })

    expect(entries).toHaveLength(2)
    for (const entry of entries) {
      expect(entry.apkSha256).toBeNull()
      expect(selectInstallTarget(entry)).toEqual({ ok: false, reason: 'NO_SHA256' })
    }
    expect(meta.entriesWithHash).toBe(0)
    expect(meta.skipped).toBe(0)
  })

  it('skips apps without metadata or a downloadable version and counts them', () => {
    const index = buildIndex({
      'com.example.no-metadata': {
        versions: {
          '1': {
            manifest: { versionName: '1.0', versionCode: 1 },
            file: { name: 'orphan.apk', sha256: VALID_SHA256, size: 1000 }
          }
        }
      },
      'com.example.no-file': validPackage(
        {},
        {
          '1': { manifest: { versionName: '1.0', versionCode: 1 }, file: {} }
        }
      )
    })

    const { entries, meta } = parseStoreIndex(index, { address: REPO_ADDRESS })

    expect(entries).toHaveLength(0)
    expect(meta.skipped).toBe(2)
  })

  it('truncates to maxApps in packageName lexicographic order', () => {
    const packages: Record<string, unknown> = {}
    for (const letter of ['a', 'b', 'c', 'd', 'e']) {
      packages[`com.example.${letter}`] = validPackage()
    }
    const index = buildIndex(packages)

    const { entries, meta } = parseStoreIndex(index, { address: REPO_ADDRESS, maxApps: 3 })

    expect(entries.map((entry) => entry.packageName)).toEqual(['com.example.a', 'com.example.b', 'com.example.c'])
    expect(meta.totalApps).toBe(3)
  })

  it('does not throw on a non-object or malformed document', () => {
    expect(() => parseStoreIndex(null, { address: REPO_ADDRESS })).not.toThrow()
    expect(parseStoreIndex(null, { address: REPO_ADDRESS }).entries).toHaveLength(0)
    expect(parseStoreIndex('not-an-object', { address: REPO_ADDRESS }).meta.skipped).toBe(0)
    expect(parseStoreIndex({ packages: 42 }, { address: REPO_ADDRESS }).entries).toHaveLength(0)
  })

  it('refuses to install when a cached entry carries a digest that is not a sha256', () => {
    // The on-disk cache is re-read without re-parsing, so the target selection itself has to
    // reject a digest the parser would never have written.
    const base: StoreAppEntry = {
      packageName: 'com.example.hand-edited',
      name: 'Hand Edited',
      summary: null,
      iconUrl: null,
      versionName: '1.0',
      versionCode: 1,
      apkUrl: 'https://f-droid.org/repo/hand-edited.apk',
      apkSha256: 'a'.repeat(63),
      apkSize: 1000,
      minSdk: 21,
      categories: [],
      antiFeatures: [],
      license: null,
      source: 'https://f-droid.org',
      addedAt: null,
      lastUpdatedAt: null
    }
    expect(selectInstallTarget(base)).toEqual({ ok: false, reason: 'NO_SHA256' })
    expect(selectInstallTarget({ ...base, apkSha256: VALID_SHA256 })).toEqual({
      ok: true,
      url: base.apkUrl,
      sha256: VALID_SHA256
    })
    expect(selectInstallTarget({ ...base, apkUrl: '' })).toEqual({ ok: false, reason: 'NO_URL' })
  })
})
