import http from 'node:http'
import net from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { HttpForwardProxy, placeholderPage, type ProxyDecisionRecord } from '../safety/httpForwardProxy'
import { DEFAULT_URL_POLICY } from '../safety/urlPolicy'

/**
 * A real 302 relay on the host loopback: the browser (or the test) asks the proxy for a URL,
 * the proxy forwards it, the target answers with a Location, and the hop is judged before the
 * client ever sees it. No mocking of the HTTP stack.
 */

let target: http.Server
let targetPort = 0
let proxy: HttpForwardProxy
let proxyPort = 0
const decisions: ProxyDecisionRecord[] = []

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve(address && typeof address === 'object' ? address.port : 0)
    })
  })
}

function proxyRequest(path: string, method = 'GET'): Promise<{ status: number; body: string; location?: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: proxyPort,
        path,
        method,
        headers: { host: 'fixture.test', 'user-agent': 'guard-test' }
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body, location: res.headers.location })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

function connectRequest(authority: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, '127.0.0.1', () => {
      socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
    })
    let data = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      data += chunk
      if (data.includes('\r\n\r\n')) {
        socket.destroy()
        resolve(data)
      }
    })
    socket.on('error', reject)
    socket.setTimeout(5_000, () => {
      socket.destroy()
      reject(new Error('CONNECT timed out'))
    })
  })
}

beforeAll(async () => {
  target = http.createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/gate')) {
      res.writeHead(302, { location: 'http://malware.test/landing' })
      res.end()
      return
    }
    if (url.startsWith('/loop')) {
      res.writeHead(302, { location: '/loop' })
      res.end()
      return
    }
    if (url.startsWith('/allow')) {
      res.writeHead(302, { location: '/final' })
      res.end()
      return
    }
    if (url.startsWith('/final')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end('<html><body>allowed page loaded</body></html>')
      return
    }
    res.writeHead(404)
    res.end('missing')
  })
  targetPort = await listen(target)

  proxy = new HttpForwardProxy({
    policy: { ...DEFAULT_URL_POLICY, ipLiteralAllowlist: ['127.0.0.1'], denylist: ['malware.test'] },
    onDecision: (record) => decisions.push(record)
  })
  const address = await proxy.start()
  proxyPort = address.port
})

afterAll(async () => {
  await proxy.stop()
  await new Promise<void>((resolve) => target.close(() => resolve()))
})

describe('HttpForwardProxy', () => {
  it('binds the host loopback only', () => {
    expect(proxy.listening).toEqual({ host: '127.0.0.1', port: proxyPort })
  })

  it('blocks a 302 that points at a denylisted host and serves the placeholder instead', async () => {
    const response = await proxyRequest(`http://127.0.0.1:${targetPort}/gate`)
    expect(response.status).toBe(403)
    expect(response.body).toContain('Navigation blocked')
    expect(response.body).toContain('DENYLIST')
    // The destination is named on the page (the user should know where the link pointed) but
    // nothing was fetched from it, and the page itself carries no script.
    expect(response.body).toContain('malware.test')
    expect(response.body).not.toContain('<script')
    const blockedHop = decisions.find((record) => record.phase === 'redirect' && !record.allowed)
    expect(blockedHop?.host).toBe('malware.test')
    expect(blockedHop?.reason).toBe('DENYLIST')
  })

  it('lets a 302 to an allowed host through, and the final page loads', async () => {
    const first = await proxyRequest(`http://127.0.0.1:${targetPort}/allow`)
    expect(first.status).toBe(302)
    expect(first.location).toBe(`http://127.0.0.1:${targetPort}/final`)
    const second = await proxyRequest(first.location!)
    expect(second.status).toBe(200)
    expect(second.body).toContain('allowed page loaded')
  })

  it('stops a redirect loop after the hop ceiling', async () => {
    let last = await proxyRequest(`http://127.0.0.1:${targetPort}/loop`)
    let hops = 0
    while (last.status === 302 && hops < 20) {
      hops += 1
      last = await proxyRequest(last.location!)
    }
    expect(last.status).toBe(403)
    expect(hops).toBeLessThanOrEqual(DEFAULT_URL_POLICY.maxRedirectHops)
    expect(decisions.some((record) => record.reason === 'NOT_ALLOWED')).toBe(true)
  })

  it('refuses CONNECT to a denylisted host', async () => {
    const response = await connectRequest('malware.test:443')
    expect(response.startsWith('HTTP/1.1 403')).toBe(true)
    const connectDecision = decisions.find((record) => record.phase === 'connect')
    expect(connectDecision?.allowed).toBe(false)
    expect(connectDecision?.reason).toBe('DENYLIST')
  })

  it('allows CONNECT to an allowed host', async () => {
    const response = await connectRequest(`127.0.0.1:${targetPort}`)
    expect(response.startsWith('HTTP/1.1 200')).toBe(true)
  })

  it('refuses a non-absolute request that pretends to be a proxy request', async () => {
    const response = await proxyRequest('/relative')
    expect(response.status).toBe(400)
  })
})

describe('placeholderPage', () => {
  it('escapes the blocked URL so the page cannot inject markup', () => {
    const page = placeholderPage('DENYLIST', 'DENYLIST', 'https://evil.test/<script>x</script>')
    expect(page).not.toContain('<script>x</script>')
    expect(page).toContain('&#60;script&#62;')
  })
})
