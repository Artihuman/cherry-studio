import { createFileRoute } from '@tanstack/react-router'

import { AndroidEmulatorSettings } from '@renderer/pages/settings/AndroidEmulatorSettings'

export const Route = createFileRoute('/settings/android-emulator')({
  component: AndroidEmulatorSettings
})
