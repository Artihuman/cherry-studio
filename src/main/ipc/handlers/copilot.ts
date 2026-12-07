import { copilotService } from '@main/services/CopilotService'
import type { copilotRequestSchemas } from '@shared/ipc/schemas/copilot'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const copilotHandlers: IpcHandlersFor<typeof copilotRequestSchemas> = {
  'copilot.get_auth_message': async (input) => copilotService.getAuthMessage(null as any, input?.headers),
  'copilot.get_copilot_token': async ({ deviceCode, headers }) =>
    copilotService.getCopilotToken(null as any, deviceCode, headers),
  'copilot.save_copilot_token': async ({ accessToken }) => copilotService.saveCopilotToken(null as any, accessToken),
  'copilot.get_token': async (input) => copilotService.getToken(null as any, input?.headers),
  'copilot.logout': async () => copilotService.logout(),
  'copilot.get_user': async ({ token }) => copilotService.getUser(null as any, token)
}
