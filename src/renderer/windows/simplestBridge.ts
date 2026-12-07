import type { ElectronAPI } from '@electron-toolkit/preload'

/**
 * The full preload bridge, for the two one-shot system windows only.
 *
 * `windows/legacyUpgrade` and `windows/userDataRelocation` are loaded by
 * `src/preload/simplest.ts`, which still bridges the raw toolkit API because
 * those surfaces exist before the normal lifecycle starts. Every other window
 * gets `preload.ts`, whose `electron` carries process facts only — so the global
 * type is deliberately narrow and this function is the single documented exception.
 *
 * Do not import this elsewhere: new renderer code uses `window.api`, or adds a
 * named method to `preload.ts` if it needs a channel that has no bridge yet.
 */
export function simplestBridge(): ElectronAPI {
  return window.electron as unknown as ElectronAPI
}
