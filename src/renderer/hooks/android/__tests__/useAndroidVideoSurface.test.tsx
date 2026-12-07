import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useAndroidVideoSurface } from '../useAndroidVideoSurface'

const ipcListeners = vi.hoisted(() => new Map<string, (payload: unknown) => void>())
const tiny = vi.hoisted(() => ({ writes: [] as unknown[], instances: 0 }))

vi.mock('@renderer/ipc', () => ({
  useIpcOn: (channel: string, handler: (payload: unknown) => void) => {
    ipcListeners.set(channel, handler)
  }
}))

// Stands in for the real WASM decoder: records what the hook feeds it.
vi.mock('@yume-chan/scrcpy-decoder-tinyh264', () => ({
  TinyH264Decoder: class {
    writable = new WritableStream({ write: (chunk: unknown) => void tiny.writes.push(chunk) })
    width = 720
    height = 1600
    framesRendered = 0
    constructor() {
      tiny.instances += 1
    }
    dispose() {}
  }
}))

class FakeChunk {
  type: string

  timestamp: number

  data: Uint8Array

  constructor(init: { type: string; timestamp: number; data: Uint8Array }) {
    this.type = init.type
    this.timestamp = init.timestamp
    this.data = init.data
  }
}

class FakeDecoder {
  static instances: FakeDecoder[] = []

  state: 'unconfigured' | 'configured' | 'closed' = 'unconfigured'

  config: { codec: string } | null = null

  chunks: FakeChunk[] = []

  constructor(public init: { output: (frame: unknown) => void; error: (error: unknown) => void }) {
    FakeDecoder.instances.push(this)
  }

  configure(config: { codec: string }) {
    this.config = config
    this.state = 'configured'
  }

  decode(chunk: FakeChunk) {
    this.chunks.push(chunk)
  }

  close() {
    this.state = 'closed'
  }
}

// SPS: NAL type 7 with profile 0x42 / compatibility 0xE0 / level 0x1E.
const SPS_CONFIG = new Uint8Array([0, 0, 0, 1, 0x67, 0x42, 0xe0, 0x1e, 0xaa, 0xbb])
const KEY_FRAME = new Uint8Array([0, 0, 0, 1, 0x65, 0x11, 0x22])
const DELTA_FRAME = new Uint8Array([0, 0, 0, 1, 0x41, 0x33])

function Harness({ deviceId = 'emulator-5554' }: { deviceId?: string }) {
  const { mode, size, canvasRef, supported } = useAndroidVideoSurface(deviceId, true)
  return (
    <div>
      <canvas ref={canvasRef} data-testid="canvas" />
      <span data-testid="mode">{mode ?? 'none'}</span>
      <span data-testid="size">{size ? `${size.width}x${size.height}` : 'none'}</span>
      <span data-testid="supported">{String(supported)}</span>
      <span data-testid="canvas-has-ref">{String(canvasRef.current !== null)}</span>
    </div>
  )
}

function pushPacket(packet: Record<string, unknown>) {
  act(() => {
    ipcListeners.get('android.video_packet')?.({ deviceId: 'emulator-5554', ...packet })
  })
}

describe('useAndroidVideoSurface', () => {
  beforeEach(() => {
    ipcListeners.clear()
    FakeDecoder.instances = []
    tiny.writes.length = 0
    tiny.instances = 0
    vi.stubGlobal('VideoDecoder', FakeDecoder)
    vi.stubGlobal('EncodedVideoChunk', FakeChunk)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('derives the AVC codec from the SPS and replays config before the first keyframe', () => {
    const { getByTestId } = render(<Harness />)
    expect(getByTestId('supported').textContent).toBe('true')

    // Delta frames cannot be decoded before a keyframe, so nothing is created yet.
    pushPacket({ kind: 'data', keyframe: false, pts: 1, data: DELTA_FRAME })
    expect(FakeDecoder.instances).toHaveLength(0)

    pushPacket({ kind: 'config', keyframe: false, pts: 0, data: SPS_CONFIG })
    pushPacket({ kind: 'data', keyframe: true, pts: 2, data: KEY_FRAME })

    expect(FakeDecoder.instances).toHaveLength(1)
    const decoder = FakeDecoder.instances[0]
    expect(decoder.config?.codec).toBe('avc1.42e01e')
    expect(decoder.chunks).toHaveLength(1)
    expect(decoder.chunks[0].type).toBe('key')
    // SPS/PPS are prepended to the keyframe, and pts is converted to microseconds.
    expect(Array.from(decoder.chunks[0].data)).toEqual([...SPS_CONFIG, ...KEY_FRAME])
    expect(decoder.chunks[0].timestamp).toBe(2000)
  })

  it('rebuilds the decoder when a new config arrives', () => {
    render(<Harness />)
    pushPacket({ kind: 'config', keyframe: false, pts: 0, data: SPS_CONFIG })
    pushPacket({ kind: 'data', keyframe: true, pts: 2, data: KEY_FRAME })
    const first = FakeDecoder.instances[0]

    pushPacket({ kind: 'config', keyframe: false, pts: 3, data: SPS_CONFIG })
    expect(first.state).toBe('closed')

    pushPacket({ kind: 'data', keyframe: true, pts: 4, data: KEY_FRAME })
    expect(FakeDecoder.instances).toHaveLength(2)
  })

  it('reports the stream mode and ignores other devices', () => {
    const { getByTestId } = render(<Harness />)
    expect(getByTestId('mode').textContent).toBe('none')

    act(() => {
      ipcListeners.get('android.stream_mode')?.({
        deviceId: 'emulator-5554',
        mode: 'video',
        width: 0,
        height: 0
      })
    })
    expect(getByTestId('mode').textContent).toBe('video')
    // The size comes from the decoder (the server reports 0x0 until the first frame decodes).
    expect(getByTestId('size').textContent).toBe('none')

    act(() => {
      ipcListeners.get('android.stream_mode')?.({ deviceId: 'other-device', mode: 'snapshot', width: 0, height: 0 })
    })
    expect(getByTestId('mode').textContent).toBe('video')

    act(() => {
      ipcListeners.get('android.stream_mode')?.({
        deviceId: 'emulator-5554',
        mode: 'snapshot',
        width: 0,
        height: 0
      })
    })
    expect(getByTestId('mode').textContent).toBe('snapshot')
    expect(getByTestId('size').textContent).toBe('none')
  })

  it('falls back to the WASM decoder when the window has no WebCodecs', async () => {
    // The main window runs with webSecurity disabled, which removes VideoDecoder; the WASM
    // path must still take every packet, in order, with config first.
    vi.unstubAllGlobals()
    vi.stubGlobal('Worker', class {})
    render(<Harness />)

    pushPacket({ kind: 'data', keyframe: true, pts: 1, data: KEY_FRAME })
    pushPacket({ kind: 'config', keyframe: false, pts: 0, data: SPS_CONFIG })
    pushPacket({ kind: 'data', keyframe: true, pts: 2, data: KEY_FRAME })
    pushPacket({ kind: 'data', keyframe: false, pts: 3, data: DELTA_FRAME })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(tiny.instances).toBe(1)
    // The keyframe that arrived before the config packet is discarded, not decoded.
    expect(tiny.writes.map((chunk) => (chunk as { type: string }).type)).toEqual(['configuration', 'data', 'data'])
    const last = tiny.writes.at(-1) as { pts: bigint }
    expect(last.pts).toBe(3000n)
  })
})
