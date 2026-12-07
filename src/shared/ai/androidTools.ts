export const ANDROID_TOOL_GROUP = 'mcp__android'

export const ANDROID_DEVICES_TOOL_NAME = 'android_devices'
export const ANDROID_OBSERVE_TOOL_NAME = 'android_observe'
export const ANDROID_ACT_TOOL_NAME = 'android_act'
export const ANDROID_APP_TOOL_NAME = 'android_app'
export const ANDROID_APP_MUTATE_TOOL_NAME = 'android_app_mutate'
export const ANDROID_SHELL_TOOL_NAME = 'android_shell'

export const ANDROID_TOOL_NAMES = [
  ANDROID_DEVICES_TOOL_NAME,
  ANDROID_OBSERVE_TOOL_NAME,
  ANDROID_ACT_TOOL_NAME,
  ANDROID_APP_TOOL_NAME,
  ANDROID_APP_MUTATE_TOOL_NAME,
  ANDROID_SHELL_TOOL_NAME
] as const

export type AndroidToolName = (typeof ANDROID_TOOL_NAMES)[number]

export const ANDROID_APPROVAL_REQUIRED_TOOL_NAMES = new Set<AndroidToolName>([
  ANDROID_APP_MUTATE_TOOL_NAME,
  ANDROID_SHELL_TOOL_NAME
])
