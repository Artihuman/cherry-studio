import { beforeEach, describe, expect, it, vi } from 'vitest'

import { preferenceService } from '@data/PreferenceService'

import { restoreFromNutstore } from '../NutstoreService'

const mocks = vi.hoisted(() => ({
  decryptToken: vi.fn(),
  restoreFromWebdav: vi.fn()
}))

vi.mock('@renderer/ipc', () => ({
  ipcApi: {
    request: (route: string, input: unknown) => {
      if (route === 'nutstore.decrypt_token') {
        return mocks.decryptToken((input as { token: string }).token)
      }
      if (route === 'backup.webdav.restore') {
        return mocks.restoreFromWebdav(input)
      }
      return Promise.resolve(undefined)
    }
  }
}))

describe('restoreFromNutstore', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await preferenceService.set('data.backup.nutstore.token', 'encrypted-token')
    await preferenceService.set('data.backup.nutstore.path', '/cherry-studio')
    mocks.decryptToken.mockResolvedValue({ username: 'user', access_token: 'access-token' })
  })

  it('propagates restore failures to the backup manager UI', async () => {
    const error = new Error('Unsupported backup version')
    mocks.restoreFromWebdav.mockRejectedValue(error)

    await expect(restoreFromNutstore('backup.zip')).rejects.toBe(error)
  })
})
