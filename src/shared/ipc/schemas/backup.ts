import type { CreateDirectoryOptions } from 'webdav'
import * as z from 'zod'

import {
  AUTO_BACKUP_TYPES,
  type AutoBackupEvent,
  type LocalBackupConfig,
  type S3Config,
  type WebDavConfig
} from '@shared/types/backup'

import { defineRoute } from '../define'

const autoBackupTypeSchema = z.enum(AUTO_BACKUP_TYPES)
const eventFields = { id: z.number().int().positive(), type: autoBackupTypeSchema }
const autoBackupEventSchema = z.discriminatedUnion('status', [
  z.object({ ...eventFields, status: z.literal('running') }),
  z.object({ ...eventFields, status: z.literal('stopped') }),
  z.object({ ...eventFields, status: z.literal('succeeded'), timestamp: z.number() }),
  z.object({
    ...eventFields,
    status: z.literal('warning'),
    timestamp: z.number(),
    reason: z.literal('cleanup_failed')
  }),
  z.object({ ...eventFields, status: z.literal('failed'), timestamp: z.number(), errorMessage: z.string() })
])

const webDavConfigSchema: z.ZodType<WebDavConfig> = z.object({
  webdavHost: z.string(),
  webdavUser: z.string().optional(),
  webdavPass: z.string().optional(),
  webdavPath: z.string().optional(),
  fileName: z.string().optional(),
  maxBackups: z.number().optional(),
  skipBackupFile: z.boolean().optional(),
  disableStream: z.boolean().optional(),
  allowSelfSignedTls: z.boolean().optional()
})

const localBackupConfigSchema: z.ZodType<LocalBackupConfig> = z.object({
  localBackupDir: z.string().optional(),
  maxBackups: z.number().optional(),
  skipBackupFile: z.boolean().optional()
})

const s3ConfigSchema: z.ZodType<S3Config> = z.object({
  endpoint: z.string(),
  region: z.string(),
  bucket: z.string(),
  accessKeyId: z.string(),
  secretAccessKey: z.string(),
  root: z.string().optional(),
  fileName: z.string().optional(),
  skipBackupFile: z.boolean().optional(),
  autoSync: z.boolean(),
  syncInterval: z.number(),
  maxBackups: z.number()
})

const backupFileInfoSchema = z.object({
  fileName: z.string(),
  modifiedTime: z.string(),
  size: z.number()
})

function backupResultSchema<T extends z.ZodType>(resultSchema: T) {
  return z.object({
    result: resultSchema,
    cleanupFailed: z.boolean()
  })
}

export const backupRequestSchemas = {
  'backup.get_auto_sync_state': defineRoute({
    input: z.void(),
    output: z.object({ pendingNotifications: z.array(autoBackupEventSchema) })
  }),
  'backup.acknowledge_auto_sync_notification': defineRoute({
    input: z.object({ type: autoBackupTypeSchema, id: z.number().int().positive() }),
    output: z.void()
  }),
  'backup.manual_completion.record': defineRoute({
    input: z.object({ type: autoBackupTypeSchema }),
    output: z.void()
  }),
  'backup.backup': defineRoute({
    input: z.object({
      fileName: z.string(),
      destinationPath: z.string(),
      skipBackupFile: z.boolean().optional()
    }),
    output: z.string()
  }),
  'backup.restore': defineRoute({
    input: z.object({ path: z.string() }),
    output: z.void()
  }),
  'backup.webdav.backup': defineRoute({
    input: webDavConfigSchema,
    output: backupResultSchema(z.boolean())
  }),
  'backup.webdav.restore': defineRoute({
    input: webDavConfigSchema,
    output: z.void()
  }),
  'backup.webdav.list': defineRoute({
    input: webDavConfigSchema,
    output: z.array(backupFileInfoSchema)
  }),
  'backup.webdav.check_connection': defineRoute({
    input: webDavConfigSchema,
    output: z.boolean()
  }),
  'backup.webdav.create_directory': defineRoute({
    input: z.object({
      config: webDavConfigSchema,
      path: z.string(),
      options: z.custom<CreateDirectoryOptions>().optional()
    }),
    output: z.unknown()
  }),
  'backup.webdav.delete': defineRoute({
    input: z.object({
      fileName: z.string(),
      config: webDavConfigSchema
    }),
    output: z.unknown()
  }),
  'backup.local.backup': defineRoute({
    input: z.object({
      fileName: z.string().optional(),
      config: localBackupConfigSchema
    }),
    output: backupResultSchema(z.string())
  }),
  'backup.local.restore': defineRoute({
    input: z.object({
      fileName: z.string(),
      localBackupDir: z.string().optional()
    }),
    output: z.void()
  }),
  'backup.local.list': defineRoute({
    input: z.object({ localBackupDir: z.string().optional() }),
    output: z.array(backupFileInfoSchema)
  }),
  'backup.local.delete': defineRoute({
    input: z.object({
      fileName: z.string(),
      localBackupDir: z.string().optional()
    }),
    output: z.boolean()
  }),
  'backup.s3.backup': defineRoute({
    input: s3ConfigSchema,
    output: backupResultSchema(z.unknown())
  }),
  'backup.s3.restore': defineRoute({
    input: s3ConfigSchema,
    output: z.void()
  }),
  'backup.s3.list': defineRoute({
    input: s3ConfigSchema,
    output: z.array(backupFileInfoSchema)
  }),
  'backup.s3.delete': defineRoute({
    input: z.object({
      fileName: z.string(),
      config: s3ConfigSchema
    }),
    output: z.unknown()
  })
}

export type BackupProgressPayload = {
  stage: string
  progress: number
  total: number
}

export type BackupEventSchemas = {
  'backup.auto_sync_state_changed': AutoBackupEvent
  'backup.progress': BackupProgressPayload
  'backup.restore_progress': BackupProgressPayload
}
