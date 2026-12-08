import { describe, expect, it } from 'vitest'

import {
  planProxyRestore,
  isProxyRestored,
  normalizeSettingsValue,
  planProxyEnable,
  planPrivateDnsRestore
} from '../safety/deviceProxy'

describe('deviceProxy planning (L4)', () => {
  it('points the guest at the host loopback alias', () => {
    expect(planProxyEnable(8899)).toBe('settings put global http_proxy 10.0.2.2:8899')
  })

  it('deletes the key when it was unset, instead of writing a fake value', () => {
    expect(planProxyRestore(null)).toBe('settings delete global http_proxy')
    expect(planProxyRestore('  ')).toBe('settings delete global http_proxy')
    expect(planProxyRestore('null')).toBe('settings delete global http_proxy')
  })

  it('restores the no-proxy marker verbatim', () => {
    expect(planProxyRestore(':0')).toBe('settings put global http_proxy :0')
  })

  it('restores a pre-existing proxy verbatim', () => {
    expect(planProxyRestore('10.0.0.2:3128')).toBe('settings put global http_proxy 10.0.0.2:3128')
  })

  it('treats the literal string null as unset', () => {
    expect(normalizeSettingsValue('null')).toBeNull()
    expect(normalizeSettingsValue(' :0 ')).toBe(':0')
  })

  it('compares restored state semantically', () => {
    expect(isProxyRestored('null', null)).toBe(true)
    expect(isProxyRestored(':0', ':0')).toBe(true)
    expect(isProxyRestored('10.0.2.2:8899', ':0')).toBe(false)
  })

  it('restores DNS keys it did not need to change', () => {
    expect(planPrivateDnsRestore('opportunistic', null)).toEqual([
      'settings put global private_dns_mode opportunistic',
      'settings delete global private_dns_specifier'
    ])
  })
})
