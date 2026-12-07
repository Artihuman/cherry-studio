import fs from 'node:fs'
import path from 'node:path'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const cherryHome = vi.hoisted(
  () => `${process.env.TEMP ?? process.env.TMPDIR ?? '.'}/cherry-android-root-${process.pid}`
)

vi.mock('../constants', () => ({ CHERRY_HOME: cherryHome }))

import {
  clearAndroidDataRoot,
  normalizeAndroidDataRoot,
  resolveAndroidDataRoot,
  writeAndroidDataRoot
} from '../androidDataRoot'

describe('androidDataRoot', () => {
  beforeEach(() => {
    fs.rmSync(cherryHome, { recursive: true, force: true })
    fs.mkdirSync(cherryHome, { recursive: true })
  })

  it('rejects empty, relative and filesystem-root paths', () => {
    expect(() => normalizeAndroidDataRoot('   ')).toThrow(/cannot be empty/u)
    expect(() => normalizeAndroidDataRoot('relative/path')).toThrow(/absolute/u)
    expect(() => normalizeAndroidDataRoot(path.parse(cherryHome).root)).toThrow(/filesystem root/u)
  })

  it('round-trips a configured root and ignores invalid configs', () => {
    expect(resolveAndroidDataRoot()).toBeUndefined()
    const target = path.join(cherryHome, 'android-data')
    expect(writeAndroidDataRoot(`  ${target}  `)).toBe(target)
    expect(resolveAndroidDataRoot()).toBe(target)

    fs.writeFileSync(path.join(cherryHome, 'android-data-root.json'), '{not json', 'utf8')
    expect(resolveAndroidDataRoot()).toBeUndefined()
  })

  it('clears the override', () => {
    const target = path.join(cherryHome, 'android-data')
    writeAndroidDataRoot(target)
    clearAndroidDataRoot()
    expect(resolveAndroidDataRoot()).toBeUndefined()
  })
})
