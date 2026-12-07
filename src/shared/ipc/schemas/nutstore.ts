import type { FileStat } from 'webdav'
import * as z from 'zod'

import { defineRoute } from '../define'

export interface NutstoreOAuthResponse {
  username: string
  userid: string
  access_token: string
}

export const nutstoreRequestSchemas = {
  'nutstore.get_sso_url': defineRoute({
    input: z.void(),
    output: z.string()
  }),
  'nutstore.decrypt_token': defineRoute({
    input: z.object({ token: z.string() }),
    output: z.custom<NutstoreOAuthResponse | null>()
  }),
  'nutstore.get_directory_contents': defineRoute({
    input: z.object({ token: z.string(), path: z.string() }),
    output: z.array(z.custom<FileStat>())
  })
}
