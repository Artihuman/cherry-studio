# Agent Note: Android Emulator Integration for Chat and Agent Sessions

Status: proposed

English | [中文](2026-12-06-android-emulator.zh.md)

## Problem

Cherry Studio supports AI-driven browser automation through [BrowserSessionService.ts](../../../../src/main/features/browser/BrowserSessionService.ts) and desktop application control through [ComputerUseService.ts](../../../../src/main/services/ComputerUseService.ts), but lacks any Android device or emulator integration. Users cannot install APKs, inspect Android UI hierarchies, or operate Android apps directly inside Chat conversations or Agent sessions, nor can they view and interact with a live Android screen alongside the conversation.

Because Android emulator workflows involve long-lived ADB connections, local AVD/third-party emulator discovery, remote `adb connect` endpoints (including containerized Android such as Redroid or cloud emulators), screen frame streaming, UI accessibility dumps, and high-risk mutations (APK installation, uninstall, arbitrary `adb shell`), the capability needs clear main-process ownership, cross-runtime tool exposure (AI SDK Chat and Agent MCP), approval boundaries, and an embedded interactive right-pane UI.

## Proposal

### 1. Main-process architecture and emulator driver (`src/main/features/android/`)

Add a multi-file domain module under `src/main/features/android/` behind a curated `index.ts` barrel (matching [Main Process Architecture](../../../../docs/dev/references/architecture/main-process.md)) and register `AndroidEmulatorService` (`BaseService`, `Phase.WhenReady`) in [serviceRegistry.ts](../../../../src/main/core/application/serviceRegistry.ts):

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

- **Hybrid device and runtime support**:
  - **Local ADB & AVDs**: Automatically detects active local ADB targets (`adb devices -l`), covering official Android Studio AVDs and third-party emulators that expose local ADB ports (such as MuMu, LDPlayer, BlueStacks, and Genymotion), and enumerates/launches/stops local AVDs via `emulator -list-avds` / `emulator -avd <name>`.
  - **Remote & containerized ADB**: Supports `adb connect <host>:<port>` and `adb disconnect` for remote hosts or containerized Android instances (such as Docker/Redroid), persisting user-configured endpoints in Preference with strict `host:port` validation.
  - **Zero-config `platform-tools` fallback**: Resolves `adb` in order: user override in Settings -> `ANDROID_HOME` / `ANDROID_SDK_ROOT` / `PATH` -> Cherry-managed `platform-tools` installed on demand via [BinaryManager.ts](../../../../src/main/services/binaryManager/BinaryManager.ts) under a registered key in [pathRegistry.ts](../../../../src/main/core/paths/pathRegistry.ts) (`feature.android.platform_tools`).
- **Device ownership, serialization, and sticky stop**:
  - Each active `deviceId` (ADB serial) uses a per-device `async-mutex` so AI tool calls and direct user panel input never interleave mid-gesture.
  - Conversations/sessions acquire a lease on a target device; user-triggered **Stop Agent Control** immediately aborts in-flight AI operations and blocks further AI access to that device until the user re-allows control, without shutting down the emulator itself.

### 2. Dual AI exposure (Chat AI SDK tools + Agent MCP server) and safety policy

| Surface | Registration path | Gating & Opt-out | Tool output shape |
|---|---|---|---|
| Normal Chat (AI SDK) | `src/main/ai/tools/adapters/aiSdk/builtin/AndroidTools.ts` via [registerBuiltinTools.ts](../../../../src/main/ai/tools/adapters/aiSdk/builtin/registerBuiltinTools.ts) | `app.android.agent_control.enabled` + `assistant.settings` opt-out (`ToolApplyScope.androidEnabled`) | Multimodal `ToolResultOutput` (indexed UI tree text + bounded screenshot `image-data`) |
| Agent Sessions (Claude Code / Pi / Codex / ACP) | `CHERRY_MCP_SERVER.ANDROID` in [agentMcpServers.ts](../../../../src/main/ai/runtime/agentMcpServers.ts) via `AndroidEmulatorService.createMcpEndpoint()` | `environment === 'open'`, `!channelLinked`, `app.android.agent_control.enabled`, `!agent.disabledTools.includes(ANDROID_TOOL_GROUP)` | MCP `CallToolResult` with text observation + image block |

- **Unified tool contract (`@shared/ai/androidTools.ts`)**:
  - `android_devices`: List connected devices/emulators, available AVDs, and saved remote endpoints; optionally start an AVD or connect to a saved remote endpoint.
  - `android_observe`: Capture the current screen (bounded resolution/bytes) and `uiautomator` accessibility hierarchy, assigning ephemeral snapshot `elementId` refs (with center coordinates, bounds, `resourceId`, `text`, `contentDesc`, and `clickable`/`editable`/`scrollable` flags) capped at 40,000 characters and prefixed with an untrusted-data notice.
  - `android_act`: Execute `tap` (by `elementId` from the latest snapshot or pixel `(x, y)`), `long_press`, `swipe`, `type_text` (ASCII direct + safe fallback for non-ASCII), or `key_event` (`HOME`, `BACK`, `ENTER`, `APP_SWITCH`, etc.).
  - `android_app`: Inspect or run apps — `list_packages`, `launch`, `stop`, and `pull_file`.
  - `android_app_mutate`: Perform app/file mutations — `install_apk`, `uninstall`, and `push_file`.
  - `android_shell`: Execute an ADB device shell command when needed for diagnostics or automation edge cases.
- **Approval and safety boundaries ([builtinToolPolicyRegistry.ts](../../../../src/main/ai/toolApproval/builtinToolPolicyRegistry.ts))**:
  - Observation and standard UI interaction (`android_devices`, `android_observe`, `android_act`, and `android_app`) run as `'auto'` once `app.android.agent_control.enabled` is turned on.
  - High-risk mutations — `android_app_mutate` (`install_apk`, `uninstall`, `push_file`) and `android_shell` — require interactive user approval (`'required'`) unless the session explicitly runs in `bypassPermissions`, preventing silent APK sideloading or destructive device commands.
  - All `adb` and `emulator` subprocess invocations use argument arrays (`execFile` / `spawn` with `shell: false`); APK paths are canonicalized and validated as regular `.apk` files before installation.

### 3. Embedded interactive UI, IPC contract, and Settings

- **Typed IpcApi contract (`src/shared/ipc/schemas/android.ts` + `src/main/ipc/handlers/android.ts`)**:
  - Exposes device/AVD listing, start/stop AVD, remote `adb connect`/`disconnect`, environment probe, `platform-tools` installation, package management, APK installation, screen streaming start/stop, direct input injection (`tap`/`swipe`/`text`/`key`), and sticky agent-control stop.
  - Streams live device frames and state snapshots via `IpcApiService` events (`android.frame`, `android.devices_changed`, `android.control_state_changed`), pausing capture automatically when no right pane is open and visible.
- **Embedded Right-Pane panel in Chat and Agent (`RightPanelCapability`)**:
  - Add a shared `AndroidEmulatorPane` component built with `@cherrystudio/ui` and Tailwind CSS (following `DESIGN.md` and `i18next`), mounted into both [TopicRightPane.tsx](../../../../src/renderer/pages/home/components/TopicRightPane.tsx) (Chat) and [AgentRightPane.tsx](../../../../src/renderer/pages/agents/components/AgentRightPane/AgentRightPane.tsx) (Agent).
  - Supports live screen preview, direct pointer click-to-tap and drag-to-swipe coordinate mapping (scaled cleanly to device resolution), keyboard text input, hardware navigation buttons (Back / Home / Recents / Screenshot), drag-and-drop `.apk` file installation onto the screen, an installed-apps drawer (Launch / Stop / Uninstall), and a one-click **Stop Agent Control** banner when an AI turn owns the device.
- **Settings page (`Settings > Android Emulator` + [BuiltinToolsField.tsx](../../../../src/renderer/components/resourceCatalog/dialogs/components/BuiltinToolsField.tsx))**:
  - Register `app.android.*` preferences in `scripts/data-classify/data/target-key-definitions.json` and regenerate [preferenceSchemas.ts](../../../../src/shared/data/preference/preferenceSchemas.ts) via `pnpm data:generate`.
  - Provide a dedicated settings route (`/settings/android-emulator`) showing ADB/SDK status, one-click `platform-tools` download, custom SDK/ADB path pickers, saved remote ADB endpoints (`host:port`), master enable toggle (`app.android.agent_control.enabled`, default `false`), and approval defaults.

### 4. Phased delivery plan

1. **Phase 1 — Core service, ADB driver & IpcApi**: Implement `src/main/features/android/` (`AndroidEmulatorService`, `adbLocator`, `adbClient`, `uiHierarchy`, `screenCapture`, `androidActions`), paths, preferences, and `android.*` IPC routes with unit tests.
2. **Phase 2 — AI SDK tools & Agent MCP server**: Implement `AndroidTools.ts`, `androidMcpServer.ts`, `builtinToolPolicyRegistry.ts` approval entries, and runtime mounting (`buildAgentParams.ts`, `agentMcpServers.ts`, `builtinAgentCapabilities.ts`) with policy and adapter tests.
3. **Phase 3 — Embedded Right-Pane UI & Settings**: Implement `AndroidEmulatorPane`, `TopicRightPane` / `AgentRightPane` slot integration, `AndroidEmulatorSettings`, `BuiltinToolsField` group entry, and i18n keys (`pnpm i18n:sync`), plus renderer component tests.

## Alternatives considered

- **Expose Android control only via `AutomationReplService` (`js` REPL)**: Rejected as the sole interface because structured tool calls (`android_observe` / `android_act` / `android_app`) work reliably across every Chat model and Agent runtime without requiring models to learn custom QuickJS wrapper APIs, while preserving clean per-action approval boundaries (`install_apk`, `android_shell`) in `builtinToolPolicyRegistry.ts`.
- **Bundle a full Android emulator / QEMU image inside Cherry Studio**: Rejected due to multi-gigabyte binary size, platform virtualization drivers (HAXM/WHPX/KVM), and licensing constraints; instead, Cherry manages lightweight `platform-tools` (`adb`) on demand and connects seamlessly to official AVDs, third-party emulators, or Docker/Redroid remote ADB targets.
- **External window only (no embedded screen pane)**: Rejected because users asked to operate the emulator and install apps directly inside Chat and Agent sessions; embedding the interactive screen in `TopicRightPane` and `AgentRightPane` matches Cherry Studio's built-in browser experience.
- **Require `scrcpy-server` from day one**: Deferred as an optional performance upgrade; starting with ADB `screencap` adaptive polling avoids extra binary bundling and protocol complexity in v1 while keeping the stream transport interface behind `screenCapture.ts` so `scrcpy` can be added cleanly later.

## Acceptance criteria

- AC1 — `AndroidEmulatorService` discovers local ADB devices/AVDs, connects/disconnects validated remote `host:port` ADB endpoints, and resolves `adb` across Settings override, `ANDROID_HOME`/`PATH`, and `BinaryManager`-installed `platform-tools` without shell interpolation. (verification: unit)
- AC2 — `android_observe` returns a bounded `uiautomator` accessibility tree (prefixed with untrusted-data framing) and device screenshot, and `android_act` / `android_app` / `android_app_mutate` / `android_shell` execute serialized per-device actions with invalidation of stale `elementId` refs on failure or device change. (verification: unit)
- AC3 — Both Chat (`AiService` AI SDK tools) and Agent sessions (`CHERRY_MCP_SERVER.ANDROID` in `agentMcpServers.ts`) expose Android tools when enabled by preferences and agent tool-group settings, and keep them unmounted when disabled or channel-linked. (verification: unit)
- AC4 — High-risk mutations (`install_apk`, `uninstall`, `push_file`, `android_shell`) require interactive user approval in ordinary permission modes (`'required'`), while user **Stop Agent Control** immediately aborts and blocks active AI control on that device. (verification: unit)
- AC5 — Both `TopicRightPane` (Chat) and `AgentRightPane` (Agent) render an interactive `AndroidEmulatorPane` supporting live frame updates, coordinate-mapped tap/swipe, text/key input, drag-and-drop APK install, app management, and device/remote connection controls, with automatic stream pause when hidden. (verification: renderer)
- AC6 — `Settings > Android Emulator` and `BuiltinToolsField` expose environment diagnostics, `platform-tools` installation, SDK/ADB path settings, remote ADB endpoint management, and the master agent-control toggle with fully translated `i18next` strings. (verification: renderer and Electron)

## Risks

- **Frame rate and latency under `adb exec-out screencap`**: Polling PNG/JPEG screenshots over ADB typically achieves 4–12 fps depending on device resolution and USB/TCP bandwidth; scaling/compression parameters must be bounded to keep IPC and UI responsive, with a future path to `scrcpy` H264/WebCodecs streaming if higher FPS is needed.
- **Non-ASCII text input on Android**: `adb shell input text` natively handles ASCII reliably while Unicode/CJK characters often require `ADBKeyboard` or clipboard-paste workarounds; v1 must handle ASCII directly and surface clear fallback behavior or clipboard injection for Unicode text.
- **`uiautomator dump` failures on certain apps**: Apps with `FLAG_SECURE`, rapidly animating video/games, or WebViews may return empty or delayed UI trees; `android_observe` must degrade gracefully to screenshot-only observation with explicit diagnostics so vision-capable models can fall back to pixel coordinates.
- **Cross-platform binary and emulator quirks**: Third-party Windows/macOS emulators bind non-standard localhost ADB ports (e.g., `127.0.0.1:7555`, `5555`, `16384`) and Docker Redroid runs primarily on Linux/WSL2; common port hints and clear remote `host:port` configuration mitigate discovery gaps without hardcoding vendor-only assumptions.
