import * as z from 'zod'

import {
  ANDROID_ACT_TOOL_NAME,
  ANDROID_APP_MUTATE_TOOL_NAME,
  ANDROID_APP_TOOL_NAME,
  ANDROID_DEVICES_TOOL_NAME,
  ANDROID_OBSERVE_TOOL_NAME,
  ANDROID_SHELL_TOOL_NAME,
  type AndroidToolName
} from '@shared/ai/androidTools'
import { androidMacroStepSchema } from '@shared/android/gaming'
import { androidAvdGpuModeSchema, androidKeyCodeSchema, androidNetworkProfileSchema } from '@shared/ipc/schemas/android'

export const androidDevicesInputSchema = z.object({
  action: z.enum(['list', 'start_avd', 'create_avd', 'delete_avd', 'connect_remote']).default('list'),
  avdName: z.string().min(1).optional(),
  systemImage: z.string().min(1).optional(),
  deviceProfile: z.string().min(1).optional(),
  headless: z.boolean().optional(),
  port: z.number().int().min(1).max(65535).optional(),
  gpu: androidAvdGpuModeSchema.optional(),
  cores: z.number().int().min(1).max(16).optional(),
  memoryMb: z.number().int().min(512).max(16384).optional(),
  readOnly: z.boolean().optional(),
  host: z.string().min(1).optional(),
  label: z.string().min(1).optional(),
  save: z.boolean().optional()
})

export const androidObserveInputSchema = z.object({
  deviceId: z.string().min(1).optional()
})

export const androidActInputSchema = z.discriminatedUnion('action', [
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('tap'),
    snapshotId: z.string().min(1).optional(),
    elementId: z.string().min(1).optional(),
    x: z.number().min(0).optional(),
    y: z.number().min(0).optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('long_press'),
    snapshotId: z.string().min(1).optional(),
    elementId: z.string().min(1).optional(),
    x: z.number().min(0).optional(),
    y: z.number().min(0).optional(),
    durationMs: z.number().int().min(100).max(5000).optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('swipe'),
    direction: z.enum(['up', 'down', 'left', 'right']).optional(),
    fromX: z.number().min(0).optional(),
    fromY: z.number().min(0).optional(),
    toX: z.number().min(0).optional(),
    toY: z.number().min(0).optional(),
    durationMs: z.number().int().min(50).max(5000).optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('type_text'),
    text: z.string().min(1).max(4000),
    snapshotId: z.string().min(1).optional(),
    elementId: z.string().min(1).optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('key_event'),
    key: androidKeyCodeSchema
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('macro'),
    steps: z.array(androidMacroStepSchema).min(1).max(100),
    repeat: z.number().int().min(1).max(20).optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('set_gps'),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    altitude: z.number().optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('set_battery'),
    level: z.number().int().min(0).max(100),
    charging: z.boolean()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('set_network'),
    speed: androidNetworkProfileSchema,
    delay: z.enum(['none', 'lte', 'hsdpa', 'umts', 'edge', 'gprs', 'gsm']).optional()
  }),
  // The only way an agent opens a web URL: it runs the L1-L4 guard, so a refused navigation comes
  // back as `blocked: true` with a reason instead of an opened page.
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('open_url'),
    url: z.string().min(1).max(4096),
    timeoutMs: z.number().int().min(500).max(20000).optional()
  })
])

export const androidAppInputSchema = z.discriminatedUnion('action', [
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('list_packages'),
    includeSystem: z.boolean().optional()
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('launch'),
    packageName: z.string().min(1)
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('stop'),
    packageName: z.string().min(1)
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('pull_file'),
    remotePath: z.string().min(1),
    localPath: z.string().min(1)
  })
])

export const androidAppMutateInputSchema = z.discriminatedUnion('action', [
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('install_apk'),
    apkPath: z.string().min(1)
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('uninstall'),
    packageName: z.string().min(1)
  }),
  z.object({
    deviceId: z.string().min(1).optional(),
    action: z.literal('push_file'),
    localPath: z.string().min(1),
    remotePath: z.string().min(1)
  })
])

export const androidShellInputSchema = z.object({
  deviceId: z.string().min(1).optional(),
  command: z.string().min(1).max(4000)
})

export type AndroidDevicesInput = z.infer<typeof androidDevicesInputSchema>
export type AndroidObserveInput = z.infer<typeof androidObserveInputSchema>
export type AndroidActInputSchema = z.infer<typeof androidActInputSchema>
export type AndroidAppInputSchema = z.infer<typeof androidAppInputSchema>
export type AndroidAppMutateInputSchema = z.infer<typeof androidAppMutateInputSchema>
export type AndroidShellInput = z.infer<typeof androidShellInputSchema>

export interface AndroidObserveHeaderInput {
  deviceId: string
  snapshotId: string
  deviceWidth: number
  deviceHeight: number
  width: number
  height: number
  outline: string
  hierarchyError?: string
}

export function formatAndroidObserveText(obs: AndroidObserveHeaderInput): string {
  const header = [
    `deviceId: ${obs.deviceId}`,
    `snapshotId: ${obs.snapshotId}`,
    `deviceSize: ${obs.deviceWidth}x${obs.deviceHeight}`,
    `imageSize: ${obs.width}x${obs.height}`,
    obs.hierarchyError ? `hierarchyWarning: ${obs.hierarchyError}` : null
  ]
    .filter(Boolean)
    .join('\n')
  return `${header}\n\n${obs.outline}`
}

export const ANDROID_TOOL_DESCRIPTIONS: Record<AndroidToolName, string> = {
  [ANDROID_DEVICES_TOOL_NAME]:
    'List connected Android devices/emulators, available AVDs, and saved remote ADB endpoints; start/create/delete an AVD or connect a remote ADB endpoint.',
  [ANDROID_OBSERVE_TOOL_NAME]:
    'Capture the Android device screenshot and UI accessibility hierarchy. Returns snapshotId, indexed elementIds with coordinates, and the screenshot image.',
  [ANDROID_ACT_TOOL_NAME]:
    'Interact with the Android screen or virtual hardware: tap, long_press, swipe, type_text, key_event, run a macro sequence, simulate GPS, battery and network conditions, or open_url to navigate a browser through the URL guard.',
  [ANDROID_APP_TOOL_NAME]: 'Inspect or run Android apps: list_packages, launch, stop, or pull_file.',
  [ANDROID_APP_MUTATE_TOOL_NAME]:
    'Install a local .apk file, uninstall an app package, or push a local file to the Android device.',
  [ANDROID_SHELL_TOOL_NAME]: 'Run an ADB shell command on the Android device.'
}
