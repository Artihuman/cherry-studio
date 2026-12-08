# W5 中间件、内外部通信与状态监控深化方案（Android 子系统）

> 范围：只管**渲染端状态层 / IPC 通道 / 可观测性**。不管主进程服务拆分，不管解码算法本身（WebCodecs / tinyh264 sink 内部逻辑沿用现状，只在外围挂计数与守卫）。
> 本文件只做方案，不修改任何既有代码。所有结论均给出 `路径:行号` 证据；指标均标注采集点，可在现有 vitest / Playwright 体系内断言。
> 基线实测见 `docs/dev/android-mirroring-research.md` 第 10 节（L136–160）与第 11 节（L179–192）：47.6 fps、0.9 KB/帧、0.36 Mbps、video 模式截图轮询 0 次；`send_tap` 端到端 p50 2 ms，no-op IPC 往返基线 1 ms。

---

## 0. 结论与 Top-5 改动

| # | 改动 | 一句话 | 收益 |
| --- | --- | --- | --- |
| 1 | 帧契约加会话 `epoch` + 单调 `seq`，双端按序号丢弃过期帧 | `android.video_packet` / `android.frame` 携带会话纪元与序号，渲染端只接受当前 epoch、且 seq 递增的包 | 消除 A→B 切设备、断线重连后旧会话迟到的 config/keyframe/快照写进新会话的竞态 |
| 2 | 状态同步改为「事件为主 + 按需轮询 + stale-while-revalidate + 重连重放快照」 | 设备列表/控制态/进度/流模式走事件；包列表、媒体状态、前台包走按需请求并带版本号；重连后主进程重放一份快照 | 列表与媒体状态可降级、可恢复；去掉现在无序号的裸 `Promise.all` 竞态 |
| 3 | 二进制帧通道补背压与同周期事件合并 | 渲染端上报落后程度，主进程据此跳帧/降频；同一事件循环 tick 内多次设备/控制态变更合并为一次广播 | 渲染端跟不上时主线程不被 IPC 灌爆；同周期重复状态变更只发一次 |
| 4 | 新建渲染端轻量指标采样器（ref ring buffer + 1 s 节流入 state），复用 `loggerService` / diagnostics 惯例，dev-only 面板 | 首帧耗时、fps、丢帧、IPC 往返 p50/p95、注入延迟、内存、重连次数、状态时间线全部可采集、可断言 | 性能与回归问题有量化口径，不再依赖外部 spike 脚本目测 |
| 5 | 固化「高频帧零 React 渲染」状态边界规则并补渲染计数测试 | 帧数据只走 ref → canvas 直绘；允许进 React state 的只有低频 UI 状态；指标计数写 ref、节流读 state | React 19 并发特性下 30–50 fps 流不触发每帧重渲染，规则可被测试验证 |

**总体判断**：现状链路在功能上已闭环（事件订阅 + 按需请求 + 双 sink 直绘），主要缺口集中在三点——**没有会话/序号概念导致过期帧无法识别**、**没有背压与事件合并导致高频通道无节流手段**、**没有可测量的指标口径**。本方案不引入新状态库，全部落在现有 hook + IPC 契约 + logger/diagnostics 惯例之上。

---

## 1. 现状证据

### 1.1 涉及文件与角色

| 文件 | 角色 |
| --- | --- |
| `src/renderer/hooks/android/useAndroidEmulator.ts`（625 行） | 面板全部低频 UI 状态、请求动作、事件订阅、流生命周期启停 |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts`（249 行） | 二进制 H.264 帧接收、双 sink 解码、canvas 直绘 |
| `src/shared/ipc/schemas/android.ts` | IPC 契约：事件 schema（L175–188）、请求路由 schema（L193–591） |
| `src/main/features/android/AndroidEmulatorService.ts` | 流会话、视图者表、快照轮询、设备互斥锁、控制归属、事件广播 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | scrcpy 会话：解复用 H.264 包、控制通道写入 |
| `src/main/features/android/mcp/androidMcpServer.ts` | MCP/AI 工具注册与转发（6 个工具） |
| `src/shared/ai/androidTools.ts` | 工具名常量与审批门控集合 |
| `src/main/ipc/handlers/android.ts` | 请求路由 → 服务方法接线 |
| `src/preload/ipc.ts` | 泛型 IPC 桥（无 android 专属暴露；`grep android src/preload` 0 命中） |
| `src/renderer/ipc/ipcApi.ts` / `useIpcOn.ts` | 渲染端类型化请求门面与订阅 hook |

### 1.2 `useAndroidEmulator.ts` 状态 / effect 清单

**useState（16 个，L29–44）**

| 行号 | 名字 | 内容 | 来源 |
| --- | --- | --- | --- |
| L29 | `environment` | 环境状态（adb/sdk/java） | `android.get_environment` 请求（L66） |
| L30 | `devices` | 设备列表 | `android.list_devices`（L67）+ `android.devices_changed` 事件（L95） |
| L31 | `avds` | AVD 列表 | 同上两路 |
| L32 | `remoteEndpoints` | 已存远端端点 | `android.list_devices`（L77） |
| L33 | `selectedDeviceId` | 选中设备 | 本地选择 + 列表 reconcile（L80–83, L98–101） |
| L34 | `frame` | 快照帧（base64 `AndroidFrame`） | `android.frame` 事件（L112）+ 手动截图（L374） |
| L35 | `packages` | 包列表 | 按需 `android.list_packages`（L218），**无事件订阅** |
| L36 | `controls` | AI 控制记录 | `android.get_controls`（L68）+ `android.controls_changed`（L104） |
| L37 | `loading` | 首屏刷新态 | `refresh`（L62, L87） |
| L38 | `busyMessage` | 进行中动作名 | `runAction`（L142, L150） |
| L39 | `setupProgress` | 环境安装进度 | `android.setup_progress` 事件（L108） |
| L40 | `mediaStatus` | 录制/推流状态 | 动作后按需 `android.get_media_status`（L393），**无事件订阅** |
| L41 | `sharedFiles` | 共享文件夹列表 | 按需 `android.list_shared_files`（L516），**无事件订阅** |
| L42 | `lastSavedPath` | 最近保存路径 | 保存截图/录像/拉取文件后写入 |
| L43 | `storageStatus` | 磁盘空间 | `android.get_storage_status`（L71, L79） |
| L44 | `error` | 最近错误 | 各动作 catch（L85, L147, L222 等） |

**useRef（1 个）**：L45 `mountedRef`，仅用于卸载后阻止 setState。

**useEffect（5 个）**

| 行号 | 职责 |
| --- | --- |
| L47–52 | `mountedRef` 挂载/卸载翻转 |
| L91–93 | 挂载即跑一次 `refresh()` |
| L121–123 | `activeDeviceId` 变化时清空 `frame` |
| L125–127 | 设备脱离 `device` 态时清空 `frame` |
| L129–137 | 按 `active / activeDeviceId / state` 启停流：`android.start_stream` ↔ cleanup 里 `android.stop_stream` |

**useIpcOn（4 个）**：L95 `android.devices_changed`；L104 `android.controls_changed`；L108 `android.setup_progress`；L112 `android.frame`。

**订阅建立 / 销毁时机**：`useIpcOn` 内部 `useEffect` 只依赖事件名，handler 用 `useEffectEvent` 包裹保持闭包新鲜（`src/renderer/ipc/useIpcOn.ts` L18–23），订阅在 hook 挂载时建立、卸载时退订。注意：**这 4 个订阅不随 `active` 开关摘除**——面板非激活时回调仍被调用，仅 `frame` 在 L113 用 `active` 丢弃。

**切设备重置现状**：只重置了 `frame`（L121–123, L125–127, L188）；`packages`、`sharedFiles`、`mediaStatus` 不随设备切换清空，可能残留上一台设备的内容。

### 1.3 `useAndroidVideoSurface.ts` 状态 / effect 清单

**useState（2 个）**：L197 `mode`（`video` / `snapshot` / `null`）；L198 `size`（解码尺寸，变化才写，L201–205）。L199 `supported` 是派生常量，不是 state。

**useRef（2 个）**：L195 `canvasRef`；L196 `sinkRef`。

**useEffect（2 个）**：L240–244 切设备时清 `mode/size` 并 `disposeSink()`；L246 卸载时 dispose。

**useIpcOn（2 个）**：L229 `android.video_packet`；L234 `android.stream_mode`。

**帧路径现状**：两个 sink 都直接画 canvas，不进 React state（注释 L189–193）。WebCodecs sink：单 `pending` VideoFrame，新 output 覆盖旧帧并 `close()`（L55, L86），raf 循环直绘（L59–72），解码计数写 `canvas.dataset.decodedFrames`（L69）。WASM sink：`chain` Promise 串行化写入（L144, L167–169），计数写 `instance.framesRendered`（L172）。

### 1.4 IPC 通道形状

**请求通道**
- 单一通道 `ipc-api:request`（`src/shared/IpcChannel.ts` L36），`ipcRenderer.invoke`（`src/preload/ipc.ts` L22–23）。
- 主进程单一 handler 注册在 `IpcApiService`（`src/main/ipc/IpcApiService.ts` L48–51），路由分发 + 来源信任校验（L57–72）+ 结构化错误包装（L78–93）。
- 信封：`IpcResult<T> = { ok: true; data: T } | { ok: false; error: SerializedIpcError }`（`src/shared/ipc/errors/IpcError.ts` L45）；渲染端 `unwrap` 解包（`src/renderer/ipc/ipcApi.ts` L16–26）。
- 框架错误码（`IpcError.ts` L26–35）：`ROUTE_NOT_FOUND` / `VALIDATION_FAILED` / `FORBIDDEN_SENDER` / `INTERNAL`；**没有 android 专属错误码**（设备离线、流启动超时、解码器不可用等都落到 `INTERNAL`）。
- **客户端无超时**：`ipcApi.request` 直接 `invoke`（`ipcApi.ts` L34–37），无 `AbortController`、无超时兜底。主进程侧唯一的流启动超时是 scrcpy 会话 15 s（`AndroidEmulatorService.ts` L110 `VIDEO_STREAM_START_TIMEOUT_MS`，L1500–1508 `withTimeout`）。

**事件通道**
- 单一通道 `ipc-api:event`（`IpcChannel.ts` L37），所有事件按名字多路复用（`src/preload/ipc.ts` L13, L17–19, L25–39）。
- 广播扇出到所有未销毁窗口（`IpcApiService.ts` L108–110 → `WindowManager.ts` L754–763）。
- android 事件契约（`schemas/android.ts` L175–188）：

| 事件 | 载荷 | 主进程发送点 |
| --- | --- | --- |
| `android.frame` | `AndroidFrame`（base64 快照） | `AndroidEmulatorService.ts` L1574（种子帧）、L1643（快照轮询） |
| `android.video_packet` | `AndroidVideoPacket`（二进制 `Uint8Array`） | L1521 |
| `android.stream_mode` | `{ deviceId, mode: 'video' \| 'snapshot', width, height }` | L1525, L1540, L1594 |
| `android.devices_changed` | `{ devices, avds }` | L589 |
| `android.controls_changed` | `AndroidControlState[]` | L830 |
| `android.setup_progress` | `AndroidSetupProgress` | L388 |
| `android.pane.open_requested` | `{ deviceId }` | L595 |

**二进制帧契约**（`schemas/android.ts` L138–146）：`deviceId` / `kind: 'config' | 'data'` / `keyframe` / `pts`（设备时钟毫秒）/ `data: Uint8Array`。**没有会话标识、没有帧序号**；`pts` 是设备时钟，不能用来判断包属于哪一次会话。

**背压现状**：无。`onPacket` 回调只检查 `destroyed / stopped / viewers.size === 0` 就无条件广播（`AndroidEmulatorService.ts` L1519–1521）；渲染端不回传队列深度或落后程度。WebCodecs 侧靠 `pending` 覆盖式丢帧（`useAndroidVideoSurface.ts` L86），WASM 侧串行链不等待解码速率（L167–169）；**两端都没有丢帧计数**。

**事件合并现状**：无。设备/控制态每次变更各发一次广播（L589, L830）；同一 tick 内多次变更（例如启动 AVD 后设备列表与控制态先后变化）不会合并。

**快照轮询兜底**：snapshot 模式下 `scheduleNextFrame` 用 `setTimeout` 递归（L1626–1633），`inFlight` 防重入（L1637, L1658），连续失败 20 次放弃流（L103 `MAX_STREAM_FAILURES`，L1646–1655），默认间隔 120 ms（L90 `DEFAULT_STREAM_INTERVAL_MS`）。

### 1.5 竞态与缺陷点（具体到代码）

| # | 位置 | 问题 | 后果 |
| --- | --- | --- | --- |
| R1 | `useAndroidEmulator.ts` L61–89 `refresh()` | 并发刷新无请求序号/取消令牌；`Promise.all` 返回后只查 `mountedRef`（L73），不查本次响应是否仍最新。两次 `refresh` 交错（如 L158/L167/L176 动作后紧跟 `refresh`）时，旧响应后返回会覆盖新 state | 设备列表/环境信息回退到旧快照 |
| R2 | `useAndroidEmulator.ts` L112–115 + L121–123 | `frame` 事件用 `activeDeviceId` 守卫，但清帧 effect 在渲染提交后才执行；A→B 切换的渲染间隙内，A 的种子帧/快照仍可能命中旧 `activeDeviceId` 写入 | 新设备画面上闪现旧设备一帧 |
| R3 | `useAndroidEmulator.ts` L370–378 `captureScreenshot` | 截图返回后直接 `setFrame(next)`（L374），不校验返回时当前设备是否仍是发起时的设备 | 切设备过程中旧设备截图覆盖新会话画面 |
| R4 | `schemas/android.ts` L138–146；`useAndroidVideoSurface.ts` L229–232 | 帧只有 `deviceId` 可比，无 epoch/seq；重连、旋转、会话重启后迟到的旧 config/keyframe 会被新 sink 接受（config 到达触发 `reset`，L107–109） | 旧会话帧污染新会话解码画面 |
| R5 | `useAndroidEmulator.ts` L95/L104/L108/L112 | 订阅不随 `active` 摘除；面板非激活时事件仍过回调并 setState（仅 frame 被 L113 丢弃） | 后台面板产生无谓渲染与状态写入 |
| R6 | `useAndroidEmulator.ts` L35/L40/L41；L214–227/L390–398/L512–525 | 包列表、媒体状态、共享文件纯按需请求，主进程侧也没有对应变更事件（事件清单 L175–188 无 `packages_changed` / `media_status_changed`） | AI 侧或设备本身改变状态后，面板显示过期，直到下次手动刷新 |
| R7 | `AndroidEmulatorService.ts` L1519–1521；`useAndroidVideoSurface.ts` L86, L167–169 | 无背压：主进程无条件灌包；渲染端覆盖式丢帧但不计数，WASM 链不反压 | 低端机/主线程繁忙时丢帧不可见、不可告警 |
| R8 | `AndroidEmulatorService.ts` L589, L830 | 事件无同 tick 合并；高频变更期广播次数与变更次数 1:1 | 冗余 IPC 消息与重复渲染 |
| R9 | `src/renderer/ipc/ipcApi.ts` L34–37 | 请求无客户端超时/取消；主进程 hang 住时渲染端 Promise 永久挂起，`busyMessage` 不解除 | 面板卡在 busy 态 |
| R10 | `AndroidEmulatorService.ts` L218 快照缓存；L964–976 `snapshotId` 陈旧校验 | AI 侧 observe 快照有版本校验，但面板 `packages` 等列表没有对应的失效通知；UI 操作与 AI observe 可能基于不同画面 | 面板列表与设备实际状态不一致，且无刷新触发点 |

### 1.6 已有可复用设施（grep 确认）

- **日志**：`src/renderer/services/LoggerService.ts`——`withContext(module, context)`（L121–129），级别 `error/warn/info/verbose/debug/silly`（L242–279），dev/`CS_DIAGNOSTICS` 门控（L10–17），可转发主进程（L192–222）。规范：禁止 `console.log`（`CLAUDE.md` L55）。
- **诊断采样**：`src/main/core/diagnostics.ts`——`DIAGNOSTICS_ENABLED`（L22）、`SLOW_THRESHOLD_MS`（L25–29）、`EventLoopLagSampler` 定时器滞后采样（L109–156）、`CpuProfiler`（L38–68）。渲染端尚无对应采样器。
- **崩溃遥测**：`src/main/core/preboot/crashTelemetry.ts`、`src/shared/utils/sentry.ts`——只采崩溃/错误，**不采业务性能指标**；仓库内不存在渲染端 metrics/telemetry 注册表（grep `metrics|telemetry|reportMetric` 在 `src/renderer` 无业务指标模块命中）。
- **IPC 门面**：`ipcApi.request/on` + `useIpcOn`（`src/renderer/ipc/index.ts` L1–2），新事件/路由只登记 schema，preload 零改动。
- **偏好门控**：`src/renderer/data/hooks/usePreference.ts` L83 `usePreference`；android 既有键 `app.android.agent_control.enabled` 等（`src/shared/data/preference/preferenceSchemas.ts` L62, L774）。
- **UI 库**：`@cherrystudio/ui`（Shadcn + Tailwind，`CLAUDE.md` L54）。
- **测试**：Vitest 5（`package.json` L94）；Playwright Electron E2E，`testDir: ./tests/e2e/smoke`，`testMatch: **/*.test.ts`（`playwright.config.ts` L9, L61），fixture `tests/e2e/smoke/fixtures/electron.fixture`，既有习惯用 `mainWindow.evaluate` 读 DOM/dataset（参考 `touchActions.test.ts` L7–20, L26–50）。
- **React 版本**：`react ^19.3.1` / `react-dom ^19.3.1`（`package.json` L514–515）；`useEffectEvent` 已在 `useIpcOn.ts` L19 使用。

---

## 2. 目标设计

### 2.1 流会话状态机（每设备一个会话）

```
                        start_stream(deviceId, viewerId)
   IDLE ───────────────────────────────────────────────► STARTING
    ▲                                                       │  │  │
    │                                                       │  │  └─ onFailure / 15s timeout ─► RECOVERING
    │ stop_stream / viewers 归零                            │  └─ stream_mode=video ─┐
    │                                                       ▼                        │ 退避重试 ≤ N 次
    │                                                    VIDEO ◄──────────────► SNAPSHOT
    │                                                       │  ▲                │
    │                                                       │  └────────────────┘ onFailure / 不可起流
    │                                                       ▼                        ▼
    └────────────────────────────────────────────────── STOPPED ◄── 重连耗尽 ── SNAPSHOT(兜底常驻)
```

- `STARTING`：种子帧先行（现状 `broadcastSeedFrame`，L1563–1585），等待 scrcpy 起来或超时。
- `VIDEO`：二进制帧流；`SNAPSHOT`：120 ms 级 JPEG 轮询兜底。
- `RECOVERING`：会话失败后短退避重建，`epoch` 递增；重试耗尽落到 `SNAPSHOT` 常驻，不再无限重连（对齐现状 20 次失败放弃的思路，L1646–1655）。
- 状态迁移全部进时间线指标（见 2.4 `AndroidStateTransition`）。

### 2.2 数据流时序

**正常出画**

```
面板 active ──► start_stream ──► STARTING
主进程：broadcastSeedFrame ──► android.frame(种子帧, epoch, seq=0)
主进程：scrcpy 起流 ──► android.stream_mode{mode:video, epoch}
主进程：android.video_packet{epoch, seq, kind, keyframe, pts, data}（连续）
渲染端：校验 epoch/seq ──► sink 解码 ──► canvas 直绘（零 setState）
渲染端：1s 采样器汇总 fps/丢帧/RTT ──► loggerService debug（dev）
```

**断线重连**

```
onFailure ──► fallBackToSnapshot ──► android.stream_mode{mode:snapshot, epoch 不变}
           ──► 120ms 快照轮询；退避后重建会话 ──► epoch+1, seq 归零
渲染端：收到新 epoch ──► dispose 旧 sink、清旧快照与旧指标窗口 ──► 等新 config/keyframe
渲染端：旧 epoch 的迟到包 ──► 直接丢弃并计 dropped
```

**A → B 切设备**

```
activeDeviceId: A ──► B
cleanup：stop_stream(A, viewerId) ──► 重置本地 frame/packages/sharedFiles/mediaStatus/指标
effect：start_stream(B, viewerId) ──► 新 epoch
A 会话残留包到达 ──► epoch 不符 ──► 丢弃
```

### 2.3 状态同步分工（事件为主、轮询为辅、可降级）

| 状态类别 | 主通道 | 降级 / 兜底 | 版本与一致性 |
| --- | --- | --- | --- |
| 设备列表 / AVD / 远端端点 | 事件 `android.devices_changed` | 面板聚焦、切设备时按需 `list_devices`（SWR：先展示本地列表，后台刷新后合并） | 响应带列表版本号；旧版本响应不覆盖新版本 |
| AI 控制态 | 事件 `android.controls_changed` | 首屏 `get_controls` 拉一次 | 随事件即时更新 |
| 环境安装进度 | 事件 `android.setup_progress` | 无（长进度事件流） | 进度序号递增 |
| 流模式 / 解码尺寸 | 事件 `android.stream_mode` | 无 | 携带 epoch |
| 视频帧 | 事件 `android.video_packet`（二进制） | 不可用时回退 `android.frame` 快照轮询 | epoch + seq 防过期 |
| 媒体状态（录制/推流） | **新增**事件 `android.media_status_changed` | 事件缺失时动作后按需 `get_media_status`（现状 L390–398 保留） | 事件携带状态版本 |
| 前台包 / 包列表 | **新增**事件 `android.packages_changed`（包增删/安装/卸载后广播） | 抽屉打开时按需 `list_packages`（现状 L214–227） | 失效事件触发刷新，不用长轮询 |
| 共享文件列表 | 按需 `list_shared_files`（现状 L512–525） | 推拉文件后局部刷新 | 保持现状，挂版本号防旧响应覆盖 |

**Stale-while-revalidate 规则**：读路径先返回本地缓存渲染，后台请求返回后仅当响应版本 ≥ 本地版本才合并；请求带本地版本号，主进程可据此短路。

**重连重放**：会话建立后主进程向新 viewer 重放一份 `AndroidStreamSnapshot`（种子帧、媒体状态、控制态、epoch、捕获时间）；渲染端用快照填充 UI 状态，再等增量事件；快照 epoch 低于当前会话 epoch 时丢弃。

### 2.4 TS 接口签名（示意，落地时并入 `src/shared/ipc/schemas/android.ts`）

```ts
/** 一次流会话的标识：startStream 成功时生成，重连/切设备即递增。 */
interface AndroidSessionEpoch {
  deviceId: string
  /** 会话纪元：同一 deviceId 每次建流 +1；渲染端据此丢弃过期包。 */
  epoch: number
  viewerId: string
}

/** 在现有 AndroidVideoPacket（schemas/android.ts L138–146）上扩展序号字段。 */
interface AndroidVideoPacketV2 extends AndroidVideoPacket {
  epoch: number
  /** 会话内单调递增（config=0 起），乱序/重放帧据此丢弃。 */
  seq: number
}

/** 重连后向新 viewer 重放的会话快照。 */
interface AndroidStreamSnapshot {
  epoch: number
  deviceId: string
  mode: 'starting' | 'video' | 'snapshot'
  seedFrame: AndroidFrame | null
  mediaStatus: AndroidMediaStatus
  capturedAt: number
}

/** 一次状态机迁移，进状态时间线指标。 */
interface AndroidStateTransition {
  deviceId: string
  epoch: number
  from: 'idle' | 'starting' | 'video' | 'snapshot' | 'recovering' | 'stopped'
  to: AndroidStateTransition['from']
  at: number
  reason?: 'failure' | 'timeout' | 'viewer-join' | 'viewer-leave' | 'manual'
}

/** 1 s 采样窗口的指标汇总（详见第 7 节指标口径）。 */
interface AndroidMetricsSample {
  deviceId: string
  epoch: number
  at: number
  firstFrameMs?: number
  fps: number
  framesArrived: number
  framesDropped: number
  ipcRttMs: { p50: number; p95: number }
  injectLatencyMs: { p50: number; p95: number }
  reconnectCount: number
  heapMb?: number
  lagSpikes: number
}
```

### 2.5 与 MCP / AI 链的并发边界（只描述接口层，不改工具内部）

**现状互斥（主进程服务层，已存在）**
- 每设备一把 `Mutex`：`deviceMutexes`（`AndroidEmulatorService.ts` L217），`getMutex`（L258–262）；UI 的 `*Direct` 方法与 AI 工具走同一把锁（例：L1136, L1145, L1158, L1185, L1200）。
- 控制归属：`controls` Map（L219），`assertAgentControlAllowed`（L875–903），归属/状态变化广播 `controls_changed`（L830）。
- observe 快照版本：`snapshots` Map（L218），`snapshotId` 陈旧校验（L964–976）。
- 工具面：`androidTools.ts` L3–8 六个工具名；L10–17 名表；L21–24 审批门控集合；MCP 注册 `androidMcpServer.ts` L37–217；输入 schema 在 `src/main/ai/tools/android.ts` L15–155。

**接口层待补的协调点**
1. **画面版本号贯通**：`observeDevice` 结果与面板画面共享一个 `screenRevision`（随种子帧/首帧/快照轮询递增）；AI act 携带 `revision`，服务层发现 revision 过期时返回明确提示而不是基于旧快照操作。
2. **写后失效广播**：AI 完成 `app_mutate / shell / act` 类写操作后，主进程广播包列表/媒体状态失效事件，面板收到后按需刷新（对应 R6/R10）；面板 UI 操作同样走该事件，不直接写 AI 缓存。
3. **读写分类**：`devices list`、`observe`、`list_packages` 为读；`act`、`app_mutate`、`shell`、安装/卸载/启停为写；读写在同一把 per-device 锁内串行，接口层不承诺并发写。
4. **只读约定**：本方案不改 `androidMcpServer.ts` 工具内部实现、不改 `androidTools.ts` 工具语义；协调只发生在服务层接口（快照/revision/失效事件）。

---

## 3. 改动清单

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/shared/ipc/schemas/android.ts` | 修改 | `video_packet`/`frame` 加 `epoch`/`seq`；新增 `android.media_status_changed`、`android.packages_changed`、`android.stream_snapshot` 事件；新增指标上报/快照拉取路由；android 专属错误码 | ~60 | 契约先行；zod schema 登记后双端接线 |
| `src/renderer/hooks/android/useAndroidEmulator.ts` | 修改 | 请求序号 + 过期响应守卫（解 R1）；切设备重置 packages/sharedFiles/mediaStatus；`active` 门控订阅（解 R5）；SWR 合并与版本比较；快照重放填充 | ~80 | 依赖 schema；复用 `ipcApi`/`useIpcOn` |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts` | 修改 | epoch/seq 校验与过期帧丢弃（解 R4）；丢帧/重置/重连计数写 ref；背压落后程度回传钩子；新 epoch 清空 sink 与指标窗口 | ~70 | 依赖 schema、采样器 |
| `src/renderer/hooks/android/useAndroidMetrics.ts` | **新增** | 定长 ring buffer；1 s 节流采样；p50/p95 直方图；`loggerService.withContext('AndroidVideoMetrics')` 上报；dev-only 开关 | ~120 | 复用 LoggerService、diagnostics 采样思路 |
| `src/renderer/components/android/AndroidMetricsPanel.tsx` | **新增** | dev-only 浮层：fps/首帧/丢帧/RTT/注入延迟/重连/状态时间线；`@cherrystudio/ui` 组件；数据只读采样器 state | ~100 | 依赖采样器；默认隐藏，`CS_DIAGNOSTICS` 或偏好键开启 |
| `src/main/features/android/AndroidEmulatorService.ts` | 修改 | epoch/seq 生成与维护；同 tick 事件合并/节流；背压跳帧与降频；重放快照装配；指标汇总主侧口径；状态迁移时间线 | ~150 | 依赖 schema；不动解码算法 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 修改 | 暴露会话标识与失败/重连计数回调；把会话纪元透传到包回调 | ~30 | 依赖服务层会话表 |
| `src/main/ipc/handlers/android.ts` | 修改 | 新路由接线：快照拉取、指标上报（若走路由）；错误码归一 | ~20 | 依赖 schema、服务层 |
| `src/renderer/hooks/android/__tests__/useAndroidVideoSurface.test.tsx` | 修改 | 扩展现用 mock 惯例：epoch 过期丢弃、乱序 seq 丢弃、丢帧计数断言 | ~60 | 跟随现有测试文件 L6–27 mock 体系 |
| `src/renderer/hooks/android/__tests__/useAndroidEmulator.test.tsx` | **新增** | 刷新序号守卫（旧响应不覆盖新值）、切设备状态重置、active 门控订阅断言 | ~80 | Vitest；统一 mock（`tests/__mocks__/README.md`） |
| `tests/e2e/smoke/androidMirror.test.ts` | **新增** | Electron Playwright：出画、fps/丢帧 dataset 读数、切设备无旧帧、面板可交互；复用 `electron.fixture` | ~120 | 对照外部 spike 脚本 `E:\Develop\Android\temp\e2e\video-e2e.mjs`（研究文档 L158）14 项断言迁移 |
| `src/main/features/android/__tests__/AndroidEmulatorService.test.ts` | 修改 | epoch 生成、事件合并、背压跳帧、快照重放断言 | ~60 | 主侧 Vitest |
| `docs/dev/android-mirroring-research.md` | 修改 | 第 10 节后追加 W5 观测基线与指标口径小节 | ~20 | 验收后回填实测值 |

> 行数为方案估算，用于排期，不作为实现验收口径。

---

## 4. 关键代码骨架

### 4.1 订阅 + epoch/seq 重放守卫（`useAndroidVideoSurface` 外围，非落地代码）

```ts
// 会话纪元与序号走 ref，不触发 React 渲染；过期帧直接丢弃并计数。
const epochRef = useRef(-1)
const seqRef = useRef(0)
const droppedRef = useRef(0)

useIpcOn('android.video_packet', (packet) => {
  if (!enabled || !deviceId || packet.deviceId !== deviceId) return

  if (packet.epoch < epochRef.current) { droppedRef.current++; return }      // 旧会话迟到帧
  if (packet.epoch > epochRef.current) {
    epochRef.current = packet.epoch                                          // 新会话：拆旧解码器、重置序号
    seqRef.current = packet.seq
    disposeSink()
  } else if (packet.seq <= seqRef.current) {
    droppedRef.current++; return                                             // 乱序 / 重放帧
  }
  seqRef.current = packet.seq
  handlePacket(packet)
})

useIpcOn('android.stream_mode', (payload) => {
  if (!deviceId || payload.deviceId !== deviceId) return
  if (payload.epoch > epochRef.current) epochRef.current = payload.epoch
  setMode(payload.mode)
  if (payload.mode === 'snapshot') setSize(null)
})

// 切设备：清空纪元、序号、丢帧计数与解码器（对齐现有 L240–244 语义）。
useEffect(() => {
  epochRef.current = -1
  seqRef.current = 0
  droppedRef.current = 0
  disposeSink()
}, [deviceId, disposeSink])
```

### 4.2 指标采样器（`useAndroidMetrics`，非落地代码）

```ts
const logger = loggerService.withContext('AndroidVideoMetrics')

interface RingSample { at: number; fps: number; arrived: number; dropped: number }

export function useAndroidMetrics(deviceId: string | null) {
  const ref = useRef({ arrived: 0, dropped: 0, painted: 0, reconnects: 0, ring: [] as RingSample[] })
  const [summary, setSummary] = useState<AndroidMetricsSample | null>(null)

  const record = useCallback((event: 'arrived' | 'dropped' | 'painted' | 'reconnect') => {
    const s = ref.current
    if (event === 'arrived') s.arrived++
    else if (event === 'dropped') s.dropped++
    else if (event === 'painted') s.painted++
    else s.reconnects++
  }, [])

  useEffect(() => {
    if (!deviceId) return
    const timer = setInterval(() => {
      const s = ref.current
      const now = Date.now()
      s.ring.push({ at: now, fps: s.painted, arrived: s.arrived, dropped: s.dropped })
      if (s.ring.length > 60) s.ring.shift()                                   // 定长 60 窗口
      setSummary({
        deviceId, epoch: 0, at: now,
        fps: s.painted, framesArrived: s.arrived, framesDropped: s.dropped,
        ipcRttMs: { p50: 0, p95: 0 }, injectLatencyMs: { p50: 0, p95: 0 },
        reconnectCount: s.reconnects, lagSpikes: 0
      })
      logger.debug('android metrics tick', { deviceId, fps: s.painted, dropped: s.dropped })
      s.painted = 0; s.arrived = 0; s.dropped = 0
    }, 1000)
    return () => clearInterval(timer)
  }, [deviceId])

  return { record, summary }
}
```

> p50/p95 在采样器内由 ring 窗口计算（骨架中置 0 占位）；RTT 样本在 `ipcApi.request` 包裹层采集，注入延迟样本在 tap/key/swipe 请求发出与 resolve 两个打点处采集。

---

## 5. 复用与依赖

- **状态管理**：不引入 zustand/redux/jotai 等新状态库（grep `package.json` 无此类依赖）。沿用现有 hook 形态：低频 UI 数据 `useState`，高频帧与计数 `useRef`，派生值 `useMemo`。
- **IPC**：复用 `ipcApi.request/on` 与 `useIpcOn`（`src/renderer/ipc/index.ts` L1–2）；新事件/路由只登记 `src/shared/ipc/schemas/android.ts`，preload 泛型桥零改动（`src/preload/ipc.ts` L21–40）。
- **日志**：统一 `loggerService.withContext('AndroidVideoMetrics')`，dev/`CS_DIAGNOSTICS` 下 `debug` 输出，生产 `info` 以上；禁止 `console.log`（`CLAUDE.md` L55；`LoggerService.ts` L10–17, L242–279）。
- **诊断采样**：复用 `diagnostics.ts` 的门控与滞后采样思路（L22, L25–29, L109–156）；渲染端采样器与主进程 `EventLoopLagSampler` 口径对齐，不另造 profiler。
- **错误体系**：复用 `IpcError` / `IpcResult` 信封（`IpcError.ts` L45, L56–88）；android 专属错误码作为开放字符串追加到现有 `IpcErrorCode` 尾部，不改框架码。
- **偏好/开关**：面板与采样器开关优先走 `usePreference`（`usePreference.ts` L83），缺省关闭；诊断输出叠加 `CS_DIAGNOSTICS` 环境门控。
- **UI**：指标面板组件全部来自 `@cherrystudio/ui`；定位为面板内 dev-only 浮层，不进正式设置页结构。
- **测试基建**：Vitest 5 过滤单文件跑（`pnpm test:renderer <file>`，`CLAUDE.md` L84）；E2E 复用 `tests/e2e/smoke/fixtures/electron.fixture` 与 `mainWindow.evaluate` 读 dataset 的既有习惯。
- **外部依赖**：不新增 npm 包；直方图/p50/p95 用小函数在采样器内实现。

---

## 6. 风险与回滚

| 风险 | 触发场景 | 缓解 | 回滚 |
| --- | --- | --- | --- |
| 高频 IPC 阻塞主线程 | 渲染端解码慢、WASM 软解占 CPU，主进程仍按设备编码速率灌包 | 背压信号 + 落后跳帧/降频；同 tick 事件合并；帧数据不进 React；采样器 1 s 节流 | 背压与合并均挂在 `CS_DIAGNOSTICS`/偏好开关后；关闭后行为回到现状无条件广播；schema 新字段可选，旧双端混跑退化为仅 `deviceId` 校验 |
| 订阅泄漏 | 新增事件订阅在切设备/卸载时未退订 | 全部走 `useIpcOn`（自动退订，`useIpcOn.ts` L20–22）；测试断言退订回调被调用；新 effect cleanup 成对书写 | 移除新增订阅点即可回到现状 4+2 个订阅 |
| E2E 稳定性 | 指标阈值受机器性能/抖动影响（基线 spike 帧间隔 p95 曾达 107 ms，研究文档 L114–116） | 阈值取宽余量；E2E 优先断言契约（出画、帧哈希变化、无旧帧、可交互），绝对值断言只在 dev 诊断脚本；外部 spike 脚本保留为对照 | 指标类断言可单独 skip，不阻断出画/交互主链路 |
| 内存增长 | 长时会话 ring buffer、VideoFrame 未释放 | ring 定长 60 窗口；沿用既有 `frame.close()` / `pending?.close()` 释放路径（`useAndroidVideoSurface.ts` L66, L78, L86）；内存指标纳入长时观察 | 采样器可整体关闭，不影响解码路径 |
| 新旧版本混跑 | 主进程旧版不发 epoch/seq，渲染端新版守卫 | 新字段可选；缺字段时按现状 `deviceId` 校验，epoch 默认 0，不阻塞出画 | 双端字段灰度，先主后渲染 |
| 快照重放竞态 | 重连瞬间旧快照与新种子帧交错 | 快照带 epoch/capturedAt，低 epoch 快照丢弃；重放填充前先清本地过期列表 | 关闭重放后退回现状：种子帧 + 按需刷新 |

---

## 7. 验收标准

指标口径、采集点与断言脚本如下。阈值以现有基线（研究文档第 10/11 节）为锚；E2E 断言走 `tests/e2e/smoke/androidMirror.test.ts`（新增，复用 `electron.fixture`），单元断言走对应 Vitest 文件。

| 指标 / 规则 | 定义与采集点 | 阈值（验收） | 断言脚本 |
| --- | --- | --- | --- |
| `android.first_frame_ms` | 采集点：`start_stream` 发出时刻（hook ref）→ 首帧 painted（WebCodecs `painted` 0→1，L67；WASM `framesRendered`，L172） | P95 ≤ 3000 ms（基线约 2.6 s，研究文档 L153） | E2E `androidMirror.test.ts`：evaluate 读首帧时间戳；Vitest `useAndroidVideoSurface.test.tsx`：mock 首帧回调打点 |
| `android.fps` | 采集点：1 s 窗口 painted / framesRendered 增量 | 6 s 窗口均值 ≥ 20 fps（基线 47.6 fps，L150–151）；video 模式截图轮询 0 次（L155） | E2E：读 `canvas.dataset.decodedFrames` 两次采样差值（对照 L158 哈希采样法）；Vitest：计数 hook 断言 |
| `android.frames_dropped` | 采集点：pending 覆盖次数（L86）、decoder reset 次数（L76–80, L90）、epoch/seq 丢弃次数（骨架 4.1） | 6 s 窗口 `dropped / arrived` ≤ 5%；旧 epoch 丢弃必须 > 0 时计为 dropped 且不进 sink | Vitest `useAndroidVideoSurface.test.tsx`：构造旧 epoch/乱序 seq，断言丢弃计数与 sink 写入次数 |
| `android.ipc_rtt_ms` p50/p95 | 采集点：渲染端 `ipcApi.request` 包裹 `performance.now()`（对称主侧 L74–98 慢日志） | p50 ≤ 10 ms，p95 ≤ 100 ms（no-op 基线 1 ms，研究文档 L184） | Vitest `useAndroidEmulator.test.tsx`：mock request 计时；E2E：evaluate 读采样器 RTT 字段 |
| `android.inject_latency_ms` | 采集点：`send_tap/send_long_press/send_swipe/send_key/send_text` 请求发出 → ACK resolve | p50 ≤ 10 ms，p95 ≤ 50 ms（基线 tap p50 2 ms，研究文档 L183） | E2E：真实点击后读注入延迟样本；Vitest：动作 hook 计时断言 |
| `android.memory.rss_mb` / `heap_mb` | 采集点：主进程 `process.memoryUsage().rss` 周期采样；渲染端 `performance.memory.usedJSHeapSize`（`typeof` 守卫） | 10 分钟会话 RSS 增长 ≤ 20 MB（对照 spike：解复用进程 ≈55 MB 且无增长，L119） | 长时诊断脚本（P2）；Vitest 仅断言采样器不抛错 |
| `android.reconnect_count` | 采集点：`onFailure`（L1532–1538）、`fallBackToSnapshot`（L1587–1601）、会话重建次数 | 单会话 ≤ 2 次回退；超过即 warn 上报 | Vitest 主侧 `AndroidEmulatorService.test.ts`：注入失败回调断言计数；E2E：读采样器 `reconnectCount` |
| `android.state_timeline` | 采集点：状态机每次迁移打 `{from,to,at,reason}`（2.4 `AndroidStateTransition`） | 迁移序列与 `stream_mode` 事件一致；无非法回退（如 SNAPSHOT 未经过 RECOVERING 直接回 VIDEO） | Vitest 主侧 + 渲染端 hook 测试；E2E 读时间线长度与首末态 |
| `android.event_loop_lag_ms` | 采集点：渲染端定时器滞后采样（复用 `diagnostics.ts` L109–156 思路） | 单 spike ≤ 50 ms；6 s 窗口 totalLag ≤ 200 ms | 诊断脚本（dev-only）；Vitest 采样器单测 |
| **状态边界：帧不触发渲染** | 规则：VideoFrame/Uint8Array/bitmap 不进 `useState`；帧回调内无 `setState`；计数写 ref | 推送 N 帧（N=30）后，组件渲染次数为 1（仅挂载）；`mode/size` 之外无帧相关 state 更新 | Vitest `useAndroidVideoSurface.test.tsx`：`render` + 帧推送后断言渲染计数 / state 未变 |
| **切设备无旧帧** | 规则：A→B 后旧 epoch 包丢弃；本地 frame/packages/sharedFiles/mediaStatus 重置 | E2E：切设备后 canvas 不出现 A 画面；面板列表为空或为 B 数据；无 A 设备残留快照 | E2E `androidMirror.test.ts`；Vitest `useAndroidEmulator.test.tsx` |

---

## 8. 工作量（人日）与优先级

| 优先级 | 条目 | 人日 | 说明 |
| --- | --- | --- | --- |
| **P0** | 契约 epoch/seq + 双端过期帧守卫与丢弃（R4） | 1.5 | 竞态根因，先于性能优化 |
| **P0** | 刷新序号守卫 + 切设备状态重置 + active 门控订阅（R1/R5/部分 R6） | 1.0 | 状态正确性基础 |
| **P0** | 指标采样器 + 核心埋点（fps、dropped、first_frame、ipc_rtt、inject_latency） | 1.5 | 后续所有阈值与回归的口径来源 |
| **P0** | 状态边界规则固化 + 渲染计数测试 | 0.5 | 防帧回归 React 渲染 |
| **P0 小计** | | **4.5** | 不含 E2E 迁移即可独立验收单元契约 |
| **P1** | 背压信号 + 跳帧/降频 + 同 tick 事件合并（R7/R8） | 2.0 | 高频通道稳定性 |
| **P1** | 重连重放快照 + 状态机 + 状态时间线指标 | 1.5 | 断线恢复可观测、可复现 |
| **P1** | dev-only 指标面板 | 1.0 | 调试入口，复用现有 UI/偏好惯例 |
| **P1** | E2E 迁移与断言（spike 14/16 项 → Playwright smoke） | 1.0 | 纳入 `test:e2e` 体系 |
| **P1 小计** | | **5.5** | |
| **P2** | 媒体状态/包列表事件化 + SWR 轮询降级（R6/R10） | 1.5 | 体验优化，可由事件逐步替换按需请求 |
| **P2** | android 专属错误码 + 客户端请求超时/取消（R9） | 1.0 | 健壮性兜底 |
| **P2** | 长时内存稳定性采样与 10 分钟观察基线 | 0.5 | 依赖 P0 采样器就位 |
| **P2 小计** | | **3.0** | |
| **合计** | | **13.0** | P0 4.5 / P1 5.5 / P2 3.0 |

**依赖顺序**：schema 契约 → P0 守卫与采样器 → P1 背压/状态机/面板/E2E → P2 事件化与超时。解码算法本身、主进程服务拆分不在本方案工作量内。
