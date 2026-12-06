import { createHash } from 'node:crypto'
import { basename, dirname, sep } from 'node:path'

import type { Plugin } from 'vite'

/**
 * Window CSP is defined here, once, and injected into every renderer html at
 * transform time — the eleven `index.html` files carry no policy of their own.
 *
 * Two things this buys that hand-written `<meta>` tags cannot:
 *
 * 1. Production can drop `'unsafe-inline'` from `script-src` and rely on the
 *    sha256 of the few inline scripts each page really has. An inline `<script>`
 *    injected through rendered markdown is then blocked instead of executed.
 * 2. The development server needs the opposite (`'unsafe-inline'` for the React
 *    refresh preamble, `'unsafe-eval'` for HMR helpers), and a single static
 *    string cannot be both. Dev keeps the permissive policy; only what ships is
 *    strict.
 */

export type WindowCspProfile = 'app' | 'system'

/** Windows that run the full renderer app: remote media, artifact frames, webviews. */
const APP_WINDOWS = new Set(['main', 'subWindow', 'quickAssistant', 'screenshot'])

/** One-shot surfaces (upgrade, relocation) that only render local chrome. */
const SYSTEM_WINDOWS = new Set(['databaseUpgrade', 'legacyUpgrade', 'userDataRelocation'])

type ProfileSources = {
  img: string[]
  media: string[]
  frame: string[]
}

const PROFILES: Record<WindowCspProfile, ProfileSources> = {
  app: {
    // Markdown images and avatars come from arbitrary https origins; `cherry-media:`
    // is the app's own protocol and `file:` covers local attachments.
    img: ["'self'", 'cherry-media:', 'data:', 'file:', 'blob:', '*'],
    media: ["'self'", 'cherry-media:', 'file:', 'http:', 'https:', 'blob:'],
    // Artifact previews embed arbitrary http(s) origins and MCP apps use cherry-mcp-app:;
    // enumerate schemes rather than domains, since artifact sources are user-supplied.
    frame: ["'self'", 'file:', 'blob:', 'data:', 'about:', 'cherry-mcp-app:', 'http:', 'https:']
  },
  system: {
    img: ["'self'", 'data:', 'blob:'],
    media: [],
    frame: []
  }
}

export function resolveWindowProfile(filename: string): WindowCspProfile {
  // .../windows/<name>/index.html  ·  .../windows/selection/<name>/index.html
  const parts = filename.split(sep)
  const windowsIndex = parts.lastIndexOf('windows')
  const name = windowsIndex >= 0 ? parts[windowsIndex + 1] : basename(dirname(filename))
  if (SYSTEM_WINDOWS.has(name)) return 'system'
  if (APP_WINDOWS.has(name)) return 'app'
  // selection/* and any future window default to the app profile: they render the
  // same React tree, so they need the same reach.
  return 'app'
}

/** sha256 of every inline `<script>` body, in CSP source-list form. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = []
  const scriptTag = /<script([^>]*)>([\s\S]*?)<\/script>/gi
  for (const [, attributes, body] of html.matchAll(scriptTag)) {
    if (/\bsrc\s*=/i.test(attributes)) continue
    // Data blocks are not executed and are exempt from `script-src`.
    if (/type\s*=\s*["']?(application\/(ld\+)?json|text\/plain)/i.test(attributes)) continue
    const digest = createHash('sha256').update(body, 'utf8').digest('base64')
    hashes.push(`'sha256-${digest}'`)
  }
  return hashes
}

export function renderWindowCsp(options: { profile: WindowCspProfile; dev: boolean; scriptHashes?: string[] }): string {
  const { profile, dev, scriptHashes = [] } = options
  const sources = PROFILES[profile]

  const directives: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    // `sentry-ipc:` is how @sentry/electron/renderer ships events to main. Without it the
    // renderer transport is blocked by CSP and every renderer error is silently dropped.
    // Renderer fetches user-configured endpoints, so http(s)/ws(s) cannot be domain-pinned;
    // enumerate schemes instead of using '*', which also admits non-web protocols.
    [
      'connect-src',
      ["'self'", 'blob:', 'data:', 'file:', 'http:', 'https:', 'ws:', 'wss:', 'cherry-media:', 'sentry-ipc:']
    ],
    ['script-src', dev ? ["'self'", "'unsafe-inline'", "'unsafe-eval'"] : ["'self'", ...scriptHashes]],
    ['worker-src', ["'self'", 'blob:']],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['font-src', ["'self'", 'data:']],
    ['img-src', sources.img],
    ['media-src', sources.media],
    ['frame-src', sources.frame],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]]
  ]

  return directives
    .filter(([, values]) => values.length > 0)
    .map(([directive, values]) => `${directive} ${values.join(' ')}`)
    .join('; ')
}

const CSP_META = /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>\s*/i

export function windowCspPlugin({ dev }: { dev: boolean }): Plugin {
  return {
    name: 'cherry-window-csp',
    transformIndexHtml: {
      order: 'post',
      handler(html, context) {
        const profile = resolveWindowProfile(context.filename)
        const csp = renderWindowCsp({ profile, dev, scriptHashes: dev ? [] : inlineScriptHashes(html) })
        const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}" />`
        // A policy left in the source file would be ANDed with this one; refuse to
        // emit two instead of silently narrowing at runtime.
        if (CSP_META.test(html))
          throw new Error(`${context.filename} must not declare its own CSP; scripts/windowCsp.ts owns it`)
        return html.replace(/<\/head>/i, `  ${meta}\n  </head>`)
      }
    }
  }
}
