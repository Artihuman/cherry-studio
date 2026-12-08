/**
 * Pointer gesture classification for the Android pane.
 *
 * Pure state machine: no DOM, no IPC. The pane feeds it pointer events and device
 * coordinates, and it decides whether the gesture is a tap, a long press or a swipe.
 * Keeping the decision here (instead of inline in the component) is what makes the
 * thresholds testable and keeps every input path going through one classifier.
 */

/** Movement (CSS px) that turns a press into a drag. Same value the pane used inline. */
export const SLOP_PX = 8
/** Hold time (ms) that turns a press into a long press. */
export const LONG_PRESS_MS = 450
/** Long-press duration is capped here; longer holds are already "long". */
export const MAX_HOLD_MS = 1500
export const MIN_SWIPE_MS = 150
export const MAX_SWIPE_MS = 1500

export interface DevicePoint {
  x: number
  y: number
}

export interface ClientPoint {
  x: number
  y: number
}

export type PointerPhase = 'idle' | 'armed' | 'drag'

export interface PointerSlot {
  pointerId: number
  phase: PointerPhase
  startClient: ClientPoint
  startDevice: DevicePoint
  startedAt: number
  lastClient: ClientPoint
  lastDevice: DevicePoint
  moved: boolean
}

export type ResolvedGesture =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'longPress'; x: number; y: number; durationMs: number }
  | { kind: 'swipe'; fromX: number; fromY: number; toX: number; toY: number; durationMs: number }

export function beginGesture(input: {
  pointerId: number
  client: ClientPoint
  device: DevicePoint
  now: number
}): PointerSlot {
  return {
    pointerId: input.pointerId,
    phase: 'armed',
    startClient: input.client,
    startDevice: input.device,
    startedAt: input.now,
    lastClient: input.client,
    lastDevice: input.device,
    moved: false
  }
}

/**
 * Returns the new phase so the caller can update its local echo (a press ring that grows
 * into a drag). Movement is measured from the press point, not frame to frame: a slow,
 * deliberate drag must not be mistaken for a tap just because each step was small.
 */
export function moveGesture(slot: PointerSlot, input: { client: ClientPoint; device: DevicePoint }): PointerSlot {
  if (slot.phase === 'idle') return slot
  const moved =
    slot.moved || Math.hypot(input.client.x - slot.startClient.x, input.client.y - slot.startClient.y) > SLOP_PX
  return {
    ...slot,
    phase: moved ? 'drag' : 'armed',
    lastClient: input.client,
    lastDevice: input.device,
    moved
  }
}

/**
 * Classifies the gesture on release. A cancelled pointer must not commit anything: the
 * caller passes `null` back from the event handler instead of synthesising a tap, which is
 * how a palm rejection or an OS-level cancel avoids phantom clicks on the device.
 */
export function endGesture(slot: PointerSlot, now = Date.now()): ResolvedGesture | null {
  if (slot.phase === 'idle') return null
  const elapsed = Math.max(0, now - slot.startedAt)

  if (slot.moved) {
    const durationMs = Math.min(MAX_SWIPE_MS, Math.max(MIN_SWIPE_MS, elapsed))
    return {
      kind: 'swipe',
      fromX: slot.startDevice.x,
      fromY: slot.startDevice.y,
      toX: slot.lastDevice.x,
      toY: slot.lastDevice.y,
      durationMs
    }
  }

  if (elapsed >= LONG_PRESS_MS) {
    return {
      kind: 'longPress',
      x: slot.startDevice.x,
      y: slot.startDevice.y,
      durationMs: Math.min(MAX_HOLD_MS, elapsed)
    }
  }

  // Fire-and-forget tap: the device sees down+up back to back. Adding a synthetic hold here
  // would make every click feel like a long press.
  return { kind: 'tap', x: slot.startDevice.x, y: slot.startDevice.y }
}

export function cancelGesture(): PointerSlot {
  return {
    pointerId: -1,
    phase: 'idle',
    startClient: { x: 0, y: 0 },
    startDevice: { x: 0, y: 0 },
    startedAt: 0,
    lastClient: { x: 0, y: 0 },
    lastDevice: { x: 0, y: 0 },
    moved: false
  }
}

export function createIdleSlot(): PointerSlot {
  return cancelGesture()
}
