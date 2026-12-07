import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MARKER_CONTENTS, MARKER_ENV, MARKER_FILENAME, writePortableMarker } from '../packaging/portable-marker'

const temporaryDirectories: string[] = []

function temporaryAppOutDir(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cherry-portable-marker-'))
  temporaryDirectories.push(directory)
  return directory
}

function contextFor(electronPlatformName: string, appOutDir: string) {
  return { appOutDir, electronPlatformName }
}

beforeEach(() => {
  vi.stubEnv(MARKER_ENV, '')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

describe('writePortableMarker', () => {
  it('is a no-op unless the build explicitly opted in', () => {
    const appOutDir = temporaryAppOutDir()

    writePortableMarker(contextFor('win32', appOutDir))

    expect(fs.existsSync(path.join(appOutDir, MARKER_FILENAME))).toBe(false)
  })

  it('writes the marker next to the executable, not into resources', () => {
    vi.stubEnv(MARKER_ENV, '1')
    const appOutDir = temporaryAppOutDir()

    writePortableMarker(contextFor('win32', appOutDir))

    const marker = path.join(appOutDir, MARKER_FILENAME)
    expect(fs.existsSync(marker)).toBe(true)
    // The data-root resolver looks for `<exe dir>/.portable`; a marker inside
    // `resources/` would never be found and the build would silently stay on C:.
    expect(fs.readFileSync(marker, 'utf8')).toBe(MARKER_CONTENTS)
    expect(fs.existsSync(path.join(appOutDir, 'resources', MARKER_FILENAME))).toBe(false)
  })

  it('explains both the layout it creates and how to undo it', () => {
    vi.stubEnv(MARKER_ENV, '1')
    const appOutDir = temporaryAppOutDir()

    writePortableMarker(contextFor('win32', appOutDir))
    const contents = fs.readFileSync(path.join(appOutDir, MARKER_FILENAME), 'utf8')

    expect(contents).toContain('cherry-home/')
    expect(contents).toContain('data/')
    // Users find this file by accident; it has to say why their profile moved
    // and that an existing ~/.cherrystudio profile wins over the marker.
    expect(contents).toContain('%USERPROFILE%\\.cherrystudio')
    expect(contents).toContain('Delete this file')
  })

  it('fails a non-Windows build instead of producing a silently non-portable artifact', () => {
    vi.stubEnv(MARKER_ENV, '1')
    const appOutDir = temporaryAppOutDir()

    expect(() => writePortableMarker(contextFor('darwin', appOutDir))).toThrow(/Windows-only/)
    expect(fs.existsSync(path.join(appOutDir, MARKER_FILENAME))).toBe(false)
  })
})
