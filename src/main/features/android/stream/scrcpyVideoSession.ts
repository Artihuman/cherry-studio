import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'

import { application } from '@application'
import { loggerService } from '@logger'
import type { AndroidVideoPacket } from '@shared/ipc/schemas/android'

const logger = loggerService.withContext('AndroidScrcpyVideo')

/**
 * The scrcpy server jar shipped with the app. It must match the client protocol the
 * `@yume-chan/adb-scrcpy` options class implements (3.3.3), otherwise the device side
 * rejects the session with an explicit version error.
 */
const SERVER_JAR_FILENAME = 'scrcpy-server-v3.3.3.jar'
const SERVER_JAR_DIR = 'scrcpy'
/**
 * The device side insists on this exact name: `app_process` aborts with exit 134 when the
 * classpath file is called anything else (verified against server 3.3.3 — `cherry-scrcpy-server.jar`
 * fails, `scrcpy-server.jar` works). It also deletes the jar itself when the session ends.
 */
const REMOTE_JAR_PATH = '/data/local/tmp/scrcpy-server.jar'
const ADB_SERVER_HOST = '127.0.0.1'
const DEFAULT_ADB_SERVER_PORT = 5037

export interface ScrcpyVideoOptions {
  deviceId: string
  /** Longest edge in device pixels; the server scales down before encoding. */
  maxSize: number
  videoBitRate: number
  maxFps?: number
}

/**
 * The session does not know its own id: the service owns the epoch/seq allocation and stamps
 * every packet as it relays it, so a restarted session cannot reuse a sequence range.
 */
export type ScrcpyVideoChunk = Omit<AndroidVideoPacket, 'epoch' | 'seq'>

export interface ScrcpyVideoHandlers {
  onPacket: (packet: ScrcpyVideoChunk) => void
  /** Fires once the session packet has been parsed and the encoded size is known. */
  onSize?: (size: { width: number; height: number }) => void
  onFailure: (error: Error) => void
}

/**
 * The slice of `ScrcpyControlMessageWriter` we use. Declared structurally so the main bundle
 * does not need `@yume-chan/scrcpy` as a direct dependency (it is a transitive one).
 */
interface ControlWriter {
  injectTouch(message: {
    action: number
    pointerId: bigint
    pointerX: number
    pointerY: number
    videoWidth: number
    videoHeight: number
    pressure: number
    buttons: number
  }): Promise<void>
  injectKeyCode(message: { action: number; keyCode: number; repeat: number; metaState: number }): Promise<void>
  injectText(text: string): Promise<void>
  /** Control message 15: restart the video stream, so the encoder emits a keyframe. */
  resetVideo(): Promise<void>
}

// AndroidMotionEventAction / AndroidKeyEventAction / AndroidMotionEventButton values.
const ACTION_DOWN = 0
const ACTION_UP = 1
const ACTION_MOVE = 2
const BUTTON_PRIMARY = 1
const POINTER_MOUSE = -1n

/** Key codes from `android.view.KeyEvent`; the pane only offers this fixed set. */
const ANDROID_KEY_CODES: Record<string, number> = {
  HOME: 3,
  BACK: 4,
  ENTER: 66,
  DEL: 67,
  APP_SWITCH: 187,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  MENU: 82,
  PASTE: 279
}

/**
 * Live screen streaming over the scrcpy protocol.
 *
 * The device encodes with MediaCodec and we only forward H.264 packets, so the main
 * process never touches raw pixels: a 720p session costs ~5 KB/frame instead of the
 * ~10 MB a `screencap` round trip moves, and it runs at 20-45 fps instead of ~1 fps.
 *
 * The library is ESM-only and pulled in with dynamic `import()` because the main bundle
 * is CommonJS; constructors are therefore awaited instead of imported at the top.
 */
export class ScrcpyVideoSession {
  private stopped = false
  private handlers: ScrcpyVideoHandlers | null = null
  private client: { close(): Promise<void> } | null = null
  private controller: ControlWriter | null = null
  private deviceId = ''
  private videoWidth = 0
  private videoHeight = 0
  private deviceWidth = 0
  private deviceHeight = 0

  /** Encoded frame size, available once the server has sent its session packet. */
  get size(): { width: number; height: number } {
    return { width: this.videoWidth, height: this.videoHeight }
  }

  /** True once the control socket is open and the device size is known. */
  get hasControl(): boolean {
    return !this.stopped && this.controller !== null && this.deviceWidth > 0 && this.videoWidth > 0
  }

  /** Control socket only, regardless of whether the device size is known yet. */
  get controlSocket(): boolean {
    return !this.stopped && this.controller !== null
  }

  /**
   * Device pixels, so pointer coordinates coming from the pane can be rescaled to the encoded
   * frame. Without it the control fast path stays off and input goes through `adb shell input`.
   */
  setDeviceSize(width: number, height: number): void {
    if (width > 0 && height > 0) {
      this.deviceWidth = width
      this.deviceHeight = height
    }
  }

  /** Returns false when the caller should fall back to `adb shell input`. */
  async tap(x: number, y: number): Promise<boolean> {
    // No hold: a click is down+up back to back, which is what the official client sends.
    return this.press(x, y, 0)
  }

  async longPress(x: number, y: number, durationMs = 800): Promise<boolean> {
    return this.press(x, y, Math.max(120, durationMs))
  }
  async swipe(fromX: number, fromY: number, toX: number, toY: number, durationMs = 300): Promise<boolean> {
    const writer = this.controlWriter()
    if (!writer) return false
    const duration = Math.max(60, durationMs)
    const steps = Math.min(48, Math.max(2, Math.round(duration / 16)))
    try {
      await this.touch(writer, ACTION_DOWN, fromX, fromY, BUTTON_PRIMARY, 1)
      for (let step = 1; step <= steps; step++) {
        await new Promise((resolve) => setTimeout(resolve, duration / steps))
        const ratio = step / steps
        await this.touch(
          writer,
          ACTION_MOVE,
          fromX + (toX - fromX) * ratio,
          fromY + (toY - fromY) * ratio,
          BUTTON_PRIMARY,
          1
        )
      }
      await this.touch(writer, ACTION_UP, toX, toY, 0, 0)
      return true
    } catch (error) {
      logger.debug('scrcpy swipe failed, falling back to adb input', { deviceId: this.deviceId, error })
      return false
    }
  }

  async key(key: string): Promise<boolean> {
    const writer = this.controlWriter()
    const keyCode = ANDROID_KEY_CODES[key]
    if (!writer || keyCode === undefined) return false
    try {
      await writer.injectKeyCode({ action: ACTION_DOWN, keyCode, repeat: 0, metaState: 0 })
      await writer.injectKeyCode({ action: ACTION_UP, keyCode, repeat: 0, metaState: 0 })
      return true
    } catch (error) {
      logger.debug('scrcpy key injection failed, falling back to adb input', { deviceId: this.deviceId, error })
      return false
    }
  }

  async text(text: string): Promise<boolean> {
    const writer = this.controlWriter()
    if (!writer) return false
    try {
      await writer.injectText(text)
      return true
    } catch (error) {
      logger.debug('scrcpy text injection failed, falling back to adb input', { deviceId: this.deviceId, error })
      return false
    }
  }

  /**
   * Asks the device to restart the video stream, which makes the encoder emit a fresh keyframe.
   * Used when relaying resumes after a pause: the decoder has missed the whole pause window,
   * so waiting for the next scheduled keyframe can cost a whole GOP.
   */
  async requestKeyFrame(): Promise<boolean> {
    const writer = this.controlWriter()
    if (!writer) return false
    try {
      await writer.resetVideo()
      return true
    } catch (error) {
      logger.debug('scrcpy resetVideo failed', { deviceId: this.deviceId, error })
      return false
    }
  }

  static async open(options: ScrcpyVideoOptions): Promise<ScrcpyVideoSession> {
    const session = new ScrcpyVideoSession()
    await session.start(options)
    return session
  }

  on(handlers: ScrcpyVideoHandlers): void {
    this.handlers = handlers
  }

  async stop(): Promise<void> {
    if (this.stopped) return
    this.stopped = true
    this.controller = null
    const client = this.client
    this.client = null
    if (client) {
      await client.close().catch((error) => {
        logger.debug('Failed to close scrcpy session', { error })
      })
    }
  }

  /** Press and release at one point; a non-zero `holdMs` turns it into a long press. */
  private async press(x: number, y: number, holdMs: number): Promise<boolean> {
    const writer = this.controlWriter()
    if (!writer) return false
    try {
      await this.touch(writer, ACTION_DOWN, x, y, BUTTON_PRIMARY, 1)
      if (holdMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, holdMs))
      }
      await this.touch(writer, ACTION_UP, x, y, 0, 0)
      return true
    } catch (error) {
      logger.debug('scrcpy touch injection failed, falling back to adb input', { deviceId: this.deviceId, error })
      return false
    }
  }

  private controlWriter(): ControlWriter | null {
    return this.hasControl ? this.controller : null
  }

  /** Device pixels → encoded frame coordinates, which is what the server expects. */
  private touch(
    writer: ControlWriter,
    action: number,
    x: number,
    y: number,
    buttons: number,
    pressure: number
  ): Promise<void> {
    const clamp = (value: number, max: number) => Math.min(Math.max(Math.round(value), 0), max)
    return writer.injectTouch({
      action,
      pointerId: POINTER_MOUSE,
      pointerX: clamp((x * this.videoWidth) / this.deviceWidth, this.videoWidth),
      pointerY: clamp((y * this.videoHeight) / this.deviceHeight, this.videoHeight),
      videoWidth: this.videoWidth,
      videoHeight: this.videoHeight,
      pressure,
      buttons
    })
  }

  private async start(options: ScrcpyVideoOptions): Promise<void> {
    this.deviceId = options.deviceId
    const jarPath = path.join(application.getPath('app.root.resources'), SERVER_JAR_DIR, SERVER_JAR_FILENAME)
    if (!fs.existsSync(jarPath)) {
      throw new Error(`scrcpy server jar not found: ${jarPath}`)
    }

    const [{ Adb, AdbServerClient }, { AdbServerNodeTcpConnector }, { AdbScrcpyClient, AdbScrcpyOptions3_3_3 }] =
      await Promise.all([
        import('@yume-chan/adb'),
        import('@yume-chan/adb-server-node-tcp'),
        import('@yume-chan/adb-scrcpy')
      ])

    const port = Number(process.env.ANDROID_ADB_SERVER_PORT) || DEFAULT_ADB_SERVER_PORT
    const server = new AdbServerClient(new AdbServerNodeTcpConnector({ host: ADB_SERVER_HOST, port }))
    const transport = await server.createTransport({ serial: options.deviceId })
    const adb = new Adb(transport)

    // `pushServer` expects the library's MaybeConsumable stream wrapper; a plain web stream of
    // Uint8Array chunks is accepted at runtime, so the cast only bridges the type gap.
    await AdbScrcpyClient.pushServer(
      adb,
      Readable.toWeb(fs.createReadStream(jarPath)) as unknown as Parameters<typeof AdbScrcpyClient.pushServer>[1]
    )

    const scrcpyOptions = new AdbScrcpyOptions3_3_3({
      video: true,
      audio: false,
      // Control rides the same TCP connection; injecting here avoids spawning an `adb shell`
      // per gesture (measured 0.4 ms vs 60 ms) and keeps input off the capture mutex.
      control: true,
      clipboardAutosync: false,
      maxSize: options.maxSize,
      videoBitRate: options.videoBitRate,
      maxFps: options.maxFps ?? 0
    })

    const client = await AdbScrcpyClient.start(adb, REMOTE_JAR_PATH, scrcpyOptions)
    if (this.stopped) {
      await client.close().catch(() => undefined)
      return
    }
    this.client = client
    this.controller = (client.controller as unknown as ControlWriter) ?? null

    const video = await client.videoStream
    if (this.stopped) return

    // The session packet (which carries the encoded size) arrives with the first media packet,
    // so `video.width` is still 0 here; `consume` refreshes it as soon as it is known.
    this.videoWidth = video.width
    this.videoHeight = video.height
    void this.consume(video)
  }

  private async consume(video: {
    stream: AsyncIterable<{ type: string; data: Uint8Array; pts?: bigint; keyframe?: boolean }>
    width?: number
    height?: number
  }): Promise<void> {
    try {
      for await (const packet of video.stream) {
        if (this.stopped) break
        if (!this.videoWidth && (video.width ?? 0) > 0) {
          this.videoWidth = video.width ?? 0
          this.videoHeight = video.height ?? 0
          this.handlers?.onSize?.({ width: this.videoWidth, height: this.videoHeight })
        }
        const kind = packet.type === 'configuration' ? 'config' : 'data'
        this.handlers?.onPacket({
          deviceId: this.deviceId,
          kind,
          keyframe: packet.keyframe === true,
          pts: Number((packet.pts ?? 0n) / 1000n),
          data: packet.data
        })
      }
    } catch (error) {
      if (!this.stopped) {
        this.handlers?.onFailure(error instanceof Error ? error : new Error(String(error)))
      }
    }
  }
}
