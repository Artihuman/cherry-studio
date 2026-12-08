import { mockMainLoggerService } from '@test-mocks/MainLoggerService'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CANVAS_TELEMETRY_EVENTS,
  getCanvasTelemetrySampleRate,
  isCanvasTelemetryEvent,
  setCanvasTelemetrySampleRate,
  trackCanvasEvent
} from '../CanvasTelemetryService'

beforeEach(() => {
  mockMainLoggerService.debug.mockClear()
  setCanvasTelemetrySampleRate(1)
})

describe('trackCanvasEvent', () => {
  it('accepts only whitelisted events', () => {
    for (const event of CANVAS_TELEMETRY_EVENTS) {
      expect(isCanvasTelemetryEvent(event)).toBe(true)
      trackCanvasEvent(event, {})
    }
    expect(mockMainLoggerService.debug).toHaveBeenCalledTimes(CANVAS_TELEMETRY_EVENTS.length)

    mockMainLoggerService.debug.mockClear()
    for (const event of ['delete', 'OPEN', '', 'open secret', 'patch payload-with-text']) {
      trackCanvasEvent(event, { itemCount: 1 })
    }
    expect(mockMainLoggerService.debug).not.toHaveBeenCalled()
  })

  it('logs metrics only and never user content', () => {
    trackCanvasEvent('patch', {
      itemCount: 500,
      opCount: 3,
      durationMs: 12.9,
      format: 'png',
      skillId: 'flowchart-v2',
      text: 'private node label',
      path: '/Users/private/canvas.md',
      title: 'secret title',
      content: 'secret body',
      nested: { text: 'nested secret' }
    })

    expect(mockMainLoggerService.debug).toHaveBeenCalledTimes(1)
    const [message, payload] = mockMainLoggerService.debug.mock.calls[0]
    expect(message).toBe('canvas_telemetry')
    expect(payload).toEqual({
      event: 'patch',
      itemCount: 500,
      opCount: 3,
      durationMs: 12.9,
      format: 'png',
      skillId: 'flowchart-v2'
    })
    expect(JSON.stringify(payload)).not.toMatch(/private|secret|Users/)
  })

  it('discards malformed metric values and unsafe identifiers', () => {
    trackCanvasEvent('export', {
      itemCount: -1,
      opCount: Number.NaN,
      durationMs: 'fast',
      format: 'png\n../../secret',
      skillId: 'x'.repeat(65),
      text: 'dropped'
    })

    expect(mockMainLoggerService.debug).toHaveBeenCalledWith('canvas_telemetry', { event: 'export' })
  })

  it('samples events by the configured rate and clamps out-of-range rates', () => {
    setCanvasTelemetrySampleRate(0)
    trackCanvasEvent('open', { itemCount: 1 })
    expect(mockMainLoggerService.debug).not.toHaveBeenCalled()
    expect(getCanvasTelemetrySampleRate()).toBe(0)

    setCanvasTelemetrySampleRate(0.5)
    const random = vi.spyOn(Math, 'random')
    random.mockReturnValue(0.4)
    trackCanvasEvent('open', { itemCount: 1 })
    expect(mockMainLoggerService.debug).toHaveBeenCalledTimes(1)

    random.mockReturnValue(0.9)
    trackCanvasEvent('open', { itemCount: 1 })
    expect(mockMainLoggerService.debug).toHaveBeenCalledTimes(1)

    setCanvasTelemetrySampleRate(2)
    expect(getCanvasTelemetrySampleRate()).toBe(1)
    setCanvasTelemetrySampleRate(-1)
    expect(getCanvasTelemetrySampleRate()).toBe(0)
    random.mockRestore()
  })
})
