import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createRafThrottle, useRafThrottle } from '../useCanvasPerf'

let nowMs = 0
let nextFrameId = 0
let frames = new Map<number, FrameRequestCallback>()
const requestAnimationFrameMock = vi.fn((callback: FrameRequestCallback): number => {
  const id = ++nextFrameId
  frames.set(id, callback)
  return id
})
const cancelAnimationFrameMock = vi.fn((id: number): void => {
  frames.delete(id)
})

/** Deliver all queued frames as one rAF tick. */
function pumpFrame(): void {
  const queued = [...frames.values()]
  frames.clear()
  nowMs += 16
  for (const callback of queued) callback(nowMs)
}

beforeEach(() => {
  nowMs = 0
  nextFrameId = 0
  frames = new Map()
  requestAnimationFrameMock.mockClear()
  cancelAnimationFrameMock.mockClear()
  vi.spyOn(Date, 'now').mockImplementation(() => nowMs)
  vi.stubGlobal('requestAnimationFrame', requestAnimationFrameMock)
  vi.stubGlobal('cancelAnimationFrame', cancelAnimationFrameMock)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('createRafThrottle', () => {
  it('coalesces a burst of calls into a single frame with the last arguments', () => {
    const callback = vi.fn()
    const throttle = createRafThrottle(callback)

    for (let index = 0; index < 100; index++) throttle.call(index, `draft-${index}`)

    expect(requestAnimationFrameMock).toHaveBeenCalledTimes(1)
    expect(callback).not.toHaveBeenCalled()
    pumpFrame()
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith(99, 'draft-99')
  })

  it('executes at most once per frame and keeps a later call for the next frame', () => {
    const callback = vi.fn()
    const throttle = createRafThrottle(callback)

    throttle.call('first')
    pumpFrame()
    throttle.call('second')
    throttle.call('third')
    pumpFrame()

    expect(callback.mock.calls).toEqual([['first'], ['third']])
  })

  it('honours a longer frameMs by deferring to later frames', () => {
    const callback = vi.fn()
    const throttle = createRafThrottle(callback, 40)

    throttle.call('deferred')
    pumpFrame()
    pumpFrame()
    expect(callback).not.toHaveBeenCalled()
    pumpFrame()
    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith('deferred')
  })

  it('cancel drops a pending frame and prevents the callback', () => {
    const callback = vi.fn()
    const throttle = createRafThrottle(callback)

    throttle.call('discard')
    throttle.cancel()
    pumpFrame()

    expect(cancelAnimationFrameMock).toHaveBeenCalledTimes(1)
    expect(callback).not.toHaveBeenCalled()
  })

  it('flush runs pending work immediately and does not run it twice', () => {
    const callback = vi.fn()
    const throttle = createRafThrottle(callback)

    throttle.call('old')
    throttle.call('latest')
    throttle.flush()

    expect(callback).toHaveBeenCalledTimes(1)
    expect(callback).toHaveBeenCalledWith('latest')
    pumpFrame()
    expect(callback).toHaveBeenCalledTimes(1)

    throttle.flush()
    expect(callback).toHaveBeenCalledTimes(1)
  })
})

describe('useRafThrottle', () => {
  it('returns a stable function, dispatches the latest callback, and cancels on unmount', async () => {
    const first = vi.fn()
    const second = vi.fn()
    const { result, rerender, unmount } = renderHook(({ callback }) => useRafThrottle(callback), {
      initialProps: { callback: first }
    })
    const stable = result.current

    rerender({ callback: second })
    expect(result.current).toBe(stable)

    await act(async () => result.current('gesture'))
    pumpFrame()
    expect(second).toHaveBeenCalledWith('gesture')
    expect(first).not.toHaveBeenCalled()

    await act(async () => result.current('pending'))
    unmount()
    pumpFrame()
    expect(second).toHaveBeenCalledTimes(1)
    expect(cancelAnimationFrameMock).toHaveBeenCalled()
  })
})
