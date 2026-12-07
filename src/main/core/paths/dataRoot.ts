/**
 * Cherry's data root: the one directory a packaged install may write to.
 *
 * Two launch shapes opt into it, and both must behave identically so that
 * "portable" never means two different layouts:
 *
 * - `PORTABLE_EXECUTABLE_DIR` — electron-builder's portable launcher, which
 *   unpacks the app to a fresh temp dir on every run, so `app.getPath('exe')`
 *   is not a stable anchor. The launcher folder is the only durable one.
 * - a `.portable` marker file next to the executable — a zip/dir install
 *   extracted to another drive. Without the marker such an install still writes
 *   `~/.cherrystudio` and `%APPDATA%\CherryStudio` to the system drive, which is
 *   exactly what extracting to `D:` was meant to avoid.
 *
 * Everything Cherry owns derives from here: `cherry-home` (OVMS models, MCP
 * config, managed binaries, uv cache), `data` (Electron userData: database,
 * attachments, workspaces, Chromium state), and `logs`/`temp`/`crash` for
 * Electron's own writable directories.
 *
 * Kept dependency-free (node built-ins + electron only): `paths/constants.ts`
 * consumes it at module evaluation, before any service exists.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { app } from 'electron'

/**
 * Subdirectories created eagerly so `app.setPath()` never receives a path that
 * does not exist yet. `data` is materialised by `preboot/userDataLocation`
 * instead: pre-creating an empty userData could be mistaken for an initialised
 * profile.
 */
const MANAGED_SUBDIRS = ['logs', 'temp', 'crash'] as const

const MARKER_FILENAME = '.portable'

/** Legacy (system-drive) Cherry home; also the guard against silent profile switches. */
const LEGACY_HOME_DIRNAME = '.cherrystudio'

export type DataRootSource = 'portable-env' | 'portable-marker'

export interface DataRootResolution {
  /** Adopted root, when one was requested and is usable. */
  root?: string
  source?: DataRootSource
  /** Set when a root was requested but rejected (unwritable, relative, blocked). */
  requestedDir?: string
  /** The marker was ignored because this machine already has a profile on the system drive. */
  blockedByLegacyProfile?: boolean
}

/**
 * Accept only absolute paths. `undefined` for blank or relative values, which
 * are the shapes a misconfigured launcher or a stray env var produces.
 */
function normalizeDir(value: string | undefined): string | undefined {
  const configured = value?.trim()
  if (!configured) return undefined
  const normalized = path.normalize(configured)
  const absolute = path.isAbsolute(normalized) || path.win32.isAbsolute(normalized)
  return absolute ? normalized : undefined
}

function readPortableEnvDir(): string | undefined {
  return normalizeDir(process.env.PORTABLE_EXECUTABLE_DIR)
}

/** Directory holding a `.portable` marker next to the executable, if any. */
function readMarkerDir(): string | undefined {
  try {
    const exeDir = path.dirname(app.getPath('exe'))
    if (!exeDir) return undefined
    return fs.existsSync(path.join(exeDir, MARKER_FILENAME)) ? exeDir : undefined
  } catch {
    return undefined
  }
}

/** Whether a pre-marker profile already lives on the system drive. */
function hasLegacyProfile(): boolean {
  try {
    return fs.existsSync(path.join(os.homedir(), LEGACY_HOME_DIRNAME))
  } catch {
    return false
  }
}

/**
 * Probe writability by actually materialising the subdirectories rather than
 * trusting `accessSync` on the root alone: a read-only USB stick can report a
 * writable directory yet fail on the first create.
 */
function ensureUsableRoot(dir: string): string | undefined {
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK)
    for (const sub of MANAGED_SUBDIRS) {
      fs.mkdirSync(path.join(dir, sub), { recursive: true })
    }
  } catch {
    return undefined
  }
  return dir
}

/**
 * Adoption rules, in order:
 *
 * 1. The portable launcher's folder always wins when writable — that is today's
 *    behaviour and existing portable installs must not change.
 * 2. A marker wins on a machine without an existing profile (a fresh zip
 *    extract), or when its `cherry-home` is already initialised (the user moved
 *    the profile there deliberately).
 * 3. A marker on a machine that already has `~/.cherrystudio` is *ignored*: the
 *    profile would be silently replaced by an empty one on the other drive,
 *    which reads as data loss. Moving the folder first opts in.
 */
function resolveDataRoot(): DataRootResolution {
  if (!app.isPackaged) return {}

  const envDir = readPortableEnvDir()
  if (envDir) {
    const usable = ensureUsableRoot(envDir)
    return usable ? { root: usable, source: 'portable-env' } : { requestedDir: envDir }
  }

  const markerDir = readMarkerDir()
  if (!markerDir) return {}

  const initialized = fs.existsSync(path.join(markerDir, 'cherry-home'))
  if (!initialized && hasLegacyProfile()) {
    return { requestedDir: markerDir, blockedByLegacyProfile: true }
  }

  const usable = ensureUsableRoot(markerDir)
  return usable ? { root: usable, source: 'portable-marker' } : { requestedDir: markerDir }
}

const RESOLUTION = resolveDataRoot()

/** Adopted root, or undefined when this install uses the system-drive defaults. */
export const DATA_ROOT = RESOLUTION.root
export const DATA_ROOT_SOURCE = RESOLUTION.source

/** Set when a root was requested but rejected; callers warn before data lands on C:. */
export const DATA_ROOT_REQUESTED_DIR = RESOLUTION.requestedDir
export const DATA_ROOT_BLOCKED_BY_LEGACY_PROFILE = RESOLUTION.blockedByLegacyProfile === true

/** Cherry home for an adopted root (`<root>/cherry-home`), else undefined. */
export const DATA_CHERRY_HOME = DATA_ROOT ? path.join(DATA_ROOT, 'cherry-home') : undefined

/**
 * Point Electron's own writable directories at the data root.
 *
 * Must run before `constants.ts` captures `LOGS_DIR` and before
 * `initCrashTelemetry()` starts the crash reporter — which is why the caller is
 * `constants.ts` itself rather than a preboot module.
 */
export function applyDataRootRedirects(): void {
  if (!DATA_ROOT) return
  app.setPath('temp', path.join(DATA_ROOT, 'temp'))
  app.setPath('crashDumps', path.join(DATA_ROOT, 'crash'))
  app.setAppLogsPath(path.join(DATA_ROOT, 'logs'))
}
