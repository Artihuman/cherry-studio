/**
 * IPC handler registration tests for Phase 2 File channels.
 *
 * Verifies that the remaining legacy entry channels are registered on
 * `ipcMain.handle`, while renderer-facing permanent deletion stays exclusively
 * on the protected IpcApi routes.
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { setupTestDatabase } from '@test-helpers/db'
import { MockMainDbServiceUtils } from '@test-mocks/main/DbService'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { application } from '@application'
import { fileEntryTable } from '@data/db/schemas/file'
import { BaseService } from '@main/core/lifecycle'
import { ipcHandlers } from '@main/ipc/handlers/ipcHandlers'
import { IpcRouter } from '@main/ipc/IpcRouter'
import { ipcRequestSchemas } from '@shared/ipc/schemas/ipcSchemas'

vi.mock('@application', async () => {
  const { mockApplicationFactory } = await import('@test-mocks/main/application')
  return mockApplicationFactory()
})

const { FileManager } = await import('../FileManager')
const { danglingCache } = await import('../danglingCache')

describe('FileManager v2 IpcApi handler registration', () => {
  const dbh = setupTestDatabase()
  let tmp: string
  let internalRoot: string
  let fm: InstanceType<typeof FileManager>
  const router = new IpcRouter(ipcRequestSchemas, ipcHandlers)
  const ctx = { senderId: null }

  beforeEach(async () => {
    MockMainDbServiceUtils.setDb(dbh.db)
    tmp = await mkdtemp(path.join(tmpdir(), 'cherry-fm-ipc-v2-'))
    internalRoot = path.join(tmp, 'files-internal')
    await mkdir(internalRoot, { recursive: true })
    vi.mocked(application.getPath).mockImplementation((key: string, filename?: string) => {
      if (key === 'feature.files.data') {
        return filename ? path.join(internalRoot, filename) : internalRoot
      }
      if (key === 'feature.files.intakes') {
        return path.join(tmp, 'intakes', filename ?? '')
      }
      return path.join(tmp, key, filename ?? '')
    })
    BaseService.resetInstances()
    danglingCache.clear()
    fm = new FileManager()
    const defaultGet = vi.mocked(application.get).getMockImplementation()
    vi.mocked(application.get).mockImplementation(((name: string) => {
      if (name === 'FileManager') return fm
      return defaultGet?.(name as never)
    }) as typeof application.get)
    await (fm as unknown as { onInit(): Promise<void> }).onInit()
  })

  afterEach(async () => {
    await rm(tmp, { recursive: true, force: true })
  })

  it('createInternalEntry handler creates a file from bytes and returns a FileEntry', async () => {
    const params = {
      source: 'bytes' as const,
      data: new Uint8Array([104, 101, 108, 108, 111]),
      name: 'hello',
      ext: 'txt',
      cleanupPolicy: 'manual' as const
    }
    const result = (await router.dispatch('file.create_internal_entry', params, ctx)) as Awaited<
      ReturnType<typeof fm.createInternalEntry>
    >

    expect(result).toMatchObject({
      origin: 'internal',
      name: 'hello',
      ext: 'txt',
      size: 5
    })
  })

  it('ensureExternalEntry handler upserts an external entry', async () => {
    const extFile = path.join(tmp, 'external.pdf')
    await writeFile(extFile, '%PDF-1.4')

    const result = (await router.dispatch(
      'file.ensure_external_entry',
      { externalPath: extFile, cleanupPolicy: 'manual' },
      ctx
    )) as Awaited<ReturnType<typeof fm.ensureExternalEntry>>
    expect(result).toMatchObject({
      origin: 'external',
      externalPath: extFile,
      name: 'external',
      ext: 'pdf'
    })

    // Idempotent — second call returns the same entry
    const result2 = (await router.dispatch(
      'file.ensure_external_entry',
      { externalPath: extFile, cleanupPolicy: 'manual' },
      ctx
    )) as Awaited<ReturnType<typeof fm.ensureExternalEntry>>
    expect(result2.id).toBe(result.id)
  })

  it('createInternalEntry rejects unsafe bytes.name at the schema boundary', async () => {
    // path separator
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        {
          source: 'bytes' as const,
          data: new Uint8Array([1]),
          name: '../etc/passwd',
          ext: 'txt',
          cleanupPolicy: 'manual'
        },
        ctx
      )
    ).rejects.toThrow()
    // null byte
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        {
          source: 'bytes' as const,
          data: new Uint8Array([1]),
          name: 'a\0b',
          ext: 'txt',
          cleanupPolicy: 'manual'
        },
        ctx
      )
    ).rejects.toThrow()
    // whitespace-only
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        {
          source: 'bytes' as const,
          data: new Uint8Array([1]),
          name: '   ',
          ext: 'txt',
          cleanupPolicy: 'manual'
        },
        ctx
      )
    ).rejects.toThrow()
  })

  it('createInternalEntry rejects malformed url at the schema boundary', async () => {
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        { source: 'url' as const, url: 'not-a-url', cleanupPolicy: 'manual' },
        ctx
      )
    ).rejects.toThrow()
  })

  it('createInternalEntry rejects renderer-supplied contentHash at the schema boundary', async () => {
    // Every other field is valid, so only the renderer-supplied contentHash can trip the rejection.
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        {
          source: 'bytes' as const,
          data: new Uint8Array([1]),
          name: 'payload',
          ext: 'bin',
          cleanupPolicy: 'manual',
          contentHash: 'xxh3-64:deadbeefdeadbeef'
        },
        ctx
      )
    ).rejects.toThrow()
    // The rejection must happen at the schema boundary, before any DB row or file is written.
    expect(await dbh.db.select().from(fileEntryTable)).toHaveLength(0)
    expect(await readdir(internalRoot)).toHaveLength(0)
  })

  it('createInternalEntry rejects relative path source at the schema boundary', async () => {
    await expect(
      router.dispatch(
        'file.create_internal_entry',
        { source: 'path' as const, path: 'relative/file.txt', cleanupPolicy: 'manual' },
        ctx
      )
    ).rejects.toThrow()
  })

  it('ensureExternalEntry rejects relative externalPath at the schema boundary', async () => {
    await expect(
      router.dispatch('file.ensure_external_entry', { externalPath: 'relative.pdf', cleanupPolicy: 'manual' }, ctx)
    ).rejects.toThrow()
  })

  it('getPhysicalPath handler returns the filesystem path for an internal entry', async () => {
    // First create an entry so we have a valid id
    const entry = (await router.dispatch(
      'file.create_internal_entry',
      {
        source: 'bytes' as const,
        data: new Uint8Array([1, 2, 3]),
        name: 'data',
        ext: 'bin',
        cleanupPolicy: 'manual'
      },
      ctx
    )) as Awaited<ReturnType<typeof fm.createInternalEntry>>

    const physicalPath = (await router.dispatch('file.get_physical_path', { id: entry.id }, ctx)) as string
    expect(physicalPath).toContain(entry.id)
    expect(physicalPath).toContain('bin')
  })

  it('does not declare a permanentDelete route on IpcApi schemas', () => {
    expect(Object.keys(ipcRequestSchemas)).not.toContain('file:permanentDelete')
    expect(Object.keys(ipcRequestSchemas)).not.toContain('file.permanent_delete')
  })
})
