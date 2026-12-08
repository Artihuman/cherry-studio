import { createHash } from 'node:crypto'

import { mockFileObservationService } from '@test-mocks/renderer/FileObservationService'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ipcApi } from '@renderer/ipc'
import { ContentHashSchema } from '@shared/data/types/file'
import { AbsoluteFilePathSchema } from '@shared/types/file'

import { FileEditSessionManager } from '../FileEditSessionManager'

vi.mock('@renderer/ipc', () => ({ ipcApi: { request: vi.fn(), on: vi.fn(() => () => {}) } }))

const path = AbsoluteFilePathSchema.parse('/notes/canvas.md')
const handle = { kind: 'path', path } as const
const hash = (value: string) => ContentHashSchema.parse(`sha256:${createHash('sha256').update(value).digest('hex')}`)

let manager: FileEditSessionManager
let writes: string[]

function snapshot(text: string) {
  const data = new TextEncoder().encode(text)
  return { data, baseline: { version: { mtime: 123, size: data.length }, contentHash: hash(text) } }
}

beforeEach(() => {
  vi.useFakeTimers()
  mockFileObservationService.reset()
  manager = new FileEditSessionManager()
  writes = []
  let disk = snapshot('initial')
  vi.mocked(ipcApi.request).mockImplementation(async (route, ...args) => {
    const input = args[0]
    if (route === 'file.edit.open') return { editId: crypto.randomUUID() }
    if (route === 'file.edit.read') return disk
    if (route === 'file.edit.close') return undefined
    if (
      route === 'file.edit.write' &&
      input &&
      typeof input === 'object' &&
      'data' in input &&
      typeof input.data !== 'string'
    ) {
      const content = new TextDecoder().decode(input.data)
      writes.push(content)
      disk = snapshot(content)
      return { baseline: disk.baseline, metadataRecoveryPending: false }
    }
    throw new Error(`Unexpected request ${route}`)
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('auto-save debounce maxWait', () => {
  it('still saves an idle edit after the 800ms debounce', async () => {
    const lease = await manager.acquire('notes', handle)
    lease.acceptEdit('idle draft')
    await vi.advanceTimersByTimeAsync(799)
    expect(writes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(writes).toEqual(['idle draft'])
  })

  it('flushes within 5s even when edits never pause', async () => {
    const lease = await manager.acquire('notes', handle)
    for (let index = 1; index <= 12; index++) {
      lease.acceptEdit(`draft-${index}`)
      await vi.advanceTimersByTimeAsync(400)
    }

    // 4.8s of continuous edits: the debounce window never elapsed, but maxWait has not fired yet.
    expect(writes).toEqual([])
    await vi.advanceTimersByTimeAsync(400)
    expect(writes).toContain('draft-12')
  })
})
