import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { buildSdkEnv, resolveManagedAvdHome } from '../sdk/sdkManager'

describe('buildSdkEnv', () => {
  it('keeps AVDs and emulator metadata next to the SDK root', () => {
    const sdkRoot = path.resolve('/data/android/sdk')
    const env = buildSdkEnv(sdkRoot, null)

    expect(env.ANDROID_HOME).toBe(sdkRoot)
    expect(env.ANDROID_SDK_ROOT).toBe(sdkRoot)
    expect(env.ANDROID_AVD_HOME).toBe(resolveManagedAvdHome(sdkRoot))
    expect(env.ANDROID_AVD_HOME).toBe(path.resolve('/data/android/avd'))
    expect(env.ANDROID_USER_HOME).toBe(path.resolve('/data/android/home'))
    expect(env.ANDROID_EMULATOR_HOME).toBe(env.ANDROID_USER_HOME)
  })

  it('honours an explicit ANDROID_AVD_HOME override', () => {
    const custom = path.resolve('/other/avds')
    const previous = process.env.ANDROID_AVD_HOME
    process.env.ANDROID_AVD_HOME = custom
    try {
      expect(resolveManagedAvdHome(path.resolve('/data/android/sdk'))).toBe(custom)
    } finally {
      if (previous === undefined) delete process.env.ANDROID_AVD_HOME
      else process.env.ANDROID_AVD_HOME = previous
    }
  })
})
