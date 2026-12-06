import { describe, expect, it } from 'vitest'

import { WindowType } from '../types'
import { WINDOW_TYPE_REGISTRY } from '../windowRegistry'

// On macOS, `setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })` without
// `skipTransformProcessType: true` runs TransformProcessType(UIElement) inside Electron,
// deactivating the whole app (all windows drop behind the frontmost app) and removing
// the Dock icon. applyWindowBehavior executes the registry declaration on every window
// creation, so every entry opting into visibleOnFullScreen must skip the transform.
describe('WINDOW_TYPE_REGISTRY behavior invariants', () => {
  it('every visibleOnFullScreen declaration skips the macOS process transform', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      const declaration = entry.behavior?.visibleOnAllWorkspaces
      if (declaration?.visibleOnFullScreen) {
        expect(declaration.skipTransformProcessType, `WindowType '${entry.type}'`).toBe(true)
      }
    }
  })

  it('SelectionToolbar and QuickAssistant declare the flag (regression: enabling selection assistant hid the app)', () => {
    for (const type of [WindowType.SelectionToolbar, WindowType.QuickAssistant]) {
      expect(
        WINDOW_TYPE_REGISTRY[type]?.behavior?.visibleOnAllWorkspaces?.skipTransformProcessType,
        `WindowType '${type}'`
      ).toBe(true)
    }
  })

  it('keeps screenshot overlays on their capture Space while allowing fullscreen coverage', () => {
    expect(WINDOW_TYPE_REGISTRY[WindowType.Screenshot]?.behavior?.visibleOnAllWorkspaces).toEqual({
      enabled: false,
      visibleOnFullScreen: true,
      skipTransformProcessType: true
    })
  })
})

describe('WINDOW_TYPE_REGISTRY preload invariants', () => {
  it('isolates the database upgrade panel from the shared preload', () => {
    const panel = WINDOW_TYPE_REGISTRY[WindowType.DatabaseUpgrade]
    expect(panel?.preload).toBe('databaseUpgrade.js')
    expect(panel?.windowOptions.webPreferences?.sandbox).toBe(true)
  })

  it('keeps the sandbox on for shared-preload windows that host no webview', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      if ((entry.preload ?? 'preload.js') !== 'preload.js') continue
      const preferences = entry.windowOptions.webPreferences
      if (preferences?.webviewTag === true) continue
      // The shared preload is one bundled `require('electron')` and was verified to load and
      // round-trip an IpcApi call inside a sandboxed renderer, so the sandbox is the default.
      expect(preferences?.sandbox, `WindowType '${entry.type}'`).toBe(true)
    }
  })

  it('never enables insecure content in any window', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      expect(entry.windowOptions.webPreferences?.allowRunningInsecureContent, `WindowType '${entry.type}'`).not.toBe(
        true
      )
    }
  })

  it('leaves the sandbox off only where a webview is still hosted', () => {
    for (const entry of Object.values(WINDOW_TYPE_REGISTRY)) {
      if (!entry) continue
      const preferences = entry.windowOptions.webPreferences
      if (preferences?.sandbox !== false) continue
      expect(preferences?.webviewTag, `WindowType '${entry.type}'`).toBe(true)
    }
  })
})
