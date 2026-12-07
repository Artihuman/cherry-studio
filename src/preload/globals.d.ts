import type { ElectronAPI } from '@electron-toolkit/preload'

import type { DatabaseUpgradeBridge } from '@shared/types/databaseUpgrade'

import type { WindowApiType } from './preload'

/**
 * What `preload.ts` bridges onto `window.electron`: read-only process facts only.
 * The raw toolkit handle is not exposed there (see the comment on `electronBridge`).
 */
export type ElectronProcessBridge = Pick<ElectronAPI, 'process'>

/** you don't need to declare this in your code, it's automatically generated */
declare global {
  interface Window {
    databaseUpgrade?: DatabaseUpgradeBridge
    electron: ElectronProcessBridge
    api: WindowApiType
  }
}
