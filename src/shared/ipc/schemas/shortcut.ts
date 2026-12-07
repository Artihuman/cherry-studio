import type { ShortcutPreferenceKey } from '@shared/types/shortcut'

export type ShortcutEventSchemas = {
  'shortcut.registration_conflict': {
    key: ShortcutPreferenceKey
    accelerator?: string
    hasConflict: boolean
  }
}
