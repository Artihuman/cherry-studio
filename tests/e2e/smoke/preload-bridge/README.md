# Preload bridge smoke

Loads the **real** `src/preload/preload.ts` in a hidden Electron window and asserts the
bridge the renderer depends on — without `out/`, a packaged app, or a rebuilt
better-sqlite3.

```powershell
node tests/e2e/smoke/preload-bridge/run.mjs            # PASS expected
node tests/e2e/smoke/preload-bridge/run.mjs --control  # FAIL expected (see below)
```

Prerequisite: the Electron binary is present (`node node_modules/electron/install.js`).
`run.mjs` builds the preload into `%TEMP%`, launches `main.cjs`, and forwards the exit code.

The bundle is built **from `electron.vite.config.ts`**, not from a config restated here: the
entry, aliases, externals and `format: 'cjs'` are read out of that file's `preload` section
and passed to vite. A hand-copied config drifts from what ships, and then the smoke asserts
things about an artifact nobody runs. If someone adds a preload alias or edge in the real
config, this smoke follows it automatically.

Before launching Electron, `run.mjs` also fails the run if the bundle `require`s a node
builtin (`fs`, `path`, …): a sandboxed preload cannot, and that would otherwise surface only
as a window-creation error.

## What it asserts

| Assertion | Guards |
| --- | --- |
| `window.electron` has exactly `process` | preload stopped exposing the whole `electronAPI` |
| `ipcRenderer` / `webFrame` / `webUtils` unreachable | no escape hatch to arbitrary channels |
| `electron.process.platform` readable | the narrowed `ElectronProcessBridge` still works |
| `window.require` / `window.process` absent | `contextIsolation` in force |
| `window.api` keys fixed at 9 | named-bridge shape did not drift |
| `api.app.logToMain` lands in `ipcMain.handle` with exact args | LoggerService path |
| `api.tab.moveWindow` lands in `ipcMain.on` | tab-drag path |
| `python:execution-request` → renderer answer → `python:execution-response` | Pyodide reverse RPC |
| `api.ipcApi.request` round-trips `smoke.ping` → `pong:smoke.ping` | generic forwarder not over-narrowed |
| no console error / preload-error | the bundle itself loads |

`--control` builds the `simplest` entry — the one that still exposes the full `electronAPI`
— and expects the same assertions to **fail**. It proves the smoke can tell the two apart
instead of passing vacuously.

## Sibling probes

Both take paths as arguments; build first with
`node node_modules/electron-vite/bin/electron-vite.js build --outDir <dir>`.

- `csp-check.cjs <built index.html> <out/preload/preload.js> [timeout ms]` — waits for `#root`
  to mount (polls, default 15 s), then reports: `evalVerdict`, `arbitraryInlineVerdict` (an
  inline script *we* inject), `pageInlineRan` (the page's own hashed bootstrap actually ran,
  proven by its `init: <n> ms` line), CSP violations, and module-load failures.
- `sandbox-check.cjs <built index.html> <preload path> [true|false]` — same preload under
  `sandbox: true` vs `false`; waits for `window.api` to appear, then scores `bridgePresent`,
  `apiSurface`, `onlyProcessFacts`, `platformMatches`, `ipcRoundTrip` (round trip must echo
  `pong:sandbox.probe`), `noPreloadErrors`, `noPageError`. Console noise from app code whose
  main-process peers do not exist here is reported but not scored.

Neither probe trusts a fixed sleep: a bridge that fails to load is exactly the case where
"wait 4 s then read the page" reports a half-initialised renderer.

### Negative controls (run these when you change a probe)

| Change | Expected |
| --- | --- |
| `sandbox-check` with a non-existent preload | `bridgePresent=false`, `preloadErrors≥1`, exit 1 |
| `csp-check` on a page whose `sha256-…` hashes were tampered with | `pageInlineRan=false`, `mounted=false`, `inlineScriptViolations≥2` |
| `run.mjs --control` | every bridge assertion fails, wrapper exits 0 |

Each probe calls `isolate-profile.cjs` first, so it runs on its own `userData` directory
under `%TEMP%` instead of the shared `%APPDATA%\Electron` profile — probes can run while the
real app is open, and two probes cannot fight over one profile. The directory is not deleted
on exit (deleting a profile mid-shutdown wedges Chromium); directories older than a day are
pruned at startup instead.

## Gotchas

- **PowerShell does not wait for a GUI-subsystem exe when you drop its output.**
  `& electron.exe probe.cjs a b` returns at once and leaves Electron running in the
  background, still holding windows and the profile. Pipe it (`| Out-Null`,
  `| Select-Object -Last 5`) or use `run.mjs`, which `spawnSync`s and waits.
- **A main-process load error becomes a modal dialog, not a stack trace on stdout.** Electron
  shows "App threw an error during load" and waits for a click, so the run looks like a
  silent hang. Capture stderr (`Start-Process -RedirectStandardError`), and check stderr
  first whenever a probe neither prints a report nor exits.
- Sibling modules are `.cjs`; `require('./isolate-profile')` does **not** resolve — extension
  guessing only covers `.js`, `.json`, `.node`. Always require `./x.cjs` explicitly.
- Leftover probes are invisible until something else fails. Check with
  `Get-CimInstance Win32_Process | ? Name -eq 'electron.exe'`.
- Probes print one line prefixed `CSP_REPORT` / `SANDBOX_REPORT` / `SMOKE_REPORT`; the JSON
  after the prefix is multi-line, so parse from the prefix to the end instead of matching
  per line.
