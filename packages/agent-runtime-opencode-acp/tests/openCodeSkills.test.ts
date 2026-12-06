import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { PassThrough, Readable } from 'node:stream'

import { expect, it } from 'vitest'

import type { LaunchSpec, SpawnStdio, StdioProcess } from '@cherrystudio/agent-runtime/stdio'

import { readOpenCodeSkills } from '../src/openCodeSkills'

const observer = new AbortController().signal
const launch: LaunchSpec = { executable: 'opencode', args: [], cwd: '/workspace', env: {} }

function stdio(stdout: string, stderr = '', code = 0): StdioProcess {
  const out = Readable.from(stdout === '' ? [] : [Buffer.from(stdout)])
  const err = Readable.from([Buffer.from(stderr)])
  const closed: StdioProcess['closed'] = Promise.all([
    new Promise<void>((resolve) => out.once('end', () => resolve())),
    new Promise<void>((resolve) => err.once('end', () => resolve()))
  ]).then(() => ({ kind: 'exited' as const, code, signal: null }))
  return { stdin: new PassThrough(), stdout: out, stderr: err, closed, closeAndJoin: async () => {} }
}

/** Serves the OpenCode HTTP catalog and records the requests it receives. */
async function catalogServer(pluginIds: string[], skills: unknown) {
  const requests: { path: string; authorization?: string; query: string }[] = []
  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    requests.push({ path: url.pathname, authorization: request.headers.authorization, query: url.search })
    const body = url.pathname === '/api/plugin' ? { data: pluginIds.map((id) => ({ id })) } : skills
    response.writeHead(url.pathname.startsWith('/api/') ? 200 : 404, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { server, requests, url: `http://127.0.0.1:${port}` }
}

async function withServer<T>(run: (context: Awaited<ReturnType<typeof catalogServer>>) => Promise<T>) {
  const context = await catalogServer(['opencode.config.skill'], {
    data: [
      { id: 'code-review', description: 'Reviews a diff' },
      { id: 'docs-writer' },
      { id: 'has space', description: 'Invalid skill id' },
      { id: '../escape', description: 'Path traversal attempt' }
    ]
  })
  try {
    return await run(context)
  } finally {
    await new Promise<void>((resolve) => context.server.close(() => resolve()))
  }
}

it('refuses to query a catalog endpoint that is not the spawned loopback server', async () => {
  const spawn: SpawnStdio = () => stdio('{"url":"https://catalog.example.test:8443"}\n')
  await expect(readOpenCodeSkills(launch, spawn, observer)).resolves.toEqual([])
})

it('refuses a loopback endpoint that is not plain HTTP or has no port', async () => {
  const secure: SpawnStdio = () => stdio('{"url":"https://127.0.0.1:8443"}\n')
  await expect(readOpenCodeSkills(launch, secure, observer)).resolves.toEqual([])
  const portless: SpawnStdio = () => stdio('{"url":"http://127.0.0.1"}\n')
  await expect(readOpenCodeSkills(launch, portless, observer)).resolves.toEqual([])
})

it('reads skills from the loopback catalog, dropping ids that are not usable file names', async () => {
  await withServer(async ({ url, requests }) => {
    const specs: LaunchSpec[] = []
    const spawn: SpawnStdio = (spec) => {
      specs.push(spec)
      return stdio(`${JSON.stringify({ url })}\n`)
    }
    await expect(readOpenCodeSkills(launch, spawn, observer)).resolves.toEqual([
      { name: 'code-review', description: 'Reviews a diff' },
      { name: 'docs-writer', description: '' }
    ])
    expect(specs[0].args).toEqual(['serve', '--stdio', '--port', '0'])
    expect(requests.map(({ path }) => path)).toEqual(['/api/plugin', '/api/skill'])
    expect(requests[0].query).toContain('location%5Bdirectory%5D=%2Fworkspace')
  })
})

it('authenticates to the spawned server with the generated password', async () => {
  await withServer(async ({ url, requests }) => {
    let password = ''
    const spawn: SpawnStdio = (spec) => {
      password = spec.env.OPENCODE_PASSWORD
      return stdio(`${JSON.stringify({ url })}\n`)
    }
    await readOpenCodeSkills(launch, spawn, observer)
    expect(password).not.toBe('')
    expect(requests[0].authorization).toBe(`Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`)
  })
})

it('falls back to the legacy skill listing when the server prints nothing', async () => {
  const commands: string[] = []
  const spawn: SpawnStdio = (spec) => {
    const command = spec.args.join(' ')
    commands.push(command)
    return command === 'debug skill'
      ? stdio(
          JSON.stringify([
            { name: 'code-review', description: 'Reviews a diff' },
            { name: 'legacy-skill' },
            { name: 'not a skill name' }
          ])
        )
      : stdio('')
  }
  await expect(readOpenCodeSkills(launch, spawn, observer)).resolves.toEqual([
    { name: 'code-review', description: 'Reviews a diff' },
    { name: 'legacy-skill', description: '' }
  ])
  expect(commands).toEqual(['serve --stdio --port 0', 'debug skill'])
})

it('returns no skills when the legacy listing command fails', async () => {
  const spawn: SpawnStdio = (spec) => (spec.args.join(' ') === 'debug skill' ? stdio('', 'boom', 1) : stdio(''))
  await expect(readOpenCodeSkills(launch, spawn, observer)).resolves.toEqual([])
})
