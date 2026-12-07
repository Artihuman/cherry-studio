import type * as NodeChildProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as AdbClientModule from '../adb/adbClient'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execBinaryText: vi.fn(),
  getPath: vi.fn()
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeChildProcess>()
  return { ...actual, spawn: mocks.spawn }
})

vi.mock('../adb/adbClient', async (importOriginal) => {
  const actual = await importOriginal<typeof AdbClientModule>()
  return { ...actual, execBinaryText: mocks.execBinaryText, execBinaryBuffer: vi.fn() }
})

vi.mock('@application', () => ({
  application: { getPath: mocks.getPath }
}))

import { AndroidMediaManager } from '../media/mediaManager'

type FakeChild = EventEmitter & {
  killed: boolean
  kill: () => boolean
  stdout: PassThrough
  stderr: PassThrough
  stdin: PassThrough
}

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.killed = false
  child.kill = vi.fn(() => {
    child.killed = true
    return true
  })
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.stdin = new PassThrough()
  return child
}

describe('AndroidMediaManager', () => {
  let dir: string
  let manager: AndroidMediaManager

  beforeEach(async () => {
    vi.clearAllMocks()
    dir = await mkdtemp(path.join(tmpdir(), 'cherry-android-media-'))
    mocks.getPath.mockReturnValue(dir)
    mocks.execBinaryText.mockResolvedValue({ stdout: '', stderr: '' })
    manager = new AndroidMediaManager()
  })

  afterEach(async () => {
    manager.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  it('reports a recording as stopped when the device process exits on its own', async () => {
    const first = fakeChild()
    mocks.spawn.mockReturnValueOnce(first)

    await manager.startRecording('adb', 'emulator-5554')
    expect(manager.getStatus('emulator-5554').recording).toBe(true)

    first.emit('exit', 0)
    expect(manager.getStatus('emulator-5554').recording).toBe(false)
  })

  it('allows a new recording after the previous one finished', async () => {
    const first = fakeChild()
    const second = fakeChild()
    mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(second)

    await manager.startRecording('adb', 'device')
    first.emit('exit', 0)
    await manager.startRecording('adb', 'device')

    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    expect(manager.getStatus('device').recording).toBe(true)
  })

  it('clears recording state instead of crashing when adb cannot be spawned', async () => {
    const child = fakeChild()
    mocks.spawn.mockReturnValueOnce(child)

    await manager.startRecording('adb', 'device')
    child.emit('error', new Error('spawn adb ENOENT'))

    expect(manager.getStatus('device').recording).toBe(false)
  })

  it('stops the live stream when the adb process fails to spawn', async () => {
    const adb = fakeChild()
    const ffmpeg = fakeChild()
    mocks.spawn.mockReturnValueOnce(adb).mockReturnValueOnce(ffmpeg)

    await manager.startLiveStream('adb', 'device', 'rtmp://localhost/live')
    expect(manager.getStatus('device').liveStreaming).toBe(true)

    adb.emit('error', new Error('spawn adb ENOENT'))

    expect(manager.getStatus('device').liveStreaming).toBe(false)
    expect(adb.kill).toHaveBeenCalled()
    expect(ffmpeg.kill).toHaveBeenCalled()
  })

  it('pulls a finished recording without waiting for the stop timeout', async () => {
    const child = fakeChild()
    mocks.spawn.mockReturnValueOnce(child)

    await manager.startRecording('adb', 'device')
    child.emit('exit', 0)

    const started = Date.now()
    const localPath = await manager.stopRecording('adb', 'device')

    expect(localPath).toMatch(/android-rec-\d+\.mp4$/u)
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})
