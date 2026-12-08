import { describe, expect, it } from 'vitest'

import { classifyInstallOutput, classifyShellCommand, guessMimeType } from '../actions/androidActions'

describe('classifyInstallOutput', () => {
  it('maps the failure modes the panel acts on', () => {
    expect(classifyInstallOutput('adb: failed to install x.apk: Failure [INSTALL_FAILED_VERSION_DOWNGRADE]')).toBe(
      'VERSION_DOWNGRADE'
    )
    expect(classifyInstallOutput('Failure [INSTALL_FAILED_ALREADY_EXISTS]')).toBe('ALREADY_EXIST')
    expect(classifyInstallOutput('Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]')).toBe(
      'SIGNATURE_MISMATCH'
    )
    expect(classifyInstallOutput('Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE]')).toBe('INSUFFICIENT_STORAGE')
    expect(classifyInstallOutput('Failure [INSTALL_PARSE_FAILED_NOT_APK]')).toBe('PARSE_FAILED')
    expect(classifyInstallOutput('Failure [INSTALL_FAILED_INVALID_APK]')).toBe('INVALID_APK')
  })

  it('is case-insensitive and falls back to UNKNOWN', () => {
    expect(classifyInstallOutput('install_failed_version_downgrade')).toBe('VERSION_DOWNGRADE')
    expect(classifyInstallOutput('something else entirely')).toBe('UNKNOWN')
  })
})

describe('classifyShellCommand', () => {
  it('treats privilege and destructive verbs as destructive', () => {
    expect(classifyShellCommand('su -c id')).toBe('destructive')
    expect(classifyShellCommand('reboot')).toBe('destructive')
    expect(classifyShellCommand('rm -rf /sdcard/Download')).toBe('destructive')
    expect(classifyShellCommand('pm clear com.example.app')).toBe('destructive')
    expect(classifyShellCommand('settings put global airplane_mode_on 1')).toBe('destructive')
    expect(classifyShellCommand('echo hi; rm -rf /data/local/tmp')).toBe('destructive')
  })

  it('treats state-changing framework commands as sensitive', () => {
    expect(classifyShellCommand('pm list packages')).toBe('sensitive')
    expect(classifyShellCommand('dumpsys window')).toBe('sensitive')
    expect(classifyShellCommand('am start -n com.example/.Main')).toBe('sensitive')
    expect(classifyShellCommand('input tap 100 200')).toBe('sensitive')
  })

  it('leaves read-only shell commands normal', () => {
    expect(classifyShellCommand('ls -la /sdcard')).toBe('normal')
    expect(classifyShellCommand('getprop ro.build.version.sdk')).toBe('normal')
  })
})

describe('guessMimeType', () => {
  it('covers the shared-folder types the panel pushes', () => {
    expect(guessMimeType('/sdcard/Download/a.png')).toBe('image/png')
    expect(guessMimeType('/sdcard/Download/a.PDF')).toBe('application/pdf')
    expect(guessMimeType('/sdcard/Download/a.apk')).toBe('application/vnd.android.package-archive')
    expect(guessMimeType('/sdcard/Download/unknown.zzz')).toBeUndefined()
  })
})
