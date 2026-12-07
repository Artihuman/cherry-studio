import { type ChildProcess, spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { application } from '@application'
import { loggerService } from '@logger'
import type { AndroidMediaStatus } from '@shared/ipc/schemas/android'

import { execBinaryBuffer, execBinaryText } from '../adb/adbClient'

const logger = loggerService.withContext('AndroidMediaManager')

interface RecordingSession {
  adbPath: string
  remotePath: string
  child: ChildProcess
  /** The 180s device limit or a crash ended the process; the file is still pullable. */
  finished: boolean
}

interface LiveStreamSession {
  rtmpUrl: string
  adbChild: ChildProcess
  ffmpegChild: ChildProcess
}

export class AndroidMediaManager {
  private readonly recordings = new Map<string, RecordingSession>()
  private readonly liveStreams = new Map<string, LiveStreamSession>()

  getStatus(deviceId: string): AndroidMediaStatus {
    const live = this.liveStreams.get(deviceId)
    const recording = this.recordings.get(deviceId)
    return {
      recording: Boolean(recording && !recording.finished),
      liveStreaming: Boolean(live),
      rtmpUrl: live?.rtmpUrl
    }
  }

  async saveScreenshotToFile(adbPath: string, deviceId: string, signal?: AbortSignal): Promise<string> {
    const png = await execBinaryBuffer(adbPath, ['-s', deviceId, 'exec-out', 'screencap', '-p'], {
      timeoutMs: 12_000,
      signal
    })
    const capturesDir = path.join(application.getPath('feature.android.temp'), 'captures')
    await mkdir(capturesDir, { recursive: true })
    const filePath = path.join(capturesDir, `android-${deviceId.replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}.png`)
    await writeFile(filePath, png)
    return filePath
  }

  async startRecording(adbPath: string, deviceId: string): Promise<void> {
    const previous = this.recordings.get(deviceId)
    if (previous && !previous.finished) return
    // A finished session is dropped so a new recording can start; the caller can no
    // longer pull that file, but the UI no longer reports a phantom recording either.
    if (previous) this.recordings.delete(deviceId)

    const remotePath = `/sdcard/cherry_rec_${Date.now()}.mp4`
    const child = spawn(adbPath, ['-s', deviceId, 'shell', 'screenrecord', '--time-limit', '180', remotePath], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore'
    })
    const session: RecordingSession = { adbPath, remotePath, child, finished: false }
    child.on('exit', () => {
      // Keep the session so stopRecording can still pull the finished MP4.
      session.finished = true
    })
    child.on('error', (error) => {
      if (this.recordings.get(deviceId) === session) this.recordings.delete(deviceId)
      logger.warn('Failed to start Android screen recording', { deviceId, error: error.message })
    })
    this.recordings.set(deviceId, session)
  }

  async stopRecording(adbPath: string, deviceId: string): Promise<string | null> {
    const session = this.recordings.get(deviceId)
    if (!session) return null
    this.recordings.delete(deviceId)

    // Ask Android screenrecord to finalize MP4 moov atom gracefully before pulling.
    await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'pkill', '-INT', 'screenrecord'], {
      timeoutMs: 5_000
    }).catch(() => undefined)

    if (!session.finished) {
      await new Promise<void>((resolve) => {
        let settled = false
        const done = () => {
          if (settled) return
          settled = true
          resolve()
        }
        session.child.once('exit', done)
        setTimeout(() => {
          if (!session.child.killed) session.child.kill()
          done()
        }, 2_500)
      })
    }

    const capturesDir = path.join(application.getPath('feature.android.temp'), 'captures')
    await mkdir(capturesDir, { recursive: true })
    const localPath = path.join(capturesDir, `android-rec-${Date.now()}.mp4`)
    try {
      await execBinaryText(adbPath, ['-s', deviceId, 'pull', session.remotePath, localPath], { timeoutMs: 60_000 })
      return localPath
    } finally {
      await execBinaryText(adbPath, ['-s', deviceId, 'shell', 'rm', '-f', session.remotePath], {
        timeoutMs: 5_000
      }).catch(() => undefined)
    }
  }

  async startLiveStream(adbPath: string, deviceId: string, rtmpUrl: string): Promise<void> {
    const trimmedUrl = rtmpUrl.trim()
    if (!/^rtmps?:\/\//i.test(trimmedUrl)) {
      throw new Error('Live stream URL must start with rtmp:// or rtmps://')
    }
    this.stopLiveStream(deviceId)

    const adbChild = spawn(adbPath, ['-s', deviceId, 'exec-out', 'screenrecord', '--output-format=h264', '-'], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const ffmpegChild = spawn(
      'ffmpeg',
      ['-re', '-f', 'h264', '-i', 'pipe:0', '-c:v', 'copy', '-f', 'flv', trimmedUrl],
      { shell: false, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] }
    )

    ffmpegChild.on('error', (err) => {
      logger.warn('Live stream ffmpeg error (ensure ffmpeg is installed on PATH)', { deviceId, error: err.message })
      this.stopLiveStream(deviceId)
    })
    adbChild.on('error', (err) => {
      logger.warn('Live stream ADB error', { deviceId, error: err.message })
      this.stopLiveStream(deviceId)
    })
    if (adbChild.stdout && ffmpegChild.stdin) adbChild.stdout.pipe(ffmpegChild.stdin)

    adbChild.on('exit', () => {
      if (this.liveStreams.get(deviceId)?.adbChild === adbChild) {
        this.stopLiveStream(deviceId)
      }
    })
    ffmpegChild.on('exit', () => {
      if (this.liveStreams.get(deviceId)?.ffmpegChild === ffmpegChild) {
        this.stopLiveStream(deviceId)
      }
    })

    this.liveStreams.set(deviceId, { rtmpUrl: trimmedUrl, adbChild, ffmpegChild })
  }

  stopLiveStream(deviceId: string): void {
    const session = this.liveStreams.get(deviceId)
    if (!session) return
    this.liveStreams.delete(deviceId)
    try {
      session.adbChild.kill()
    } catch {
      // ignore
    }
    try {
      session.ffmpegChild.kill()
    } catch {
      // ignore
    }
  }

  dispose(): void {
    for (const deviceId of [...this.liveStreams.keys()]) {
      this.stopLiveStream(deviceId)
    }
    for (const session of this.recordings.values()) {
      try {
        session.child.kill()
      } catch {
        // ignore
      }
    }
    this.recordings.clear()
  }
}
