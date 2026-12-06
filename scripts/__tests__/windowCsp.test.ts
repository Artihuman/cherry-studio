import * as fs from 'node:fs'
import * as path from 'node:path'

import { describe, expect, it } from 'vitest'

import { inlineScriptHashes, renderWindowCsp, resolveWindowProfile, windowCspPlugin } from '../windowCsp'

const windowsRoot = path.resolve(__dirname, '../../src/renderer/windows')

const windowHtmlFiles = (): string[] => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name === 'index.html') found.push(full)
    }
  }
  walk(windowsRoot)
  return found
}

const transform = (html: string, filename: string, dev: boolean): string => {
  const plugin = windowCspPlugin({ dev })
  // The hook's declared `this` is Vite's plugin context; the transform is pure, so a
  // detached call is all the test needs.
  const hook = plugin.transformIndexHtml as unknown as {
    handler: (html: string, context: { filename: string }) => string
  }
  return hook.handler(html, { filename })
}

describe('window CSP', () => {
  it('ships no inline-script allowance in production', () => {
    const csp = renderWindowCsp({ profile: 'app', dev: false, scriptHashes: ["'sha256-abc'"] })
    const scriptSrc = csp.split('; ').find((directive) => directive.startsWith('script-src'))

    expect(scriptSrc).toBe("script-src 'self' 'sha256-abc'")
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-eval'/)
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/)
  })

  it('keeps the dev server working by allowing inline and eval scripts', () => {
    const csp = renderWindowCsp({ profile: 'app', dev: true })

    expect(csp).toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(csp).toMatch(/script-src[^;]*'unsafe-eval'/)
  })

  it('lets the renderer Sentry transport reach the main process', () => {
    // @sentry/electron/renderer fetches `sentry-ipc://envelope/…`; without the scheme the
    // fetch is a CSP violation and renderer errors never reach main.
    expect(renderWindowCsp({ profile: 'app', dev: false })).toContain('sentry-ipc:')
    expect(renderWindowCsp({ profile: 'system', dev: false })).toContain('sentry-ipc:')
  })

  it('narrows one-shot system windows and always pins object/base', () => {
    const csp = renderWindowCsp({ profile: 'system', dev: false })

    expect(csp).not.toContain('media-src')
    expect(csp).not.toContain('frame-src')
    expect(csp).toContain("img-src 'self' data: blob:")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("base-uri 'none'")
  })

  it('uses no wildcard source in connect-src or frame-src', () => {
    const csp = renderWindowCsp({ profile: 'app', dev: false })
    const directives = csp
      .split('; ')
      .filter((directive) => directive.startsWith('connect-src') || directive.startsWith('frame-src'))

    expect(directives).toHaveLength(2)
    for (const directive of directives) expect(directive).not.toMatch(/(^|\s)\*(\s|$)/)
  })

  it('hashes only inline, executable scripts', () => {
    const html = [
      '<script>console.time("init")</script>',
      '<script type="application/json">{"a":1}</script>',
      '<script src="/app.js"></script>',
      '<script type="module">window.x = 1</script>'
    ].join('')

    expect(inlineScriptHashes(html)).toEqual([
      "'sha256-FQ9vDlkF4SH3JdEeP7++P+DFLbsjCjLNcZQ4Eo78Oo0='",
      "'sha256-TRQHTtKk2Jz9TNrGZb+BnTJZb+vLVfeW/a0aaZ7avUM='"
    ])
  })

  it('maps every window directory to a profile', () => {
    expect(resolveWindowProfile(path.join('src', 'renderer', 'windows', 'main', 'index.html'))).toBe('app')
    expect(resolveWindowProfile(path.join('src', 'renderer', 'windows', 'selection', 'toolbar', 'index.html'))).toBe(
      'app'
    )
    expect(resolveWindowProfile(path.join('src', 'renderer', 'windows', 'legacyUpgrade', 'index.html'))).toBe('system')
  })

  it('injects one meta tag and refuses a second policy in the page', () => {
    const html = '<html><head><title>x</title></head><body></body></html>'
    const injected = transform(html, path.join(windowsRoot, 'main', 'index.html'), false)

    expect(injected.match(/http-equiv="Content-Security-Policy"/g)).toHaveLength(1)
    expect(injected).toMatch(/script-src 'self';/)

    const withOwnPolicy =
      '<html><head><meta http-equiv="Content-Security-Policy" content="default-src *" /></head><body></body></html>'
    expect(() => transform(withOwnPolicy, path.join(windowsRoot, 'main', 'index.html'), false)).toThrow(
      /must not declare its own CSP/
    )
  })

  it('leaves no hand-written policy in the renderer html files', () => {
    const offenders = windowHtmlFiles().filter((file) =>
      fs.readFileSync(file, 'utf8').includes('http-equiv="Content-Security-Policy"')
    )

    expect(offenders).toEqual([])
  })
})
