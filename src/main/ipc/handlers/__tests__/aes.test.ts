import { describe, expect, it } from 'vitest'

import { encrypt } from '@main/utils/aes'

import { aesHandlers } from '../aes'

const ctx = { senderId: 'w1' }

describe('aesHandlers', () => {
  it('decrypts a payload encrypted with aes-256-cbc', async () => {
    const secretKey = '0123456789abcdef0123456789abcdef'
    const iv = '00112233445566778899aabbccddeeff'
    const { encryptedData } = encrypt('cherry-secret-token', secretKey, iv)

    await expect(aesHandlers['aes.decrypt']({ encryptedData, iv, secretKey }, ctx)).resolves.toBe('cherry-secret-token')
  })

  it('rejects invalid ciphertext or key material', async () => {
    await expect(
      aesHandlers['aes.decrypt']({ encryptedData: 'invalid-hex', iv: '00', secretKey: 'short' }, ctx)
    ).rejects.toThrow()
  })
})
