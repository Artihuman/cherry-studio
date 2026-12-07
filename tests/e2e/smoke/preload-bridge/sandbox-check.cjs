// Mounts the shipped preload with sandbox:true and reports whether the bridge
// still works, so the window's `sandbox` flag can be decided on evidence.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')

const { isolateProfile } = require('./isolate-profile.cjs')

// Electron resolves preload paths against its own cwd; take absolute paths from ours.
const htmlPath = path.resolve(process.argv[2] ?? '')
const preloadPath = path.resolve(process.argv[3] ?? '')
const sandbox = process.argv[4] !== 'false'

isolateProfile('sandbox')

if (!process.argv[2] || !process.argv[3]) {
  process.stdout.write('usage: electron sandbox-check.cjs <built index.html> <preload.js> [true|false]\n')
  app.exit(2)
}

const diagnostics = []
const preloadErrors = []

app.disableHardwareAcceleration()

process.on('unhandledRejection', (reason) => {
  process.stdout.write(`SANDBOX_REPORT ${JSON.stringify({ crash: String((reason && reason.stack) || reason) })}\n`)
  app.exit(2)
})

app.whenReady().then(async () => {
  ipcMain.handle('ipc-api:request', (_event, route) => ({ ok: true, data: `pong:${route}` }))
  // The renderer's logger always reports to main; without a handler every log line
  // becomes a rejection and drowns the signal.
  ipcMain.handle('app:log-to-main', () => undefined)

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox
    }
  })

  win.webContents.on('preload-error', (_event, preloadFile, error) => {
    preloadErrors.push(`preload-error(${preloadFile}): ${error && error.message}`)
  })
  win.webContents.on('console-message', (...args) => {
    const first = args[0]
    const message = first && typeof first === 'object' ? first.message : args[2]
    const level = first && typeof first === 'object' ? first.level : args[1]
    // sentry-ipc is blocked by the window CSP independently of sandboxing; it is noise here.
    if ((level === 'error' || level === 3) && !/sentry-ipc/i.test(String(message))) {
      diagnostics.push(`console-error: ${message}`)
    }
  })

  try {
    await win.loadFile(htmlPath)

    // Poll for the bridge instead of sleeping a fixed 4s: a sandboxed preload that fails to
    // load is precisely the case where "wait a bit then look" reads a half-initialised page.
    const deadline = Date.now() + 15_000
    let bridgePresent = false
    while (Date.now() < deadline) {
      bridgePresent = await win.webContents.executeJavaScript(`typeof window.api === 'object' && window.api !== null`)
      if (bridgePresent) break
      await new Promise((resolve) => setTimeout(resolve, 250))
    }

    const probe = await win.webContents.executeJavaScript(`(async () => {
      const out = { apiKeys: [], electronKeys: [], hasProcess: false, platform: null, ping: null, error: null }
      try {
        out.apiKeys = Object.keys(window.api ?? {}).sort()
        out.electronKeys = Object.keys(window.electron ?? {})
        out.hasProcess = typeof window.electron?.process === 'object'
        out.platform = window.electron?.process?.platform ?? null
        out.ping = await window.api?.ipcApi?.request('sandbox.probe')
      } catch (error) {
        out.error = String((error && error.stack) || error)
      }
      return out
    })()`)

    // The verdict is about the bridge surviving the sandbox: app code that needs its
    // main-process peers (Sentry handshake, CacheService sync) logs errors here regardless of
    // the sandbox flag, so console noise is reported but not scored.
    const signals = {
      bridgePresent,
      apiSurface: probe.apiKeys.length === 9 && probe.apiKeys.includes('ipcApi'),
      onlyProcessFacts: probe.electronKeys.length === 1 && probe.electronKeys[0] === 'process',
      platformMatches: probe.platform === process.platform,
      // Round trip must echo this probe's own route, not merely resolve.
      ipcRoundTrip: probe.ping?.ok === true && probe.ping?.data === 'pong:sandbox.probe',
      noPreloadErrors: preloadErrors.length === 0,
      noPageError: probe.error === null
    }
    const ok = Object.values(signals).every(Boolean)
    process.stdout.write(
      `SANDBOX_REPORT ${JSON.stringify({ sandbox, ok, signals, probe, preloadErrors, diagnostics }, null, 1)}\n`
    )
    app.exit(ok ? 0 : 1)
  } catch (error) {
    process.stdout.write(
      `SANDBOX_REPORT ${JSON.stringify({ sandbox, crash: (error && error.stack) || String(error) })}\n`
    )
    app.exit(2)
  }
})
