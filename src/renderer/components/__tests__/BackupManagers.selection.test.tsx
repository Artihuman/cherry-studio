import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { getI18n } from 'react-i18next'
import { afterEach, expect, it, vi } from 'vitest'

import { popup } from '@renderer/services/popup'

import { LocalBackupManager } from '../LocalBackupManager'
import { S3BackupManager } from '../S3BackupManager'
import { WebdavBackupManager } from '../WebdavBackupManager'

vi.unmock('@cherrystudio/ui')

const originalIpcApi = window.api.ipcApi
afterEach(() => {
  Object.assign(window.api, { ipcApi: originalIpcApi })
})

it.each([
  [
    'backup.local.list',
    'backup.local.delete',
    () => <LocalBackupManager visible onClose={vi.fn()} localBackupDir="/backups" />
  ],
  [
    'backup.webdav.list',
    'backup.webdav.delete',
    () => <WebdavBackupManager visible onClose={vi.fn()} webdavConfig={{ webdavHost: 'https://example.com' }} />
  ],
  [
    'backup.s3.list',
    'backup.s3.delete',
    () => (
      <S3BackupManager
        visible
        onClose={vi.fn()}
        s3Config={{
          endpoint: 'https://example.com',
          region: 'us-east-1',
          bucket: 'backups',
          accessKeyId: 'test',
          secretAccessKey: 'test'
        }}
      />
    )
  ]
] as const)('%s keeps only remaining files selected after a partial deletion', async (list, remove, manager) => {
  await getI18n().changeLanguage('en-us')
  const files = ['Monday.zip', 'Tuesday.zip'].map((fileName) => ({
    fileName,
    modifiedTime: '2026-01-05T10:00:00Z',
    size: 128
  }))
  const listFiles = vi.fn().mockResolvedValueOnce(files).mockResolvedValueOnce(files.slice(1)).mockResolvedValue([])
  const deleteFile = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('Storage unavailable'))
    .mockResolvedValueOnce(true)
  Object.assign(window.api, {
    ipcApi: {
      ...originalIpcApi,
      request: async (route: string, input: { fileName?: string }) => {
        if (route === list) return { ok: true, data: await listFiles(input) }
        if (route === remove) return { ok: true, data: await deleteFile(input.fileName) }
        return { ok: true, data: undefined }
      }
    }
  })
  vi.mocked(popup.confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(true)
  const user = userEvent.setup()
  render(manager())
  await screen.findByText('Monday.zip')
  await user.click(screen.getByRole('checkbox', { name: 'Select all rows' }))
  await user.click(screen.getByRole('button', { name: /Delete Selected \(2\)/i }))
  const retry = await screen.findByRole('button', { name: /Delete Selected \(1\)/i })
  expect(screen.queryByText('Monday.zip')).toBeNull()
  await user.click(retry)
  await waitFor(() =>
    expect(deleteFile.mock.calls.map(([name]) => name)).toEqual(['Monday.zip', 'Tuesday.zip', 'Tuesday.zip'])
  )
})
