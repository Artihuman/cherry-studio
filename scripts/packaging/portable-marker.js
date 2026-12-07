/**
 * Writes the `.portable` opt-in marker into a Windows build output.
 *
 * The marker is read by `src/main/core/paths/dataRoot.ts` and makes every
 * writable directory (cherry-home, userData, logs, temp, crash) live beside the
 * executable instead of on the system drive. It is only correct for a
 * zip/dir distribution the user extracts to a fixed folder:
 *
 * - the NSIS installer owns `%APPDATA%` and an in-place upgrade path, so a
 *   marker there would silently move an existing profile;
 * - electron-builder's `portable` target unpacks to a fresh `%TEMP%` directory
 *   on every launch, so "beside the executable" would be a throwaway path.
 *
 * Gated by `CHERRY_PORTABLE_MARKER=1` (set by `build:win:portable-zip`) rather
 * than by the target name: `afterPack` runs once per platform, before any
 * target is built, so a target check cannot tell whether `appOutDir` becomes a
 * zip payload or the NSIS payload.
 */
const fs = require('node:fs')
const path = require('node:path')

const MARKER_ENV = 'CHERRY_PORTABLE_MARKER'
const MARKER_FILENAME = '.portable'

const MARKER_CONTENTS = `Cherry Studio portable data root

Keeping this file next to Cherry Studio.exe keeps everything the app writes in
this folder instead of the system drive:

  cherry-home/   models, MCP config, managed toolchain, caches
  data/          database, attachments, workspaces, Chromium state
  logs/  temp/  crash/

Delete this file to return to the standard per-user locations
(%APPDATA%\\CherryStudio and %USERPROFILE%\\.cherrystudio).

The marker is ignored on a machine that already has a profile in
%USERPROFILE%\\.cherrystudio: dropping a portable copy next to an existing
install must never hide the data the user already has.
`

function writePortableMarker(context) {
  if (process.env[MARKER_ENV] !== '1') return

  if (context.electronPlatformName !== 'win32') {
    throw new Error(
      `${MARKER_ENV}=1 is Windows-only: the marker is resolved from the executable's folder, ` +
        'and macOS/Linux installs take their data root from the launch environment instead.'
    )
  }

  fs.writeFileSync(path.join(context.appOutDir, MARKER_FILENAME), MARKER_CONTENTS)
  process.stdout.write(`Wrote ${MARKER_FILENAME} (portable data root) to ${context.appOutDir}\n`)
}

exports.MARKER_CONTENTS = MARKER_CONTENTS
exports.MARKER_ENV = MARKER_ENV
exports.MARKER_FILENAME = MARKER_FILENAME
exports.writePortableMarker = writePortableMarker
