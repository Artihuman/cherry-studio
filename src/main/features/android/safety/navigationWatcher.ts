import http from 'node:http'

import WebSocket from 'ws'

/**
 * L3: the post-commit check.
 *
 * Even with L1 and L2 in place, a navigation can commit before anything notices it: a JS redirect
 * that never touches the proxy, a page that was already cached, or a hop the proxy let through
 * because its host looked fine. So after every open the guard asks the browser what it actually
 * landed on, and refuses to leave it there.
 *
 * Chromium on Android exposes `chrome_devtools_remote` over adb. `Page.frameNavigated` fires when a
 * navigation commits (that is Chromium's `NavigationCommitted` moment); `Page.navigatedWithinDocument`
 * covers same-document moves. If DevTools cannot be reached, the address bar text is the fallback.
 */

export interface NavigationObservation {
  finalUrl: string | null
  source: 'cdp' | 'address-bar' | 'none'
  /** Navigation commits seen while watching; 0 means the browser never reported one. */
  commits: number
  detail: string | null
}

export interface DevtoolsTarget {
  id?: string
  type?: string
  url?: string
  title?: string
  webSocketDebuggerUrl?: string
}

/** Reads Chromium's target list over the adb-forwarded DevTools port. */
export function readDevtoolsTargets(port: number, timeoutMs = 1500): Promise<DevtoolsTarget[]> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: timeoutMs }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => {
        body += chunk
      })
      res.on('end', () => {
        try {
          const parsed: unknown = JSON.parse(body)
          resolve(Array.isArray(parsed) ? (parsed as DevtoolsTarget[]) : [])
        } catch {
          resolve([])
        }
      })
    })
    req.on('timeout', () => {
      req.destroy()
      resolve([])
    })
    req.on('error', () => resolve([]))
  })
}

function pickPage(targets: DevtoolsTarget[]): DevtoolsTarget | null {
  return targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl) ?? null
}

/**
 * Watches the page target until a main-frame navigation commits or the deadline passes, then
 * reports the last URL it saw. `readAddressBar` is only called when DevTools is unreachable.
 */
export async function waitForCommittedUrl(options: {
  port: number
  timeoutMs: number
  initialUrl?: string | null
  readAddressBar?: () => Promise<string | null>
  /** Poll interval for the target list when a websocket cannot be opened. */
  pollMs?: number
}): Promise<NavigationObservation> {
  const deadline = Date.now() + options.timeoutMs
  let targets: DevtoolsTarget[] = []
  while (Date.now() < deadline) {
    targets = await readDevtoolsTargets(options.port, 800)
    if (pickPage(targets)) break
    await sleep(Math.min(options.pollMs ?? 250, Math.max(0, deadline - Date.now())))
  }
  const page = pickPage(targets)
  if (!page?.webSocketDebuggerUrl) {
    const bar = options.readAddressBar ? await options.readAddressBar().catch(() => null) : null
    return {
      finalUrl: bar,
      source: bar ? 'address-bar' : 'none',
      commits: 0,
      detail: bar ? 'DevTools unreachable; read the address bar' : 'DevTools unreachable and no address bar'
    }
  }

  const initialUrl = options.initialUrl ?? page.url ?? null
  return new Promise<NavigationObservation>((resolve) => {
    let commits = 0
    let lastUrl: string | null = initialUrl
    let settled = false
    const socket = new WebSocket(page.webSocketDebuggerUrl!)
    const finish = (detail: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        socket.close()
      } catch {
        // Already closing.
      }
      resolve({ finalUrl: lastUrl, source: 'cdp', commits, detail })
    }
    const timer = setTimeout(() => finish('Deadline reached before a new commit'), options.timeoutMs)
    socket.on('open', () => {
      socket.send(JSON.stringify({ id: 1, method: 'Page.enable' }))
      socket.send(JSON.stringify({ id: 2, method: 'Page.getNavigationHistory' }))
    })
    socket.on('message', (raw: WebSocket.RawData) => {
      let message: { method?: string; params?: { frame?: { url?: string; parentId?: string }; url?: string } }
      try {
        message = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (message.method === 'Page.frameNavigated' && message.params?.frame && !message.params.frame.parentId) {
        commits += 1
        lastUrl = message.params.frame.url ?? lastUrl
        finish('Main-frame navigation committed')
      }
      if (message.method === 'Page.navigatedWithinDocument' && message.params?.url) {
        lastUrl = message.params.url
      }
    })
    socket.on('error', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ finalUrl: lastUrl, source: 'cdp', commits, detail: 'DevTools socket failed' })
      }
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
