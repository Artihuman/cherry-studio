import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { encodeAdbAsciiText, parsePackageList, validatePackageName } from '../actions/androidActions'
import {
  buildEmulatorLaunchArgs,
  parseAdbDevices,
  parseAdbVersion,
  parseAvdList,
  parseScreenSize,
  spawnDetachedEmulator,
  validateApkPath,
  validateRemoteHostPort
} from '../adb/adbClient'
import { parseLsOutput, validateRemotePath } from '../hardware/virtualHardware'
import { parseRawScreencap, readPngDimensions, rgbaToBgraCopy } from '../observation/screenCapture'
import { ANDROID_UI_UNTRUSTED_NOTICE, parseUiHierarchyXml } from '../observation/uiHierarchy'
import {
  getRecommendedSystemImage,
  parseSdkInstalledPackages,
  quoteCmdArg,
  validateAvdName,
  validateSdkPackageId
} from '../sdk/sdkManager'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('adbClient parsers & validators', () => {
  it('parses local emulators, remote ADB devices, offline and unauthorized states', () => {
    const stdout = [
      'List of devices attached',
      '* daemon not running; starting now at tcp:5037',
      'emulator-5554          device product:sdk_gphone64_x86_64 model:Pixel_8_API_34 transport_id:1',
      '127.0.0.1:7555         device product:mumu model:MuMu_12 transport_id:2',
      '192.168.1.50:5555      offline transport_id:3',
      'R58M123456A            unauthorized'
    ].join('\n')

    expect(parseAdbDevices(stdout)).toEqual([
      {
        id: 'emulator-5554',
        state: 'device',
        model: 'Pixel 8 API 34',
        product: 'sdk_gphone64_x86_64',
        transportId: '1',
        isEmulator: true,
        isRemote: false
      },
      {
        id: '127.0.0.1:7555',
        state: 'device',
        model: 'MuMu 12',
        product: 'mumu',
        transportId: '2',
        isEmulator: true,
        isRemote: true
      },
      {
        id: '192.168.1.50:5555',
        state: 'offline',
        model: undefined,
        product: undefined,
        transportId: '3',
        isEmulator: true,
        isRemote: true
      },
      {
        id: 'R58M123456A',
        state: 'unauthorized',
        model: undefined,
        product: undefined,
        transportId: undefined,
        isEmulator: false,
        isRemote: false
      }
    ])
  })

  it('parses AVD names while ignoring INFO/WARNING lines', () => {
    const stdout = 'INFO    | Storing crashdata\nPixel_8_Pro_API_35\nMedium_Phone_API_34\n'
    expect(parseAvdList(stdout)).toEqual([{ name: 'Pixel_8_Pro_API_35' }, { name: 'Medium_Phone_API_34' }])
  })

  it('rejects malformed or injection-like remote ADB hosts and invalid ports', () => {
    expect(validateRemoteHostPort(' 127.0.0.1 ', 5555)).toEqual({ host: '127.0.0.1', port: 5555 })
    expect(() => validateRemoteHostPort('-flag', 5555)).toThrow(/Invalid remote ADB host/)
    expect(() => validateRemoteHostPort('127.0.0.1;rm', 5555)).toThrow(/Invalid remote ADB host/)
    expect(() => validateRemoteHostPort('127.0.0.1', 0)).toThrow(/Invalid remote ADB port/)
    expect(() => validateRemoteHostPort('127.0.0.1', 70000)).toThrow(/Invalid remote ADB port/)
  })

  it('validates regular .apk files and rejects missing or non-apk paths', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cherry-apk-'))
    tempDirs.push(dir)
    const apk = path.join(dir, 'sample.apk')
    const txt = path.join(dir, 'sample.txt')
    writeFileSync(apk, 'fake-apk')
    writeFileSync(txt, 'not-apk')

    expect(validateApkPath(apk)).toBe(path.resolve(apk))
    expect(() => validateApkPath(txt)).toThrow(/Only \.apk/)
    expect(() => validateApkPath(path.join(dir, 'missing.apk'))).toThrow(/not found/)
  })

  it('does not crash when the emulator binary cannot be spawned', async () => {
    spawnDetachedEmulator(path.join(os.tmpdir(), 'cherry-missing-emulator.exe'), ['-avd', 'missing'])
    await new Promise((resolve) => setTimeout(resolve, 100))
  })

  it('parses adb version and screen sizes', () => {
    expect(parseAdbVersion('Android Debug Bridge version 1.0.41\nVersion 35.0.2-12147458')).toBe('1.0.41')
    expect(parseScreenSize('Physical size: 1080x2400\nOverride size: 720x1600')).toEqual({ width: 720, height: 1600 })
    expect(parseScreenSize('Physical size: 1080x2400')).toEqual({ width: 1080, height: 2400 })
  })
})

describe('uiHierarchy, screenCapture & androidActions helpers', () => {
  it('parses uiautomator XML into indexed interactive nodes with untrusted framing', () => {
    const xml = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
      <hierarchy rotation="0">
        <node index="0" class="android.widget.FrameLayout" bounds="[0,0][1080,2400]">
          <node index="1" text="Search apps" resource-id="com.android.launcher:id/search" class="android.widget.EditText" clickable="true" focused="true" bounds="[40,100][1040,220]" />
          <node index="2" content-desc="Settings" class="android.widget.ImageButton" clickable="true" bounds="[100,300][300,500]" />
        </node>
      </hierarchy>`

    const parsed = parseUiHierarchyXml(xml)
    expect(parsed.truncated).toBe(false)
    expect(parsed.elements).toHaveLength(2)
    expect(parsed.elements[0]).toMatchObject({
      elementId: 'e1',
      editable: true,
      clickable: true,
      focused: true,
      text: 'Search apps',
      bounds: { x1: 40, y1: 100, x2: 1040, y2: 220, cx: 540, cy: 160 }
    })
    expect(parsed.outline.startsWith(ANDROID_UI_UNTRUSTED_NOTICE)).toBe(true)
    expect(parsed.outline).toContain('[e1] EditText text="Search apps"')
    expect(parsed.outline).toContain('[e2] ImageButton desc="Settings"')
  })

  it('escapes ASCII text for adb input text and rejects non-ASCII', () => {
    expect(encodeAdbAsciiText('hello world!')).toBe('hello%sworld\\!')
    expect(() => encodeAdbAsciiText('你好')).toThrow('NON_ASCII_TEXT')
  })

  it('parses package lists and validates package names', () => {
    expect(parsePackageList('package:com.example.app\npackage:bad\npackage:org.mozilla.firefox\n')).toEqual([
      'com.example.app',
      'org.mozilla.firefox'
    ])
    expect(validatePackageName('com.example.app')).toBe('com.example.app')
    expect(() => validatePackageName('bad;id')).toThrow(/Invalid Android package name/)
  })

  it('reads PNG dimensions from IHDR header and rejects invalid buffers', () => {
    const png = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0)
    png.writeUInt32BE(1080, 16)
    png.writeUInt32BE(2400, 20)
    expect(readPngDimensions(png)).toEqual({ width: 1080, height: 2400 })
    expect(() => readPngDimensions(Buffer.from('not-a-png'))).toThrow(/Invalid PNG/)
  })

  it('parses raw screencap RGBA_8888 buffer and swaps RGBA to BGRA', () => {
    const raw = Buffer.alloc(12 + 2 * 1 * 4)
    raw.writeUInt32LE(2, 0)
    raw.writeUInt32LE(1, 4)
    raw.writeUInt32LE(1, 8) // PIXEL_FORMAT_RGBA_8888
    raw.set([10, 20, 30, 255, 40, 50, 60, 128], 12)

    const parsed = parseRawScreencap(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.width).toBe(2)
    expect(parsed?.height).toBe(1)
    const bgra = rgbaToBgraCopy(parsed!.pixels)
    expect(Array.from(bgra)).toEqual([30, 20, 10, 255, 60, 50, 40, 128])
    expect(Array.from(parsed!.pixels)).toEqual([10, 20, 30, 255, 40, 50, 60, 128])

    const invalid = Buffer.from(raw)
    invalid.writeUInt32LE(4, 8) // unsupported format
    expect(parseRawScreencap(invalid)).toBeNull()
  })
})

describe('sdkManager parsers & validators', () => {
  it('parses sdkmanager --list_installed output cleanly', () => {
    const stdout = [
      'Installed packages:',
      '  Path                                        | Version | Description                    | Location',
      '  -------                                     | ------- | -------                        | -------',
      '  emulator                                    | 35.3.11 | Android Emulator               | emulator',
      '  platform-tools                              | 35.0.2  | Android SDK Platform-Tools     | platform-tools',
      '  system-images;android-35;google_apis;x86_64 | 9       | Google APIs Intel x86_64 Atom  | system-images/android-35',
      'Available Packages:'
    ].join('\n')

    expect(parseSdkInstalledPackages(stdout)).toEqual([
      { id: 'emulator', version: '35.3.11', description: 'Android Emulator' },
      { id: 'platform-tools', version: '35.0.2', description: 'Android SDK Platform-Tools' },
      {
        id: 'system-images;android-35;google_apis;x86_64',
        version: '9',
        description: 'Google APIs Intel x86_64 Atom'
      }
    ])
  })

  it('validates SDK package IDs, AVD names, and recommended system images', () => {
    expect(validateSdkPackageId('platform-tools')).toBe('platform-tools')
    expect(() => validateSdkPackageId('bad;rm -rf /')).toThrow(/Invalid Android SDK package id/)
    expect(validateAvdName('Pixel_8_API_35')).toBe('Pixel_8_API_35')
    expect(() => validateAvdName('bad name!')).toThrow(/Invalid AVD name/)
    expect(getRecommendedSystemImage('arm64')).toBe('system-images;android-35;google_apis;arm64-v8a')
    expect(getRecommendedSystemImage('x64')).toBe('system-images;android-35;google_apis;x86_64')
    expect(quoteCmdArg('system-images;android-35;google_apis;x86_64')).toBe(
      '"system-images;android-35;google_apis;x86_64"'
    )
    expect(quoteCmdArg('--sdk_root=C:\\Android\\Sdk')).toBe('"--sdk_root=C:\\Android\\Sdk"')
    expect(quoteCmdArg('platform-tools')).toBe('platform-tools')
  })

  it('builds QEMU emulator launch args for multi-instance, GPU, CPU, and network profiles', () => {
    expect(
      buildEmulatorLaunchArgs('Cherry_Pixel_API_35', {
        port: 5556,
        gpu: 'host',
        cores: 4,
        memoryMb: 4096,
        netSpeed: 'lte',
        netDelay: 'none',
        headless: true,
        readOnly: true,
        noSnapshot: true
      })
    ).toEqual([
      '-avd',
      'Cherry_Pixel_API_35',
      '-port',
      '5556',
      '-gpu',
      'host',
      '-cores',
      '4',
      '-memory',
      '4096',
      '-netspeed',
      'lte',
      '-netdelay',
      'none',
      '-no-window',
      '-no-audio',
      '-read-only',
      '-no-snapshot'
    ])
    expect(
      buildEmulatorLaunchArgs('Cherry_Pixel_API_35', {
        gpu: 'host',
        enableAudio: true,
        cameraMode: 'webcam0'
      })
    ).toEqual(['-avd', 'Cherry_Pixel_API_35', '-gpu', 'host', '-camera-back', 'webcam0', '-camera-front', 'webcam0'])
  })

  it('validates remote paths and parses Android ls -la output for shared folders', () => {
    expect(validateRemotePath('/sdcard/Download/CherryShared')).toBe('/sdcard/Download/CherryShared')
    expect(() => validateRemotePath('/sdcard/../etc/passwd')).toThrow(/Invalid Android remote path/)
    const lsOut = [
      'total 16',
      'drwxrwx--- 2 root everybody 4096 2026-12-06 10:00 .',
      'drwxrwx--- 2 root everybody 4096 2026-12-06 10:00 ..',
      'drwxrwx--- 2 root everybody 4096 2026-12-06 10:00 saves',
      '-rw-rw---- 1 root everybody 2048 2026-12-06 10:05 game.apk'
    ].join('\n')
    expect(parseLsOutput(lsOut, '/sdcard/Download/CherryShared')).toEqual([
      { name: 'saves', path: '/sdcard/Download/CherryShared/saves', isDirectory: true, size: undefined },
      { name: 'game.apk', path: '/sdcard/Download/CherryShared/game.apk', isDirectory: false, size: 2048 }
    ])
  })
})
