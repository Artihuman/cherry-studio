import * as z from 'zod'

import { defineRoute } from '../define'

export const aesRequestSchemas = {
  'aes.decrypt': defineRoute({
    input: z.object({
      encryptedData: z.string(),
      iv: z.string(),
      secretKey: z.string()
    }),
    output: z.string()
  })
}
