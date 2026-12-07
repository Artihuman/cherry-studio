import { type CallToolResult, McpServer } from '@modelcontextprotocol/server'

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

import type { AndroidControlOwner, AndroidEmulatorService } from '../AndroidEmulatorService'

function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

function errorResult(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error)
  return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
}

export function createAndroidMcpServer(service: AndroidEmulatorService, owner: AndroidControlOwner): McpServer {
  const server = new McpServer({ name: 'android', version: '1.0.0' })

  server.registerTool(
    ANDROID_DEVICES_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_DEVICES_TOOL_NAME],
      inputSchema: androidDevicesInputSchema
    },
    async (input, context) => {
      try {
        if (!application.get('PreferenceService').get('app.android.agent_control.enabled')) {
          throw new Error('Android Emulator control is disabled in Settings -> Android Emulator.')
        }
        switch (input.action) {
          case 'list':
            return textResult(JSON.stringify(await service.listDevicesAndAvds(context.mcpReq.signal), null, 2))
          case 'start_avd': {
            if (!input.avdName) throw new Error('avdName is required for start_avd')
            return textResult(
              JSON.stringify(
                await service.startAvd(
                  input.avdName,
                  {
                    headless: input.headless,
                    port: input.port,
                    gpu: input.gpu,
                    cores: input.cores,
                    memoryMb: input.memoryMb,
                    readOnly: input.readOnly
                  },
                  context.mcpReq.signal
                ),
                null,
                2
              )
            )
          }
          case 'create_avd': {
            if (!input.avdName || !input.systemImage) {
              throw new Error('avdName and systemImage are required for create_avd')
            }
            return textResult(
              JSON.stringify(
                await service.createAvd(input.avdName, input.systemImage, input.deviceProfile, context.mcpReq.signal),
                null,
                2
              )
            )
          }
          case 'delete_avd': {
            if (!input.avdName) throw new Error('avdName is required for delete_avd')
            await service.deleteAvd(input.avdName, context.mcpReq.signal)
            return textResult(JSON.stringify({ deleted: true, avdName: input.avdName }, null, 2))
          }
          case 'connect_remote': {
            if (!input.host || input.port === undefined) {
              throw new Error('host and port are required for connect_remote')
            }
            return textResult(
              JSON.stringify(
                await service.connectRemote(input.host, input.port, {
                  label: input.label,
                  save: input.save,
                  signal: context.mcpReq.signal
                }),
                null,
                2
              )
            )
          }
        }
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  server.registerTool(
    ANDROID_OBSERVE_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_OBSERVE_TOOL_NAME],
      inputSchema: androidObserveInputSchema
    },
    async (input, context) => {
      try {
        const obs = await service.observeDevice({ ...owner, signal: context.mcpReq.signal }, input.deviceId)
        return {
          content: [
            { type: 'text', text: formatAndroidObserveText(obs) },
            { type: 'image', data: obs.screenshotBase64, mimeType: obs.mimeType }
          ]
        }
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  server.registerTool(
    ANDROID_ACT_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_ACT_TOOL_NAME],
      inputSchema: androidActInputSchema
    },
    async (input, context) => {
      try {
        const turnOwner = { ...owner, signal: context.mcpReq.signal }
        const deviceId = await service.resolveTargetDeviceId(input.deviceId, turnOwner.signal)
        if (input.action === 'macro') {
          const res = await service.runMacro(turnOwner, deviceId, input.steps, input.repeat)
          return textResult(JSON.stringify(res, null, 2))
        }
        if (input.action === 'set_gps') {
          await service.setGpsDirect(deviceId, input.latitude, input.longitude, input.altitude, turnOwner.signal)
          return textResult(`GPS set to ${input.latitude}, ${input.longitude}`)
        }
        if (input.action === 'set_battery') {
          await service.setBatteryDirect(deviceId, input.level, input.charging, turnOwner.signal)
          return textResult(`Battery set to ${input.level}% (${input.charging ? 'charging' : 'discharging'})`)
        }
        if (input.action === 'set_network') {
          await service.setNetworkProfileDirect(deviceId, input.speed, input.delay, turnOwner.signal)
          return textResult(`Network profile set to ${input.speed}`)
        }
        return textResult(await service.actOnDevice(turnOwner, { ...input, deviceId }))
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  server.registerTool(
    ANDROID_APP_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_TOOL_NAME],
      inputSchema: androidAppInputSchema
    },
    async (input, context) => {
      try {
        const turnOwner = { ...owner, signal: context.mcpReq.signal }
        const deviceId = await service.resolveTargetDeviceId(input.deviceId, turnOwner.signal)
        const res = await service.manageApp(turnOwner, { ...input, deviceId })
        return textResult(JSON.stringify(res, null, 2))
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  server.registerTool(
    ANDROID_APP_MUTATE_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_APP_MUTATE_TOOL_NAME],
      inputSchema: androidAppMutateInputSchema
    },
    async (input, context) => {
      try {
        const turnOwner = { ...owner, signal: context.mcpReq.signal }
        const deviceId = await service.resolveTargetDeviceId(input.deviceId, turnOwner.signal)
        const res = await service.manageApp(turnOwner, { ...input, deviceId })
        return textResult(JSON.stringify(res, null, 2))
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  server.registerTool(
    ANDROID_SHELL_TOOL_NAME,
    {
      description: ANDROID_TOOL_DESCRIPTIONS[ANDROID_SHELL_TOOL_NAME],
      inputSchema: androidShellInputSchema
    },
    async (input, context) => {
      try {
        const turnOwner = { ...owner, signal: context.mcpReq.signal }
        const deviceId = await service.resolveTargetDeviceId(input.deviceId, turnOwner.signal)
        return textResult(await service.runShell(turnOwner, deviceId, input.command))
      } catch (error) {
        return errorResult(error)
      }
    }
  )

  return server
}
