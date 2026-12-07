import type * as Electron from 'electron'

import { execBinaryBuffer } from '../adb/adbClient'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ANDROID_PIXEL_FORMAT_RGBA_8888 = 1

export interface CapturedScreenFrame {
  mimeType: 'image/png' | 'image/jpeg'
  dataBase64: string
  width: number
  height: number
  deviceWidth: number
  deviceHeight: number
  capturedAt: number
}

export function readPngDimensions(png: Buffer): { width: number; height: number } {
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG data returned by screencap')
  }
  const width = png.readUInt32BE(16)
  const height = png.readUInt32BE(20)
  if (width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`)
  }
  return { width, height }
}

export function parseRawScreencap(raw: Buffer): { width: number; height: number; pixels: Buffer } | null {
  if (raw.length < 16) return null
  const width = raw.readUInt32LE(0)
  const height = raw.readUInt32LE(4)
  const format = raw.readUInt32LE(8)
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192 || format !== ANDROID_PIXEL_FORMAT_RGBA_8888) {
    return null
  }
  const expectedBytes = width * height * 4
  if (raw.length === 12 + expectedBytes) {
    return { width, height, pixels: raw.subarray(12) }
  }
  if (raw.length === 16 + expectedBytes) {
    return { width, height, pixels: raw.subarray(16) }
  }
  return null
}

export function rgbaToBgraCopy(rgba: Buffer): Buffer {
  const bgra = Buffer.allocUnsafe(rgba.length)
  for (let i = 0; i < rgba.length; i += 4) {
    bgra[i] = rgba[i + 2]
    bgra[i + 1] = rgba[i + 1]
    bgra[i + 2] = rgba[i]
    bgra[i + 3] = rgba[i + 3]
  }
  return bgra
}

function getElectronNativeImage(): typeof Electron.nativeImage | null {
  try {
    // Dynamic require avoids hard-crashing pure Node unit tests where Electron is unmocked.
    const electron = require('electron') as typeof Electron
    return electron?.nativeImage ?? null
  } catch {
    return null
  }
}

function encodeImageForTransfer(
  image: Electron.NativeImage,
  deviceWidth: number,
  options: { maxWidth?: number; format: 'png' | 'jpeg'; jpegQuality?: number }
): { buffer: Buffer; mimeType: 'image/png' | 'image/jpeg'; width: number; height: number } | null {
  if (image.isEmpty()) return null
  const target =
    options.maxWidth && deviceWidth > options.maxWidth
      ? image.resize({ width: options.maxWidth, quality: 'good' })
      : image
  const size = target.getSize()
  if (size.width <= 0 || size.height <= 0) return null
  const buffer = options.format === 'jpeg' ? target.toJPEG(options.jpegQuality ?? 75) : target.toPNG()
  if (buffer.length === 0) return null
  return {
    buffer,
    mimeType: options.format === 'jpeg' ? 'image/jpeg' : 'image/png',
    width: size.width,
    height: size.height
  }
}

/**
 * Capture a frame from the device. When `format` is `'jpeg'`, prefers raw `screencap` + Electron
 * nativeImage encoding for lower device CPU overhead and smaller IPC payloads, falling back to PNG.
 */
export async function captureScreenFrame(
  adbPath: string,
  deviceId: string,
  options: { maxWidth?: number; format?: 'png' | 'jpeg'; jpegQuality?: number; signal?: AbortSignal } = {}
): Promise<CapturedScreenFrame> {
  const format = options.format ?? 'png'
  const nativeImage = getElectronNativeImage()

  if (format === 'jpeg' && nativeImage?.createFromBitmap) {
    try {
      const raw = await execBinaryBuffer(adbPath, ['-s', deviceId, 'exec-out', 'screencap'], {
        timeoutMs: 8_000,
        signal: options.signal
      })
      const parsed = parseRawScreencap(raw)
      if (parsed) {
        const image = nativeImage.createFromBitmap(rgbaToBgraCopy(parsed.pixels), {
          width: parsed.width,
          height: parsed.height
        })
        const encoded = encodeImageForTransfer(image, parsed.width, {
          maxWidth: options.maxWidth,
          format: 'jpeg',
          jpegQuality: options.jpegQuality
        })
        if (encoded) {
          return {
            mimeType: encoded.mimeType,
            dataBase64: encoded.buffer.toString('base64'),
            width: encoded.width,
            height: encoded.height,
            deviceWidth: parsed.width,
            deviceHeight: parsed.height,
            capturedAt: Date.now()
          }
        }
      }
    } catch {
      // Fall back to `screencap -p` below when raw screencap fails or is unsupported.
    }
  }

  const rawPng = await execBinaryBuffer(adbPath, ['-s', deviceId, 'exec-out', 'screencap', '-p'], {
    timeoutMs: 10_000,
    signal: options.signal
  })
  const { width: deviceWidth, height: deviceHeight } = readPngDimensions(rawPng)
  if (nativeImage?.createFromBuffer && (format === 'jpeg' || (options.maxWidth && deviceWidth > options.maxWidth))) {
    const encoded = encodeImageForTransfer(nativeImage.createFromBuffer(rawPng), deviceWidth, {
      maxWidth: options.maxWidth,
      format,
      jpegQuality: options.jpegQuality
    })
    if (encoded) {
      return {
        mimeType: encoded.mimeType,
        dataBase64: encoded.buffer.toString('base64'),
        width: encoded.width,
        height: encoded.height,
        deviceWidth,
        deviceHeight,
        capturedAt: Date.now()
      }
    }
  }

  return {
    mimeType: 'image/png',
    dataBase64: rawPng.toString('base64'),
    width: deviceWidth,
    height: deviceHeight,
    deviceWidth,
    deviceHeight,
    capturedAt: Date.now()
  }
}
