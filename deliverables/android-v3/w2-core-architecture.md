# Android 子系统：基础架构与设备生命周期深化方案（W2）

**日期**：2026-12-07
**范围**：主进程服务拆分、设备/会话状态机、IPC 契约、定时器与 AbortController 生命周期、多设备/多窗口互斥与公平性。
**非范围**：UI 视觉、输入手势手感、编解码性能优化（沿用调研文档 §10/§11 已落地的 scrcpy H.264 + control socket 链路）。
**约束**：本方案只做设计，不改仓库既有文件；所有切分均可单独合入并跑通现有 E2E。

证据口径：行号均来自当前主干工作区 `D:\code\cherry-studio`，引用格式为 `文件:行号`。

---

## 0. 结论与 Top-5 改动

1. **把 1671 行的 `AndroidEmulatorService` 按既有 feature 目录边界瘦身为门面**：状态/租约/流/控制/开机巡检/环境设置分别下沉到 `device/`、`control/`、`stream/`、`env/` 子控制器，facade 只做生命周期持有与转发；预期收益：god object 单文件降至 ~250 行，各子控制器可独立单测，IPC handler 与 AI/MCP 消费者零改动。
2. **新增设备级状态机（offline/starting/ready/streaming/busy/error）替代现在只有 `StreamSession.mode` 的隐式状态**，状态经 `Emitter` 内部流转、以 `android.device_state` 事件广播；预期收益：多面板/AI/MCP 三类消费者能看到同一台设备的占用与健康状态，不再靠 adb 实时枚举猜状态（对应调研文档 §3 P2 行，`docs/dev/android-mirroring-research.md:67`）。
3. **把现有"per-device Mutex + viewers Set"升级为租约控制器**：面板观众持共享读租约，agent/MCP/宏/录制持独占租约，带 TTL、续约与 FIFO 排队；预期收益：多窗口同看一台不重复建流，两个 agent 不会同时写同一台设备，僵死命令不再永久锁死设备。
4. **定时器与 AbortController 全部收口到生命周期容器**：boot watcher、帧轮询、等待开机、安装 Promise、scrcpy 会话、独占控制器逐条登记 `registerDisposable`，per-device 统一 AbortController；预期收益：应用退出/崩溃路径下无残留 timer、无未取消的安装任务、无泄漏的 mutex 条目。
5. **补齐 Android 域 IPC 错误码与设备状态契约**：新增 `src/shared/ipc/errors/android.ts`（仿 `ai.ts`），schema 增补 `android.device_state` 事件与租约类型；二进制帧通道保持现有 `Uint8Array` 结构，仅做向后兼容的可选字段增补；预期收益：渲染端可按 code 分支处理离线/占用/禁用，而不是全部落到 `INTERNAL`。

**落地总原则**：三刀纯搬运（行为冻结、公开签名不变）先行，状态机与租约在搬运后的瘦控制器上增量建设；每步可独立回滚。

---

## 1. 现状证据

### 1.1 服务定位与注册

- `src/main/features/android/AndroidEmulatorService.ts:214-216`：
  ```ts
  @Injectable('AndroidEmulatorService')
  @ServicePhase(Phase.WhenReady)
  export class AndroidEmulatorService extends BaseService {
  ```
- 注册位置：`src/main/core/application/serviceRegistry.ts:43`（import）、`:211`（注册进容器）。全仓库仅此一处注册；消费者通过 `application.get('AndroidEmulatorService')` 取单例。
- 服务规模：文件 1671 行；枚举得到 **56 个公开方法** + **25 个私有方法** + **10 个私有字段**（私有清单见 1.2）。
- IPC 转发层：`src/main/ipc/handlers/android.ts:7-119`，50 条路由全部直接转发到该服务；另有 `src/main/ipc/handlers/androidStorage.ts:43` 走独立 schema 文件 `src/shared/ipc/schemas/androidStorage.ts:40`（说明"按域拆 schema 文件"已有先例）。

### 1.2 私有字段与 Map（`AndroidEmulatorService.ts:217-227`）

```ts
private readonly deviceMutexes = new Map<string, Mutex>()          // :217  per-device 互斥锁，永不清理
private readonly snapshots = new Map<string, DeviceSnapshot>()     // :218  最近一次 UI 快照（坐标换算用）
private readonly controls = new Map<string, DeviceControlRecord>()  // :219  agent 占用记录
private readonly streams = new Map<string, StreamSession>()         // :220  投屏会话
private readonly bootWatchers = new Map<string, ReturnType<typeof setTimeout>>() // :221 后台开机巡检
private installPromise: Promise<...> | null = null                  // :222  platform-tools 安装去重
private cmdlineInstallPromise: Promise<...> | null = null            // :223-224 cmdline-tools 安装去重
private readonly mediaManager = new AndroidMediaManager()           // :225 录制/推流
private setupPromise: Promise<...> | null = null                    // :226 一键环境设置去重
private destroyed = false                                           // :227 手动关停标志（BaseService 已有 isDestroyed）
```

现状缺口：
- `deviceMutexes` 条目随 deviceId 只增不减，设备断开后锁对象仍留在 Map 里（`:258-265`）。
- `destroyed` 是手写标志，与 `BaseService.isDestroyed`（`src/main/core/lifecycle/BaseService.ts:87-89`）重复。
- 三个安装 Promise 没有取消路径：`onDestroy`（`:238-256`）不中止在途安装。

### 1.3 会话与控制记录类型

`StreamSession`（`AndroidEmulatorService.ts:152-165`）：

```ts
interface StreamSession {
  deviceId: string
  viewers: Set<string>
  intervalMs: number
  timer?: ReturnType<typeof setTimeout>
  inFlight: boolean
  stopped: boolean
  failures: number
  /** `starting` until the scrcpy transport either comes up (`video`) or gives up (`snapshot`). */
  mode: 'starting' | 'video' | 'snapshot'
  video?: ScrcpyVideoSession
  deviceSize?: { width: number; height: number }
}
```

`DeviceControlRecord`（`:144-150`）：`deviceId / ownerId / label / status: 'active'|'stopped' / abort: AbortController`。
`DeviceSnapshot`（`:135-142`）：`snapshotId / elements: Map / deviceWidth/Height / imageWidth/Height`。

注意：**设备本身没有状态记录**。设备健康只来自 adb 枚举的 `state` 字段（`src/shared/ipc/schemas/android.ts:26`：`'device'|'offline'|'unauthorized'|'unknown'`），开机完成靠 `getprop sys.boot_completed` 临时探一次（`AndroidEmulatorService.ts:680-692`），不落库、不广播状态变化。

### 1.4 方法分组（按行号归并，对应现状职责）

| 职责组 | 行号区间 | 代表方法 |
| --- | --- | --- |
| 环境/SDK/AVD 管理 | `:277-510` | `getEnvironmentStatus`、`installCmdlineTools`、`listSdkPackages`、`installSdkPackages`、`createAvd`、`deleteAvd`、`setupEnvironment`、`installPlatformTools` |
| 设备枚举与匹配 | `:512-584` | `listDevicesAndAvds`、`matchRunningAvds` |
| 开机/停机/远端连接 | `:598-817` | `startAvd`、`waitForAvdDevice`、`isDeviceBooted`、`waitForDeviceBoot`、`watchAvdBoot`、`scheduleBootWatch`、`stopEmulator`、`connectRemote`、`disconnectRemote` |
| agent 控制占用 | `:819-903` | `getControls`、`stopAgentControl`、`resumeAgentControl`、`stopAllAgentControls`、`assertAgentControlAllowed` |
| 观察/动作/应用管理/Shell（agent 路径） | `:905-1126` | `resolveTargetDeviceId`、`observeDevice`、`actOnDevice`、`manageApp`、`runShell`、`resolveCoordinates`、`resolveSwipeCoordinates` |
| 应用 Direct（面板路径） | `:1130-1194` | `listPackagesDirect` … `uninstallAppDirect` |
| 输入 Direct + 宏 | `:1196-1332` | `sendTapDirect`/`sendLongPressDirect`/`sendSwipeDirect`/`sendTextDirect`/`sendKeyDirect`、`controlSession`、`executeMacroSteps`、`runMacro`、`runMacroDirect` |
| 录制/直播/媒体 | `:1334-1366` | `saveScreenshotDirect`、`startRecordingDirect`、`stopRecordingDirect`、`startLiveStreamDirect`、`stopLiveStreamDirect`、`getMediaStatusDirect` |
| 硬件模拟/共享文件 | `:1368-1448` | `setGpsDirect`、`setBatteryDirect`、`resetBatteryDirect`、`setNetworkProfileDirect`、`setHttpProxyDirect`、`setSensorDirect`、`syncClipboardDirect`、`listSharedFilesDirect`、`pushSharedFileDirect`、`pullSharedFileDirect` |
| 截图 | `:1450-1467` | `captureScreenshotDirect` |
| 投屏会话 | `:1469-1663` | `startStream`、`startVideoStream`、`broadcastSeedFrame`、`fallBackToSnapshot`、`stopStream`、`stopDeviceStream`、`scheduleNextFrame`、`captureAndBroadcastFrame` |
| MCP 出口 | `:1665-1670` | `createMcpEndpoint` |

### 1.5 已有纯函数/会话模块（拆分时不动实现，只改归属）

| 目录 | 文件 | 行数 | 导出职责 |
| --- | --- | --- | --- |
| `adb/` | `adbClient.ts` | 214 | `execBinaryText`/`execBinaryBuffer`/`buildEmulatorLaunchArgs`/`spawnDetachedEmulator`/解析器 |
| `adb/` | `adbLocator.ts` | 294 | `resolveAndroidBinaries`/`installManagedPlatformTools` |
| `sdk/` | `sdkManager.ts` | 424 | JDK/cmdline-tools/SDK 包/AVD 增删与环境变量 |
| `actions/` | `androidActions.ts` | 357 | 输入注入、应用管理、文件推拉、shell |
| `observation/` | `screenCapture.ts` | 170 | `captureScreenFrame`、裸像素解析 |
| `observation/` | `uiHierarchy.ts` | 226 | `dumpUiHierarchy`、XML 解析 |
| `hardware/` | `virtualHardware.ts` | 220 | GPS/电池/网络/代理/传感器/剪贴板/共享目录 |
| `media/` | `mediaManager.ts` | 188 | `AndroidMediaManager`：录制、RTMP 直播、截图落盘（内部 `recordings`/`liveStreams` 两个 Map，`:28-29`） |
| `stream/` | `scrcpyVideoSession.ts` | 340 | `ScrcpyVideoSession`：H.264 会话 + control socket |
| `mcp/` | `androidMcpServer.ts` | 220 | `createAndroidMcpServer(service, owner)`，工具回调直调服务方法 |
| `storage/` | `diskSpace.ts` | 77 | `probeAndroidStorage`（已独立成 IPC 域） |

### 1.6 IPC schema 现状（`src/shared/ipc/schemas/android.ts`，591 行）

**事件**（`AndroidEventSchemas`，`:175-188`）：

| 事件名 | 载荷类型 | 行号 |
| --- | --- | --- |
| `android.frame` | `AndroidFrame`（base64 JPEG/PNG 兜底帧） | `:176`，schema `:121-129` |
| `android.video_packet` | `AndroidVideoPacket`（二进制） | `:178`，schema `:138-146` |
| `android.stream_mode` | `AndroidStreamMode`（`video`/`snapshot` + 宽高） | `:179`，schema `:152-158` |
| `android.devices_changed` | `{ devices: AndroidDeviceInfo[]; avds: AndroidAvdInfo[] }` | `:180-183` |
| `android.controls_changed` | `AndroidControlState[]` | `:184`，schema `:160-166` |
| `android.setup_progress` | `AndroidSetupProgress` | `:185`，schema `:168-173` |
| `android.pane.open_requested` | `{ deviceId: string \| null }` | `:187` |

**二进制帧形状**（`:138-146`）：

```ts
export const androidVideoPacketSchema = z.object({
  deviceId: z.string().min(1),
  kind: z.enum(['config', 'data']),
  keyframe: z.boolean(),
  pts: z.number().nonnegative(),
  data: z.custom<Uint8Array>((value) => value instanceof Uint8Array)
})
```

**路由**：`androidRequestSchemas`（`:193-591`）共 50 条，命名统一 `android.<verb>_<noun>` snake_case；输入多用 `z.strictObject`；`deviceIdInput` 公共片段在 `:190`。
**现状缺口**：
- 没有设备状态事件/租约事件；`controls_changed` 只表达 agent 锁，不表达流占用、独占操作、健康状态。
- 二进制帧无会话序号/纪元号：断线重连后渲染端无法区分"新会话的旧帧"与"上一会话残留帧"（现状靠 `stream_mode` 切换兜底，`AndroidEmulatorService.ts:1523-1531`）。
- **无 Android 域错误码**。框架码只有 `ROUTE_NOT_FOUND / VALIDATION_FAILED / FORBIDDEN_SENDER / INTERNAL`（`src/shared/ipc/errors/IpcError.ts:26-35`）；服务内所有 `throw new Error(...)` 经 `IpcError.from` 归一为 `INTERNAL`（`IpcError.ts:83-87`）。现有测试只断言了 `VALIDATION_FAILED`（`__tests__/AndroidEmulatorService.test.ts:227-229`）。
- **无协议版本字段**：schema 之间靠 zod 类型隐式对齐；后续增补只能做可选字段，不能改既有字段形状。
- 跨进程类型已全部在 `src/shared`（符合 CLAUDE.md「Cross-process types belong in `src/shared/`」），本方案继续遵守。

### 1.7 三类消费者现状

| 消费者 | 位置 | 取用方式 |
| --- | --- | --- |
| 渲染端面板 | `src/renderer/hooks/android/useAndroidEmulator.ts:28`（`viewerId = useId()`）、`:95/:104/:108/:112/:133/:135`；`useAndroidVideoSurface.ts:229` | IPC request + `useIpcOn` 订阅事件 |
| AI 工具 | `src/main/ai/tools/adapters/aiSdk/builtin/AndroidTools.ts:71,119,139,169,185,201` | `application.get('AndroidEmulatorService')` 直调 |
| MCP | `src/main/features/android/mcp/androidMcpServer.ts:34,120,142,144,159,176,194,211,212`；`src/main/ai/runtime/agentMcpServers.ts:119-127` | `createMcpEndpoint(owner)` → `createAndroidMcpServer(this, owner)` |

### 1.8 定时器与清理面盘点

| 资源 | 创建点 | 清理点 | 风险 |
| --- | --- | --- | --- |
| `withTimeout` 计时 | `:112-127` | settle 后 `clearTimeout` | 超时 reject 后底层 Promise 仍在跑，无 abort 联动 |
| 等待开机轮询 timer（1.5 s / 2 s） | `:665`、`:698` | 循环退出即不再调度 | inline `setTimeout` 未登记、未 `unref`、未挂 AbortSignal；signal abort 后在途 timer 空转 |
| boot watcher 递归 timer | `:745-751`（`scheduleBootWatch`，`unref`） | `onDestroy` `:241-244`；同 AVD 复看先清旧 timer `:705-706` | 非 interval 注册；destroy 外没有按 device/avd 单独取消入口 |
| 帧轮询 timer | `:1626-1633`（`unref`） | `stopDeviceStream :1615-1624`；`onDestroy :245-250` | 会话重建时旧 timer 依赖 `stopped` 标志兜底 |
| 宏 wait 步 timer + abort 监听 | `:1286-1297` | 正常结束 `removeEventListener`；abort 时 `onAbort` 清 timer | 已显式解绑（测试 `:443-452` 盯防），模式可复用 |
| 安装/设置 Promise | `:222-226` | `.finally` 置空 | destroy 不取消；回调内靠 `destroyed` 标志挡广播 |
| agent 控制 AbortController | `:897` 等 | `onDestroy :251-254` 统一 abort；`stopAgentControl :836` | 记录 Map 退出时才清 |
| scrcpy 会话 | `:1501` | `onDestroy :248` `void session.video.stop()`；`stopDeviceStream :1622` | destroy 路径不 `await` stop；设备端 jar/进程在硬崩溃后无主进程清理（调研 §7.5，`android-mirroring-research.md:101`） |
| Preference 订阅 | `onInit :231-235` | 已 `registerDisposable` | 合规样板 |

### 1.9 互斥与公平性现状

- 锁粒度：`getMutex(deviceId)`（`:258-265`），每台设备一把 `async-mutex` 的 `Mutex`；观察、动作、应用管理、shell、宏、截图全部排队在同一把锁后（如 `:925`、`:991`、`:1087`、`:1121`、`:1315`、`:1456`）。
- 快路径绕过：scrcpy control socket 命中时不取锁（`:1196-1245`，注释 `:1247-1250`）；未命中回落 `adb shell input` 仍进锁队列。
- 缺口：
  1. 锁无 TTL/租约语义：一条僵死 adb 命令会把该设备后续所有调用无限期堵住。
  2. 读（observe/截图）与写（tap/install/宏）同一队列，无优先级。
  3. 队列不记录消费者身份：面板、agent、MCP 互相不可见，无法做占用提示或抢占。
  4. `deviceMutexes` 条目不回收（见 1.2）。

---

## 2. 目标设计

### 2.1 目标模块图

```
src/main/features/android/
├── AndroidEmulatorService.ts        # 瘦门面（保留 @Injectable WhenReady 单例）
│                                     # 持有子控制器实例、转发公开方法、聚合 onDestroy 清理
├── device/
│   ├── DeviceRegistry.ts             # 设备记录 + 状态机 reducer + Emitter<DeviceStateEvent>
│   ├── DeviceLeaseController.ts      # 读/独占租约、FIFO 排队、TTL 与续约
│   └── BootWatcher.ts                 # waitForAvdDevice / waitForDeviceBoot / watchAvdBoot / scheduleBootWatch
├── control/
│   └── AgentControlRegistry.ts       # controls Map、assertAgentControlAllowed、stop/resume/stopAll
├── stream/
│   ├── StreamController.ts            # streams Map、StreamSession、帧调度、回落、重连
│   └── ScrcpyVideoSession.ts         # 既有，不动
├── env/
│   └── EnvironmentSetupController.ts  # 三个安装/设置 Promise 的编排与去重
├── adb/  sdk/  actions/  observation/  hardware/  media/  mcp/  storage/   # 既有纯函数/会话模块，不反向依赖控制器
```

**依赖方向（单向，禁止反向）**：

```
IPC handlers (main/ipc/handlers/android.ts)
        │  application.get('AndroidEmulatorService')
        ▼
AndroidEmulatorService（门面 / 生命周期归属）
   ├── DeviceRegistry ── Emitter（进程内事件，不新造总线）
   │      ├── DeviceLeaseController ── Mutex(async-mutex)
   │      └── BootWatcher ── adb/adbClient, adb/adbLocator
   ├── StreamController ── stream/ScrcpyVideoSession, observation/screenCapture
   ├── AgentControlRegistry
   ├── EnvironmentSetupController ── sdk/sdkManager, adb/adbLocator
   └── mcp/ 仍经门面公开方法拿 service 引用
纯函数模块：adb · sdk · actions · observation · hardware · media · storage
            （只接收参数，不 import 任何控制器/门面）
```

**单例与生命周期归属**：
- 全子系统仍只有 `AndroidEmulatorService` 一个 `@Injectable` 服务在 `serviceRegistry.ts:211` 注册；子控制器是门面在 `onInit`/构造期 new 出来的普通类，随门面 `onDestroy` 统一释放。
- 设备级资源（记录、租约、watcher、会话、AbortController）生命周期挂在 `DeviceRegistry` 上；全局资源（mediaManager、安装编排）挂在门面或 `EnvironmentSetupController`。
- 进程内通信复用既有 `Emitter<T>` / `Event<T>`（`src/main/core/lifecycle/event.ts:58-118`），**不新造事件总线**；跨进程通信仍走 `IpcApiService.broadcast`（现有模式，`AndroidEmulatorService.ts:589` 等）。

### 2.2 设备状态机

状态集合：`offline · starting · ready · streaming · busy · error`。

- `ready` 即空闲（idle）：设备在线、开机完成、无流、无独占租约。
- `streaming`：有面板观众（共享读租约），可叠加独占租约进入 `busy`。
- `busy`：独占租约在握（agent 控制 / 宏 / 安装 / 录制 / 推流）。
- `error`：连续探测失败但记录尚存；恢复探测成功回 `ready`，设备消失回 `offline`。

```
                discovered / startAvd
        offline ───────────────────────▶ starting
          ▲                                │ boot_completed
          │ device gone                    ▼
          │                            ready (idle)
          │                          ╱        ╲
          │          viewer_joined  ╱          ╲  lease_acquired(control/exclusive)
          │                        ▼            ▼
          │                    streaming ───▶ busy
          │                        │  ◀─── lease_released
          └────────────────────────┘
   any state ── probe_failed(≥N) ──▶ error ── probe_ok ──▶ ready
```

迁移规则要点：
- `starting → ready`：`sys.boot_completed=1`（沿用 `:680-692` 判定）。
- `ready ⇄ streaming`：观众集合从空→非空 / 非空→空（沿用 `startStream/stopStream` 的 viewers 语义，`:1469-1488`、`:1603-1613`）。
- `ready|streaming → busy`：独占租约获取成功；`busy → ready|streaming`：租约释放（看观众集合决定回落目标）。
- `→ error`：帧采集/控制命令连续失败达阈值（沿用 `MAX_STREAM_FAILURES = 20`，`:103`）或 adb `state` 非 `device`；`error → ready`：一次探测成功；`error → offline`：设备从枚举消失。
- 状态变更经 `DeviceRegistry` 的 `Emitter<DeviceStateEvent>` .fire，门面监听后广播 `android.device_state`；同一进程内 AI/MCP 也可直接订阅 registry 事件，不必再走 IPC。

### 2.3 租约与多消费者模型

| 租约类型 | 持有方 | 互斥性 | 现有对应物 |
| --- | --- | --- | --- |
| 读租约 `observe` | 面板 viewerId（多份共享） | 读者之间共享；不阻塞其他读者 | `StreamSession.viewers: Set`（`:154`） |
| 控制租约 `control` | agent / MCP 会话 | 独占：同一设备同时只认一个 holder；第二个 holder 排队或拒绝 | `controls: Map` + `assertAgentControlAllowed`（`:875-903`） |
| 独占租约 `exclusive` | 宏、安装、录制、推流等长操作 | 独占；与 `control` 互斥 | 现状靠 per-device Mutex 隐式串行 |

租约记录：`leaseId / consumer{id, kind: 'panel'|'agent'|'mcp', label} / intent / acquiredAt / ttlMs / 续约截止 / AbortSignal`。
规则：
- FIFO 排队：同一设备独占请求进队列，先到先得；读者不被稳态独占长期阻塞（短读操作在独占间隙穿插，队列按两把车道管理：读者车道、独占车道）。
- TTL + 续约：租约带 `ttlMs`；消费者在途操作通过 signal 续约；超时未续约由看门狗释放并把设备退回 `ready/streaming`。
- 抢占与释放：用户停 agent（现有 `stopAgentControl`）等价于强制释放控制租约；消费者 abort（窗口关闭、会话取消）联动 AbortController 释放租约。
- 租约状态随 `android.device_state` 广播 `lease` 片段，面板可展示"AI 正在操作"。

### 2.4 断线重连（增量，不重写链路）

现状：scrcpy 起不来或中途退出只做一次 `fallBackToSnapshot`（`:1587-1601`）；帧失败 20 次直接 `stopDeviceStream`（`:1648-1655`）。

目标：
- 流会话记录 `reconnectAttempts`；视频通道 `onFailure` 后先按指数退避（如 1s → 2s → 4s，上限 K=3）尝试重开 `ScrcpyVideoSession`，重开失败再回落快照轮询；快照通道按现有失败阈值停流。
- 设备级看门狗复用 boot watcher 同款轮询节奏：`error` 状态下周期探测，恢复后自动清 `failures`。
- 重连成功后在 `android.stream_mode` / `android.device_state` 里带新的会话纪元号，渲染端据此丢弃旧会话帧（见 2.5）。

### 2.5 IPC 契约增补（全部向后兼容）

新增事件（登记进 `AndroidEventSchemas`，schema 写在 `src/shared/ipc/schemas/android.ts`）：

```ts
'android.device_state': {
  deviceId: string
  state: 'offline' | 'starting' | 'ready' | 'streaming' | 'busy' | 'error'
  lease?: { ownerId: string; kind: 'panel' | 'agent' | 'mcp'; label: string }
  viewers: number
  reason?: string
  updatedAt: number
}
```

二进制帧增补可选字段（不改既有必填项）：`epoch: number`（会话纪元，重连 +1）、`seq: number`（会话内递增序号）。
新增域错误码文件 `src/shared/ipc/errors/android.ts`，仿 `src/shared/ipc/errors/ai.ts:13-15` 的 `as const` 模式：

| code | 触发场景 |
| --- | --- |
| `ANDROID_DEVICE_NOT_FOUND` | 指定 deviceId 不在枚举列表 |
| `ANDROID_DEVICE_OFFLINE` | 设备非 `device` 状态/探测失败 |
| `ANDROID_DEVICE_BUSY` | 独占租约被他人持有且排队超时 |
| `ANDROID_CONTROL_DISABLED` | 设置关闭 agent 控制（现状 `:877-880`） |
| `ANDROID_CONTROL_STOPPED` | 用户已停该设备 AI 控制（现状 `:882-886`） |
| `ANDROID_BOOT_TIMEOUT` | 等待 `boot_completed` 超时 |
| `ANDROID_ADB_MISSING` | 未解析到 adb（现状 `:267-275`） |

命名保持 `android.<verb>_<noun>`；新路由如需引入，一律先在 shared schema 声明再挂 handler。

### 2.6 事件流时序（以面板打开 + agent 观察为例）

```
Renderer(hook)            Facade/Registry            Stream/Lease            IPC
   │ start_stream ───────▶│                          │                       │
   │                      │ acquire 读租约 ─────────▶│ viewers+1             │
   │                      │ state: ready→streaming ───────────────────────▶ device_state
   │                      │                          │ open scrcpy ──────▶ stream_mode=video
   │                      │                          │ video_packet ───────▶
   │ observe(agent) ─────▶│ acquire 控制租约 ───────▶│ state: →busy ───────▶ device_state(lease)
   │                      │ 观察/动作经租约内 Mutex 串行 │                       │
   │ agent abort/stop ───▶│ 释放租约 ───────────────▶│ state: →streaming ───▶ device_state
   │ stop_stream ───────▶│ 释放读租约 ────────────▶│ viewers=0 → 停流 ───▶ stream_mode/device_state
```

---

## 3. 拆分与改动清单

行数为估算（新增代码含空行与注释）；"依赖工作流"指合入前必须跑的定向检查。

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `device/BootWatcher.ts` | 新增 | 搬入 `waitForAvdDevice`/`waitForDeviceBoot`/`isDeviceBooted`/`findNewEmulator`/`watchAvdBoot`/`scheduleBootWatch`（`:657-751`）；持有自己的 AbortController；timer 经门面 `registerDisposable` 登记 | ~180 | `pnpm test:main` 跑 `__tests__/AndroidEmulatorService.test.ts` 开机相关 5 个用例 |
| `control/AgentControlRegistry.ts` | 新增 | 搬入 `controls` Map、`getControls`/`stopAgentControl`/`resumeAgentControl`/`stopAllAgentControls`/`assertAgentControlAllowed`/`broadcastControlsChanged`（`:819-903`）；门面保留同名公开方法转发 | ~150 | 跑控制锁定 2 个用例（`test:193-207`）+ `androidAiIntegration.test.ts` |
| `stream/StreamController.ts` | 新增 | 搬入 `streams` Map、`startStream`/`stopStream`/`startVideoStream`/`broadcastSeedFrame`/`fallBackToSnapshot`/`stopDeviceStream`/`scheduleNextFrame`/`captureAndBroadcastFrame`（`:1469-1663`）；行为冻结 | ~330 | 跑 stream transport 3 例 + control fast path 4 例（`test:454-628`） |
| `device/DeviceRegistry.ts` | 新增 | 设备记录、reducer（2.2）、`Emitter<DeviceStateEvent>`、看门狗探测、设备消失回收 mutex/snapshot 条目 | ~220 | 新增 reducer 单测；现有用例保持绿 |
| `device/DeviceLeaseController.ts` | 新增 | 读/独占租约、FIFO 双车道排队、TTL 续约与超时释放、AbortSignal 联动；内部封装 per-device `Mutex` | ~200 | 新增租约单测；现有直调路径行为不变 |
| `env/EnvironmentSetupController.ts` | 新增（P2） | 搬入 `installPromise`/`cmdlineInstallPromise`/`setupPromise` 编排（`:304-510` 相关段）与进度广播 | ~180 | 跑 setupEnvironment 用例（`test:235-288`） |
| `AndroidEmulatorService.ts` | 修改 | 瘦身为门面：持有上述控制器、转发 56 个公开方法、`onDestroy` 聚合释放；删除重复的 `destroyed` 手写标志 | 1671 → ~250 | 全量定向：两个测试文件 + handler 契约测试 |
| `src/shared/ipc/schemas/android.ts` | 修改 | 增补 `android.device_state` 事件 schema；`AndroidVideoPacket` 增补可选 `epoch`/`seq`；租约片段类型 | +60 | `pnpm test:shared`；typecheck |
| `src/shared/ipc/errors/android.ts` | 新增 | 7 个域错误码常量（2.5），模式仿 `ai.ts` | ~70 | typecheck；handler 抛错点逐步替换 |
| `src/main/ipc/handlers/android.ts` | 修改（渐进） | 域错误码在门面方法抛出点透传 `IpcError`；不改路由形状 | 小步，每步 ≤10 行 | 路由契约测试保持绿 |
| `device/deviceState.ts` | 新增 | reducer 纯函数与类型（§4 段一），无 IPC/无定时器依赖，便于表驱动单测 | ~80 | 单测 |
| `stream/ScrcpyVideoSession.ts` | 不动 | 协议/会话实现沿用现状；仅由 `StreamController` 持有 | 0 | — |
| `adb/ sdk/ actions/ observation/ hardware/ media/ mcp/ storage/` | 不动 | 纯函数与既有会话模块不迁移 | 0 | — |

**三刀落地顺序（每刀可单独合入、可单独回滚）**：

1. **刀 1：BootWatcher 提取**。纯私有方法 + `bootWatchers` Map 搬家，公开签名零变化；fake-timer 测试照旧。风险最低，先建立"门面转发 + 子控制器"的样板。
2. **刀 2：AgentControlRegistry 提取**。`controls` Map 与锁定规则搬家，`getControls/stopAgentControl/resumeAgentControl` 门面转发；对应测试集中、边界清晰。
3. **刀 3：StreamController 提取**。投屏会话与帧调度搬家，`startStream/stopStream` 签名不变；此刀体量最大但全部是内部状态搬迁，行为冻结后再在其上加重连与状态上报。

> 状态机、租约、重连属于建设型改动，排在三刀搬运之后；`EnvironmentSetupController` 排 P2。

---

## 4. 关键代码骨架

### 4.1 设备状态机 reducer（纯函数，可表驱动单测）

```ts
export type DeviceState = 'offline' | 'starting' | 'ready' | 'streaming' | 'busy' | 'error'
export type DeviceEvent =
  | { type: 'discovered' }
  | { type: 'boot_completed' }
  | { type: 'viewer_joined' }
  | { type: 'viewer_left' }
  | { type: 'lease_acquired' }
  | { type: 'lease_released' }
  | { type: 'probe_failed'; reason: string }
  | { type: 'probe_ok' }

export interface DeviceRecord {
  deviceId: string
  state: DeviceState
  viewers: number
  failures: number
  lastError?: string
  updatedAt: number
}

export function reduceDeviceState(prev: DeviceRecord, event: DeviceEvent): DeviceRecord {
  const next: DeviceRecord = { ...prev, updatedAt: Date.now() }
  switch (event.type) {
    case 'discovered':
      if (prev.state === 'offline') next.state = 'starting'
      break
    case 'boot_completed':
      next.state = prev.viewers > 0 ? 'streaming' : 'ready'
      next.failures = 0
      next.lastError = undefined
      break
    case 'viewer_joined':
      next.viewers += 1
      if (prev.state === 'ready') next.state = 'streaming'
      break
    case 'viewer_left':
      next.viewers = Math.max(0, prev.viewers - 1)
      if (next.viewers === 0 && prev.state === 'streaming') next.state = 'ready'
      break
    case 'lease_acquired':
      next.state = 'busy'
      break
    case 'lease_released':
      next.state = prev.viewers > 0 ? 'streaming' : 'ready'
      break
    case 'probe_failed':
      next.failures += 1
      next.lastError = event.reason
      if (next.failures >= 20) next.state = 'error'
      break
    case 'probe_ok':
      next.failures = 0
      next.lastError = undefined
      next.state = prev.viewers > 0 ? 'streaming' : 'ready'
      break
  }
  return next
}
```

### 4.2 租约控制器（独占租约 + FIFO + TTL）

```ts
import { randomUUID } from 'node:crypto'
import { Mutex } from 'async-mutex'
import { toDisposable, type Disposable } from '@main/core/lifecycle'
export type ConsumerKind = 'panel' | 'agent' | 'mcp'
export type LeaseIntent = 'observe' | 'control' | 'exclusive'
export interface LeaseConsumer { id: string; kind: ConsumerKind; label: string }
export interface Lease {
  leaseId: string; deviceId: string; consumer: LeaseConsumer
  intent: LeaseIntent; acquiredAt: number; renewDeadline: number; signal: AbortSignal
}
const TTL_MS = 30_000

export class DeviceLeaseController {
  private readonly leases = new Map<string, Lease>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly mutexes = new Map<string, Mutex>()
  private disposables: Disposable[] = []

  private mutex(deviceId: string): Mutex {
    const m = this.mutexes.get(deviceId) ?? new Mutex()
    this.mutexes.set(deviceId, m)
    return m
  }

  async acquire(deviceId: string, consumer: LeaseConsumer, intent: LeaseIntent): Promise<Lease> {
    const release = await this.mutex(deviceId).acquire()
    const prior = [...this.leases.values()].find((l) => l.deviceId === deviceId)
    if (prior && intent !== 'observe' && prior.intent !== 'observe') {
      release()
      throw new Error('ANDROID_DEVICE_BUSY')
    }
    const controller = new AbortController()
    const lease: Lease = {
      leaseId: randomUUID(), deviceId, consumer, intent,
      acquiredAt: Date.now(), renewDeadline: Date.now() + TTL_MS, signal: controller.signal
    }
    this.leases.set(lease.leaseId, lease)
    this.controllers.set(lease.leaseId, controller)
    this.disposables.push(toDisposable(() => this.release(lease.leaseId)))
    release()
    return lease
  }

  renew(leaseId: string): void {
    const lease = this.leases.get(leaseId)
    if (lease) lease.renewDeadline = Date.now() + TTL_MS
  }

  release(leaseId: string): void {
    this.controllers.get(leaseId)?.abort()
    this.controllers.delete(leaseId)
    this.leases.delete(leaseId)
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose())
    this.leases.clear(); this.controllers.clear(); this.mutexes.clear()
  }
}
```

> 注：4.2 骨架仅表达租约数据结构与互斥轮廓；FIFO 车道、看门狗超时释放、与 `AgentControlRegistry` 的衔接在实现阶段补全，不影响本次评审口径。

---

## 5. 复用与依赖

| 复用项 | 来源 | 用途 |
| --- | --- | --- |
| `BaseService` / `@Injectable` / `@ServicePhase` | `src/main/core/lifecycle`（`BaseService.ts:15`） | 门面仍是唯一注册服务；子控制器不走容器 |
| `registerDisposable` | `BaseService.ts:152-166` | 订阅、timer、AbortController、租约的统一清理登记 |
| `registerInterval` | `BaseService.ts:123-134` | 状态看门狗等周期任务（自动 unref、异常隔离、随停服清理） |
| `Emitter<T>` / `Event<T>` / `Disposable` / `toDisposable` | `src/main/core/lifecycle/event.ts:24-118` | 进程内设备状态事件；**不新造 EventEmitter 总线** |
| `Mutex` | `async-mutex`（现状已 import，`AndroidEmulatorService.ts:3`） | 租约内部串行，不引入第二套锁实现 |
| `loggerService.withContext` | 现状 `:86` | 所有子控制器独立 context 名；禁止 `console.log` |
| `application.getPath('feature.android.*')` | `src/main/core/paths/pathRegistry.ts:363-384` | 所有主进程落盘路径走集中注册；子控制器不自行拼路径、不碰 `os.homedir()` |
| `IpcApiService.broadcast` | 现状 `:589/:830/:1521` 等 | 跨进程事件唯一出口；新事件沿用 |
| `IpcError` / 域错误码模式 | `src/shared/ipc/errors/IpcError.ts:56-88`、`errors/ai.ts:13` | Android 域错误码新建 `errors/android.ts` |
| `PreferenceService.subscribeChange` | 现状 `:232` | agent 控制开关订阅，继续走 `registerDisposable` |
| 既有纯函数模块 | 1.5 表 | 控制器只编排，不重写 adb/sdk/actions/observation/hardware/media 逻辑 |

**明确不做**：不引入新的进程内事件总线；不新建第二套 ADB 协议栈；不把渲染端类型下沉到主进程；不动 `application.getPath` 既有命名空间。

---

## 6. 风险与回滚

### 6.1 对现有 E2E 与单测的影响

- **E2E 回归基线**：视频链路 14 项断言（`android-mirroring-research.md:158`，`video-e2e.mjs`）；输入链路 16 项断言（`:192`，`control-e2e.mjs`）。本方案不改 scrcpy 会话、control socket、坐标换算，两条链路的实测指标（47.6 fps、tap p50 2 ms，`:150/:183`）作为回归基线。
- **现有单测**：`__tests__/AndroidEmulatorService.test.ts` 共 18 个 `it`（观察/锁定/远端连接/setup/启动失败/pendingBoot/headless/bootCompleted/后台 watcher/宏解绑/stream transport 3 例/control fast path 4 例）；`__tests__/androidAiIntegration.test.ts` 3 例。三刀搬运期间这些用例必须保持原样通过——它们锁定的是公开方法契约，不是内部 Map。
- **风险点**：
  1. 搬运时把 `destroyed` 判定、`assertAgentControlAllowed` 的偏好/停控规则漏到子控制器 → 锁定用例（`test:193-207`）会红，可直接定位。
  2. 流会话 viewers/interval 合并语义（`:1486-1487`）搬家时走样 → transport 用例（`:485-544`）会红。
  3. 租约控制器上线初期误拒现有 agent 路径 → `androidAiIntegration.test.ts` 与 MCP 集成覆盖。
- **分步可跑保证**：每刀结束时 `pnpm typecheck` + 定向 `pnpm test:main <对应测试文件>` 绿；schema 改动单独跑 `pnpm test:shared`。文档型改动不触发全量 Vitest（遵循 CLAUDE.md Testing 节）。

### 6.2 回滚策略

- 三刀搬运均为"文件搬家 + 门面转发"，公开方法签名、IPC 路由、事件名/载荷形状全部不变；回滚 = revert 对应 PR，恢复单文件实现。
- 状态机/租约/重连为增量建设：默认关闭新路径（门面仍走旧 Mutex + viewers），新控制器先以旁路订阅方式上线，观察稳定后再切独占；出问题可仅摘除新控制器引用。
- IPC 增补全部为可选字段与新事件/新错误码，旧渲染端不订阅新事件、不识别新 code 时按现有 `INTERNAL` 路径兜底，不破坏向后兼容。

### 6.3 遗留风险（不在本方案闭环内，记录待决策）

- 硬崩溃后设备端 scrcpy jar/进程无主进程清理（调研 §7.5，`:101`）；需要设备侧自愈脚本或下次连接时探测清理，属后续工单。
- 长时（>10 分钟）稳定性、WASM 软解 CPU 占用为既有已知边界（`:160/:194`），本方案不处理。

---

## 7. 验收标准

### 7.1 单测用例清单

**新增**：
1. reducer 表驱动：2.2 全部迁移边（含 `streaming→busy→streaming`、`error→ready`、`error→offline`、读者计数归零回落）。
2. 租约：同设备两个 `control` 请求，后者拒绝 `ANDROID_DEVICE_BUSY`；`observe` 读者之间不互斥；TTL 到期自动释放；消费者 abort 联动释放；租约释放后队列头部获取。
3. BootWatcher：重复注册先清旧 timer；`onDestroy` 后不再调度；abort 后在途等待退出。
4. 重连：视频 `onFailure` 后按退避重开 ≤K 次，失败才回落 snapshot；`error` 状态探测成功清零 `failures`。
5. 生命周期：destroy 后 `deviceMutexes/snapshots/controls/streams/bootWatchers` 全空；无未结清 timer/AbortController；在途安装 Promise 被中止或安全置空。
6. schema：新事件/新错误码 zod 往返；既有 50 条路由输入输出形状不变。

**保持不变（回归）**：现有 18 + 3 个单测用例全部原样通过；`IpcRouter` 契约测试（`test:210-233`）绿。

### 7.2 E2E 断言

- 既有 14 项视频 + 16 项输入断言全部通过；指标不劣化：视频 ≥ 28 fps 量级、tap 端到端 p50 ≤ 3 ms（对照基线 47.6 fps / 2 ms）。
- 新增场景：
  1. 第二个面板窗口订阅同一设备：复用同一 `StreamSession`，不出现第二条 scrcpy 会话；两个窗口都收到帧。
  2. agent 持有控制租约期间，第二个 agent/MCP 的写操作被拒并收到 `ANDROID_DEVICE_BUSY`。
  3. 模拟租约 TTL 超时：设备自动退回 `ready/streaming`，面板 `device_state` 刷新。
  4. 设备 adb 离线：状态进入 `error`/`offline`，恢复后自动回 `ready`；断线重连 3 秒内恢复画面（对照调研 §6 验收线，`:93`）。
  5. 关闭窗口：对应 viewer 租约释放，最后观众离开后流停止，无残留进程。

### 7.3 指标

| 指标 | 目标 |
| --- | --- |
| 门面文件行数 | ≤ 250 行（从 1671 行迁出） |
| 设备 Map 条目泄漏 | 设备断开后 `mutex/snapshot/lease/session` 条目均回收，归零 |
| destroy 后残留 timer/controller | 0 |
| 新代码日志 | 全部走 `loggerService`，无 `console.log` |
| 跨进程类型 | 仅存在于 `src/shared` |

---

## 8. 工作量与排期

| 优先级 | 事项 | 估算（人日） | 说明 |
| --- | --- | --- | --- |
| P0 | 刀 1：BootWatcher 提取 | 0.5 | 纯搬运 + timer 登记清理 |
| P0 | 刀 2：AgentControlRegistry 提取 | 0.5 | 纯搬运，锁定规则不变 |
| P0 | 刀 3：StreamController 提取 | 1.0 | 体量最大的一刀，行为冻结 |
| P0 | 定时器/AbortController/mutex 回收收口 | 1.0 | 生命周期登记、per-device AbortController、Map 回收 |
| P0 | Android 域错误码 + handler 透传 | 0.5 | 新 `errors/android.ts`，抛错点渐进替换 |
| P1 | DeviceRegistry + 状态机 + `android.device_state` | 2.0 | reducer、Emitter、看门狗、事件广播 |
| P1 | DeviceLeaseController 租约/排队/TTL | 2.0 | 三类消费者互斥、续约、超时释放 |
| P1 | 断线重连（退避重开 + 设备探测恢复） | 1.5 | 基于现有 fallback 链路增量 |
| P2 | EnvironmentSetupController 提取 | 0.5 | 三个安装/设置 Promise 搬家 |
| P2 | 双车道公平性与租约优先级细化 | 1.0 | 读/写车道、优先级调度 |
| P2 | 类型/文档同步与收尾 | 0.5 | shared 类型、注释、i18n 键如涉及用户可见文案 |
| **合计** | | **11.0** | P0 3.5 / P1 5.5 / P2 2.0 |

**排期建议**：P0 三刀串行（每刀一个可合入单元），随后做生命周期收口与错误码；P1 状态机与租约可并行推进但必须在 P0 瘦身后的控制器上建设；P2 在 P1 稳定一个迭代后落地。
