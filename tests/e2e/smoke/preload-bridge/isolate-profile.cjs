// Every probe gets its own Chromium profile. Electron defaults to `%APPDATA%\Electron`; if
// the real app — or a probe that never exited — holds that profile, a second launch fails or
// hangs before any assertion runs. Isolating it lets probes run alongside the app.
//
// The directory is NOT deleted on exit: removing a profile while Chromium is still shutting
// down wedges the process, and `app.exit()` skips the events an exit-time cleaner would need.
// Instead each run prunes profiles older than a day, so %TEMP% stays bounded on its own.
const { app } = require('electron')
const { mkdtempSync, readdirSync, rmSync, statSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const PREFIX = 'cherry-probe-'
const MAX_AGE_MS = 24 * 60 * 60 * 1000

function pruneStale() {
  let entries
  try {
    entries = readdirSync(tmpdir(), { withFileTypes: true })
  } catch {
    return
  }
  const now = Date.now()
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(PREFIX)) continue
    const target = join(tmpdir(), entry.name)
    try {
      if (now - statSync(target).mtimeMs > MAX_AGE_MS) rmSync(target, { recursive: true, force: true })
    } catch {
      // Another live probe owns it, or a lock outlived the day; skip.
    }
  }
}

function isolateProfile(tag) {
  pruneStale()
  const dir = mkdtempSync(join(tmpdir(), `${PREFIX}${tag}-`))
  app.setPath('userData', dir)
  return { dir }
}

module.exports = { isolateProfile }
