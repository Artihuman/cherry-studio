import * as NutstoreService from '@main/services/nutstore/NutstoreService'
import type { nutstoreRequestSchemas } from '@shared/ipc/schemas/nutstore'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const nutstoreHandlers: IpcHandlersFor<typeof nutstoreRequestSchemas> = {
  'nutstore.get_sso_url': async () => NutstoreService.getNutstoreSSOUrl(),
  'nutstore.decrypt_token': async ({ token }) => NutstoreService.decryptToken(token),
  'nutstore.get_directory_contents': async ({ token, path }) => NutstoreService.getDirectoryContents(token, path)
}
