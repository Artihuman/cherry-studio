import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { MockApplicationUtils } from '@test-mocks/main/application'
import { MockMainPreferenceServiceUtils } from '@test-mocks/main/PreferenceService'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resolveMountedMcpServers } from '@main/ai/agents/builtin/builtinAgentCapabilities'
import { buildAgentMcpServers } from '@main/ai/runtime/agentMcpServers'
import {
  CHERRY_MCP_SERVER,
  findBuiltinToolPolicy,
  listBuiltinToolPolicies,
  toMcpRuntimeName
} from '@main/ai/toolApproval/builtinToolPolicy'
import { createAndroidToolEntries } from '@main/ai/tools/adapters/aiSdk/builtin/AndroidTools'
import { isApprovalGated } from '@main/ai/tools/adapters/aiSdk/isApprovalGated'
import { BaseService } from '@main/core/lifecycle'
import {
  ANDROID_ACT_TOOL_NAME,
  ANDROID_APP_MUTATE_TOOL_NAME,
  ANDROID_APP_TOOL_NAME,
  ANDROID_DEVICES_TOOL_NAME,
  ANDROID_OBSERVE_TOOL_NAME,
  ANDROID_SHELL_TOOL_NAME,
  ANDROID_TOOL_GROUP
} from '@shared/ai/androidTools'
import { BUILTIN_AGENT_ROLE } from '@shared/ai/builtinAgent'
import type { AgentEntity } from '@shared/data/api/schemas/agents'
import type { AgentSessionEntity } from '@shared/data/api/schemas/agentSessions'

import type * as AdbClientModule from '../adb/adbClient'
import { AndroidEmulatorService } from '../AndroidEmulatorService'

const mocks = vi.hoisted(() => ({
  resolveAndroidBinaries: vi.fn(),
  captureScreenFrame: vi.fn(),
  dumpUiHierarchy: vi.fn(),
  execBinaryText: vi.fn()
}))

vi.mock('../adb/adbLocator', () => ({
  resolveAndroidBinaries: mocks.resolveAndroidBinaries,
  installManagedPlatformTools: vi.fn()
}))

vi.mock('../adb/adbClient', async (original) => ({
  ...(await original<typeof AdbClientModule>()),
  execBinaryText: mocks.execBinaryText
}))

vi.mock('../observation/screenCapture', () => ({
  captureScreenFrame: mocks.captureScreenFrame
}))

vi.mock('../observation/uiHierarchy', () => ({
  dumpUiHierarchy: mocks.dumpUiHierarchy
}))

function makeAgent(overrides: Partial<AgentEntity> = {}): AgentEntity {
  return {
    id: 'agent-1',
    name: 'Android Tester',
    type: 'claude-code',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  } as AgentEntity
}

function makeSession(): AgentSessionEntity {
  return {
    id: 'session-12345678',
    agentId: 'agent-1',
    workspaceId: 'ws-1',
    workspace: { id: 'ws-1', name: 'Workspace', path: '/tmp/ws-1', type: 'user' }
  } as unknown as AgentSessionEntity
}

describe('Android Chat & Agent integration', () => {
  let service: AndroidEmulatorService

  beforeEach(() => {
    vi.clearAllMocks()
    BaseService.resetInstances()
    MockApplicationUtils.resetServices()
    MockMainPreferenceServiceUtils.resetMocks()
    MockMainPreferenceServiceUtils.setPreferenceValue('app.android.agent_control.enabled', true)

    mocks.resolveAndroidBinaries.mockResolvedValue({
      adbPath: '/sdk/platform-tools/adb',
      adbSource: 'setting',
      emulatorPath: null,
      managedPlatformToolsInstalled: false,
      managedPlatformToolsDir: '/managed/platform-tools',
      sdkRoot: null,
      sdkManagerPath: null,
      avdManagerPath: null,
      javaPath: null,
      managedSdkDir: '/managed/sdk'
    })
    mocks.execBinaryText.mockResolvedValue({ stdout: '', stderr: '' })
    mocks.captureScreenFrame.mockResolvedValue({
      mimeType: 'image/png',
      dataBase64: 'ZmFrZS1wbmc=',
      width: 540,
      height: 1200,
      deviceWidth: 1080,
      deviceHeight: 2400,
      capturedAt: 1000
    })
    mocks.dumpUiHierarchy.mockResolvedValue({
      elements: [],
      outline: '[UNTRUSTED]\n[e1] Button text="OK" @[540,1200]',
      truncated: false
    })

    service = new AndroidEmulatorService()
    MockApplicationUtils.setService('AndroidEmulatorService', service)
    MockApplicationUtils.setService('IpcApiService', { broadcast: vi.fn() })
  })

  it('mounts CHERRY_MCP_SERVER.ANDROID only when open, unlinked, enabled, and not opted out', () => {
    const openAgent = makeAgent()
    expect(
      resolveMountedMcpServers(openAgent, { channelLinked: false, androidEnabled: true }).has(CHERRY_MCP_SERVER.ANDROID)
    ).toBe(true)
    expect(
      resolveMountedMcpServers(openAgent, { channelLinked: false, androidEnabled: false }).has(
        CHERRY_MCP_SERVER.ANDROID
      )
    ).toBe(false)
    expect(
      resolveMountedMcpServers(openAgent, { channelLinked: true, androidEnabled: true }).has(CHERRY_MCP_SERVER.ANDROID)
    ).toBe(false)

    const optedOut = makeAgent({ disabledTools: [ANDROID_TOOL_GROUP] })
    expect(
      resolveMountedMcpServers(optedOut, { channelLinked: false, androidEnabled: true }).has(CHERRY_MCP_SERVER.ANDROID)
    ).toBe(false)

    const support = makeAgent({ configuration: { builtin_role: BUILTIN_AGENT_ROLE.SUPPORT } })
    expect(
      resolveMountedMcpServers(support, { channelLinked: false, androidEnabled: true }).has(CHERRY_MCP_SERVER.ANDROID)
    ).toBe(false)
  })

  it('enforces approval policy on mutating Android tools across MCP and AI SDK', async () => {
    const mounted = new Set([CHERRY_MCP_SERVER.ANDROID])
    const policies = listBuiltinToolPolicies({ mountedServers: mounted })
    expect(policies).toHaveLength(6)
    expect(
      findBuiltinToolPolicy(toMcpRuntimeName({ serverName: 'android', toolName: ANDROID_OBSERVE_TOOL_NAME }), mounted)
        ?.approval
    ).toBe('auto')
    expect(
      findBuiltinToolPolicy(toMcpRuntimeName({ serverName: 'android', toolName: ANDROID_ACT_TOOL_NAME }), mounted)
        ?.approval
    ).toBe('auto')
    expect(
      findBuiltinToolPolicy(toMcpRuntimeName({ serverName: 'android', toolName: ANDROID_APP_TOOL_NAME }), mounted)
        ?.approval
    ).toBe('auto')
    expect(
      findBuiltinToolPolicy(
        toMcpRuntimeName({ serverName: 'android', toolName: ANDROID_APP_MUTATE_TOOL_NAME }),
        mounted
      )?.approval
    ).toBe('required')
    expect(
      findBuiltinToolPolicy(toMcpRuntimeName({ serverName: 'android', toolName: ANDROID_SHELL_TOOL_NAME }), mounted)
        ?.approval
    ).toBe('required')

    const entries = createAndroidToolEntries()
    expect(entries.every((entry) => entry.applies!({ androidEnabled: true, mcpToolIds: new Set() }))).toBe(true)
    expect(entries.some((entry) => entry.applies!({ androidEnabled: false, mcpToolIds: new Set() }))).toBe(false)

    const mutateEntry = entries.find((entry) => entry.name === ANDROID_APP_MUTATE_TOOL_NAME)!
    const shellEntry = entries.find((entry) => entry.name === ANDROID_SHELL_TOOL_NAME)!
    const observeEntry = entries.find((entry) => entry.name === ANDROID_OBSERVE_TOOL_NAME)!

    expect(await isApprovalGated(mutateEntry.tool)).toBe(true)
    expect(await isApprovalGated(shellEntry.tool)).toBe(true)
    expect(await isApprovalGated(observeEntry.tool)).toBe(false)

    const modelOut = await observeEntry.tool.toModelOutput!({
      toolCallId: 'tc-1',
      input: {},
      output: {
        textSummary: 'deviceId: emulator-5554',
        screenshotBase64: 'ZmFrZS1wbmc=',
        mimeType: 'image/png'
      }
    })
    expect(modelOut).toEqual({
      type: 'content',
      value: [
        { type: 'text', text: 'deviceId: emulator-5554' },
        { type: 'image-data', data: 'ZmFrZS1wbmc=', mediaType: 'image/png' }
      ]
    })
  })

  it('serves Android MCP tools through buildAgentMcpServers and returns text + image blocks on observe', async () => {
    const agent = makeAgent()
    const session = makeSession()
    const mounted = resolveMountedMcpServers(agent, { channelLinked: false, androidEnabled: true })
    const servers = buildAgentMcpServers(session, agent, mounted, new Map(), null, '/tmp/ws-1', [], {
      sourceChannel: null,
      channels: [],
      allowAnyOwnedChannel: false
    })
    expect(servers.android).toBeDefined()

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'test-client', version: '1.0.0' })
    await Promise.all([servers.android.connect(serverTransport), client.connect(clientTransport)])

    try {
      const list = await client.listTools()
      expect(list.tools.map((t) => t.name).sort()).toEqual(
        [
          ANDROID_ACT_TOOL_NAME,
          ANDROID_APP_TOOL_NAME,
          ANDROID_APP_MUTATE_TOOL_NAME,
          ANDROID_DEVICES_TOOL_NAME,
          ANDROID_OBSERVE_TOOL_NAME,
          ANDROID_SHELL_TOOL_NAME
        ].sort()
      )

      const result = await client.callTool({
        name: ANDROID_OBSERVE_TOOL_NAME,
        arguments: { deviceId: 'emulator-5554' }
      })
      expect(result.isError).toBeUndefined()
      expect(result.content).toEqual([
        expect.objectContaining({ type: 'text', text: expect.stringContaining('deviceId: emulator-5554') }),
        { type: 'image', data: 'ZmFrZS1wbmc=', mimeType: 'image/png' }
      ])
    } finally {
      await client.close()
    }
  })
})
