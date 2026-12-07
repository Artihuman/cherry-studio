import { electronAPI } from '@electron-toolkit/preload'
import { contextBridge } from 'electron'

/**
 * Full-bridge preload for the two one-shot system windows only (`legacyUpgrade`,
 * `userDataRelocation`): they exist before the normal lifecycle starts, so they
 * get no `api` surface and reach their handful of channels through the raw
 * toolkit handle.
 *
 * Every other window loads `preload.ts`, which bridges process facts plus named
 * methods and no `ipcRenderer` — do not add a new consumer here without the same
 * "runs before the lifecycle" justification.
 */
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
  } catch (error) {
    console.error('[Preload]Failed to expose APIs:', error as Error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
}
