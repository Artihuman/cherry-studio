import * as z from 'zod'

import type { MenuAnchor, NativePopupMenuModel, NativePopupMenuResult } from '@shared/types/command'
import type { CommandId } from '@shared/utils/command'

import { defineRoute } from '../define'

export const commandRequestSchemas = {
  'command.show_popup_menu': defineRoute({
    input: z.object({
      model: z.custom<NativePopupMenuModel<CommandId>>(),
      anchor: z.custom<MenuAnchor>().optional()
    }),
    output: z.custom<NativePopupMenuResult<CommandId> | undefined>()
  })
}
