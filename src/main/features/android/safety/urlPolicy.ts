import { isIP } from 'node:net'

/**
 * L1 policy for every URL the Android pane or an agent asks the device to open.
 *
 * The threat model is a redirect chain, not a single link: a page reached by direct navigation
 * can 302, meta-refresh, JS-redirect or short-link the user somewhere else within one second.
 * This layer therefore refuses anything it can recognise before the intent is sent, and hands
 * the rest to the forward proxy (L2), which judges each hop separately.
 *
 * Nothing here is a content blocklist. The default denylist is a seed list for tests and for
 * obvious cases; real entries are meant to come from configuration, so the package stays small.
 */

export type UrlBlockReason =
  | 'EMPTY'
  | 'TOO_LONG'
  | 'CONTROL_CHARACTER'
  | 'MALFORMED'
  | 'SCHEME'
  | 'USERINFO'
  | 'IP_LITERAL'
  | 'NON_ASCII_HOST'
  | 'BAD_HOST'
  | 'SHORTENER'
  | 'REDIRECT_GATE'
  | 'DENYLIST'
  | 'NOT_ALLOWED'

export interface UrlPolicyConfig {
  /** Schemes that may be opened at all. Everything else (`intent:`, `market:`, `file:`, `tel:`, ...) is refused. */
  allowedSchemes: string[]
  maxUrlLength: number
  maxDecodeLayers: number
  maxRedirectHops: number
  /** Empty means "any host that passes the structural checks"; entries allow an exact match or a `*.suffix` wildcard. */
  allowlist: string[]
  /** Loopback/RFC1918 literals are refused unless listed here. Only local harnesses need this. */
  ipLiteralAllowlist: string[]
  denylist: string[]
  shortenerHosts: string[]
  redirectGate: { pathPrefixes: string[]; queryParams: string[] }
  /** Strict mode additionally requires the final host to be on `allowlist`. */
  strictHosts: boolean
}

export interface UrlVerdict {
  ok: boolean
  normalized: string | null
  host: string | null
  reason: UrlBlockReason | null
  detail: string | null
  /** How many nested encodings had to be peeled before the value became readable. */
  layers: number
  /** When the input is a redirect gate, the destination it tried to smuggle in. */
  gateTarget: string | null
}

export const DEFAULT_URL_POLICY: UrlPolicyConfig = {
  allowedSchemes: ['http:', 'https:'],
  maxUrlLength: 2048,
  maxDecodeLayers: 3,
  maxRedirectHops: 5,
  allowlist: [],
  ipLiteralAllowlist: [],
  // Seed entries only. Two of them are the fixtures the proxy tests 302 into, so the behaviour is
  // exercised on every run instead of relying on a live malicious site.
  denylist: ['malware.test', 'phishing.test', 'evil.test', '*.phish.test', '*.malware.test'],
  shortenerHosts: [
    'bit.ly',
    't.co',
    'tinyurl.com',
    'goo.gl',
    'ow.ly',
    'is.gd',
    'buff.ly',
    'cutt.ly',
    'rb.gy',
    'shorturl.at',
    'rebrand.ly',
    't.ly',
    'v.gd',
    'tiny.cc',
    'lnkd.in',
    'trib.al',
    'fb.me',
    'dlvr.it'
  ],
  redirectGate: {
    // Path-shaped gates: `/go/…`, `/out/…`, `/ad/…` are the usual bounce endpoints.
    pathPrefixes: ['/go/', '/ad/', '/out/', '/away/', '/redirect/', '/redirector/', '/link-out/', '/click/'],
    // Query-shaped gates. A parameter only counts when it actually carries an absolute URL, which
    // keeps ordinary pagination (`?next=2`) out of the way.
    queryParams: ['url', 'redirect', 'redirect_uri', 'redirect_url', 'goto', 'dest', 'destination', 'target', 'out']
  },
  strictHosts: false
}

const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/
// C0 controls and DEL are exactly what a URL must not carry. Expressed as a predicate rather than a
// regex so no control character (literal or escaped) ever sits in the pattern space.
const hasControlCharacter = (value: string): boolean => {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}
const IP_SHAPE = /^(0x[0-9a-f]+|[0-9]+)(\.(0x[0-9a-f]+|[0-9]+))*$/i

/** Peels nested percent-encoding and the few HTML entities a redirect gate tends to use. */
export function decodeUrlLayers(input: string, maxLayers = 3): { value: string; layers: number } {
  let value = input
  let layers = 0
  for (let i = 0; i < maxLayers; i += 1) {
    const decoded = decodeOnce(value)
    if (decoded === value) break
    value = decoded
    layers += 1
  }
  return { value, layers }
}

function decodeOnce(value: string): string {
  const entities = value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeFromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec: string) => safeFromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&amp;/gi, '&')
    .replace(/&colon;/gi, ':')
    .replace(/&sol;/gi, '/')
    .replace(/&period;/gi, '.')
  try {
    return decodeURIComponent(entities)
  } catch {
    // A stray `%` is not an encoding; keep the readable form rather than throwing.
    return entities
  }
}

function safeFromCodePoint(code: number): string {
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return ''
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/** `evil.test` matches itself; `*.evil.test` matches `a.evil.test`; a bare entry also covers subdomains. */
export function hostMatches(host: string, patterns: string[]): boolean {
  const target = host.toLowerCase().replace(/\.$/, '')
  return patterns.some((pattern) => {
    const entry = pattern.trim().toLowerCase()
    if (!entry) return false
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(2)
      return target === suffix || target.endsWith(`.${suffix}`)
    }
    return target === entry || target.endsWith(`.${entry}`)
  })
}

function hostLooksLikeIpLiteral(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (isIP(bare) !== 0) return true
  if (bare.includes(':')) return true
  if (IP_SHAPE.test(bare)) {
    const parts = bare.split('.')
    return parts.length <= 4 && parts.every((part) => part.length > 0)
  }
  return false
}

function isGateTarget(value: string): boolean {
  const trimmed = value.trim()
  return /^https?:/i.test(trimmed) || trimmed.startsWith('//')
}

/**
 * Finds a redirect gate and returns the destination it carries. Gates only count when the
 * parameter really holds a URL, so `?url=foo` stays usable while `?url=https://evil.test` does not.
 */
export function detectRedirectGate(url: URL, config: UrlPolicyConfig): { gated: boolean; target: string | null } {
  const path = url.pathname.toLowerCase()
  const pathGated = config.redirectGate.pathPrefixes.some(
    (prefix) => path === prefix.slice(0, -1) || path.startsWith(prefix)
  )
  let queryGated = false
  let target: string | null = null
  for (const [key, value] of url.searchParams) {
    if (!config.redirectGate.queryParams.includes(key.toLowerCase())) continue
    if (!isGateTarget(value)) continue
    queryGated = true
    target = value
    break
  }
  if (pathGated && !target) {
    const nested = url.searchParams.get('url') ?? url.searchParams.get('target')
    if (nested && isGateTarget(nested)) target = nested
  }
  return { gated: pathGated || queryGated, target }
}

function structuralVerdict(raw: string, policy: UrlPolicyConfig): UrlVerdict {
  const trimmed = raw.trim()
  const base = (over: Partial<UrlVerdict>): UrlVerdict => ({
    ok: false,
    normalized: null,
    host: null,
    reason: null,
    detail: null,
    layers: 0,
    gateTarget: null,
    ...over
  })

  if (!trimmed) return base({ reason: 'EMPTY' })
  if (hasControlCharacter(trimmed)) return base({ reason: 'CONTROL_CHARACTER', detail: 'control character' })
  if (ZERO_WIDTH.test(trimmed)) return base({ reason: 'CONTROL_CHARACTER', detail: 'zero-width character' })

  const { value, layers } = decodeUrlLayers(trimmed, policy.maxDecodeLayers)
  if (value.length > policy.maxUrlLength) {
    return base({ reason: 'TOO_LONG', detail: `${value.length} > ${policy.maxUrlLength}`, layers })
  }
  if (hasControlCharacter(value) || ZERO_WIDTH.test(value)) {
    return base({ reason: 'CONTROL_CHARACTER', detail: 'encoded control character', layers })
  }
  // `\` used to be a path separator; browsers may read `https:\\evil.test` as a host.
  if (value.includes('\\')) return base({ reason: 'MALFORMED', detail: 'backslash in URL', layers })

  let url: URL
  try {
    url = new URL(value)
  } catch {
    return base({ reason: 'MALFORMED', detail: 'URL did not parse', layers })
  }

  if (!policy.allowedSchemes.includes(url.protocol)) {
    return base({ reason: 'SCHEME', detail: url.protocol, layers })
  }
  if (url.username || url.password) {
    return base({ reason: 'USERINFO', detail: 'credentials in URL', layers })
  }
  if (!url.hostname) return base({ reason: 'MALFORMED', detail: 'no host', layers })

  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (host.codePointAt(0) !== undefined && [...host].some((char) => (char.codePointAt(0) ?? 0) > 0x7f)) {
    return base({ reason: 'NON_ASCII_HOST', detail: 'IDN or lookalike host', layers })
  }
  if (host.includes('xn--') || host.split('.').some((label) => label.startsWith('xn--'))) {
    // IDN destinations are not supported in v1: a punycode label is the classic homoglyph carrier.
    return base({ reason: 'NON_ASCII_HOST', detail: 'punycode label', layers })
  }
  if (hostLooksLikeIpLiteral(host) && !hostMatches(host, policy.ipLiteralAllowlist)) {
    return base({ reason: 'IP_LITERAL', detail: host, layers })
  }
  if (host.length > 253) return base({ reason: 'BAD_HOST', detail: 'host too long', layers })
  if (host.split('.').some((label) => label.length === 0 || label.length > 63)) {
    return base({ reason: 'BAD_HOST', detail: 'bad label', layers })
  }
  if (url.port && !/^\d{1,5}$/.test(url.port)) return base({ reason: 'BAD_HOST', detail: 'bad port', layers })

  if (hostMatches(host, policy.denylist)) return base({ reason: 'DENYLIST', detail: host, host, layers })
  if (hostMatches(host, policy.shortenerHosts)) {
    return base({ reason: 'SHORTENER', detail: host, host, layers })
  }

  const gate = detectRedirectGate(url, policy)
  if (gate.gated) {
    return base({ reason: 'REDIRECT_GATE', detail: gate.target ?? url.pathname, host, layers, gateTarget: gate.target })
  }

  if (policy.strictHosts && !hostMatches(host, policy.allowlist)) {
    return base({ reason: 'NOT_ALLOWED', detail: host, host, layers })
  }

  return { ok: true, normalized: url.toString(), host, reason: null, detail: null, layers, gateTarget: null }
}

/**
 * L1: pure, synchronous, no I/O. Same input always gives the same verdict.
 *
 * A gate is always refused as a gate: the caller gets `gateTarget` and can offer "open the real
 * destination", which is then checked on its own. Rewriting the gate in place would hide from the
 * user that the link was a bounce endpoint.
 */
export function checkUrl(raw: string, policy: UrlPolicyConfig = DEFAULT_URL_POLICY): UrlVerdict {
  return structuralVerdict(raw, policy)
}

/**
 * L2 CONNECT has no path, query or body, so only the host can be judged. Everything that makes a
 * host structurally untrustworthy still applies; `strictHosts` then requires the allowlist.
 */
export function checkConnectHost(host: string, policy: UrlPolicyConfig = DEFAULT_URL_POLICY): UrlVerdict {
  const bare = host.trim().toLowerCase()
  if (!bare)
    return { ok: false, normalized: null, host: null, reason: 'EMPTY', detail: null, layers: 0, gateTarget: null }
  return checkUrl(`https://${bare}/`, policy)
}

export function isPolicyHostAllowed(host: string, policy: UrlPolicyConfig = DEFAULT_URL_POLICY): boolean {
  return checkConnectHost(host, policy).ok
}
