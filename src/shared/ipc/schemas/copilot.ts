import * as z from 'zod'

import { defineRoute } from '../define'

const headersSchema = z.record(z.string(), z.string())

export const copilotRequestSchemas = {
  'copilot.get_auth_message': defineRoute({
    input: z.object({ headers: headersSchema.optional() }).optional(),
    output: z.object({
      device_code: z.string(),
      user_code: z.string(),
      verification_uri: z.string()
    })
  }),
  'copilot.get_copilot_token': defineRoute({
    input: z.object({
      deviceCode: z.string(),
      headers: headersSchema.optional()
    }),
    output: z.object({
      access_token: z.string()
    })
  }),
  'copilot.save_copilot_token': defineRoute({
    input: z.object({ accessToken: z.string() }),
    output: z.void()
  }),
  'copilot.get_token': defineRoute({
    input: z.object({ headers: headersSchema.optional() }).optional(),
    output: z.object({
      token: z.string()
    })
  }),
  'copilot.logout': defineRoute({
    input: z.void(),
    output: z.void()
  }),
  'copilot.get_user': defineRoute({
    input: z.object({ token: z.string() }),
    output: z.object({
      login: z.string(),
      avatar: z.string()
    })
  })
}
