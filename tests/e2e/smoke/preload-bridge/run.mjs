// Preload bridge smoke: starts from the repo's own electron-vite preload config, builds the
// real entry, boots it in a hidden Electron window, and asserts the bridges the renderer
// depends on.
//
//   node tests/e2e/smoke/preload-bridge/run.mjs            # expect PASS
//   node tests/e2e/smoke/preload-bridge/run.mjs --control   # expect FAIL (full electronAPI)
//
// Needs `electron` to have downloaded its binary (`node node_modules/electron/install.js`).
// It does NOT need `out/`, a packaged app, or a rebuilt better-sqlite3.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const here = import.meta.dirname
const repoRoot = resolve(here, '../../../..')
const require = createRequire(import.meta.url)
const control = process.argv.includes('--control')
const entryName = control ? 'simplest' : 'preload'

const fail = (message) => {
  process.stdout.write(`[preload-bridge] FAIL\n${message}\n`)
  process.exit(1)
}

const { build, loadConfigFromFile } = await import('vite')

// Take the entry, aliases, externals and output format from electron.vite.config.ts instead of
// restating them here: a hand-copied config silently drifts from what ships, and then the smoke
// proves things about an artifact nobody runs.
let preloadConfig
try {
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(repoRoot, 'electron.vite.config.ts'),
    undefined,
    'silent'
  )
  preloadConfig = loaded?.config?.preload
} catch (error) {
  fail(`could not load electron.vite.config.ts: ${error?.stack ?? error}`)
}
if (!preloadConfig) fail('electron.vite.config.ts has no preload section')

const entry = preloadConfig.build?.rolldownOptions?.input?.[entryName]
if (!entry) fail(`electron.vite.config.ts declares no preload entry named '${entryName}'`)

const outDir = mkdtempSync(join(tmpdir(), 'cherry-preload-smoke-'))
const bundlePath = join(outDir, `${entryName}.js`)

try {
  await build({
    configFile: false,
    root: repoRoot,
    logLevel: 'warn',
    resolve: { alias: preloadConfig.resolve?.alias ?? {} },
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      rolldownOptions: {
        input: { [entryName]: entry },
        external: preloadConfig.build?.rolldownOptions?.external ?? ['electron'],
        output: {
          format: preloadConfig.build?.rolldownOptions?.output?.format ?? 'cjs',
          entryFileNames: '[name].js'
        }
      }
    }
  })
} catch (error) {
  rmSync(outDir, { recursive: true, force: true })
  fail(`bundling ${entry} failed:\n${error?.stack ?? error}`)
}

if (!existsSync(bundlePath) || statSync(bundlePath).size === 0) {
  rmSync(outDir, { recursive: true, force: true })
  fail(`build produced no ${bundlePath}`)
}

// A sandboxed preload cannot require node builtins, so a bundle that pulls one in would still
// compile and only fail at window creation. Catch that statically, before launching Electron.
if (!control) {
  const nodeBuiltins = /\brequire\(["'](fs|path|child_process|os|crypto|net|http|https|stream|url|zlib)["']\)/g
  const builtinHits = [...new Set([...readFileSync(bundlePath, 'utf8').matchAll(nodeBuiltins)].map((m) => m[1]))]
  if (builtinHits.length > 0) {
    rmSync(outDir, { recursive: true, force: true })
    fail(`preload bundle imports node builtins (${builtinHits.join(', ')}); a sandboxed preload cannot`)
  }
}

const electronPath = require('electron')
const run = spawnSync(electronPath, [join(here, 'main.cjs')], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: { ...process.env, SMOKE_PRELOAD: bundlePath, SMOKE_ENTRY: entryName },
  timeout: 120_000
})
rmSync(outDir, { recursive: true, force: true })

if (run.error) fail(`could not run electron: ${run.error.message}`)
if (run.signal) fail(`electron was killed by ${run.signal} (timeout or crash)`)

const passed = run.status === 0
if (control) {
  process.stdout.write(
    `\n[control] ${passed ? 'FAIL (the control preload should have been rejected)' : 'PASS (control rejected)'}\n`
  )
  process.exit(passed ? 1 : 0)
}

process.stdout.write(`\n[preload-bridge] ${passed ? 'PASS' : 'FAIL'} (exit ${run.status})\n`)
process.exit(passed ? 0 : 1)
