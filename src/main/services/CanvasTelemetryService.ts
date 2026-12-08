import { loggerService } from '@logger'

/** Telemetry is opt-in per event: only these names may reach the logger. */
export const CANVAS_TELEMETRY_EVENTS = [
  'open',
  'create',
  'patch',
  'import',
  'export',
  'skill_apply',
  'conflict',
  'invalid_document'
] as const

export type CanvasTelemetryEvent = (typeof CANVAS_TELEMETRY_EVENTS)[number]

/** Metrics only — user content (text, paths, titles) is never accepted. */
const ALLOWED_METRIC_KEYS = new Set(['itemCount', 'opCount', 'durationMs', 'format', 'skillId'])
const SAFE_IDENTIFIER = /^[A-Za-z0-9_.:-]{1,64}$/

const logger = loggerService.withContext('CanvasTelemetry')
let sampleRate = 1

/**
 * Set the telemetry sampling rate.
 *
 * Values outside [0, 1] are clamped; non-finite values reset to 1.
 */
export function setCanvasTelemetrySampleRate(rate: number): void {
  sampleRate = Number.isFinite(rate) ? Math.min(1, Math.max(0, rate)) : 1
}

export function getCanvasTelemetrySampleRate(): number {
  return sampleRate
}

export function isCanvasTelemetryEvent(event: string): event is CanvasTelemetryEvent {
  return (CANVAS_TELEMETRY_EVENTS as readonly string[]).includes(event)
}

function sanitizeMetric(key: string, value: unknown): number | string | undefined {
  if (key === 'itemCount' || key === 'opCount' || key === 'durationMs') {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
  }
  if (key === 'format' || key === 'skillId') {
    return typeof value === 'string' && SAFE_IDENTIFIER.test(value) ? value : undefined
  }
  return undefined
}

/**
 * Record a canvas metric event.
 *
 * Unknown events, non-metric payload keys and sampled-out events are dropped.
 * The logged payload is a flat copy, so callers cannot mutate it after the fact.
 */
export function trackCanvasEvent(event: string, payload: Record<string, unknown> = {}): void {
  if (!isCanvasTelemetryEvent(event)) return
  if (sampleRate <= 0 || (sampleRate < 1 && Math.random() >= sampleRate)) return

  const metrics: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(payload)) {
    if (!ALLOWED_METRIC_KEYS.has(key)) continue
    const sanitized = sanitizeMetric(key, value)
    if (sanitized !== undefined) metrics[key] = sanitized
  }

  logger.debug('canvas_telemetry', { event, ...metrics })
}
