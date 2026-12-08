import type { AndroidVideoPacket } from '@shared/ipc/schemas/android'

export interface FrameSchedulerStats {
  /** Packets offered to the scheduler. */
  received: number
  /** Packets replaced before they reached the decoder (latest-wins). */
  dropped: number
  /** Packets handed to the sink. */
  written: number
  /** Deepest the pending slot ever got; 1 means the queue never grew. */
  maxDepth: number
  /** Arrival gap between the last two packets, in ms. */
  lastIntervalMs: number
}

export type FrameWriter = (packet: AndroidVideoPacket) => Promise<void> | void

/**
 * Latest-frame-wins dispatch for the video sink.
 *
 * The WASM decoder's writable is asynchronous, so without this every packet would queue
 * behind the previous write and a burst would build an unbounded promise chain — memory
 * grows, and what finally reaches the canvas is seconds-old video. Here at most one write
 * is in flight and at most one packet waits behind it; a newer frame replaces the waiting
 * one instead of joining a queue.
 *
 * Config packets are never dropped: they carry the SPS/PPS the decoder needs, so a drop
 * would leave it decoding against stale parameters.
 */
export class LatestFrameScheduler {
  private pending: AndroidVideoPacket | null = null
  /** One frame held behind a pending config, so the config never costs a live frame. */
  private afterConfig: AndroidVideoPacket | null = null
  private busy = false
  private disposed = false
  private lastArrival = 0
  readonly stats: FrameSchedulerStats = {
    received: 0,
    dropped: 0,
    written: 0,
    maxDepth: 0,
    lastIntervalMs: 0
  }

  constructor(
    private readonly write: FrameWriter,
    private readonly now: () => number = () => performance.now()
  ) {}

  /** 0 = idle, 1 = one write in flight, 2 = a frame also waiting, 3 = a frame behind a config. */
  get depth(): number {
    return (this.busy ? 1 : 0) + (this.pending ? 1 : 0) + (this.afterConfig ? 1 : 0)
  }

  push(packet: AndroidVideoPacket): void {
    if (this.disposed) return
    this.stats.received += 1
    const arrival = this.now()
    if (this.lastArrival > 0) this.stats.lastIntervalMs = arrival - this.lastArrival
    this.lastArrival = arrival

    if (packet.kind === 'config') {
      // A config packet carries the SPS/PPS the decoder needs, so it is never dropped; the
      // frame waiting behind it loses instead.
      if (this.pending) this.stats.dropped += 1
      this.pending = packet
      this.drain()
      return
    }
    if (this.pending?.kind === 'config') {
      // Hold the newest frame behind the config instead of dropping it or breaking order.
      if (this.afterConfig) this.stats.dropped += 1
      this.afterConfig = packet
      return
    }
    if (this.pending) this.stats.dropped += 1
    this.pending = packet
    this.drain()
  }

  /** A new session invalidates whatever was waiting; the decoder is replaced too. */
  reset(): void {
    this.pending = null
    this.afterConfig = null
    this.lastArrival = 0
  }

  dispose(): void {
    this.disposed = true
    this.reset()
  }

  private drain(): void {
    if (this.busy || this.disposed) return
    const next = this.pending
    if (!next) return
    this.pending = null
    this.busy = true
    if (this.depth > this.stats.maxDepth) this.stats.maxDepth = this.depth

    const finish = () => {
      if (this.disposed) return
      this.busy = false
      this.stats.written += 1
      if (!this.pending && this.afterConfig) {
        this.pending = this.afterConfig
        this.afterConfig = null
      }
      this.drain()
    }
    try {
      const result = this.write(next)
      if (result && typeof result.then === 'function') {
        void result.then(finish, finish)
      } else {
        finish()
      }
    } catch {
      finish()
    }
  }
}
