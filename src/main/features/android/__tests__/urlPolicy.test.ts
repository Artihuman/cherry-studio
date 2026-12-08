import { describe, expect, it } from 'vitest'

import {
  DEFAULT_URL_POLICY,
  checkConnectHost,
  checkUrl,
  decodeUrlLayers,
  detectRedirectGate,
  hostMatches
} from '../safety/urlPolicy'

const policy = { ...DEFAULT_URL_POLICY, ipLiteralAllowlist: ['127.0.0.1'] }

describe('decodeUrlLayers', () => {
  it('peels nested percent-encoding and counts the layers', () => {
    const result = decodeUrlLayers('https%253A%252F%252Fevil.test%252Fx')
    expect(result.value).toBe('https://evil.test/x')
    expect(result.layers).toBe(2)
  })

  it('stops at the first layer that no longer changes', () => {
    expect(decodeUrlLayers('https://good.test/a')).toEqual({ value: 'https://good.test/a', layers: 0 })
  })

  it('keeps a stray percent sign instead of throwing', () => {
    expect(decodeUrlLayers('https://good.test/100%').value).toBe('https://good.test/100%')
  })

  it('decodes numeric and named HTML entities', () => {
    expect(decodeUrlLayers('https:&#47;&#47;evil.test').value).toBe('https://evil.test')
    expect(decodeUrlLayers('https&colon;&sol;&sol;evil.test').value).toBe('https://evil.test')
  })
})

describe('hostMatches', () => {
  it('matches exact entries, subdomains and wildcard suffixes', () => {
    expect(hostMatches('evil.test', ['evil.test'])).toBe(true)
    expect(hostMatches('a.evil.test', ['evil.test'])).toBe(true)
    expect(hostMatches('phish.evil.test', ['*.evil.test'])).toBe(true)
    expect(hostMatches('evil.test.example.com', ['evil.test'])).toBe(false)
  })
})

describe('checkUrl L1', () => {
  it('allows an ordinary https URL', () => {
    const verdict = checkUrl('https://f-droid.org/packages/org.fdroid.fdroid/', policy)
    expect(verdict.ok).toBe(true)
    expect(verdict.host).toBe('f-droid.org')
    expect(verdict.normalized).toContain('https://f-droid.org/')
  })

  it.each([
    ['intent://scan/#Intent;scheme=zxing;end', 'intent:'],
    ['market://details?id=com.example', 'market:'],
    ['file:///data/local/tmp/x.txt', 'file:'],
    ['content://media/external/images/1', 'content:'],
    ['tel:+15555550100', 'tel:'],
    ['javascript:alert(1)', 'javascript:'],
    ['data:text/html,<script>alert(1)</script>', 'data:']
  ])('refuses the %s scheme', (url, scheme) => {
    const verdict = checkUrl(url, policy)
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('SCHEME')
    expect(verdict.detail).toBe(scheme)
  })

  it('refuses IPv4, IPv6 and dotted-short literals', () => {
    for (const url of ['http://192.168.1.10/x', 'http://127.1/x', 'http://[::1]/x', 'http://3232235777/x']) {
      const verdict = checkUrl(url, DEFAULT_URL_POLICY)
      expect(verdict.reason).toBe('IP_LITERAL')
    }
  })

  it('refuses a punycode label', () => {
    const verdict = checkUrl('https://xn--80ak6aa92e.com/', policy)
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('NON_ASCII_HOST')
    expect(verdict.detail).toBe('punycode label')
  })

  it('refuses a Cyrillic lookalike host', () => {
    const verdict = checkUrl('https://аpple.com/', policy)
    expect(verdict.reason).toBe('NON_ASCII_HOST')
  })

  it('refuses a zero-width character smuggled into the host', () => {
    const verdict = checkUrl('https://good\u200B.test/', policy)
    expect(verdict.reason).toBe('CONTROL_CHARACTER')
  })

  it('refuses credentials before the host', () => {
    const verdict = checkUrl('https://f-droid.org@evil.test/', policy)
    expect(verdict.reason).toBe('USERINFO')
  })

  it('refuses a backslash authority trick', () => {
    const verdict = checkUrl('https:\\\\evil.test\\x', policy)
    expect(verdict.reason).toBe('MALFORMED')
  })

  it('refuses an over-long URL', () => {
    const verdict = checkUrl(`https://good.test/${'a'.repeat(4000)}`, policy)
    expect(verdict.reason).toBe('TOO_LONG')
  })

  it('refuses a literal IPv6 host even when a path looks fine', () => {
    expect(checkUrl('https://[2001:db8::1]/a', policy).reason).toBe('IP_LITERAL')
  })

  it('allows a loopback literal only when explicitly listed', () => {
    expect(checkUrl('http://127.0.0.1:8080/x', policy).ok).toBe(true)
    expect(checkUrl('http://127.0.0.1:8080/x', DEFAULT_URL_POLICY).reason).toBe('IP_LITERAL')
  })

  it('refuses denylisted hosts and their subdomains', () => {
    expect(checkUrl('https://evil.test/x', policy).reason).toBe('DENYLIST')
    expect(checkUrl('https://a.phish.test/x', policy).reason).toBe('DENYLIST')
  })

  it('refuses known shorteners', () => {
    const verdict = checkUrl('https://bit.ly/3xyz', policy)
    expect(verdict.reason).toBe('SHORTENER')
    expect(verdict.host).toBe('bit.ly')
  })

  it('refuses a query-shaped redirect gate and exposes the destination', () => {
    const verdict = checkUrl('https://news.test/out?url=https%3A%2F%2Fevil.test%2Fsteal', policy)
    expect(verdict.ok).toBe(false)
    expect(verdict.reason).toBe('REDIRECT_GATE')
    expect(verdict.gateTarget).toBe('https://evil.test/steal')
  })

  it('refuses a path-shaped redirect gate', () => {
    const verdict = checkUrl('https://news.test/out/evil.test', policy)
    expect(verdict.reason).toBe('REDIRECT_GATE')
  })

  it('refuses a gate whose destination is hidden behind two encoding layers', () => {
    const verdict = checkUrl('https://news.test/go/?url=https%253A%252F%252Fevil.test', policy)
    expect(verdict.reason).toBe('REDIRECT_GATE')
    expect(verdict.gateTarget).toContain('evil.test')
  })

  it('does not treat ordinary pagination as a gate', () => {
    expect(checkUrl('https://news.test/list?next=2&page=3', policy).ok).toBe(true)
  })

  it('refuses an empty or unparseable value', () => {
    expect(checkUrl('', policy).reason).toBe('EMPTY')
    expect(checkUrl('not a url', policy).reason).toBe('MALFORMED')
  })

  it('applies the strict allowlist when enabled', () => {
    const strict = { ...policy, strictHosts: true, allowlist: ['f-droid.org'] }
    expect(checkUrl('https://f-droid.org/x', strict).ok).toBe(true)
    expect(checkUrl('https://other.test/x', strict).reason).toBe('NOT_ALLOWED')
  })
})

describe('detectRedirectGate', () => {
  it('returns the smuggled target for a query gate', () => {
    const gate = detectRedirectGate(new URL('https://a.test/?redirect=https://evil.test'), DEFAULT_URL_POLICY)
    expect(gate).toEqual({ gated: true, target: 'https://evil.test' })
  })

  it('ignores a non-URL value in the gated parameter', () => {
    const gate = detectRedirectGate(new URL('https://a.test/?url=%2Fhome'), DEFAULT_URL_POLICY)
    expect(gate.gated).toBe(false)
  })
})

describe('checkConnectHost', () => {
  it('judges a CONNECT target by host alone', () => {
    expect(checkConnectHost('f-droid.org', policy).ok).toBe(true)
    expect(checkConnectHost('evil.test', policy).reason).toBe('DENYLIST')
    expect(checkConnectHost('bit.ly', policy).reason).toBe('SHORTENER')
    expect(checkConnectHost('10.0.0.1', policy).reason).toBe('IP_LITERAL')
  })

  it('refuses an unknown host in strict mode', () => {
    expect(checkConnectHost('unknown.test', { ...policy, strictHosts: true }).reason).toBe('NOT_ALLOWED')
  })
})
