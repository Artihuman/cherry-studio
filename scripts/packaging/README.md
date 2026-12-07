# Electron packaging hooks

`electron-builder.yml` registers the hooks in this directory:

- `before-pack.js`: prepares target native dependencies and bundled binaries, then filters foreign platform files.
- `after-pack.js`: installs the target Computer Use runtime from the SDK's matching npm platform package outside ASAR before signing, adjusts packaged license files and installs the pinned Linux SQLite artifact. Missing helpers or mismatched SDK/runtime versions fail the build; `.context` is only for development.
- `notarize.js`: notarizes the signed macOS application when credentials are configured.
- `mac-sign.js`: preserves the Electron signing policy and assigns empty entitlements to the system speech helper.
- `win-sign.js`: validates and signs Windows artifacts.
- `artifact-build-completed.js`: normalizes public release artifact names.
- `portable-marker.js`: writes the `.portable` data-root marker into a Windows build output, only when `CHERRY_PORTABLE_MARKER=1`.

## Portable (extract-and-run) Windows build

`pnpm build:win:portable-zip` builds zip artifacts with a `.portable` file next to `Cherry Studio.exe`.
On launch, `src/main/core/paths/dataRoot.ts` then keeps `cherry-home/`, `data/`, `logs/`, `temp/` and
`crash/` beside the executable instead of on the system drive, so extracting to `D:` keeps the whole
profile off `C:`. Extract the archive to a writable folder that is not `Program Files`; the app writes
next to itself.

This is the supported way to ship a portable install. The electron-builder `portable` target is not:
its launcher unpacks the app to a fresh `%TEMP%` directory on every launch, so "beside the executable"
would be a throwaway path and the program payload still lands on the system drive. The NSIS installer
must not carry the marker either — it owns `%APPDATA%` and an in-place upgrade path, and a marker would
move an existing profile on upgrade.

The marker is ignored on a machine that already has `%USERPROFILE%\.cherrystudio`, so dropping a
portable copy next to an existing install never hides the data the user already has. The artifact is
renamed to `…-portable.zip` for that build so it cannot be mistaken for the installer.

## Native source

Native source compilation belongs alongside its code in `native/`. The file-association
addon lives in `native/external-app/`, with a shared Node-API bridge and platform adapters.
Shared binary download and Linux compatibility tooling remain in `scripts/download-binaries.js`
and `scripts/linux-native/`, since development and standalone validation also use them.

Release and Preview prepare external tools with
`node scripts/release/prepare-tools.js prepare <windows|mac|linux> <all|x64|arm64>`.
Only Windows accepts `all`, preparing x64 then arm64. The packaging hook also runs
preparation for direct electron-builder invocations. Development keeps its existing
shared versioned cache.

Packaging downloads at most three tools concurrently and extracts them sequentially.
`CHERRY_BINARY_CACHE` selects an original-asset cache outside the checkout; without
it, packaging uses a checkout-scoped OS temporary cache. Assets under `complete/`
are keyed and checked by their pinned SHA-256 on reuse. Interrupted transfers live
under `partial/`, outside the Actions cache path, and are resumed by their owner.
Only complete verified assets are published. Resources receive private copies or
extracted files, so later packaging cannot modify the original cache. Invalid
entries are fetched again; an unavailable cache falls back to temporary downloads.
Logs report cache verification, transfer, asset verification, and extraction/install
intervals. Temporary files may be evicted by the OS.
