/**
 * Bounded input queue for the Android pane.
 *
 * The pane can emit input faster than the device consumes it (fast wheel scrolling, held
 * keys, a burst of taps). Without a ceiling those pile up in IPC and keep firing long after
 * the user stopped; with one, the newest intent survives and stale intent is dropped.
 *
 * Scroll steps are coalesced: two wheel ticks before the queue drains are one swipe, not two.
 */

export type InputCommand =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'longPress'; x: number; y: number; durationMs: number }
  | { kind: 'swipe'; fromX: number; fromY: number; toX: number; toY: number; durationMs: number }
  | { kind: 'key'; key: AndroidKeyCodeLike }
  | { kind: 'text'; text: string }
  | { kind: 'scroll'; x: number; y: number; deltaY: number }

/** Structural stand-in for `AndroidKeyCode`; the queue never interprets the value. */
export type AndroidKeyCodeLike = string

export const INPUT_QUEUE_CAPACITY = 32

export interface InputQueueStats {
  accepted: number
  coalesced: number
  dropped: number
}

/**
 * FIFO with a hard capacity. On overflow the oldest *non-scroll* command is dropped first,
 * because a queued scroll step is about to be superseded by the next one anyway; only when
 * the queue is all scrolls does the incoming command get rejected.
 */
export class BoundedInputQueue {
  private readonly buffer: InputCommand[] = []
  readonly capacity: number
  readonly stats: InputQueueStats = { accepted: 0, coalesced: 0, dropped: 0 }

  constructor(capacity = INPUT_QUEUE_CAPACITY) {
    this.capacity = Math.max(1, capacity)
  }

  get size(): number {
    return this.buffer.length
  }

  enqueue(command: InputCommand): 'accepted' | 'coalesced' | 'dropped' {
    if (command.kind === 'scroll') {
      const pending = this.buffer.findIndex((entry) => entry.kind === 'scroll')
      if (pending >= 0) {
        const previous = this.buffer[pending] as Extract<InputCommand, { kind: 'scroll' }>
        this.buffer[pending] = { ...command, deltaY: previous.deltaY + command.deltaY }
        this.stats.coalesced += 1
        return 'coalesced'
      }
    }

    if (this.buffer.length >= this.capacity) {
      const evictable = this.buffer.findIndex((entry) => entry.kind !== 'scroll')
      if (evictable >= 0) {
        this.buffer.splice(evictable, 1)
        this.stats.dropped += 1
      } else {
        this.stats.dropped += 1
        return 'dropped'
      }
    }

    this.buffer.push(command)
    this.stats.accepted += 1
    return 'accepted'
  }

  shift(): InputCommand | undefined {
    return this.buffer.shift()
  }

  /** Called on device switch or stream teardown: nothing queued belongs to the new target. */
  clear(): void {
    this.buffer.length = 0
  }
}
