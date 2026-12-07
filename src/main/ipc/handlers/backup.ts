import { application } from '@application'
import { runManualBackup } from '@main/services/backupNotifications'
import { legacyBackupManager as backupManager } from '@main/services/LegacyBackupManager'
import type { backupRequestSchemas } from '@shared/ipc/schemas/backup'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const backupHandlers: IpcHandlersFor<typeof backupRequestSchemas> = {
  'backup.get_auto_sync_state': async () => application.get('AutoBackupService').getStateSnapshot(),
  'backup.acknowledge_auto_sync_notification': async ({ type, id }) => {
    application.get('AutoBackupService').acknowledgeNotification(type, id)
  },
  'backup.manual_completion.record': async ({ type }) => {
    application.get('AutoBackupService').recordManualBackupCompletion(type)
  },
  'backup.backup': ({ fileName, destinationPath, skipBackupFile }) =>
    runManualBackup(() => backupManager.backup(null, fileName, destinationPath, skipBackupFile)),
  'backup.restore': ({ path }) => backupManager.restore(null as never, path),
  'backup.webdav.backup': async (config) => {
    const { result, cleanupError } = await runManualBackup(() => backupManager.backupToWebdav(null, config))
    return { result, cleanupFailed: cleanupError !== null }
  },
  'backup.webdav.restore': (config) => backupManager.restoreFromWebdav(null as never, config),
  'backup.webdav.list': (config) => backupManager.listWebdavFiles(null, config),
  'backup.webdav.check_connection': (config) => backupManager.checkConnection(null as never, config),
  'backup.webdav.create_directory': ({ config, path, options }) =>
    backupManager.createDirectory(null as never, config, path, options),
  'backup.webdav.delete': ({ fileName, config }) => backupManager.deleteWebdavFile(null, fileName, config),
  'backup.local.backup': async ({ fileName, config }) => {
    const { result, cleanupError } = await runManualBackup(() => backupManager.backupToLocalDir(null, fileName, config))
    return { result, cleanupFailed: cleanupError !== null }
  },
  'backup.local.restore': ({ fileName, localBackupDir }) =>
    backupManager.restoreFromLocalBackup(null as never, fileName, localBackupDir as string),
  'backup.local.list': ({ localBackupDir }) => backupManager.listLocalBackupFiles(null, localBackupDir as string),
  'backup.local.delete': ({ fileName, localBackupDir }) =>
    backupManager.deleteLocalBackupFile(null, fileName, localBackupDir as string),
  'backup.s3.backup': async (config) => {
    const { result, cleanupError } = await runManualBackup(() => backupManager.backupToS3(null, config))
    return { result, cleanupFailed: cleanupError !== null }
  },
  'backup.s3.restore': (config) => backupManager.restoreFromS3(null as never, config),
  'backup.s3.list': (config) => backupManager.listS3Files(null, config),
  'backup.s3.delete': ({ fileName, config }) => backupManager.deleteS3File(null, fileName, config)
}
