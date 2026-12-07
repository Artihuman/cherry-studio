import { application } from '@application'
import type { commandRequestSchemas } from '@shared/ipc/schemas/command'
import type { IpcHandlersFor } from '@shared/ipc/types'

export const commandHandlers: IpcHandlersFor<typeof commandRequestSchemas> = {
  'command.show_popup_menu': async ({ model, anchor }, { senderId }) => {
    const window = senderId ? (application.get('WindowManager').getWindow(senderId) ?? undefined) : undefined
    return application.get('CommandService').showPopupMenu(window, model, anchor)
  }
}
