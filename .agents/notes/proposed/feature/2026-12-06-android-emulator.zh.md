# Agent Note: 对话与智能体会话的安卓模拟器集成

Status: proposed

[English](2026-12-06-android-emulator.md) | 中文

## Problem

Cherry Studio 已通过 [BrowserSessionService.ts](../../../../src/main/features/browser/BrowserSessionService.ts) 支持 AI 驱动的浏览器自动化，并通过 [ComputerUseService.ts](../../../../src/main/services/ComputerUseService.ts) 支持桌面应用控制，但目前尚无安卓设备或模拟器集成能力。用户无法在对话或 Agent 会话中直接安装 APK、查看安卓 UI 控件树或操作安卓应用，也无法在对话界面旁实时查看和直接交互模拟器屏幕。

由于安卓模拟器工作流涉及长生命周期的 ADB 连接、本地 AVD 与第三方模拟器发现、远程 `adb connect` 端点（含 Redroid 等容器化安卓或云端模拟器）、实时画面推流、UI 无障碍层级抓取以及高风险变更操作（安装 APK、卸载应用、执行任意 `adb shell`），该能力需要明确的主进程模块归属、跨运行时工具暴露（AI SDK 对话与 Agent MCP）、审批安全边界以及内嵌的交互式右侧栏 UI。

## Proposal

### 1. 主进程架构与模拟器驱动（`src/main/features/android/`）

在 `src/main/features/android/` 下建立多文件领域模块，通过单一受控出口 `index.ts` 对外暴露 API（遵循 [Main Process Architecture](../../../../docs/dev/references/architecture/main-process.md)），并在 [serviceRegistry.ts](../../../../src/main/core/application/serviceRegistry.ts) 中注册生命周期服务 `AndroidEmulatorService`（`BaseService`，`Phase.WhenReady`）：

```text
src/main/features/android/
├── index.ts                      # Curated public API (AndroidEmulatorService + public types)
├── AndroidEmulatorService.ts     # Lifecycle service: device leases, command mutex, streaming, approvals
├── adb/
│   ├── adbLocator.ts             # Resolve adb/emulator binaries (Settings -> ANDROID_HOME/PATH -> BinaryManager)
│   └── adbClient.ts              # Safe execFile/spawn argument-array wrapper (no shell string interpolation)
├── observation/
│   ├── uiHierarchy.ts            # uiautomator XML dump parser -> bounded indexed accessibility tree
│   └── screenCapture.ts          # screencap PNG/JPEG capture + adaptive live stream loop
├── actions/
│   └── androidActions.ts         # tap, long_press, swipe, type_text, key_event, package/file lifecycle
└── mcp/
    └── androidMcpServer.ts       # MCP server factory for Agent runtimes
```

- **混合设备与运行环境支持**：
  - **本机 ADB 与 AVD**：自动探测当前已连接的本机 ADB 目标（`adb devices -l`），兼容官方 Android Studio AVD 以及暴露本机 ADB 端口的第三方模拟器（如 MuMu、雷电、BlueStacks、Genymotion），并支持通过 `emulator -list-avds` / `emulator -avd <name>` 枚举、启动和关闭本机 AVD。
  - **远程与容器化 ADB**：支持通过 `adb connect <host>:<port>` 与 `adb disconnect` 连接远程主机或容器化安卓实例（如 Docker/Redroid），用户配置的连接端点经严格 `host:port` 校验后持久化保存在 Preference 中。
  - **零配置 `platform-tools` 兜底**：按顺序解析 `adb` 可执行文件：Settings 自定义路径 -> `ANDROID_HOME` / `ANDROID_SDK_ROOT` / `PATH` -> 通过 [BinaryManager.ts](../../../../src/main/services/binaryManager/BinaryManager.ts) 按需下载托管在 [pathRegistry.ts](../../../../src/main/core/paths/pathRegistry.ts) 已注册路径（`feature.android.platform_tools`）下的官方 `platform-tools`。
- **设备租约、并发串行化与粘性停止**：
  - 每个活跃 `deviceId`（ADB 序列号）维护独立的 `async-mutex`，确保 AI 工具调用与用户面板手势操作不会在同一手势周期内交错冲突。
  - 对话或会话可对目标设备建立租约；用户点击**停止 Agent 控制**时立即中止进行中的 AI 操作并阻止后续 AI 访问该设备（直到用户重新允许），同时保持模拟器本身继续运行。

### 2. 对话与 Agent 双端暴露及安全审批策略

| 接入面 | 注册路径 | 开关与禁用控制 | 工具返回形态 |
|---|---|---|---|
| 普通对话（AI SDK） | `src/main/ai/tools/adapters/aiSdk/builtin/AndroidTools.ts` 经由 [registerBuiltinTools.ts](../../../../src/main/ai/tools/adapters/aiSdk/builtin/registerBuiltinTools.ts) | `app.android.agent_control.enabled` 与 `assistant.settings` 禁用项（`ToolApplyScope.androidEnabled`） | 多模态 `ToolResultOutput`（带索引的 UI 树文本 + 限额截图 `image-data`） |
| Agent 会话（Claude Code / Pi / Codex / ACP） | `CHERRY_MCP_SERVER.ANDROID` 于 [agentMcpServers.ts](../../../../src/main/ai/runtime/agentMcpServers.ts) 调用 `AndroidEmulatorService.createMcpEndpoint()` | `environment === 'open'`、`!channelLinked`、`app.android.agent_control.enabled` 且未禁用 `ANDROID_TOOL_GROUP` | MCP `CallToolResult`（文本观察结果 + 图像内容块） |

- **统一工具契约（`@shared/ai/androidTools.ts`）**：
  - `android_devices`：列出已连接设备/模拟器、本机可用 AVD 及已保存的远程端点；支持按需启动 AVD 或连接远程端点。
  - `android_observe`：抓取当前设备屏幕截图（限制分辨率与体积）及 `uiautomator` 无障碍控件树，生成带临时 `elementId` 的元素索引（含中心点坐标、边界矩形、`resourceId`、`text`、`contentDesc` 与 `clickable`/`editable`/`scrollable` 标记），输出上限 40,000 字符并附带不可信数据边界提示。
  - `android_act`：执行 `tap`（支持最新快照的 `elementId` 或像素坐标 `(x, y)`）、`long_press`、`swipe`、`type_text`（直通 ASCII 并为非 ASCII 提供安全降级方案）以及 `key_event`（`HOME`、`BACK`、`ENTER`、`APP_SWITCH` 等）。
  - `android_app`：查询或运行应用——`list_packages`、`launch`、`stop` 与 `pull_file`。
  - `android_app_mutate`：执行应用或文件变更——`install_apk`、`uninstall` 与 `push_file`。
  - `android_shell`：在诊断或自动化边界场景下执行 ADB 设备 shell 命令。
- **审批与安全边界（[builtinToolPolicyRegistry.ts](../../../../src/main/ai/toolApproval/builtinToolPolicyRegistry.ts)）**：
  - 当开启 `app.android.agent_control.enabled` 时，观察与常规界面交互（`android_devices`、`android_observe`、`android_act` 及 `android_app`）按 `'auto'` 执行。
  - 高风险变更操作——`android_app_mutate`（`install_apk`、`uninstall`、`push_file`）以及 `android_shell`——在普通权限模式下强制走 `'required'` 交互审批（仅当会话显式处于 `bypassPermissions` 时跳过），防止静默侧载 APK 或破坏性设备操作。
  - 所有 `adb` 与 `emulator` 子进程调用一律使用参数数组（`execFile` / `spawn` 且 `shell: false`）；APK 路径在安装前必须经过规范化与常规 `.apk` 文件校验。

### 3. 内嵌交互式界面、IPC 契约与设置页

- **强类型 IpcApi 契约（`src/shared/ipc/schemas/android.ts` + `src/main/ipc/handlers/android.ts`）**：
  - 提供设备/AVD 列表查询、启停 AVD、远程 `adb connect`/`disconnect`、环境检测、`platform-tools` 安装、应用包管理、APK 安装、画面推流启停、直接输入注入（`tap`/`swipe`/`text`/`key`）以及粘性停止 Agent 控制路由。
  - 通过 `IpcApiService` 事件（`android.frame`、`android.devices_changed`、`android.control_state_changed`）推送实时屏幕帧与状态快照；当右侧栏关闭或不可见时自动暂停抓帧。
- **对话与 Agent 内嵌右侧栏面板（`RightPanelCapability`）**：
  - 使用 `@cherrystudio/ui` 与 Tailwind CSS 实现共享组件 `AndroidEmulatorPane`（严格遵循 `DESIGN.md` 与 `i18next`），同时接入对话侧 [TopicRightPane.tsx](../../../../src/renderer/pages/home/components/TopicRightPane.tsx) 与 Agent 侧 [AgentRightPane.tsx](../../../../src/renderer/pages/agents/components/AgentRightPane/AgentRightPane.tsx)。
  - 面板支持：实时画面预览、指针点击转 tap 与拖拽转 swipe 的坐标精确映射（自适应设备分辨率缩放）、键盘文本输入、常用物理按键栏（返回 / 主页 / 多任务 / 截屏）、**拖拽 `.apk` 文件到模拟器屏幕直接安装**、已安装应用抽屉（启动 / 强停 / 卸载），以及 AI 占用设备时的一键**停止 Agent 控制**横幅。
- **设置页（`设置 > 安卓模拟器` 与 [BuiltinToolsField.tsx](../../../../src/renderer/components/resourceCatalog/dialogs/components/BuiltinToolsField.tsx)）**：
  - 在 `scripts/data-classify/data/target-key-definitions.json` 注册 `app.android.*` 偏好键，并通过 `pnpm data:generate` 重新生成 [preferenceSchemas.ts](../../../../src/shared/data/preference/preferenceSchemas.ts)。
  - 新增设置路由 `/settings/android-emulator`，展示 ADB/SDK 环境诊断、一键安装 `platform-tools`、自定义 SDK/ADB 路径选择、远程 ADB 端点管理（`host:port`）、Agent 控制总开关（`app.android.agent_control.enabled`，默认 `false`）及审批默认项。

### 4. 分阶段交付计划

1. **阶段 1 — 核心服务、ADB 驱动与 IpcApi**：实现 `src/main/features/android/`（`AndroidEmulatorService`、`adbLocator`、`adbClient`、`uiHierarchy`、`screenCapture`、`androidActions`）、路径与偏好注册及 `android.*` IPC 路由，并补齐单元测试。
2. **阶段 2 — 对话 AI SDK 工具与 Agent MCP Server**：实现 `AndroidTools.ts`、`androidMcpServer.ts`、`builtinToolPolicyRegistry.ts` 审批策略及双端挂载逻辑（`buildAgentParams.ts`、`agentMcpServers.ts`、`builtinAgentCapabilities.ts`），补齐策略与适配层测试。
3. **阶段 3 — 内嵌右侧栏 UI 与设置页**：实现 `AndroidEmulatorPane`、`TopicRightPane` / `AgentRightPane` 插槽接入、`AndroidEmulatorSettings`、`BuiltinToolsField` 工具分组与国际化词条（`pnpm i18n:sync`），并补齐渲染进程组件测试。

## Alternatives considered

- **仅通过 `AutomationReplService`（`js` REPL）暴露安卓能力**：未采用作为唯一入口，因为结构化工具调用（`android_observe` / `android_act` / `android_app`）在各类对话模型与 Agent 运行时中稳定度更高，无需模型额外记忆自定义 QuickJS 包装 API，且能直接复用 `builtinToolPolicyRegistry.ts` 对 `install_apk`、`android_shell` 等按动作做精细审批。
- **在 Cherry Studio 内打包完整安卓模拟器 / QEMU 镜像**：因安装包体积（数 GB 级）、跨平台虚拟化驱动（HAXM/WHPX/KVM）及授权限制而放弃；改为按需托管轻量 `platform-tools`（`adb`），并无缝对接本机官方 AVD、第三方模拟器以及 Docker/Redroid 远程 ADB 实例。
- **仅提供外部系统窗口（不内嵌投屏面板）**：未采用，因为用户明确需要在对话与 Agent 界面中直接操作模拟器并安装应用；将交互屏幕嵌入 `TopicRightPane` 与 `AgentRightPane` 与内置浏览器保持一致体验。
- **v1 即强制引入 `scrcpy-server`**：作为后续性能优化方向暂缓；v1 基于 ADB `screencap` 自适应轮询可避免额外二进制分发与协议复杂度，同时通过 `screenCapture.ts` 抽象流接口，为后续平滑升级 `scrcpy` 保留空间。

## Acceptance criteria

- AC1 — `AndroidEmulatorService` discovers local ADB devices/AVDs, connects/disconnects validated remote `host:port` ADB endpoints, and resolves `adb` across Settings override, `ANDROID_HOME`/`PATH`, and `BinaryManager`-installed `platform-tools` without shell interpolation. (verification: unit)
- AC2 — `android_observe` returns a bounded `uiautomator` accessibility tree (prefixed with untrusted-data framing) and device screenshot, and `android_act` / `android_app` / `android_app_mutate` / `android_shell` execute serialized per-device actions with invalidation of stale `elementId` refs on failure or device change. (verification: unit)
- AC3 — Both Chat (`AiService` AI SDK tools) and Agent sessions (`CHERRY_MCP_SERVER.ANDROID` in `agentMcpServers.ts`) expose Android tools when enabled by preferences and agent tool-group settings, and keep them unmounted when disabled or channel-linked. (verification: unit)
- AC4 — High-risk mutations (`install_apk`, `uninstall`, `push_file`, `android_shell`) require interactive user approval in ordinary permission modes (`'required'`), while user **Stop Agent Control** immediately aborts and blocks active AI control on that device. (verification: unit)
- AC5 — Both `TopicRightPane` (Chat) and `AgentRightPane` (Agent) render an interactive `AndroidEmulatorPane` supporting live frame updates, coordinate-mapped tap/swipe, text/key input, drag-and-drop APK install, app management, and device/remote connection controls, with automatic stream pause when hidden. (verification: renderer)
- AC6 — `Settings > Android Emulator` and `BuiltinToolsField` expose environment diagnostics, `platform-tools` installation, SDK/ADB path settings, remote ADB endpoint management, and the master agent-control toggle with fully translated `i18next` strings. (verification: renderer and Electron)

## Risks

- **基于 `adb exec-out screencap` 的帧率与延迟限制**：通过 ADB 轮询抓帧的帧率通常在 4–12 fps（取决于分辨率与 USB/TCP 带宽）；需限制分辨率与压缩参数以保持 IPC 与 UI 流畅，后续如有更高帧率需求可演进至 `scrcpy` H264/WebCodecs 流。
- **安卓非 ASCII 文本输入兼容性**：`adb shell input text` 仅原生稳定支持 ASCII，中文或 Unicode 字符通常依赖 `ADBKeyboard` 或剪贴板粘贴方案；v1 需保证 ASCII 直通并对 Unicode 输入提供明确兜底或错误提示。
- **特定应用下 `uiautomator dump` 失效**：带有 `FLAG_SECURE` 标记的应用、高速动画游戏或部分 WebView 可能返回空树或超时；`android_observe` 需优雅降级为纯截图观察并附带诊断信息，使支持视觉的模型可退回像素坐标点击。
- **跨平台模拟器端口与容器差异**：Windows/macOS 第三方模拟器往往使用非标准本地 ADB 端口（如 `127.0.0.1:7555`、`5555`、`16384`），Docker Redroid 主要面向 Linux/WSL2；通过常见端口提示与清晰的一键远程 `host:port` 配置可降低接入成本，避免硬编码特定厂商假设。
