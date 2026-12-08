import { describe, expect, it } from 'vitest'

import { clientToDevice, containedRect } from '../gesture/coordinateMapper'
import { BoundedInputQueue } from '../gesture/inputQueue'
import {
  beginGesture,
  cancelGesture,
  endGesture,
  LONG_PRESS_MS,
  moveGesture,
  SLOP_PX
} from '../gesture/pointerGestureMachine'

describe('coordinateMapper', { timeout: 15000 }, () => {
  const device = { width: 1080, height: 2400 }

  it('maps the picture edge to the last device pixel, never one past it', () => {
    const box = { x: 100, y: 50, width: 540, height: 1200 }
    const left = clientToDevice(box.x, box.y + box.height / 2, box, { width: 540, height: 1200 }, device)
    const right = clientToDevice(box.x + box.width, box.y + box.height / 2, box, { width: 540, height: 1200 }, device)
    expect(left).toEqual({ x: 0, y: Math.round(0.5 * 2400) })
    // The old code produced 1080 here (one pixel outside the panel).
    expect(right?.x).toBe(1079)
  })

  it('rejects clicks in the letterbox padding instead of clamping them to the edge', () => {
    // A wide box holding a portrait picture: padding appears left and right.
    const box = { x: 0, y: 0, width: 600, height: 600 }
    const picture = containedRect(box, { width: 540, height: 1200 })
    expect(picture.width).toBeCloseTo(270, 5)
    expect(picture.x).toBeCloseTo(165, 5)

    expect(clientToDevice(10, 300, box, { width: 540, height: 1200 }, device)).toBeNull()
    expect(clientToDevice(590, 300, box, { width: 540, height: 1200 }, device)).toBeNull()
    expect(clientToDevice(300, 300, box, { width: 540, height: 1200 }, device)).toEqual({
      x: Math.round(0.5 * 1080),
      y: Math.round(0.5 * 2400)
    })
  })

  it('keeps a click on the picture edge inside the picture', () => {
    const box = { x: 0, y: 0, width: 600, height: 600 }
    const picture = containedRect(box, { width: 540, height: 1200 })
    expect(clientToDevice(picture.x ?? 0, 300, box, { width: 540, height: 1200 }, device)).toEqual({
      x: 0,
      y: Math.round(0.5 * 2400)
    })
  })

  it('falls back to the full box while the picture size is still unknown', () => {
    const box = { x: 10, y: 10, width: 300, height: 600 }
    expect(containedRect(box, null)).toBe(box)
    expect(clientToDevice(160, 310, box, null, device)).toEqual({
      x: Math.round(0.5 * 1080),
      y: Math.round(0.5 * 2400)
    })
  })
})

describe('pointerGestureMachine', { timeout: 15000 }, () => {
  const dev = { x: 100, y: 200 }

  it('classifies a motionless release as a tap', () => {
    const slot = beginGesture({ pointerId: 1, client: { x: 10, y: 20 }, device: dev, now: 1000 })
    const gesture = endGesture(moveGesture(slot, { client: { x: 11, y: 21 }, device: dev }), 1200)
    expect(gesture).toEqual({ kind: 'tap', x: 100, y: 200 })
  })

  it('classifies a hold past the threshold as a long press within the cap', () => {
    const slot = beginGesture({ pointerId: 1, client: { x: 10, y: 20 }, device: dev, now: 1000 })
    expect(endGesture(slot, 1000 + LONG_PRESS_MS + 10)).toEqual({
      kind: 'longPress',
      x: 100,
      y: 200,
      durationMs: LONG_PRESS_MS + 10
    })
    // A very long hold is capped so the device does not stay pressed indefinitely.
    expect((endGesture(slot, 9000) as { durationMs: number }).durationMs).toBe(1500)
  })

  it('turns movement past the slop into a swipe between the press and release points', () => {
    let slot = beginGesture({ pointerId: 1, client: { x: 10, y: 20 }, device: dev, now: 1000 })
    slot = moveGesture(slot, { client: { x: 10 + SLOP_PX + 2, y: 220 }, device: { x: 400, y: 900 } })
    expect(slot.phase).toBe('drag')

    const gesture = endGesture(slot, 1400)
    expect(gesture).toEqual({ kind: 'swipe', fromX: 100, fromY: 200, toX: 400, toY: 900, durationMs: 400 })
  })

  it('ignores a small jitter below the slop', () => {
    let slot = beginGesture({ pointerId: 1, client: { x: 10, y: 20 }, device: dev, now: 1000 })
    slot = moveGesture(slot, { client: { x: 14, y: 23 }, device: { x: 120, y: 230 } })
    expect(slot.phase).toBe('armed')
    expect(endGesture(slot, 1300)).toEqual({ kind: 'tap', x: 100, y: 200 })
  })

  it('commits nothing after a cancel', () => {
    const slot = beginGesture({ pointerId: 1, client: { x: 10, y: 20 }, device: dev, now: 1000 })
    expect(cancelGesture()).not.toBeNull()
    expect(slot.phase).toBe('armed')
    expect(endGesture(cancelGesture(), 2000)).toBeNull()
  })
})

describe('BoundedInputQueue', { timeout: 15000 }, () => {
  it('coalesces pending scroll steps into one command', () => {
    const queue = new BoundedInputQueue(4)
    expect(queue.enqueue({ kind: 'scroll', x: 100, y: 100, deltaY: 40 })).toBe('accepted')
    expect(queue.enqueue({ kind: 'scroll', x: 100, y: 120, deltaY: 60 })).toBe('coalesced')

    const first = queue.shift()
    expect(first).toEqual({ kind: 'scroll', x: 100, y: 120, deltaY: 100 })
    expect(queue.size).toBe(0)
    expect(queue.stats.coalesced).toBe(1)
  })

  it('drops the oldest non-scroll command when full and counts the loss', () => {
    const queue = new BoundedInputQueue(3)
    queue.enqueue({ kind: 'tap', x: 1, y: 1 })
    queue.enqueue({ kind: 'tap', x: 2, y: 2 })
    queue.enqueue({ kind: 'scroll', x: 3, y: 3, deltaY: 10 })
    expect(queue.enqueue({ kind: 'key', key: 'BACK' })).toBe('accepted')

    expect(queue.size).toBe(3)
    expect(queue.stats.dropped).toBe(1)
    // The oldest tap is gone, the scroll and the newest command survive.
    expect(queue.shift()).toEqual({ kind: 'tap', x: 2, y: 2 })
    expect(queue.shift()).toEqual({ kind: 'scroll', x: 3, y: 3, deltaY: 10 })
    expect(queue.shift()).toEqual({ kind: 'key', key: 'BACK' })
  })

  it('rejects a command when the queue holds only scrolls', () => {
    const queue = new BoundedInputQueue(1)
    queue.enqueue({ kind: 'scroll', x: 0, y: 0, deltaY: 5 })
    expect(queue.enqueue({ kind: 'tap', x: 1, y: 1 })).toBe('dropped')
    expect(queue.stats.dropped).toBe(1)
  })

  it('clears everything on a device switch', () => {
    const queue = new BoundedInputQueue(4)
    queue.enqueue({ kind: 'text', text: 'hello' })
    queue.clear()
    expect(queue.size).toBe(0)
    expect(queue.shift()).toBeUndefined()
  })
})
