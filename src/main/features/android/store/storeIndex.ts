/**
 * Pure parser for an F-Droid index-v2 document.
 *
 * No network, no filesystem, no electron: the caller hands us the already
 * `JSON.parse`'d object and we return normalized entries plus index metadata.
 * A malformed application is skipped rather than thrown away the whole index.
 */

const DEFAULT_MAX_APPS = 20_000
const SHA256_HEX_PATTERN = /^[0-9a-fA-F]{64}$/
const MAX_NAME_LENGTH = 200
const MAX_SUMMARY_LENGTH = 2000

/** One installable application as surfaced to the Android store UI. */
export interface StoreAppEntry {
  packageName: string
  name: string | null
  summary: string | null
  iconUrl: string | null
  versionName: string | null
  versionCode: number | null
  apkUrl: string
  apkSha256: string | null
  apkSize: number | null
  minSdk: number | null
  categories: string[]
  antiFeatures: string[]
  license: string | null
  source: string
  addedAt: number | null
  lastUpdatedAt: number | null
}

/** Aggregate facts about the parsed index, for caching and display. */
export interface StoreIndexMeta {
  address: string
  generatedAt: number | null
  totalApps: number
  entriesWithHash: number
  skipped: number
}

export interface ParseStoreIndexOptions {
  /** Repository base URL; a trailing slash is trimmed before URLs are built. */
  address: string
  /** BCP47 locale used to pick localized names and summaries. */
  locale?: string
  /** Cap on returned entries; defaults to 20000. */
  maxApps?: number
}

export type InstallTarget = { ok: true; url: string; sha256: string } | { ok: false; reason: 'NO_SHA256' | 'NO_URL' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    const text = asString(item, 100)
    if (text !== null) seen.add(text)
  }
  return [...seen]
}

function parseTimestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Exact locale match, then primary language, then English, then any entry. */
function pickLocalized(dictionary: unknown, locale: string, maxLength: number): string | null {
  if (!isRecord(dictionary)) return null
  const primary = locale.split('-')[0]
  for (const code of [locale, primary, 'en']) {
    const text = asString(dictionary[code], maxLength)
    if (text !== null) return text
  }
  for (const value of Object.values(dictionary)) {
    const text = asString(value, maxLength)
    if (text !== null) return text
  }
  return null
}

interface SelectedVersion {
  versionName: string | null
  versionCode: number | null
  fileName: string
  sha256: string | null
  size: number | null
  minSdk: number | null
}

function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_PATTERN.test(value)
}

/** Pick the highest versionCode among versions that carry a downloadable file. */
function selectVersion(versions: unknown): SelectedVersion | null {
  if (!isRecord(versions)) return null
  let best: SelectedVersion | null = null
  let bestCode = Number.NEGATIVE_INFINITY

  for (const version of Object.values(versions)) {
    if (!isRecord(version)) continue
    const file = isRecord(version.file) ? version.file : null
    const fileName = typeof file?.name === 'string' ? file.name.trim() : ''
    if (fileName === '') continue

    const manifest = isRecord(version.manifest) ? version.manifest : {}
    const versionCode = asNumber(manifest.versionCode)
    const code = versionCode ?? Number.NEGATIVE_INFINITY
    const usesSdk = isRecord(manifest.usesSdk) ? manifest.usesSdk : {}

    const candidate: SelectedVersion = {
      versionName: typeof manifest.versionName === 'string' ? manifest.versionName.trim() || null : null,
      versionCode,
      fileName,
      sha256: isValidSha256(file?.sha256) ? file.sha256 : null,
      size: asNumber(file?.size),
      minSdk: asNumber(usesSdk.minSdkVersion)
    }

    if (best === null || code > bestCode) {
      best = candidate
      bestCode = code
    }
  }
  return best
}

export function parseStoreIndex(
  raw: unknown,
  options: ParseStoreIndexOptions
): { entries: StoreAppEntry[]; meta: StoreIndexMeta } {
  const repoAddress = options.address.replace(/\/+$/, '')
  const maxApps = options.maxApps ?? DEFAULT_MAX_APPS
  const locale = options.locale ?? 'en'

  const emptyMeta: StoreIndexMeta = {
    address: repoAddress,
    generatedAt: null,
    totalApps: 0,
    entriesWithHash: 0,
    skipped: 0
  }

  if (!isRecord(raw)) return { entries: [], meta: emptyMeta }
  const repo = isRecord(raw.repo) ? raw.repo : {}
  const packages = raw.packages
  if (!isRecord(packages)) return { entries: [], meta: emptyMeta }

  const generatedAt = asNumber(repo.timestamp)
  const collected: StoreAppEntry[] = []
  let skipped = 0

  for (const [packageName, rawApp] of Object.entries(packages)) {
    if (!isRecord(rawApp)) {
      skipped += 1
      continue
    }
    const metadata = isRecord(rawApp.metadata) ? rawApp.metadata : null
    if (metadata === null) {
      skipped += 1
      continue
    }

    const selected = selectVersion(rawApp.versions)
    if (selected === null) {
      skipped += 1
      continue
    }

    const icon = isRecord(metadata.icon) ? metadata.icon : null
    const iconName = typeof icon?.name === 'string' ? icon.name.trim() : ''
    const iconUrl = iconName === '' ? null : `${repoAddress}/icons/${iconName}`

    collected.push({
      packageName,
      name: pickLocalized(metadata.name, locale, MAX_NAME_LENGTH),
      summary: pickLocalized(metadata.summary, locale, MAX_SUMMARY_LENGTH),
      iconUrl,
      versionName: selected.versionName,
      versionCode: selected.versionCode,
      apkUrl: `${repoAddress}/${selected.fileName}`,
      apkSha256: selected.sha256,
      apkSize: selected.size,
      minSdk: selected.minSdk,
      categories: asStringArray(metadata.categories),
      antiFeatures: asStringArray(metadata.antiFeatures),
      license: asString(metadata.license, 200),
      source: repoAddress,
      addedAt: parseTimestamp(metadata.added),
      lastUpdatedAt: parseTimestamp(metadata.lastUpdated)
    })
  }

  collected.sort((a, b) => a.packageName.localeCompare(b.packageName))
  const entries = collected.length > maxApps ? collected.slice(0, maxApps) : collected

  return {
    entries,
    meta: {
      address: repoAddress,
      generatedAt,
      totalApps: entries.length,
      entriesWithHash: entries.filter((entry) => entry.apkSha256 !== null).length,
      skipped
    }
  }
}

/** Pre-installation preflight: an entry without a URL or hash is blocked here. */
export function selectInstallTarget(entry: StoreAppEntry): InstallTarget {
  if (entry.apkUrl === '') return { ok: false, reason: 'NO_URL' }
  // A digest that is not a whole sha256 is no digest: the cache on disk is rebuilt from the
  // index, but a hand-edited or truncated copy must not turn into an "expected" value.
  if (entry.apkSha256 === null || !SHA256_HEX_PATTERN.test(entry.apkSha256)) return { ok: false, reason: 'NO_SHA256' }
  return { ok: true, url: entry.apkUrl, sha256: entry.apkSha256 }
}
