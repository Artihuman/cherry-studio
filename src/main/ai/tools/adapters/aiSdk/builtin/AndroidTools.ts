import type { ToolResultOutput } from '@ai-sdk/provider-utils'
import { tool } from 'ai'

import { application } from '@application'
import {
  ANDROID_TOOL_DESCRIPTIONS,
  androidActInputSchema,
  androidAppInputSchema,
  androidAppMutateInputSchema,
  androidDevicesInputSchema,
  androidObserveInputSchema,
  androidShellInputSchema,
  formatAndroidObserveText
} from '@main/ai/tools/android'
import {
  ANDROID_ACT_TOOL_NAME,
  ANDROID_APP_MUTATE_TOOL_NAME,
  ANDROID_APP_TOOL_NAME,
  ANDROID_DEVICES_TOOL_NAME,
  ANDROID_OBSERVE_TOOL_NAME,
  ANDROID_SHELL_TOOL_NAME
} from '@shared/ai/androidTools'

import { getToolCallContext, type RequestContext } from '../context'
import type { ToolEntry } from '../types'

function buildOwner(request: RequestContext, abortSignal?: AbortSignal) {
  const scopeId = request.agentSessionId ?? request.topicId ?? request.requestId
  const label = request.assistant?.name ? `${request.assistant.name} · ${scopeId.slice(0, 8)}` : scopeId.slice(0, 8)
  return {
    ownerId: `chat:${scopeId}`,
    label,
    signal: abortSignal ?? request.abortSignal
  }
}

function observeModelOutput(output: unknown): ToolResultOutput {
  if (
    typeof output === 'object' &&
    output !== null &&
    'textSummary' in output &&
    'screenshotBase64' in output &&
    'mimeType' in output &&
    typeof output.textSummary === 'string' &&
    typeof output.screenshotBase64 === 'string' &&
    typeof output.mimeType === 'string'
  ) {
    return {
      type: 'content',
      value: [
        { type: 'text', text: output.textSummary },
        { type: 'image-data', data: output.screenshotBase64, mediaType: output.mimeType }
      ]
    }
  }
  return { type: 'text', value: typeof output === 'string' ? output : JSON.stringify(output) }
}

const applies = (scope: { readonly androidEnabled?: boolean }) => scope.androidEnabled === true

export function createAndroidToolEntries(): ToolEntry[] {
  const devicesTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_DEVICES_TOOL_NAME],
    inputSchema: androidDevicesInputSchema,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const signal = options.abortSignal ?? request.abortSignal
      const service = application.get('AndroidEmulatorService')
      switch (input.action) {
        case 'list':
          return service.listDevicesAndAvds(signal)
        case 'start_avd': {
          if (!input.avdName) throw new Error('avdName is required for start_avd')
          return service.startAvd(
            input.avdName,
            {
              headless: input.headless,
              port: input.port,
              gpu: input.gpu,
              cores: input.cores,
              memoryMb: input.memoryMb,
              readOnly: input.readOnly
            },
            signal
          )
        }
        case 'create_avd': {
          if (!input.avdName || !input.systemImage) {
            throw new Error('avdName and systemImage are required for create_avd')
          }
          return service.createAvd(input.avdName, input.systemImage, input.deviceProfile, signal)
        }
        case 'delete_avd': {
          if (!input.avdName) throw new Error('avdName is required for delete_avd')
          await service.deleteAvd(input.avdName, signal)
          return { deleted: true, avdName: input.avdName }
        }
        case 'connect_remote': {
          if (!input.host || input.port === undefined) {
            throw new Error('host and port are required for connect_remote')
          }
          return service.connectRemote(input.host, input.port, { label: input.label, save: input.save, signal })
        }
      }
    }
  })

  const observeTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_OBSERVE_TOOL_NAME],
    inputSchema: androidObserveInputSchema,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const service = application.get('AndroidEmulatorService')
      const obs = await service.observeDevice(buildOwner(request, options.abortSignal), input.deviceId)
      return {
        textSummary: formatAndroidObserveText(obs),
        screenshotBase64: obs.screenshotBase64,
        mimeType: obs.mimeType
      }
    },
    toModelOutput: ({ output }) => observeModelOutput(output)
  })

  const actTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_ACT_TOOL_NAME],
    inputSchema: androidActInputSchema,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const owner = buildOwner(request, options.abortSignal)
      const service = application.get('AndroidEmulatorService')
      const deviceId = await service.resolveTargetDeviceId(input.deviceId, owner.signal)
      if (input.action === 'macro') {
        return service.runMacro(owner, deviceId, input.steps, input.repeat)
      }
      if (input.action === 'set_gps') {
        await service.setGpsDirect(deviceId, input.latitude, input.longitude, input.altitude, owner.signal)
        return `GPS set to ${input.latitude}, ${input.longitude}`
      }
      if (input.action === 'set_battery') {
        await service.setBatteryDirect(deviceId, input.level, input.charging, owner.signal)
        return `Battery set to ${input.level}% (${input.charging ? 'charging' : 'discharging'})`
      }
      if (input.action === 'set_network') {
        await service.setNetworkProfileDirect(deviceId, input.speed, input.delay, owner.signal)
        return `Network profile set to ${input.speed}`
      }
      return service.actOnDevice(owner, { ...input, deviceId })
    }
  })

  const appTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_TOOL_NAME],
    inputSchema: androidAppInputSchema,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const owner = buildOwner(request, options.abortSignal)
      const service = application.get('AndroidEmulatorService')
      const deviceId = await service.resolveTargetDeviceId(input.deviceId, owner.signal)
      return service.manageApp(owner, { ...input, deviceId })
    }
  })

  const appMutateTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_MUTATE_TOOL_NAME],
    inputSchema: androidAppMutateInputSchema,
    needsApproval: true,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const owner = buildOwner(request, options.abortSignal)
      const service = application.get('AndroidEmulatorService')
      const deviceId = await service.resolveTargetDeviceId(input.deviceId, owner.signal)
      return service.manageApp(owner, { ...input, deviceId })
    }
  })

  const shellTool = tool({
    description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_SHELL_TOOL_NAME],
    inputSchema: androidShellInputSchema,
    needsApproval: true,
    execute: async (input, options) => {
      if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
        throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
      }
      const { request } = getToolCallContext(options)
      const owner = buildOwner(request, options.abortSignal)
      const service = application.get('AndroidEmulatorService')
      const deviceId = await service.resolveTargetDeviceId(input.deviceId, owner.signal)
      return service.runShell(owner, deviceId, input.command)
    }
  })

  return [
    {
      name: ANDROID_DEVICES_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_DEVICES_TOOL_NAME],
      defer: 'never',
      applies,
      tool: devicesTool
    },
    {
      name: ANDROID_OBSERVE_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_OBSERVE_TOOL_NAME],
      defer: 'never',
      truncatable: false,
      applies,
      tool: observeTool
    },
    {
      name: ANDROID_ACT_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_ACT_TOOL_NAME],
      defer: 'never',
      applies,
      tool: actTool
    },
    {
      name: ANDROID_APP_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_TOOL_NAME],
      defer: 'never',
      applies,
      tool: appTool
    },
    {
      name: ANDROID_APP_MUTATE_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_MUTATE_TOOL_NAME],
      defer: 'never',
      applies,
      tool: appMutateTool
    },
    {
      name: ANDROID_SHELL_TOOL_NAME,
      namespace: 'android',
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_SHELL_TOOL_NAME],
      defer: 'never',
      applies,
      tool: shellTool
    }
  ]
}
