import { useCallback, useEffect, useRef } from 'react'

/** One 60 Hz frame budget: a callback never runs more than once per frame. */
export const CANVAS_RAF_FRAME_MS = 16

/**
 * A frame-coalesced wrapper around a callback.
 *
 * `call` keeps only the most recent arguments; `cancel` drops a pending frame;
 * `flush` executes the pending call immediately (useful for gesture ends).
 */
export interface RafThrottle<T extends (...args: any[]) => void> {
  call: (...args: Parameters<T>) => void
  cancel: () => void
  flush: () => void
}

type FrameHandle = number

/**
 * Falls back to a timer when rAF is unavailable (non-visual test environments).
 * The caller supplies `frameMs` so the fallback matches the configured budget.
 */
function requestFrame(callback: FrameRequestCallback, frameMs: number): FrameHandle {
  if (typeof globalThis.requestAnimationFrame === 'function') return globalThis.requestAnimationFrame(callback)
  return globalThis.setTimeout(() => callback(Date.now()), frameMs) as unknown as FrameHandle
}

function cancelFrame(handle: FrameHandle): void {
  if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(handle)
  else globalThis.clearTimeout(handle)
}

/**
 * Internal factory accepting an interval getter so the hook can honour a
 * changing `frameMs` without replacing the returned stable function.
 */
function createRafThrottleWithInterval<T extends (...args: any[]) => void>(
  callback: T,
  getFrameMs: () => number
): RafThrottle<T> {
  let frameHandle: FrameHandle | undefined
  let latestArgs: Parameters<T> | undefined
  let lastRunAt = 0

  const schedule = (): void => {
    if (frameHandle !== undefined) return
    frameHandle = requestFrame(
      () => {
        frameHandle = undefined
        if (latestArgs === undefined) return

        const frameMs = Math.max(0, getFrameMs())
        if (Date.now() - lastRunAt < frameMs) {
          schedule()
          return
        }

        // Clear the pending state before invoking so re-entrant calls queue a
        // fresh frame instead of being swallowed by the current execution.
        const args = latestArgs
        latestArgs = undefined
        lastRunAt = Date.now()
        callback(...args)
      },
      Math.max(0, getFrameMs())
    )
  }

  const dropPendingFrame = (): void => {
    if (frameHandle === undefined) return
    cancelFrame(frameHandle)
    frameHandle = undefined
  }

  return {
    call(...args: Parameters<T>): void {
      latestArgs = args
      schedule()
    },
    cancel(): void {
      dropPendingFrame()
      latestArgs = undefined
    },
    flush(): void {
      dropPendingFrame()
      if (latestArgs === undefined) return
      const args = latestArgs
      latestArgs = undefined
      lastRunAt = Date.now()
      callback(...args)
    }
  }
}

/**
 * Pure rAF throttle. At most one invocation per frame (and never more often
 * than `frameMs`), with the last arguments winning.
 *
 * @param callback Function to coalesce.
 * @param frameMs Minimum interval between two executions; defaults to 16 ms.
 */
export function createRafThrottle<T extends (...args: any[]) => void>(
  callback: T,
  frameMs: number = CANVAS_RAF_FRAME_MS
): RafThrottle<T> {
  return createRafThrottleWithInterval(callback, () => frameMs)
}

/**
 * React wrapper around {@link createRafThrottle}.
 *
 * The returned function keeps a stable identity for the component's lifetime,
 * always dispatches to the latest `callback`, and cancels a pending frame on
 * unmount. Use `createRafThrottle` directly when `flush()`/`cancel()` is needed.
 */
export function useRafThrottle<T extends (...args: any[]) => void>(
  callback: T,
  frameMs: number = CANVAS_RAF_FRAME_MS
): T {
  const callbackRef = useRef(callback)
  const frameMsRef = useRef(frameMs)
  const throttleRef = useRef<RafThrottle<T> | undefined>(undefined)

  useEffect(() => {
    callbackRef.current = callback
    frameMsRef.current = frameMs
  }, [callback, frameMs])

  if (!throttleRef.current) {
    throttleRef.current = createRafThrottleWithInterval(
      ((...args: Parameters<T>) => callbackRef.current(...args)) as T,
      () => frameMsRef.current
    )
  }

  useEffect(
    () => () => {
      throttleRef.current?.cancel()
    },
    []
  )

  return useCallback(((...args: Parameters<T>) => throttleRef.current?.call(...args)) as T, [])
}
