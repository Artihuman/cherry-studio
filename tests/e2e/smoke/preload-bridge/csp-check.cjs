// Loads a built renderer page under its own meta CSP and reports what the policy
// actually allows: CSP violations, whether eval is reachable, whether an arbitrary inline
// script runs, whether the page's own hashed inline script ran, and whether the app's module
// graph loaded.
const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')

const { isolateProfile } = require('./isolate-profile.cjs')

// Electron resolves preload paths against its own cwd; take absolute paths from ours.
const htmlPath = path.resolve(process.argv[2] ?? '')
const preloadPath = path.resolve(process.argv[3] ?? '')
const settleMs = Number(process.argv[4] ?? 15_000)

isolateProfile('csp')

if (!process.argv[2] || !process.argv[3]) {
  process.stdout.write('usage: electron csp-check.cjs <built index.html> <preload.js> [timeout ms]\n')
  app.exit(2)
}

const messages = []

app.disableHardwareAcceleration()

process.on('unhandledRejection', (reason) => {
  process.stdout.write(`CSP_REPORT ${JSON.stringify({ crash: String((reason && reason.stack) || reason) })}\n`)
  app.exit(2)
})

app.whenReady().then(async () => {
  ipcMain.handle('ipc-api:request', () => ({ ok: true, data: null }))
  ipcMain.handle('app:log-to-main', () => undefined)

  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, sandbox: false }
  })

  const failed = []
  win.webContents.on('did-fail-load', (_e, code, desc, url) => failed.push({ code, desc, url }))
  win.webContents.on('console-message', (...args) => {
    const first = args[0]
    const message = first && typeof first === 'object' ? first.message : args[2]
    const level = first && typeof first === 'object' ? first.level : args[1]
    messages.push({ message: String(message), level: String(level) })
  })

  try {
    await win.loadFile(htmlPath)
  } catch (error) {
    process.stdout.write(`CSP_REPORT ${JSON.stringify({ crash: `load: ${error.message}` })}\n`)
    app.exit(2)
    return
  }

  // The app mounts asynchronously and its init takes seconds; a fixed sleep reads the DOM at a
  // random point and would call a slow-but-correct page "empty". Wait for the mount, then let
  // console messages settle.
  const deadline = Date.now() + settleMs
  let mounted = false
  while (Date.now() < deadline) {
    mounted = await win.webContents.executeJavaScript(
      `!!document.querySelector('#root') && document.querySelector('#root').childElementCount > 0`
    )
    if (mounted) break
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await new Promise((resolve) => setTimeout(resolve, 500))

  const probe = await win.webContents.executeJavaScript(`(() => {
    const evalVerdict = (() => { try { return String(eval('1+1')) === '2' ? 'allowed' : 'weird' } catch (e) { return 'blocked' } })()
    const injected = document.createElement('script')
    injected.textContent = 'window.__injectedInline = "ran"'
    document.head.appendChild(injected)
    const arbitraryInlineVerdict = window.__injectedInline === 'ran' ? 'allowed' : 'blocked'
    const remote = document.createElement('script')
    remote.src = 'https://csp-probe.invalid/probe.js'
    document.head.appendChild(remote)
    return {
      title: document.title,
      mounted: !!document.querySelector('#root') && document.querySelector('#root').childElementCount > 0,
      rootChildren: document.querySelector('#root')?.childElementCount ?? -1,
      evalVerdict,
      arbitraryInlineVerdict
    }
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 500))

  const texts = messages.map((entry) => entry.message)

  // The page's own inline bootstrap ends a 'init' timer, printing `init: <n> ms`. That line
  // exists only if the declared sha256 matched and the script executed: asking the page for
  // `console.timeEnd('init')` would print the same "Timer 'init' does not exist" whether the
  // hash failed or the timer was already closed, so it cannot be used as the discriminator.
  const initTiming = texts.filter((message) => /^init: [\d.]+ ms/.test(message))
  probe.pageInlineRan = initTiming.length > 0
  probe.initTiming = initTiming
  probe.mounted = probe.mounted || mounted
  probe.inlineScriptViolations = texts.filter((message) => /Executing inline script violates/i.test(message)).length

  const violations = texts.filter((message) => /Content Security Policy|Refused to/i.test(message))
  const moduleFailures = texts.filter((message) => /Failed to load module script|ERR_FILE_NOT_FOUND/i.test(message))

  process.stdout.write(
    `CSP_REPORT ${JSON.stringify({ htmlPath, preloadPath, probe, violations, moduleFailures, failedLoads: failed }, null, 1)}\n`
  )
  app.exit(0)
})
