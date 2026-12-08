import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { sha256File, verifyApk } from '../actions/apkVerifier'

/** A minimal zip: local header + one stored entry + central directory + EOCD. */
function buildZip(payload: string): Buffer {
  const name = 'AndroidManifest.xml'
  const data = Buffer.from(payload)
  const local = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.alloc(4),
    Buffer.from([name.length, 0x00]),
    Buffer.from([data.length % 256, Math.floor(data.length / 256)]),
    Buffer.from(name),
    data
  ])
  const central = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x01, 0x02, 0x14, 0x00, 0x14, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.alloc(8),
    Buffer.from([name.length, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from(name)
  ])
  const eocd = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  return Buffer.concat([local, central, eocd])
}

describe('apkVerifier', () => {
  let dir = ''

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'apk-verifier-'))
  })

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  async function write(name: string, bytes: Buffer): Promise<string> {
    const file = path.join(dir, name)
    await writeFile(file, bytes)
    return file
  }

  it('accepts a well-formed zip and returns its sha256', async () => {
    const file = await write('good.apk', buildZip('hello'))
    const result = await verifyApk(file)

    expect(result.ok).toBe(true)
    expect(result.reason).toBeUndefined()
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.sha256).toBe(await sha256File(file))
    expect(result.size).toBeGreaterThan(0)
  })

  it('rejects a missing or empty file', async () => {
    const empty = await write('empty.apk', Buffer.alloc(0))
    const missing = path.join(dir, 'nope.apk')

    expect(await verifyApk(empty)).toMatchObject({ ok: false, reason: 'EMPTY_FILE' })
    expect(await verifyApk(missing)).toMatchObject({ ok: false, reason: 'EMPTY_FILE' })
  })

  it('rejects a file that is not a zip', async () => {
    const file = await write('not-a-zip.apk', Buffer.from('this is definitely not an archive at all'))

    expect(await verifyApk(file)).toMatchObject({ ok: false, reason: 'NOT_A_ZIP' })
  })

  it('rejects a zip whose central directory was cut off', async () => {
    const truncated = buildZip('hello').subarray(0, 40)
    const file = await write('truncated.apk', Buffer.from(truncated))

    expect(await verifyApk(file)).toMatchObject({ ok: false, reason: 'TRUNCATED_ZIP' })
  })

  it('enforces the expected hash case-insensitively', async () => {
    const file = await write('hash.apk', buildZip('hello'))
    const digest = await sha256File(file)

    expect((await verifyApk(file, digest)).ok).toBe(true)
    expect((await verifyApk(file, digest.toUpperCase())).ok).toBe(true)
    expect(await verifyApk(file, 'f'.repeat(64))).toMatchObject({ ok: false, reason: 'SHA256_MISMATCH' })
  })
})
