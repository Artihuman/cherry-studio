import http from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { URL } from 'node:url'

import { checkConnectHost, checkUrl, type UrlPolicyConfig, type UrlVerdict } from './urlPolicy'

/**
 * L2: the interception point.
 *
 * The emulator is pointed at this forward proxy (`settings put global http_proxy 10.0.2.2:PORT`,
 * where 10.0.2.2 is the guest's alias for the host loopback). Plain HTTP arrives as an
 * absolute-URI request and every response is visible, so each `Location` hop is judged before the
 * browser follows it. HTTPS is CONNECT only: the host name is checked, the tunnel is passed
 * through untouched. No MITM, no CA is installed, and content is never decrypted by default.
 *
 * A refusal always returns a local placeholder page and an audit record; it never silently drops
 * the connection, because a dead socket looks like a network failure and invites retries.
 */

export interface ProxyDecisionRecord {
  at: number
  phase: 'request' | 'redirect' | 'connect'
  url: string
  host: string | null
  allowed: boolean
  reason: string | null
  hops: number
}

export interface ForwardProxyOptions {
  policy: UrlPolicyConfig
  /** Called for every hop that was judged, allowed or not. */
  onDecision?: (record: ProxyDecisionRecord) => void
  now?: () => number
  /** Navigation hops older than this are forgotten, so a new browsing session starts at hop 0. */
  hopWindowMs?: number
}

export interface ForwardProxyAddress {
  host: '127.0.0.1'
  port: number
}

export class HttpForwardProxy {
  private readonly options: ForwardProxyOptions
  private server: http.Server | null = null
  private address: ForwardProxyAddress | null = null
  private readonly hops = new Map<string, { count: number; at: number }>()
  private readonly sockets = new Set<Socket>()

  constructor(options: ForwardProxyOptions) {
    this.options = options
  }

  get listening(): ForwardProxyAddress | null {
    return this.address
  }

  async start(port = 0): Promise<ForwardProxyAddress> {
    if (this.server) throw new Error('Forward proxy is already running')
    const server = http.createServer()
    server.on('request', (req, res) => this.handleRequest(req, res))
    server.on('connect', (req, socket, head) => this.handleConnect(req, socket, head))
    server.on('connection', (socket) => {
      this.sockets.add(socket)
      socket.on('close', () => this.sockets.delete(socket))
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const bound = server.address()
    if (!bound || typeof bound === 'string') {
      server.close()
      throw new Error('Forward proxy did not bind a TCP port')
    }
    this.server = server
    this.address = { host: '127.0.0.1', port: bound.port }
    return this.address
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    this.address = null
    this.hops.clear()
    for (const socket of this.sockets) socket.destroy()
    this.sockets.clear()
    if (!server) return
    await new Promise<void>((resolve) => server.close(() => resolve()))
    server.closeAllConnections?.()
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private record(
    phase: ProxyDecisionRecord['phase'],
    url: string,
    host: string | null,
    verdict: UrlVerdict,
    hops: number
  ) {
    this.options.onDecision?.({
      at: this.now(),
      phase,
      url,
      host,
      allowed: verdict.ok,
      reason: verdict.reason ?? verdict.detail,
      hops
    })
  }

  private hopKey(req: http.IncomingMessage): string {
    return `${req.socket.remoteAddress ?? 'unknown'}|${req.headers['user-agent'] ?? ''}`
  }

  private currentHops(req: http.IncomingMessage): number {
    const key = this.hopKey(req)
    const entry = this.hops.get(key)
    const windowMs = this.options.hopWindowMs ?? 60_000
    if (!entry || this.now() - entry.at > windowMs) return 0
    return entry.count
  }

  private bumpHops(req: http.IncomingMessage): number {
    const key = this.hopKey(req)
    const next = this.currentHops(req) + 1
    this.hops.set(key, { count: next, at: this.now() })
    return next
  }

  private resetHops(req: http.IncomingMessage) {
    this.hops.delete(this.hopKey(req))
  }

  private handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const raw = req.url ?? ''
    // A proxy request carries an absolute URI. A relative one means the client is not using us as
    // a proxy (or is probing), and there is nothing safe to forward.
    if (!/^http:\/\//i.test(raw)) {
      this.refuse(res, 400, 'This is a filtering proxy, not a web server.', 'MALFORMED', raw)
      return
    }
    const verdict = checkUrl(raw, this.options.policy)
    if (!verdict.ok || !verdict.normalized) {
      this.refuse(res, 403, describeBlock(verdict), verdict.reason ?? 'BLOCKED', raw)
      this.record('request', raw, verdict.host, verdict, this.currentHops(req))
      return
    }
    const target = new URL(verdict.normalized)
    const hops = this.currentHops(req)
    this.record('request', raw, verdict.host, verdict, hops)
    this.forward(req, res, target)
  }

  private forward(req: http.IncomingMessage, res: http.ServerResponse, target: URL) {
    const headers: http.OutgoingHttpHeaders = { ...req.headers }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']
    delete headers.connection
    headers.host = target.host

    const upstream = http.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || 80,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers
      },
      (upstreamRes) => {
        const location = upstreamRes.headers.location
        if (upstreamRes.statusCode && upstreamRes.statusCode >= 300 && upstreamRes.statusCode < 400 && location) {
          const next = this.nextHop(target, location)
          const nextHops = this.bumpHops(req)
          const limit = this.options.policy.maxRedirectHops
          if (nextHops > limit) {
            const verdict: UrlVerdict = {
              ok: false,
              normalized: null,
              host: next?.host ?? null,
              reason: 'NOT_ALLOWED',
              detail: `redirect chain exceeded ${limit} hops`,
              layers: 0,
              gateTarget: null
            }
            this.record('redirect', next?.toString() ?? location, verdict.host, verdict, nextHops)
            upstreamRes.resume()
            this.refuse(res, 403, `Redirect chain exceeded ${limit} hops.`, 'NOT_ALLOWED', next?.toString() ?? location)
            return
          }
          if (!next) {
            upstreamRes.resume()
            this.refuse(res, 403, 'Redirect target could not be resolved.', 'MALFORMED', location)
            return
          }
          const verdict = checkUrl(next.toString(), this.options.policy)
          this.record('redirect', next.toString(), verdict.host, verdict, nextHops)
          if (!verdict.ok) {
            upstreamRes.resume()
            this.refuse(res, 403, describeBlock(verdict), verdict.reason ?? 'BLOCKED', next.toString())
            return
          }
          res.writeHead(upstreamRes.statusCode, {
            ...this.passThroughHeaders(upstreamRes.headers),
            location: next.toString()
          })
          res.end()
          return
        }
        if (upstreamRes.statusCode && upstreamRes.statusCode < 300) this.resetHops(req)
        res.writeHead(upstreamRes.statusCode ?? 502, this.passThroughHeaders(upstreamRes.headers))
        upstreamRes.pipe(res)
      }
    )
    upstream.on('error', (error) => {
      if (!res.headersSent) {
        this.refuse(res, 502, `Upstream unreachable: ${error.message}`, 'UNREACHABLE', target.toString())
      } else {
        res.destroy()
      }
    })
    req.pipe(upstream)
  }

  private passThroughHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
    const copy: http.OutgoingHttpHeaders = { ...headers }
    delete copy.connection
    delete copy['keep-alive']
    delete copy['transfer-encoding']
    delete copy['content-length']
    // The placeholder page must be readable; an upstream Content-Security-Policy would not apply
    // to our page anyway, and `location` is rewritten by the caller.
    delete copy['content-security-policy']
    return copy
  }

  private nextHop(base: URL, location: string): URL | null {
    try {
      return new URL(location, base)
    } catch {
      return null
    }
  }

  private handleConnect(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const authority = req.url ?? ''
    const separator = authority.lastIndexOf(':')
    const host = separator > 0 ? authority.slice(0, separator) : authority
    const port = separator > 0 ? Number.parseInt(authority.slice(separator + 1), 10) : 443
    const verdict = checkConnectHost(host, this.options.policy)
    this.record('connect', `CONNECT ${authority}`, verdict.host ?? host, verdict, 0)
    if (!verdict.ok || !Number.isInteger(port) || port < 1 || port > 65535) {
      socket.write(
        'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 0\r\nConnection: close\r\n\r\n'
      )
      socket.destroy()
      return
    }
    const upstream = netConnect(port, host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    this.sockets.add(upstream)
    upstream.on('close', () => this.sockets.delete(upstream))
    upstream.on('error', () => {
      socket.destroy()
      upstream.destroy()
    })
    socket.on('error', () => upstream.destroy())
  }

  private refuse(res: http.ServerResponse, status: number, message: string, reason: string, url: string) {
    if (res.headersSent) {
      res.destroy()
      return
    }
    const body = placeholderPage(message, reason, url)
    res.writeHead(status, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store'
    })
    res.end(body)
  }
}

function describeBlock(verdict: UrlVerdict): string {
  const reason = verdict.reason ?? 'BLOCKED'
  return verdict.detail ? `${reason}: ${verdict.detail}` : reason
}

/**
 * The page the guest sees instead of the destination. It is self-contained on purpose: a blocked
 * page must not fetch anything, or the block would generate its own traffic.
 */
export function placeholderPage(message: string, reason: string, url: string): string {
  const escaped = `${message}`.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`)
  const target = url.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`).slice(0, 300)
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Blocked by Cherry Studio</title>
<style>body{font:14px system-ui;margin:0;padding:32px;color:#222}h1{font-size:18px}code{background:#f2f2f2;padding:2px 4px;border-radius:4px}</style>
</head><body>
<h1>Navigation blocked</h1>
<p>${escaped}</p>
<p>Reason: <code>${reason}</code></p>
<p>Target: <code>${target}</code></p>
<p>This device is browsing through the Cherry Studio Android guard. Nothing was loaded from the target.</p>
</body></html>`
}
