// Electron host for the preload bridge smoke. Loads the shipped preload bundle into a
// hidden window, drives every bridge the app relies on, and exits non-zero on the first
// broken expectation. `run.mjs` builds the bundle and launches this file.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')

const { isolateProfile } = require('./isolate-profile.cjs')

isolateProfile('bridge')

const preloadPath = process.env.SMOKE_PRELOAD
if (!preloadPath) {
  process.stdout.write('SMOKE_REPORT {"ok":false,"failures":["SMOKE_PRELOAD is not set"]}\n')
  app.exit(2)
}

const seen = { log: null, tab: null, python: null }
const failures = []
const diagnostics = []

function check(name, ok, detail) {
  if (!ok) failures.push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`)
}

const isDeepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b)

app.disableHardwareAcceleration()

// A harness bug must fail the run, never hang it.
process.on('unhandledRejection', (reason) => {
  process.stdout.write(
    `SMOKE_REPORT ${JSON.stringify({ ok: false, failures: [`unhandled rejection: ${(reason && reason.stack) || reason}`] })}\n`
  )
  app.exit(1)
})

app.whenReady().then(async () => {
  ipcMain.handle('app:log-to-main', (_event, source, level, message, data) => {
    seen.log = { source, level, message, data }
  })
  ipcMain.on('tab:move-window', (_event, payload) => {
    seen.tab = payload
  })
  ipcMain.handle('ipc-api:request', (_event, route) => ({ ok: true, data: `pong:${route}` }))
  ipcMain.on('python:execution-response', (_event, response) => {
    seen.python = response
  })

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.webContents.on('preload-error', (_event, preloadFile, error) => {
    diagnostics.push(`preload-error(${preloadFile}): ${error.message}`)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    diagnostics.push(`render-process-gone: ${JSON.stringify(details)}`)
  })
  win.webContents.on('console-message', (...args) => {
    const first = args[0]
    const message = first && typeof first === 'object' ? first.message : args[2]
    const level = first && typeof first === 'object' ? first.level : args[1]
    if (level === 'error' || level === 3) diagnostics.push(`console-error: ${message}`)
  })

  let probe
  try {
    await win.loadFile(path.join(__dirname, 'renderer.html'))

    // Wait for the renderer script to finish its awaits.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      probe = await win.webContents.executeJavaScript(`(() => ({
        electronKeys: Object.keys(window.electron ?? {}),
        hasIpcRenderer: typeof window.electron?.ipcRenderer !== 'undefined',
        hasWebFrame: typeof window.electron?.webFrame !== 'undefined',
        hasWebUtils: typeof window.electron?.webUtils !== 'undefined',
        platform: window.electron?.process?.platform,
        hasNodeRequire: typeof window.require !== 'undefined',
        hasProcessGlobal: typeof window.process !== 'undefined',
        apiKeys: Object.keys(window.api ?? {}).sort(),
        smoke: window.__smoke ?? null
      }))()`)
      if (probe.smoke) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }

    // Python reverse RPC: main asks, renderer answers.
    const pythonAnswer = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 5000)
      const onAnswer = (_event, response) => {
        clearTimeout(timer)
        ipcMain.removeListener('python:execution-response', onAnswer)
        resolve(response)
      }
      ipcMain.on('python:execution-response', onAnswer)
    })
    win.webContents.send('python:execution-request', { id: 'smoke-1', script: '1+1', context: {}, timeout: 1000 })
    const pythonResult = await pythonAnswer

    // Let the two one-way sends land.
    await new Promise((resolve) => setTimeout(resolve, 300))

    check('bridge exposes only process facts', isDeepEqual(probe?.electronKeys, ['process']), probe?.electronKeys)
    check('ipcRenderer is not bridged', probe?.hasIpcRenderer === false)
    check('webFrame is not bridged', probe?.hasWebFrame === false)
    check('webUtils is not bridged', probe?.hasWebUtils === false)
    check('process.platform is readable', probe?.platform === process.platform, probe?.platform)
    check('node require is absent from the page', probe?.hasNodeRequire === false)
    check('process global is absent from the page', probe?.hasProcessGlobal === false)
    check(
      'api surface is app/file/shell/cache/preference/dataApi/python/tab/ipcApi',
      isDeepEqual(probe?.apiKeys, [
        'app',
        'cache',
        'dataApi',
        'file',
        'ipcApi',
        'preference',
        'python',
        'shell',
        'tab'
      ]),
      probe?.apiKeys
    )
    check(
      'renderer script reported no errors',
      (probe?.smoke?.errors ?? ['missing']).length === 0,
      probe?.smoke?.errors
    )
    check(
      'renderer completed every bridge step',
      isDeepEqual(probe?.smoke?.steps, [
        'logToMain:resolved',
        'moveWindow:sent',
        'python:subscribed',
        'ipcApi:resolved'
      ]),
      probe?.smoke?.steps
    )
    check(
      'app.logToMain reached main with exact args',
      isDeepEqual(seen.log, { source: { window: 'smoke' }, level: 'info', message: 'smoke-log', data: [1, 2] }),
      seen.log
    )
    check('tab.moveWindow reached main', isDeepEqual(seen.tab, { tabId: 'smoke-tab', x: 11, y: 22 }), seen.tab)
    check(
      'ipcApi forwarder round-trips',
      probe?.smoke?.ping?.ok === true && probe?.smoke?.ping?.data === 'pong:smoke.ping',
      probe?.smoke?.ping
    )
    check(
      'python request reached renderer and answer reached main',
      isDeepEqual(pythonResult, { id: 'smoke-1', result: 'answered:1+1' }),
      pythonResult
    )
    check('no console errors or preload failures', diagnostics.length === 0, diagnostics)
  } catch (error) {
    failures.push(`harness crash: ${(error && error.stack) || error}`)
  }

  const report = {
    ok: failures.length === 0,
    entry: process.env.SMOKE_ENTRY ?? null,
    failures,
    diagnostics,
    observed: {
      electronKeys: probe?.electronKeys ?? null,
      apiKeys: probe?.apiKeys ?? null,
      log: seen.log,
      tab: seen.tab,
      python: seen.python
    }
  }
  process.stdout.write(`\nSMOKE_REPORT ${JSON.stringify(report)}\n`)
  app.exit(failures.length === 0 ? 0 : 1)
})
