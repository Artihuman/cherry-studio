import { electronAPI, type ElectronAPI } from '@electron-toolkit/preload'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'

import type { DataApiDataChangeEffect, DataRequest, DataResponse } from '@shared/data/api/types'
import type { CacheEntry, CacheSyncMessage } from '@shared/data/cache/cacheTypes'
import type {
  UnifiedPreferenceKeyType,
  UnifiedPreferenceMultipleResultType,
  UnifiedPreferenceType
} from '@shared/data/preference/preferenceTypes'
import { IpcError } from '@shared/ipc/errors/IpcError'
import type { IpcRoute } from '@shared/ipc/schemas/ipcSchemas'
import type { InputFor, OutputFor } from '@shared/ipc/types'
import { IpcChannel } from '@shared/IpcChannel'
import type { LogLevel, LogSourceWithContext } from '@shared/types/logger'
import type { PythonExecutionRequest, PythonExecutionResponse } from '@shared/types/pythonExecution'
import { resolveSafeExternalUrl } from '@shared/utils/externalUrlSafety'

import { ipcApi } from './ipc'

async function requestIpc<R extends IpcRoute>(route: R, input: InputFor<R>): Promise<OutputFor<R>> {
  const result = await ipcApi.request(route, input)
  if (typeof result !== 'object' || result === null || !('ok' in result)) {
    throw new Error('Invalid IpcApi result')
  }
  if (result.ok === true && 'data' in result) {
    return result.data as OutputFor<R>
  }
  if (result.ok === false && 'error' in result) {
    const error = result.error
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string' &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      throw IpcError.fromJSON({
        code: error.code,
        message: error.message,
        data: 'data' in error ? error.data : undefined
      })
    }
  }
  throw new Error('Invalid IpcApi result')
}

// Custom APIs for renderer
const api = {
  /**
   * Renderer → main log forwarding.
   *
   * A named method rather than the raw bridge on purpose: `preload.ts` no longer
   * exposes `ipcRenderer`, so a script injected into one of these windows has no
   * generic channel dispatcher to reach every main-process handler with.
   */
  app: {
    logToMain: (source: LogSourceWithContext, level: LogLevel, message: string, data?: unknown[]): Promise<void> =>
      ipcRenderer.invoke(IpcChannel.App_LogToMain, source, level, message, data)
  },
  // BackupManager was migrated to IpcApi — see `ipcApi.request('backup.*')`.
  file: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file)
  },
  shell: {
    openExternal: async (url: string, options?: Electron.OpenExternalOptions): Promise<void> => {
      if (!resolveSafeExternalUrl(url)) throw new Error('Blocked openExternal for invalid URL')
      await requestIpc('system.shell.open_external_website', { url, options })
    }
  },
  // CherryIN OAuth + Codex / Grok CLI OAuth migrated to IpcApi — see
  // `ipcApi.request('oauth.*' | 'cherryin.*')`.
  // BinaryManager tool manager was migrated to IpcApi — see `window.api.ipcApi` / `ipcApi.request('binary.*')`.
  // setDisableHardwareAcceleration: (isDisable: boolean) =>
  //   ipcRenderer.invoke(IpcChannel.App_SetDisableHardwareAcceleration, isDisable),
  // setUseSystemTitleBar: (isActive: boolean) => ipcRenderer.invoke(IpcChannel.App_SetUseSystemTitleBar, isActive),
  // CacheService related APIs
  cache: {
    // Broadcast sync message to other windows
    broadcastSync: (message: CacheSyncMessage): void => ipcRenderer.send(IpcChannel.Cache_Sync, message),

    // Listen for sync messages from other windows
    onSync: (callback: (message: CacheSyncMessage) => void) => {
      const listener = (_: any, message: CacheSyncMessage) => callback(message)
      ipcRenderer.on(IpcChannel.Cache_Sync, listener)
      return () => ipcRenderer.off(IpcChannel.Cache_Sync, listener)
    },

    // Get all shared cache entries from Main for initialization sync
    getAllShared: (): Promise<Record<string, CacheEntry>> => ipcRenderer.invoke(IpcChannel.Cache_GetAllShared)
  },

  // PreferenceService related APIs
  // DO NOT MODIFY THIS SECTION
  preference: {
    get: <K extends UnifiedPreferenceKeyType>(key: K): Promise<UnifiedPreferenceType[K]> =>
      ipcRenderer.invoke(IpcChannel.Preference_Get, key),
    set: <K extends UnifiedPreferenceKeyType>(key: K, value: UnifiedPreferenceType[K]): Promise<void> =>
      ipcRenderer.invoke(IpcChannel.Preference_Set, key, value),
    getMultipleRaw: <K extends UnifiedPreferenceKeyType>(keys: K[]): Promise<UnifiedPreferenceMultipleResultType<K>> =>
      ipcRenderer.invoke(IpcChannel.Preference_GetMultipleRaw, keys),
    setMultiple: (updates: Partial<UnifiedPreferenceType>) =>
      ipcRenderer.invoke(IpcChannel.Preference_SetMultiple, updates),
    getAll: (): Promise<UnifiedPreferenceType> => ipcRenderer.invoke(IpcChannel.Preference_GetAll),
    subscribe: (keys: UnifiedPreferenceKeyType[]) => ipcRenderer.invoke(IpcChannel.Preference_Subscribe, keys),
    onChanged: (callback: (key: UnifiedPreferenceKeyType, value: any) => void) => {
      const listener = (_: any, key: UnifiedPreferenceKeyType, value: any) => callback(key, value)
      ipcRenderer.on(IpcChannel.Preference_Changed, listener)
      return () => ipcRenderer.off(IpcChannel.Preference_Changed, listener)
    }
  },
  // Data API related APIs
  dataApi: {
    request: (req: DataRequest): Promise<DataResponse<unknown>> => ipcRenderer.invoke(IpcChannel.DataApi_Request, req),
    // DataApi data change notifications: single fixed channel, main → all windows.
    onDataChanged: (callback: (effects: DataApiDataChangeEffect[]) => void) => {
      const listener = (_: any, effects: DataApiDataChangeEffect[]) => callback(effects)
      ipcRenderer.on(IpcChannel.DataApi_DataChanged, listener)
      return () => ipcRenderer.off(IpcChannel.DataApi_DataChanged, listener)
    }
  },
  // Python reverse RPC: main asks, the Pyodide-owning renderer answers.
  python: {
    onExecutionRequest: (callback: (request: PythonExecutionRequest) => void): (() => void) => {
      const listener = (_: IpcRendererEvent, request: PythonExecutionRequest) => callback(request)
      ipcRenderer.on(IpcChannel.Python_ExecutionRequest, listener)
      return () => ipcRenderer.off(IpcChannel.Python_ExecutionRequest, listener)
    },
    respond: (response: PythonExecutionResponse): void => {
      ipcRenderer.send(IpcChannel.Python_ExecutionResponse, response)
    }
  },
  // Per-frame tab drag: a documented R→M escape hatch (see ipc-migration-guide).
  tab: {
    moveWindow: (payload: { tabId: string; x: number; y: number }): void => {
      ipcRenderer.send(IpcChannel.Tab_MoveWindow, payload)
    }
  },
  // IpcApi RPC channel — generic forwarder; the typed facade lives in src/renderer/ipc
  ipcApi
}

/**
 * Only read-only process facts cross the bridge.
 *
 * The rest of the toolkit handle (`ipcRenderer`, `webFrame`, `webUtils`) is
 * deliberately not exposed: an `ipcRenderer` on `window` turns any script that
 * reaches this page — model output, MCP results, webview content — into a
 * caller of every main-process handler. Narrow methods on `api` replace it, and
 * `preload/simplest.ts` keeps the full handle only for the two one-shot system
 * windows that have no untrusted content.
 */
const electronBridge: Pick<ElectronAPI, 'process'> = { process: electronAPI.process }

// Use `contextBridge` APIs to expose Electron APIs to
// renderer only if context isolation is enabled, otherwise
// just add to the DOM global.
if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronBridge)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error('[Preload]Failed to expose APIs:', error as Error)
  }
} else {
  window.electron = electronBridge
  window.api = api
}

export type WindowApiType = typeof api
