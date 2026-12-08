import { describe, expect, it } from 'vitest'

import { findBinary, probeTunnelBinaries, readBinaryVersion } from '../tunnel/tunnelProbe'

describe('findBinary', () => {
  it('on Windows prefers .exe and marks PATH hits as source=path', async () => {
    const existing = new Set(['C:\\bin\\cloudflared.exe'])
    const fileExists = async (p: string) => existing.has(p)

    const info = await findBinary({
      name: 'cloudflared',
      env: { PATH: 'C:\\bin;D:\\tools' },
      platform: 'win32',
      fileExists
    })

    expect(info).toEqual({
      name: 'cloudflared',
      path: 'C:\\bin\\cloudflared.exe',
      version: null,
      source: 'path'
    })
  })

  it('falls back to extraPaths and marks them source=extra', async () => {
    const existing = new Set(['E:\\extra\\frpc.exe'])
    const fileExists = async (p: string) => existing.has(p)

    const info = await findBinary({
      name: 'frpc',
      env: { PATH: 'C:\\bin' },
      platform: 'win32',
      extraPaths: ['E:\\extra'],
      fileExists
    })

    expect(info?.source).toBe('extra')
    expect(info?.path).toBe('E:\\extra\\frpc.exe')
  })

  it('returns null without throwing when nothing exists', async () => {
    const fileExists = async () => false

    const info = await findBinary({
      name: 'cloudflared',
      env: { PATH: 'C:\\bin;D:\\tools' },
      platform: 'win32',
      fileExists
    })

    expect(info).toBeNull()
  })

  it('on POSIX probes only the bare executable name', async () => {
    const probed: string[] = []
    const fileExists = async (p: string) => {
      probed.push(p)
      return false
    }

    await findBinary({ name: 'frpc', env: { PATH: '/usr/bin' }, platform: 'linux', fileExists })

    expect(probed).toHaveLength(1)
    expect(probed[0]).not.toMatch(/\.(exe|cmd)$/)
  })
})

describe('probeTunnelBinaries', () => {
  it('probes cloudflared and frpc independently', async () => {
    const existing = new Set(['C:\\bin\\cloudflared.exe', 'D:\\extra\\frpc.exe'])
    const fileExists = async (p: string) => existing.has(p)

    const result = await probeTunnelBinaries({
      env: { PATH: 'C:\\bin' },
      platform: 'win32',
      extraPaths: ['D:\\extra'],
      fileExists
    })

    expect(result.cloudflared?.path).toBe('C:\\bin\\cloudflared.exe')
    expect(result.frpc?.path).toBe('D:\\extra\\frpc.exe')
  })

  it('degrades both to null and never throws when lookups fail', async () => {
    const fileExists = async () => {
      throw new Error('io broken')
    }

    const result = await probeTunnelBinaries({
      env: { PATH: '/usr/bin' },
      platform: 'linux',
      fileExists
    })

    expect(result).toEqual({ cloudflared: null, frpc: null })
  })
})

describe('readBinaryVersion', () => {
  it('extracts the first x.y.z version from --version output', async () => {
    const run = async () => ({
      stdout: 'cloudflared version 2026.12.0 (built 20261201)',
      stderr: ''
    })

    expect(await readBinaryVersion('/bin/cloudflared', run)).toBe('2026.12.0')
  })

  it('returns null when output has no version or the run fails', async () => {
    const noMatch = async () => ({ stdout: 'no version here', stderr: '' })
    expect(await readBinaryVersion('/bin/frpc', noMatch)).toBeNull()

    const failing = async () => {
      throw new Error('spawn failed')
    }
    expect(await readBinaryVersion('/bin/frpc', failing)).toBeNull()
  })
})
