import fs from 'node:fs'
import path from 'node:path'

import { application } from '@application'
import {
  clearAndroidDataRoot,
  normalizeAndroidDataRoot,
  resolveAndroidDataRoot,
  writeAndroidDataRoot
} from '@main/core/paths/androidDataRoot'
import { probeAndroidStorage } from '@main/features/android'
import type { androidStorageRequestSchemas } from '@shared/ipc/schemas/androidStorage'
import type { IpcHandlersFor } from '@shared/ipc/types'

/** Directory that holds (or will hold, after a restart) every Android artifact. */
function effectiveDataRoot(): string {
  return resolveAndroidDataRoot() ?? path.dirname(application.getPath('feature.android.sdk'))
}

function storageStatus() {
  const configured = resolveAndroidDataRoot() ?? null
  const activeRoot = path.dirname(application.getPath('feature.android.sdk'))
  return {
    root: configured,
    effectiveRoot: effectiveDataRoot(),
    requiresRestart: configured !== null && path.normalize(configured) !== path.normalize(activeRoot)
  }
}

export const androidStorageHandlers: IpcHandlersFor<typeof androidStorageRequestSchemas> = {
  'android.get_data_root': async () => storageStatus(),
  'android.set_data_root': async ({ root }) => {
    const normalized = normalizeAndroidDataRoot(root)
    fs.mkdirSync(normalized, { recursive: true })
    fs.accessSync(normalized, fs.constants.W_OK)
    writeAndroidDataRoot(normalized)
    return storageStatus()
  },
  'android.clear_data_root': async () => {
    clearAndroidDataRoot()
    return storageStatus()
  },
  'android.get_storage_status': async () => probeAndroidStorage(effectiveDataRoot())
}
