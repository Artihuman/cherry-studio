import { describe, expect, it, vi } from 'vitest'

import type { AndroidVideoPacket } from '@shared/ipc/schemas/android'

import { LatestFrameScheduler } from '../stream/latestFrameScheduler'

function frame(seq: number, kind: 'config' | 'data' = 'data'): AndroidVideoPacket {
  return {
    deviceId: 'emulator-5554',
    kind,
    keyframe: kind === 'config',
    pts: seq * 33,
    data: new Uint8Array([seq & 0xff]),
    epoch: 1,
    seq
  }
}

describe('LatestFrameScheduler', () => {
  it('does not queue behind a slow decode: the newest frame replaces the waiting one', async () => {
    let release: (() => void) | null = null
    const written: number[] = []
    const scheduler = new LatestFrameScheduler(
      (packet) =>
        new Promise<void>((resolve) => {
          written.push(packet.seq)
          release = resolve
        })
    )

    scheduler.push(frame(0))
    expect(written).toEqual([0])

    // Three frames arrive while the first write is still in flight.
    scheduler.push(frame(1))
    scheduler.push(frame(2))
    scheduler.push(frame(3))

    expect(scheduler.stats.received).toBe(4)
    expect(scheduler.stats.dropped).toBe(2)
    expect(scheduler.depth).toBe(2)
    expect(written).toEqual([0])

    release!()
    await Promise.resolve()
    expect(written).toEqual([0, 3])

    release!()
    await Promise.resolve()
    expect(scheduler.stats.written).toBe(2)
    expect(scheduler.depth).toBe(0)
  })

  it('never drops a config packet, and holds later frames until it lands', async () => {
    const written: string[] = []
    let release: (() => void) | null = null
    const scheduler = new LatestFrameScheduler(
      (packet) =>
        new Promise<void>((resolve) => {
          written.push(`${packet.kind}:${packet.seq}`)
          release = resolve
        })
    )

    scheduler.push(frame(0))
    scheduler.push(frame(1))
    scheduler.push(frame(2, 'config'))
    // A data frame arriving while the config waits is held, not dropped: it becomes the
    // first frame decoded against the new parameters.
    scheduler.push(frame(3))
    expect(scheduler.stats.dropped).toBe(1)
    expect(scheduler.depth).toBe(3)

    release!()
    await Promise.resolve()
    expect(written).toEqual(['data:0', 'config:2'])

    release!()
    await Promise.resolve()
    expect(written).toEqual(['data:0', 'config:2', 'data:3'])
  })

  it('keeps the pending slots bounded under a burst', async () => {
    const scheduler = new LatestFrameScheduler(() => new Promise<void>(() => undefined))
    scheduler.push(frame(0))
    for (let i = 1; i < 500; i++) scheduler.push(frame(i))

    expect(scheduler.depth).toBe(2)
    expect(scheduler.stats.maxDepth).toBeLessThanOrEqual(2)
    expect(scheduler.stats.dropped).toBe(498)
  })

  it('stops dispatching after dispose and ignores later pushes', async () => {
    const write = vi.fn()
    const scheduler = new LatestFrameScheduler(write)
    scheduler.push(frame(0))
    scheduler.dispose()
    scheduler.push(frame(1))

    expect(write).toHaveBeenCalledTimes(1)
    expect(scheduler.depth).toBe(0)
  })

  it('records arrival intervals for the diagnostics surface', () => {
    let clock = 0
    const scheduler = new LatestFrameScheduler(
      () => undefined,
      () => clock
    )
    clock = 1000
    scheduler.push(frame(0))
    clock = 1033
    scheduler.push(frame(1))

    expect(scheduler.stats.lastIntervalMs).toBe(33)
  })
})
