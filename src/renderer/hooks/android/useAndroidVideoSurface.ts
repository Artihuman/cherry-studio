import { TinyH264Decoder } from '@yume-chan/scrcpy-decoder-tinyh264'
import { useCallback, useEffect, useRef, useState } from 'react'

import { useIpcOn } from '@renderer/ipc'
import type { AndroidVideoPacket } from '@shared/ipc/schemas/android'

/**
 * Fallback codec string. The real one is derived from the SPS the server sends in the
 * config packet; this only covers the window before that packet arrives.
 */
const FALLBACK_CODEC = 'avc1.42E01E'

/**
 * Video transport for the Android pane.
 *
 * Two sinks exist because WebCodecs is gated on a secure context *and* on a renderer with web
 * security enabled — the main window runs with `webSecurity: false` (it hosts file:// attachments
 * and webviews), so `VideoDecoder` is undefined there even though Chromium ships it. The WASM
 * decoder (`tinyh264`) covers that case; both paint into the same `<canvas>` and are selected
 * once per stream.
 */

export type AndroidStreamMode = 'video' | 'snapshot'

export interface AndroidVideoSurfaceState {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  mode: AndroidStreamMode | null
  /** Encoded frame size, once the decoder has seen the configuration packet. */
  size: { width: number; height: number } | null
  supported: boolean
}

interface VideoSink {
  write: (packet: AndroidVideoPacket) => void
  dispose: () => void
}

/** Minimal Annex-B scan: read profile/compatibility/level from the first SPS NAL unit. */
function toAvcCodecString(config: Uint8Array): string {
  for (let i = 0; i + 6 < config.length; i++) {
    if (config[i] !== 0 || config[i + 1] !== 0 || config[i + 2] !== 1) continue
    if ((config[i + 3] & 0x1f) !== 7) continue
    const hex = (value: number) => value.toString(16).padStart(2, '0')
    return `avc1.${hex(config[i + 4])}${hex(config[i + 5])}${hex(config[i + 6])}`
  }
  return FALLBACK_CODEC
}

function createWebCodecsSink(
  canvas: HTMLCanvasElement,
  onSize: (size: { width: number; height: number }) => void
): VideoSink {
  let decoder: VideoDecoder | null = null
  let config: Uint8Array | null = null
  let pending: VideoFrame | null = null
  let raf = 0
  let painted = 0

  const paint = () => {
    const frame = pending
    if (frame) {
      pending = null
      if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth
      if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight
      canvas.getContext('2d')?.drawImage(frame, 0, 0)
      frame.close()
      painted += 1
      // Diagnostics for E2E/debugging without a React render per frame.
      canvas.dataset.decodedFrames = String(painted)
    }
    raf = requestAnimationFrame(paint)
  }
  raf = requestAnimationFrame(paint)

  const reset = () => {
    if (decoder && decoder.state !== 'closed') decoder.close()
    decoder = null
    pending?.close()
    pending = null
  }

  const ensure = () => {
    if (decoder) return decoder
    const next = new VideoDecoder({
      output: (frame) => {
        pending?.close()
        pending = frame
        if (frame.displayWidth > 0) onSize({ width: frame.displayWidth, height: frame.displayHeight })
      },
      error: () => reset()
    })
    // The AVC registry entry is implemented by Chromium but missing from lib.dom's type.
    const options: VideoDecoderConfig & { avc?: { format: 'annexb' | 'avcc' } } = {
      codec: config ? toAvcCodecString(config) : FALLBACK_CODEC,
      optimizeForLatency: true,
      avc: { format: 'annexb' }
    }
    next.configure(options)
    decoder = next
    return next
  }

  return {
    write: (packet) => {
      if (packet.kind === 'config') {
        // New config = encoder restarted (rotation, session restart).
        config = packet.data
        reset()
        return
      }
      if (!packet.keyframe && !decoder) return
      const active = ensure()
      if (active.state !== 'configured') return
      let payload = packet.data
      if (packet.keyframe && config) {
        payload = new Uint8Array(config.length + packet.data.length)
        payload.set(config, 0)
        payload.set(packet.data, config.length)
      }
      try {
        active.decode(
          new EncodedVideoChunk({ type: packet.keyframe ? 'key' : 'delta', timestamp: packet.pts * 1000, data: payload })
        )
      } catch {
        reset()
      }
    },
    dispose: () => {
      cancelAnimationFrame(raf)
      raf = 0
      reset()
    }
  }
}

function createTinyH264Sink(
  canvas: HTMLCanvasElement,
  onSize: (size: { width: number; height: number }) => void
): VideoSink {
  let disposed = false
  let configured = false
  let decoder: TinyH264Decoder | null = null
  let writer: WritableStreamDefaultWriter<unknown> | null = null
  let chain = Promise.resolve()

  const ensure = () => {
    if (decoder) return decoder
    decoder = new TinyH264Decoder({ canvas })
    writer = decoder.writable.getWriter() as unknown as WritableStreamDefaultWriter<unknown>
    return decoder
  }

  return {
    write: (packet) => {
      if (disposed) return
      try {
        const instance = ensure()
        if (!configured) {
          if (packet.kind !== 'config') return
          configured = true
        }
        const chunk =
          packet.kind === 'config'
            ? { type: 'configuration', data: packet.data }
            : { type: 'data', data: packet.data, keyframe: packet.keyframe, pts: BigInt(packet.pts) * 1000n }
        // Serialize writes: the decoder's writable is async, and postMessage order must hold.
        chain = chain
          .then(() => writer!.write(chunk))
          .catch(() => undefined)
          .then(() => {
            if (instance.width > 0) onSize({ width: instance.width, height: instance.height })
            canvas.dataset.decodedFrames = String(instance.framesRendered)
          })
      } catch {
        disposed = true
      }
    },
    dispose: () => {
      disposed = true
      void writer?.close().catch(() => undefined)
      decoder?.dispose()
      decoder = null
      writer = null
    }
  }
}

/**
 * Decodes the scrcpy H.264 stream into a canvas.
 *
 * Frames never go through React state: the sink paints the canvas directly, so a 30 fps stream
 * does not trigger 30 renders per second.
 */
export function useAndroidVideoSurface(deviceId: string | null, enabled: boolean): AndroidVideoSurfaceState {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const sinkRef = useRef<VideoSink | null>(null)
  const [mode, setMode] = useState<AndroidStreamMode | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const supported = typeof VideoDecoder !== 'undefined' || typeof Worker !== 'undefined'

  const handleSize = useCallback((next: { width: number; height: number }) => {
    setSize((current) =>
      current && current.width === next.width && current.height === next.height ? current : next
    )
  }, [])

  const disposeSink = useCallback(() => {
    sinkRef.current?.dispose()
    sinkRef.current = null
  }, [])

  const handlePacket = useCallback(
    (packet: AndroidVideoPacket) => {
      if (!supported) return
      if (!sinkRef.current) {
        const canvas = canvasRef.current
        // The pane may not have painted its canvas yet; the next packet retries.
        if (!canvas) return
        sinkRef.current =
          typeof VideoDecoder === 'function'
            ? createWebCodecsSink(canvas, handleSize)
            : createTinyH264Sink(canvas, handleSize)
      }
      sinkRef.current.write(packet)
    },
    [handleSize, supported]
  )

  useIpcOn('android.video_packet', (packet) => {
    if (!enabled || !deviceId || packet.deviceId !== deviceId) return

    // A packet without sequence fields comes from a build that predates them; accept it as
    // before rather than freezing the pane on a version mismatch.
    const epoch = packet.epoch ?? 0
    const seq = packet.seq ?? seqRef.current + 1

    if (epoch < epochRef.current) {
      recordDropped()
      return
    }
    if (epoch > epochRef.current) {
      // New session: the old decoder holds state from another encoder, so it cannot be reused.
      epochRef.current = epoch
      seqRef.current = -1
      disposeSink()
    }
    if (seq <= seqRef.current) {
      recordDropped()
      return
    }
    seqRef.current = seq
    handlePacket(packet)
  })

  useIpcOn('android.stream_mode', (payload) => {
    if (!deviceId || payload.deviceId !== deviceId) return
    if (typeof payload.epoch === 'number') {
      if (payload.epoch < epochRef.current) return
      if (payload.epoch > epochRef.current) {
        epochRef.current = payload.epoch
        seqRef.current = -1
        disposeSink()
      }
    }
    setMode(payload.mode)
    if (payload.mode === 'snapshot') setSize(null)
  })

  useEffect(() => {
    setMode(null)
    setSize(null)
    epochRef.current = 0
    seqRef.current = -1
    droppedRef.current = 0
    lastPublishRef.current = 0
    if (canvasRef.current) {
      delete canvasRef.current.dataset.droppedFrames
      delete canvasRef.current.dataset.decodedFrames
      delete canvasRef.current.dataset.schedulerDropped
      delete canvasRef.current.dataset.schedulerDepth
      delete canvasRef.current.dataset.schedulerMaxDepth
      delete canvasRef.current.dataset.schedulerIntervalMs
    }
    disposeSink()
  }, [deviceId, disposeSink])

  useEffect(() => disposeSink, [disposeSink])

  return { canvasRef, mode, size, supported }
}
