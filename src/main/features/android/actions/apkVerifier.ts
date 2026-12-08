/**
 * Cheap, local checks on an APK before handing it to `adb install`.
 *
 * This is not an antivirus and it does not try to be one: the goal is to fail fast on a
 * truncated download or a file that is not an APK at all, and to let a caller that already
 * knows the expected hash prove the bytes on disk are the ones it meant to install. Anything
 * beyond that (signature trust, malware) is the device's job, and the install result carries
 * the system's verdict.
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'

/** 'PK\x03\x04' — local file header signature at offset 0 of a zip. */
const ZIP_LOCAL_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04])
/** End-of-central-directory signature, scanned backwards from the file tail. */
const EOCD_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06])
/** EOCD is at most 65557 bytes from the end (comment field is 16-bit). */
const EOCD_SCAN_BYTES = 22 + 0xffff

export type ApkRejection = 'EMPTY_FILE' | 'NOT_A_ZIP' | 'TRUNCATED_ZIP' | 'SHA256_MISMATCH'

export interface ApkVerification {
  ok: boolean
  size: number
  sha256: string
  reason?: ApkRejection
  message?: string
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

/**
 * @param expectedSha256 when given, the file must match it exactly (case-insensitive).
 */
export async function verifyApk(filePath: string, expectedSha256?: string): Promise<ApkVerification> {
  const info = await stat(filePath).catch(() => null)
  if (!info || info.size === 0) {
    return { ok: false, size: 0, sha256: '', reason: 'EMPTY_FILE', message: 'APK file is missing or empty' }
  }
  if (info.size < ZIP_LOCAL_HEADER.length) {
    return { ok: false, size: info.size, sha256: '', reason: 'NOT_A_ZIP', message: 'APK file is too small to be a zip' }
  }

  const handle = await open(filePath, 'r')
  try {
    const head = Buffer.alloc(ZIP_LOCAL_HEADER.length)
    await handle.read(head, 0, head.length, 0)
    if (!head.equals(ZIP_LOCAL_HEADER)) {
      return {
        ok: false,
        size: info.size,
        sha256: '',
        reason: 'NOT_A_ZIP',
        message: 'File is not an APK (missing zip header)'
      }
    }

    // A zip without its central directory is a partial download; `adb install` would report
    // INVALID_APK, but a clear local message is more useful than that.
    const tailStart = Math.max(0, info.size - EOCD_SCAN_BYTES)
    const tail = Buffer.alloc(info.size - tailStart)
    await handle.read(tail, 0, tail.length, tailStart)
    if (tail.lastIndexOf(EOCD_SIGNATURE) < 0) {
      return {
        ok: false,
        size: info.size,
        sha256: '',
        reason: 'TRUNCATED_ZIP',
        message: 'APK archive is incomplete (no central directory); the download may have been cut short'
      }
    }
  } finally {
    await handle.close()
  }

  const sha256 = await sha256File(filePath)
  if (expectedSha256 && sha256.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
    return {
      ok: false,
      size: info.size,
      sha256,
      reason: 'SHA256_MISMATCH',
      message: `APK hash ${sha256} does not match the expected ${expectedSha256}`
    }
  }
  return { ok: true, size: info.size, sha256 }
}
