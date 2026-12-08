# W7 渲染、内存调度与并发吞吐深化方案（Android 投屏帧链路）

> 范围：只管**帧链路性能 / 内存 / 并发**。不管 UI 视觉，不管服务结构拆分。
> 本文件只做方案，不修改任何既有代码。所有结论给出 `路径:行号` 证据；实测数字标注来源文档与小节，未实测项写明采集方法，不写无依据的性能承诺。
> 基线实测：`docs/dev/android-mirroring-research.md` 第 9 节（L108–134，spike）、第 10 节（L136–160，E2E）、第 11 节（L179–192，输入通道）。

---

## 0. 结论与 Top-5 改动

| # | 改动 | 一句话 | 可验证的收益口径 |
| --- | --- | --- | --- |
| 1 | 渲染端帧槽位改为「最新帧胜出」单槽调度器，替换 WASM sink 的无上限 promise chain | 每个会话只保留 1 个待写槽位，新包顶掉旧包并计数；chain 深度封顶 1 | 压测 burst 下槽位占用 ≤1；被顶掉的旧包可计数；WASM 写入链不再随积压无限增长（现状 `useAndroidVideoSurface.ts:167-173` chain 无上限）。收益用基准脚本的「槽位深度 / 丢弃计数 / 10 分钟后内存曲线」验证，不预设倍数 |
| 2 | 会话级可见性降温：面板切走 / 窗口最小化 / 标签隐藏时暂停转发，恢复后请求关键帧 | 主进程按 viewer 可见性标记会话 `paused`，暂停期不广播 `android.video_packet`；恢复时重置 sink 并等关键帧 | 隐藏期主进程广播包数 = 0（基准脚本按事件计数）；恢复后首帧时间纳入首帧指标口径；不引入 React 重渲染 |
| 3 | 断线重连补「旧会话清理 + 超时退避重试」，替代现在失败即落快照 | 重连前确认旧 server 退出、`adb` 侧残留清理，带指数退避重试 N 次再回落 snapshot | 消除 1080p/8 Mbps 首帧 4.9 s 异常值类问题（`research.md:116,122`）；重连恢复时长 ≤ 3 s（验收口径沿用 `research.md:93`「断流 3 秒内自动恢复」）；重试次数与耗时进日志 |
| 4 | 批量操作执行器：每设备 FIFO 串行 + 全局并发上限 + 批次取消 | 截图 / 安装 / macro 走统一执行器，per-device 并发 1，全局 adb 子进程并发封顶，批次 `AbortController` 可取消 | 同一设备操作严格串行（现状 per-device mutex 已保证，`AndroidEmulatorService.ts:217,258-265`）；全局在途 adb 子进程数 ≤ 上限；批量任务可整体取消；多设备并行度由上限参数控制，数值在压测中标定 |
| 5 | 帧统计与自适应反馈闭环：渲染端上报帧间隔 p50/p95、丢帧、解码完成数，主进程据此调整下一会话的分辨率 / 码率档位 | 渲染端 1 s 节流上报指标；主进程维护档位状态机，会话重启时套用更保守档位；会话进行中只做跳帧，不热改编码器参数 | 档位切换可从日志复现；自适应前后的帧间隔 p95 用同一基准脚本对比；现状无任何运行时指标上报（`useAndroidVideoSurface.ts:69,172` 只写 `canvas.dataset` 调试属性） |

**总体判断**：功能链路已闭环（推 jar → reverse 通道 → 解包 → IPC → 双 sink 直绘），实测 720p/4 Mbps 下 WASM 软解 47.6 fps、零丢帧（`research.md:150-151`）。主要缺口是：**链路内没有背压 / 丢旧帧策略**、**不可见时不停流**、**重连无清理与重试**、**批量操作无全局并发与取消口径**、**运行时没有可量化的性能指标**。硬解（WebCodecs）受主窗口 `webSecurity:false` 限制不可用，本方案不改安全配置，候选路径与成本见第 6 节。

---

## 1. 现状证据

### 1.1 涉及文件与角色

| 文件 | 角色 | 规模 / 关键行 |
| --- | --- | --- |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 推 jar → 建立 scrcpy 会话 → `consume()` 解 session/media packet → 回调 `onPacket`；控制通道写入 | 340 行；`consume()` L312-339；`stop()` L200-211；会话选项 L282-292 |
| `src/main/features/android/observation/screenCapture.ts` | 截图兜底：raw screencap / PNG → nativeImage 编码 → base64 | 170 行；RGBA→BGRA 拷贝 L48-57；编码 L69-89；两条返回路径 L95-170 |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts` | 双 sink：有 `VideoDecoder` 走 WebCodecs（2D canvas），无则 tinyh264 WASM + WebGL；包订阅与分发 | 249 行；WebCodecs sink L49-134；WASM sink L136-186；订阅 L229-232 |
| `src/main/features/android/AndroidEmulatorService.ts` | 流会话表、viewer 表、快照轮询、设备互斥锁、macro / 安装 / 截图直连方法、事件广播 | 62.7 KB；会话类型 L152-165；mutex L217,258-265；`startStream` L1469-1488；`startVideoStream` L1495-1561；`broadcastSeedFrame` L1563-1585；`fallBackToSnapshot` L1587-1601；快照轮询 L1626-1663；`runMacro` L1307-1319；`runMacroDirect` L1321-1332；安装直连 L1139-1163 |
| `src/main/core/window/windowRegistry.ts` | 主窗口 main 预设：`sandbox:false / webSecurity:false / webviewTag:true / backgroundThrottling:false` | L88-98 |
| `src/main/services/MainWindowService.ts:468-475` | **webview 访客分区**的 webPreferences：`sandbox:true / webSecurity:true`（注意：这是 webview 客人，不是主窗口） | L472 |
| `src/main/ipc/IpcApiService.ts:108-110` | `broadcast` → `WindowManager.broadcast` | — |
| `src/main/core/window/WindowManager.ts:754-763` | 广播实现：遍历所有托管窗口逐窗 `webContents.send`，每窗一次结构化克隆 | — |
| `src/shared/ipc/schemas/android.ts:134-146,178` | `AndroidVideoPacket` schema：`kind / keyframe / pts / data(Uint8Array)`；事件表 `android.video_packet` | — |
| `docs/dev/android-mirroring-research.md` | spike 实测（第 9 节）、E2E 实测（第 10 节）、验收口径（第 6 节 L93） | — |
| `vitest.config.ts:55-57,72-74`；`package.json:13-17` | vitest bench 项目：main / renderer 各有 `*.bench.ts` 纳入规则；脚本 `bench:main` / `bench:renderer` | 当前仓库 **0 个 `.bench.ts` 文件**（glob 全仓无命中） |

### 1.2 帧链路现状（实测与代码证据）

```
设备 MediaCodec 硬编
  → scrcpy server jar（设备端 /data/local/tmp/scrcpy-server.jar，scrcpyVideoSession.ts:23）
  → adb 隧道（@yume-chan/adb-scrcpy，scrcpyVideoSession.ts:263-294）
  → ScrcpyVideoSession.consume() for-await 流（scrcpyVideoSession.ts:318-333）
  → onPacket({ deviceId, kind, keyframe, pts, data })（scrcpyVideoSession.ts:326-332）
  → IpcApiService.broadcast('android.video_packet', packet)（AndroidEmulatorService.ts:1519-1522）
  → WindowManager.broadcast 逐窗 send（WindowManager.ts:754-763）
  → useIpcOn('android.video_packet') 按 deviceId 过滤（useAndroidVideoSurface.ts:229-232）
  → sink.write → WebCodecs VideoDecoder 或 tinyh264 WASM → <canvas> 直绘
```

**实测数字（来源 `research.md` 第 10 节 L146-158，同一台 AVD，720p 上限 / 4 Mbps，6 秒窗口）**

| 指标 | 数值 | 来源 / 采集口径 |
| --- | --- | --- |
| 渲染端收到的 H.264 数据帧 | 47.6 fps（287 帧 / 6.03 s） | `research.md:150`；E2E 脚本 `video-e2e.mjs` 按帧计数 |
| WASM 解码并上屏帧 | 47.6 fps，零丢帧，`framesSkipped` 未增长 | `research.md:151` |
| 单帧载荷 / 码率 | 0.9 KB / 帧，0.36 Mbps | `research.md:152` |
| 首帧到 `stream_mode=video` | 约 2.6 s（含 push jar + server 启动 + 首关键帧） | `research.md:153` |
| 编码尺寸 | 328×720（竖屏，长边压到 720） | `research.md:154` |
| video 模式下截图轮询 | 0 次（仅启动 1 帧种子图） | `research.md:155` |
| 关闭应用后设备端残留 | 无 scrcpy 进程 | `research.md:156`，`ps -A` 核查 |

**spike 对照（`research.md:112-116`，headless AVD，Android 15 / 1080×2400）**

| 配置 | 帧率 | 码率 | 平均帧大小 | 首帧 | 帧间隔 p50 / p95 |
| --- | --- | --- | --- | --- | --- |
| 540p / 4 Mbps | 28.3 fps | 0.90 Mbps | 4.0 KB | 149 ms | 20.8 / 100.5 ms |
| 1080p / 4 Mbps | 24.4 fps | 1.58 Mbps | 8.1 KB | 310 ms | 29.0 / 107.4 ms |
| 1080p / 8 Mbps | 21.9 fps | 1.26 Mbps | 7.2 KB | **4884 ms（异常值）** | 32.3 / 107.6 ms |

- Node 解复用进程 RSS ≈ 55 MB（不含解码与渲染），10 秒连续推流无内存增长（`research.md:119`）。
- 1080p/8 Mbps 的 4.9 s 首帧为单次异常，同链路另两次 149 / 310 ms；推测旧会话 server 进程未退出导致端口 / 虚显竞争（`research.md:122`）。
- 长时（>10 分钟）稳定性**未实测**（`research.md:160` 明确标注）；多设备并发 **未实测**；WASM 解码 CPU 占用仅有「720p/50fps 尚可」的定性描述（`research.md:160`），无百分比基线。

### 1.3 内存与 GC 现状（逐帧拷贝链路）

**视频帧（H.264 编码包，当前链路）**

| # | 环节 | 拷贝 / 分配 | 证据 |
| --- | --- | --- | --- |
| 1 | 主进程解复用 | 库流式产出 `Uint8Array`，`onPacket` 传引用，应用层未见显式拷贝；底层 buffer 是否复用**未实测** | `scrcpyVideoSession.ts:318-332` |
| 2 | 主 → 渲染 IPC | `broadcast` 逐窗 `webContents.send`，每个接收窗一次结构化克隆；包内 `data: Uint8Array`（schema `android.ts:144`）。窗数为 W 时克隆 W 次 | `WindowManager.ts:754-763`；`IpcApiService.ts:108-110` |
| 3a | WebCodecs sink | 关键帧时把 config + data 合并进新 `Uint8Array`（1 次拷贝）；delta 帧引用直接进 `EncodedVideoChunk` | `useAndroidVideoSurface.ts:115-119` |
| 3b | WASM sink | chunk 引用交给 writer；WASM 解码器内部的 YUV 拷贝在库内，应用层不计 | `useAndroidVideoSurface.ts:162-169` |
| 4 | 视频路径无 base64 | 与快照路径不同，视频帧不做字符串编码 | 对照 `screenCapture.ts:123,151,163` |

**快照帧（兜底路径，`screenCapture.ts`）**

| # | 环节 | 拷贝 / 分配 | 证据 |
| --- | --- | --- | --- |
| 1 | raw screencap RGBA | `exec-out screencap` 取回整帧 Buffer | `screenCapture.ts:105-108` |
| 2 | RGBA→BGRA | `Buffer.allocUnsafe` 新缓冲 + 逐像素循环（1 次整帧拷贝） | `screenCapture.ts:48-57` |
| 3 | nativeImage 编码 | 可选 resize → `toJPEG` / `toPNG`（编码内部分配） | `screenCapture.ts:75-89` |
| 4 | base64 | `toString('base64')` 再生成字符串（二进制膨胀 4/3 倍），随 IPC 传字符串 | `screenCapture.ts:123,151,163` |

裸像素推导：`W × H × 4` 字节。1080×2400 × 4 = **10.37 MB**（与 `research.md:128` 的「10.4 MB 像素搬运」一致）。这是快照路径内存与 GC 的主要来源；视频路径只搬编码包，实测 0.9 KB/帧。

**VideoFrame 生命周期（WebCodecs sink）**

- 新解码帧到来：`pending?.close()` 后替换（`useAndroidVideoSurface.ts:86-87`）。
- rAF 绘制后 `frame.close()`（`useAndroidVideoSurface.ts:65-66`）。
- `reset()` 关闭残留 `pending`（`useAndroidVideoSurface.ts:78`）；`dispose()` 取消 rAF 并 `reset()`（`useAndroidVideoSurface.ts:128-132`）。
- 现状未见 `VideoFrame` 泄漏路径，但「pending 尚未绘制就被替换 / close」的路径只靠 sink 内部计数，没有外部可观测的未关闭帧统计。WASM sink 无 `VideoFrame` 对象，资源随 `decoder.dispose()` 释放（`useAndroidVideoSurface.ts:178-184`）。

**跨设备共享帧缓冲的可行性判断**

- **Transferable ArrayBuffer**：当前 `broadcast(...args)` 未传 transfer list；transfer 会 detach 主进程缓冲，同一缓冲不能向两个窗 transfer。仅在「单接收者」专用通道下可行。
- **SharedArrayBuffer**：需要 COOP/COEP 跨域隔离；主窗口 `webSecurity:false` + `file://` 附件 + `webviewTag:true`（`windowRegistry.ts:91-95`）使隔离前提不成立，本方案不采用。
- **结论**：维持逐帧结构化克隆；用单槽 / 双槽队列封顶待克隆积压，而不是做共享内存。

**稳态 RSS 预算**

- 验收口径：主进程 RSS 增量 **< 60 MB**（`research.md:93`）。
- 实测基线：解复用 Node RSS ≈ 55 MB，10 s 无增长（`research.md:119`）。留给排队包对象的余量约 5 MB。
- 排队编码字节推导：单会话槽位深度 D × 单帧字节 B。按 spike 最坏 B = 8.1 KB（1080p/4 Mbps，`research.md:115`）、D = 2，单会话 ≈ 16.2 KB；N 会话线性 N × 16.2 KB，相对 5 MB 余量可忽略。主进程真正的内存风险不在队列，而在解码实例与 canvas 纹理——那部分在渲染进程，需单独采样（见第 7 节）。

### 1.4 调度与生命周期现状

- **无丢旧帧策略**：WASM sink 用 promise chain 串行 `write`，chain 无深度上限（`useAndroidVideoSurface.ts:144,167-173`）；WebCodecs sink 为 rAF 单槽 `pending`（`useAndroidVideoSurface.ts:55,59-72`），新帧顶旧帧但旧帧已 `close`，应用层无丢弃计数。
- **无关键帧请求通道**：WebCodecs sink 仅在「无 decoder 时等关键帧」（`useAndroidVideoSurface.ts:111`）；配置包到达触发 `reset()`（`useAndroidVideoSurface.ts:105-109`）。当前协议客户端没有主动向设备端请求关键帧的实现。
- **不可见不停流**：渲染端 effect 在 `active` 为假时才 `stop_stream`（`useAndroidEmulator.ts:129-137`）；面板切走、窗口最小化、标签隐藏均无对应暂停。主窗口 `backgroundThrottling:false`（`windowRegistry.ts:96`），Chromium 不会替我们节流。
- **码率 / 分辨率写死**：会话选项 `maxSize=720`、`videoBitRate=4_000_000`、`maxFps=0`（`AndroidEmulatorService.ts:106-107`；`scrcpyVideoSession.ts:282-292`）；当前库版本不支持会话进行中热改编码器参数。
- **重连现状**：`startVideoStream` 带 15 s 启动超时（`AndroidEmulatorService.ts:110,1500-1508`）；`onFailure` 直接 `fallBackToSnapshot`（`AndroidEmulatorService.ts:1532-1539`），启动失败同样直接落快照（`AndroidEmulatorService.ts:1554-1559`）；**没有重试，也没有重连前旧 server 清理步骤**。`stop()` 只 `client.close()`（`scrcpyVideoSession.ts:200-211`）。
- **快照轮询**：`inFlight` 防重入（`AndroidEmulatorService.ts:1636-1637,1658`）；连续失败 20 次停流（`AndroidEmulatorService.ts:103,1646-1655`）；下一帧间隔 `max(40, intervalMs - elapsed)`（`AndroidEmulatorService.ts:1660-1662`）。
- **每帧写 DOM 属性**：两个 sink 每帧写 `canvas.dataset.decodedFrames`（`useAndroidVideoSurface.ts:69,172`），属于每帧 DOM 写入，仅用于调试。

### 1.5 并发现状

- **互斥锁粒度**：`deviceMutexes: Map<deviceId, Mutex>`，每设备一把（`AndroidEmulatorService.ts:217,258-265`）。跨设备天然可并行；同设备串行。
- **macro**：`runMacro` / `runMacroDirect` 整段持有 per-device mutex（`AndroidEmulatorService.ts:1315-1317,1328-1329`），百步 macro 期间同设备其他操作排队。
- **安装 / 截图直连**：`installApkDirect` / `installApkFromUrlDirect` / `launchAppDirect` 各自取 per-device mutex（`AndroidEmulatorService.ts:1145,1158,1167`）；底层 `adb install` 超时 120 s（`androidActions.ts:184-186`）。
- **全局并发**：无全局在途上限、无队列抽象、无批次级取消；取消只到单次调用的 `AbortSignal`（如 `androidActions.ts:186`）。
- **控制快路径不争锁**：scrcpy control socket 的 tap / swipe / key / text 先试 fast path，不取设备互斥锁（`scrcpyVideoSession.ts:129-188`；`research.md:171`）；回落 `adb shell input` 时才排队。

---

## 2. 目标设计

### 2.1 目标帧链路

```
设备 MediaCodec
  → scrcpy server（会话 A：epoch + seq）
  → 主进程 SessionDemux（按会话隔离；暂停期不向下转发）
  → 背压判断：viewer 可见？槽位可写？不可见 / 槽位满 → 计数丢弃，不积压
  → 定向发送（仅订阅该设备的窗口；不再全窗广播后按窗克隆）
  → 渲染端 SinkScheduler（单槽 latest-wins；统计帧间隔 / 丢弃 / 解码完成）
  → sink（WebCodecs 或 tinyh264）→ canvas 直绘
  → 1 s 节流回传指标 → 主进程档位控制器 → 下一会话套用档位
```

### 2.2 预算表（字节 / 帧、拷贝次数、内存上限）

| 项目 | 现状实测 / 推导 | 目标上限 | 依据与采集方法 |
| --- | --- | --- | --- |
| 单帧编码字节 B | 实测 0.9 KB（720p/4 Mbps，`research.md:152`）；spike 区间 4.0–8.1 KB（`research.md:114-116`） | 配置码率上限推导：4 Mbps ÷ 8 ÷ 30 fps ≈ 16.7 KB/帧（编码器封顶值，非实测） | 基准脚本逐帧 `data.length` 采样，分布 p50/p95 |
| 单帧 IPC 克隆次数 | 每窗 1 次结构化克隆，W 窗 W 次（`WindowManager.ts:754-763`） | 定向发送后：订阅窗数 W' 次；目标 W' ≤ 1（单面板场景） | 基准脚本统计 `send` 调用次数；克隆耗时用 `performance.now()` 包测 |
| 单会话待处理槽位 | WASM chain 无上限；WebCodecs 单槽 | 渲染端 1 槽（latest-wins）；主进程转发前 0–1 槽 | 压测 burst 后读槽位深度计数 |
| 主进程排队字节 | 未实测；推导 D × B | D=2 × 8.1 KB ≈ 16.2 KB/会话 | 长时基准记录 `memoryUsage()` 曲线 |
| 主进程 RSS 增量 | 基线解复用 ≈ 55 MB（`research.md:119`） | < 60 MB 增量（`research.md:93`） | 空闲基线 vs 10 分钟会话后 `process.memoryUsage().rss` 差值 |
| 渲染进程 RSS / CPU | **未实测**，无基线 | 先采基线，再定阈值（第 7 节） | E2E  harness 采样 renderer 进程 RSS 与 CPU% |
| 快照裸像素 | 推导 W×H×4；1080×2400 = 10.37 MB | 兜底路径限时、限频；不进入视频链路 | 代码推导，截图时 `capturedAt` 间隔统计 |
| 聚合入站带宽（多设备） | 推导 S = N × f × B；实测单设备 f=47.6、B=0.9 KB → 42.8 KB/s ≈ 0.34 Mbps（与 0.36 Mbps 实测吻合） | N=4 推导 ≈ 171 KB/s ≈ 1.37 Mbps（公式外推，**未实测**） | 压测 N=1/2/4 台 AVD 实测总字节/s 校验公式 |

### 2.3 调度状态机

**主进程会话状态**

```
starting ──出视频流──▶ video ──不可见/降温指令──▶ paused
   │                    │ ▲                          │
   │                    │ └────恢复可见 + 关键帧─────┘
   │                    ├─解码失败/流中断─▶ reconnecting（退避重试 ≤ K 次）
   │                    │                        │ 重试耗尽
   │                    │                        ▼
   └─启动失败/重试耗尽─▶ snapshot（轮询兜底）
```

- `starting`：等待会话包 / 首关键帧；种子帧先行撑布局（沿用 `broadcastSeedFrame`，`AndroidEmulatorService.ts:1563-1585`）。
- `video`：正常转发；收到渲染端降温反馈或窗口隐藏指令 → `paused`。
- `paused`：停止向下广播包，保留会话与 control socket；恢复后等下一关键帧再出画（关键帧到来前沿用最后一帧 canvas）。
- `reconnecting`：旧会话关闭 + 残留清理 → 指数退避重试；次数上限 K（建议 K=2，可配）；耗尽落 `snapshot`。
- `snapshot`：现有轮询路径，`inFlight` 防重入 + 失败计数（`AndroidEmulatorService.ts:1635-1663`）。

**渲染端 sink 状态**

```
idle ──收到 config──▶ configured ──收到关键帧──▶ decoding
                         ▲                          │
                         └──── config 变更/错误 ────┘
decoding：单槽 pending；新包到达替换旧包并记 dropped
```

### 2.4 自适应反馈闭环（边界诚实说明）

- **会话进行中**：设备端 MediaCodec 编码参数在会话建立时固定（`scrcpyVideoSession.ts:282-292`），当前库版本无热改码率 / 分辨率接口。进行中能做的只有：跳帧、暂停、降采样显示。
- **会话重启时**：主进程档位控制器根据上一周期渲染端上报的帧间隔 p95 / 丢弃率，在档位表（分辨率上限 × 码率）里升 / 降档；下一次 `startStream` 套用。
- 反馈量：渲染端 1 s 节流上报 `{ fps, intervalP50, intervalP95, dropped, decoded, lastFrameAgeMs }`；主进程只存最近一个窗口的聚合值。

---

## 3. 改动清单

| 文件 | 新增 / 修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts` | 修改 | 抽出 `SinkScheduler`（单槽 latest-wins + 统计计数）；两个 sink 只负责解码绘制；去掉每帧 `canvas.dataset` 写入（统计进 ref，节流读 state） | ~60 改 + ~40 新增 | 指标 schema 扩字段；不引新依赖 |
| `src/renderer/hooks/android/useAndroidEmulator.ts` | 修改 | 监听面板 / 窗口可见性，隐藏时发 `pause_stream`，恢复发 `resume_stream`；1 s 节流回传帧指标 | ~50 | 新 IPC 路由（见下） |
| `src/main/features/android/stream/frameScheduler.ts`（新增） | 新增 | 主进程侧会话帧门控：可见性标记、槽位判断、丢弃计数、定向发送选择 | ~110 | 复用 `loggerService`；日志不走 `console.log` |
| `src/main/features/android/stream/adaptiveController.ts`（新增） | 新增 | 档位状态机：p95 间隔 / 丢弃率 → 档位升降；输出下一会话 `maxSize / videoBitRate` | ~120 | 档位表为常量；输入来自渲染端上报 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 修改 | 重连前旧会话清理钩子；会话 epoch / seq 标记；超时与退出错误分类 | ~50 改 | 与 `AndroidEmulatorService` 重连状态机对接 |
| `src/main/features/android/AndroidEmulatorService.ts` | 修改 | 会话状态机补 `paused / reconnecting`；定向发送替换全窗广播；重连退避重试；指标接收落表 | ~120 改 | 复用现有 `streams` 表与 viewer 集合 |
| `src/main/features/android/concurrency/executor.ts`（新增） | 新增 | 批量执行器：per-device FIFO（并发 1）、全局在途上限、批次 `AbortController`、取消传播 | ~150 | `runMacro` / 安装 / 截图批量入口接入；现有 per-device mutex 保留为底层串行原语 |
| `src/shared/ipc/schemas/android.ts` | 修改 | 事件 / 请求 schema 补 `pause_stream / resume_stream / stream_stats` 与 packet 的 `epoch / seq`（与 W5 序号方案对齐） | ~30 | schema 校验沿用 zod |
| `src/main/features/android/observation/screenCapture.ts` | 修改（轻量） | 批量截图走执行器信号；base64 前记录编码耗时；不改编码算法 | ~20 改 | 无新依赖 |
| `src/main/features/android/stream/__tests__/frameScheduler.bench.ts`（新增） | 新增 | 单元 bench：burst 下压槽位深度 / 丢弃计数 / 分配稳定性 | ~90 | vitest bench main 项目（`vitest.config.ts:55-57`） |
| `src/renderer/hooks/android/__tests__/sinkScheduler.bench.ts`（新增） | 新增 | 单元 bench：latest-wins 策略、帧间隔统计、无积压内存曲线 | ~90 | vitest bench renderer 项目（`vitest.config.ts:72-74`） |
| `scripts/bench/android/stream-e2e.mjs`（新增） | 新增 | 独立 E2E 压测探针：真实 AVD，采 fps / p50/p95 / 首帧 / RSS / CPU / 丢帧 / IPC 往返 | ~200 | 可被 `test:e2e`（Playwright）或手动脚本调用；不放 vitest bench（bench 无法采进程 RSS/CPU/真实设备） |

> 行数为方案估算，实施时以实际 diff 为准；主进程新增运行时依赖进 `devDependencies` 之外的对应位置遵循仓库规范（主进程依赖进 `devDependencies` 的既有约定见仓库 AGENTS/CLAUDE 规范）。

---

## 4. 关键代码骨架

### 4.1 最新帧胜出调度器（渲染端，单槽 + 统计）

```ts
// src/renderer/hooks/android/stream/sinkScheduler.ts
// 单槽 latest-wins：新包顶掉旧包；统计帧间隔、丢弃、解码完成数。
// 不做 React state 更新，计数只写 ref；节流读由 hook 完成。

export interface SchedulerStats {
  received: number
  dropped: number
  decoded: number
  lastIntervalMs: number
}

export interface SchedulerPacket {
  kind: 'config' | 'data'
  keyframe: boolean
  pts: number
  data: Uint8Array
  epoch: number
  seq: number
}

type Writer = (packet: SchedulerPacket) => void

export class LatestFrameScheduler {
  private slot: SchedulerPacket | null = null
  private lastPts = -1
  private lastArrival = 0
  readonly stats: SchedulerStats = { received: 0, dropped: 0, decoded: 0, lastIntervalMs: 0 }

  constructor(private readonly write: Writer) {}

  push(packet: SchedulerPacket): void {
    this.stats.received += 1
    const now = performance.now()
    if (this.lastArrival > 0) this.stats.lastIntervalMs = now - this.lastArrival
    this.lastArrival = now

    // config 包必须立即下发，不能被顶掉；数据帧才走 latest-wins。
    if (packet.kind === 'config') {
      this.write(packet)
      this.slot = null
      return
    }
    if (this.slot) this.stats.dropped += 1
    this.slot = packet
    this.flush()
  }

  /** 由 sink 的完成回调驱动排空；sink 忙时槽位保留最新一帧。 */
  flush(): void {
    const pending = this.slot
    if (!pending) return
    // 乱序保护：seq 倒退的包不入写。
    if (this.lastPts >= 0 && pending.seq < this.lastPts) {
      this.stats.dropped += 1
      this.slot = null
      return
    }
    this.slot = null
    this.lastPts = pending.seq
    this.write(pending)
  }

  markDecoded(): void {
    this.stats.decoded += 1
  }

  reset(): void {
    this.slot = null
    this.lastPts = -1
    this.lastArrival = 0
  }
}
```

### 4.2 自适应档位控制器（主进程，反馈 → 下一会话档位）

```ts
// src/main/features/android/stream/adaptiveController.ts
// 依据渲染端上报的帧间隔 p95 与丢弃率，在固定档位表内升降。
// 会话进行中不热改编码器；档位只作用于下一次会话建立。

export interface StreamStats {
  fps: number
  intervalP95: number
  dropped: number
  decoded: number
}

export interface QualityTier {
  label: string
  maxSize: number
  videoBitRate: number
}

// 档位表取值对照 spike 实测（research.md:114-116）：
// 720p/4M 实测 0.9 KB/帧；1080p/4M 平均 8.1 KB/帧、p95 107 ms。
const TIERS: QualityTier[] = [
  { label: 'low', maxSize: 540, videoBitRate: 2_000_000 },
  { label: 'default', maxSize: 720, videoBitRate: 4_000_000 },
  { label: 'high', maxSize: 1080, videoBitRate: 4_000_000 }
]

const P95_STRESS_MS = 80 // 高于 spike 540p p95 100.5 ms 的保守下界，标定后调整
const DROP_RATIO_STRESS = 0.05

export class AdaptiveController {
  private tierIndex = 1

  observe(stats: StreamStats): void {
    const dropRatio = stats.decoded === 0 ? 0 : stats.dropped / (stats.decoded + stats.dropped)
    const stressed = stats.intervalP95 > P95_STRESS_MS || dropRatio > DROP_RATIO_STRESS
    if (stressed) {
      this.tierIndex = Math.max(0, this.tierIndex - 1)
    } else if (stats.intervalP95 < 40 && dropRatio === 0 && this.tierIndex < TIERS.length - 1) {
      this.tierIndex += 1
    }
  }

  current(): QualityTier {
    return TIERS[this.tierIndex]
  }
}
```

> 阈值 `P95_STRESS_MS` / `DROP_RATIO_STRESS` 为初始建议值，必须在 E2E 基准采到 p95 分布后回标；文档不把它写成已验证结论。

---

## 5. 复用与依赖

- **不引入新解码库**。现有两个解码路径沿用现状：
  - WebCodecs `VideoDecoder`（`useAndroidVideoSurface.ts:84-100`）：Chromium 内置，实测 `avc1.42E01E / 4D401E / 640028` 三个 H.264 profile `supported=true`（`research.md:121`）。能力边界：仅 H.264（AVC）；HEVC / AV1 不在当前 scrcpy 配置与实测范围内；`VideoDecoder` 受 secure context + webSecurity 双重门控。
  - `@yume-chan/scrcpy-decoder-tinyh264` 2.1.0（`package.json:399`）：WASM 软解 + YUVCanvas/WebGL。能力边界：H.264 软解，占宿主 CPU；无 GPU 加速；长时内存占用未实测（`research.md:160`）。
- **复用现有 utility process 框架**：`src/main/core/utilityProcess/`（`UtilityProcessManager`、`electronProcessAdapter.ts:13-21` `utilityProcess.fork` + `MessageChannelMain`）。该框架可用于把 WASM 软解移出渲染进程做隔离，但 **utility process 是 Node 上下文，没有 Blink / WebCodecs，`VideoDecoder` 在其中为 `undefined`**——它解决的是软解 CPU 隔离，不是硬解。
- **复用现有 IPC 门面**：`IpcApiService.broadcast / send`（`IpcApiService.ts:108-132`）、`useIpcOn`；定向发送用 `send`，避免全窗克隆。
- **复用现有互斥原语**：`async-mutex` per-device 锁（`AndroidEmulatorService.ts:217,258-265`）作为执行器的底层串行原语，不另造锁。
- **日志规范**：走 `loggerService.withContext(...)`（`scrcpyVideoSession.ts:9`、`AndroidEmulatorService.ts:86`），禁 `console.log`。
- **测试基建**：vitest bench 项目已存在（`vitest.config.ts:55-57,72-74`；`package.json:15-16`）；E2E 走现有 Playwright 体系（`package.json:105`）。

---

## 6. 风险与回滚

### 6.1 硬解路径候选（不改 `webSecurity`）

主窗口 `webSecurity:false` 导致 `VideoDecoder` 为 `undefined`（`windowRegistry.ts:94`；`research.md:143`；检测点 `useAndroidVideoSurface.ts:199`）。注意 `MainWindowService.ts:472` 的 `webSecurity:true` 是 webview 访客分区，与主窗口无关，不能混用。**本方案不修改主窗口安全配置。**

| 候选 | 机制 | 可行性 | 成本 | 结论 |
| --- | --- | --- | --- | --- |
| A. 隐藏的安全子窗口承载 WebCodecs | 新建 `sandbox:true / webSecurity:true` 的本地 html 隐藏 BrowserWindow；主进程把编码包 IPC 发过去；`VideoDecoder` 出 `VideoFrame` → `createImageBitmap` → 把 `ImageBitmap` transfer 回主窗口 canvas 绘制 | `research.md:143` 记录：同一进程内默认 webPreferences 的窗口可拿到 `VideoDecoder`；`ImageBitmap` 可结构化克隆 / transfer | 额外渲染进程一份基线 RSS（**未实测**，需先采）；每帧「编码包入 + 位图出」两次 IPC；位图 GPU 纹理跨进程生命周期管理；隐藏窗口生命周期 / 可见性保活；需要新 preload 与桥接协议 | **P2 候选**。仅当基准证明 WASM 软解在 CPU / 发热 / 长时稳定性上不达标时再做 spike；不预先实施 |
| B. utility process 解码 | 复用 `core/utilityProcess` 框架，把解码挪到子进程 | utility process 为 Node-only：无 Blink、无 WebCodecs，`VideoDecoder` 不可用；只能跑 WASM 软解 | 子进程 RSS + 每帧像素 / 位图回传 IPC；隔离了渲染主线程，但软解 CPU 总量不降 | **不是硬解路径**。仅作为「软解移出渲染进程、避免卡 UI」的隔离选项评估 |
| C. 维持双 sink，WASM 兜底 | 现状 | 已实测可用：47.6 fps、零丢帧（`research.md:150-151`） | 软解 CPU 待长时基准标定 | **当前基线路线** |

**明确结论**：不翻 `webSecurity`。硬解唯一不改安全配置的通路是候选 A（安全隐藏窗口），但它是一笔额外渲染进程 + 跨进程位图往返的成本，必须先用第 7 节基准证明现状软解不达标再启动；候选 B 不解决硬解。

### 6.2 其他风险

| 风险 | 触发条件 | 影响 | 缓解 / 回滚 |
| --- | --- | --- | --- |
| 长时内存增长 | >10 分钟会话（现状未实测，`research.md:160`） | WASM 实例 / canvas 纹理 / 帧槽累积，RSS 爬升 | 基准跑 10/30 分钟两条曲线；槽位封顶 1；会话切换 `disposeSink` 释放（`useAndroidVideoSurface.ts:207-210,246`）；异常时一键回退到现状 sink 装配 |
| GPU 上下文丢失 | 设备唤醒 / 锁屏 / 显卡驱动重置 / 显示器热插拔 | WebGL canvas 丢上下文，tinyh264 黑屏；WebCodecs GPU decoder 报错 | sink `error` 回调现有 `reset()` 路径（`useAndroidVideoSurface.ts:90,124-126`）；补上下文丢失事件监听与重配；回落快照兜底 |
| 多设备互相拖累 | N 台同时投屏，渲染主线程串行软解 | 一台慢拖慢全部面板帧率 | 调度器按设备隔离槽位与统计；执行器全局并发上限；必要时把软解按设备分到隔离环境（候选 B 思路）；压测 N=1/2/4 标定 |
| 隐藏窗口硬解桥接故障（候选 A） | 位图回传丢失 / 进程退出 | 画面黑屏 | 桥接带心跳与降级：子进程退出 → 自动回落主窗口 WASM sink；该路径默认关闭，按开关启用 |
| 重连抖动 | 旧 server 未退净就起新会话 | 复现 4.9 s 首帧异常（`research.md:122`） | 重连前清理 + 退避；清理失败则落快照，不反复硬起 |
| 定向发送回归 | 多窗口订阅同一设备时漏发 | 某面板无画面 | `send` 前 viewer 表核对；保留广播为故障兜底开关；E2E 断言多窗订阅 |

---

## 7. 验收标准

### 7.1 基准分层

**第一层：vitest bench（纯函数 / 策略，可重复跑）**

- 位置：main 项目 `src/main/**/*.bench.ts`、renderer 项目 `src/renderer/**/*.bench.ts`（纳入规则 `vitest.config.ts:55-57,72-74`）；脚本 `pnpm bench:main` / `pnpm bench:renderer`（`package.json:15-16`）。
- 用例：
  1. 调度器 burst：注入 3× 帧率包序列，断言槽位深度 ≤1、`dropped` 计数等于被顶包数、跑完无分配增长（bench 采样内存差值）。
  2. 档位控制器：给定 p95 / 丢弃率序列，断言升降档方向正确、不越界。
  3. 包负载克隆成本：按实测 0.9 KB / spike 8.1 KB 两档，测 `structuredClone` 耗时分布。

**第二层：E2E 压测探针（真实设备 / 进程指标）**

- 位置：`scripts/bench/android/stream-e2e.mjs`（独立 mjs，可被 Playwright 调用或手动运行）。vitest bench 不采进程 RSS / CPU / 真实设备，故这部分不走 bench。
- 采集点与指标：

| 指标 | 采集方法 | 基线 / 阈值 |
| --- | --- | --- |
| fps | 探针统计窗口内解码完成帧 / 时长；渲染端 `decoded` 计数上报 | 720p/4 Mbps 同配置 6 s 窗口 ≥ 实测基线 47.6 fps（`research.md:150`）；基线未覆盖的配置先采数再定阈值 |
| 帧间隔 p50 / p95 | 渲染端按到达 / 绘制时间打时间戳，1 s 窗口分位数 | 记录对照 spike（540p p50 20.8 / p95 100.5 ms；1080p p50 29.0–32.3 / p95 107.4–107.6 ms，`research.md:114-116`）；不预设改善倍数 |
| 首帧 | 从 `start_stream` 请求到首帧上屏时间戳 | ≤ 实测基线 2.6 s（`research.md:153`）；重连恢复 ≤ 3 s（`research.md:93`） |
| 主进程 RSS | `process.memoryUsage().rss` 空闲基线 vs 会话后差值 | 增量 < 60 MB（`research.md:93`）；10 分钟会话曲线无单调上升 |
| 渲染进程 RSS / CPU | 探针读 renderer 进程 RSS 与 CPU%（`os.cpuUsage` 或系统进程接口） | **先采基线再定阈值**；文档不写无基线的 CPU 承诺 |
| 丢帧 | 区分两类：(a) 调度器 latest-wins 顶掉的旧包；(b) 解码器漏帧。分别计数 | 解码器漏帧目标 0（现状基线零丢帧，`research.md:151`）；(a) 只在拥塞时出现并可解释 |
| IPC 往返 | packet 带主进程发送时间戳，渲染端收到打戳，算 p50 / p95 | 先采基线；无基线前不设阈值 |
| 多设备聚合 | N=1/2/4 台 AVD，测总入站字节/s、各端 fps、CPU | 对照推导式 S = N × f × B（第 2.2 节）；偏差记录为实测结论 |

### 7.2 验收口径纪律

- 每个数字要么来自实测（标注文档小节 / 脚本采集点），要么给出推导公式（第 2.2 节）。
- 未实测项（多设备、长时、渲染进程 RSS/CPU、IPC 往返）先补基线，再谈阈值；不写「预计提升 N 倍」。
- 所有性能断言在基准脚本里可复跑；日志与计数走 `loggerService` / ref 统计，不靠目测。

---

## 8. 工作量与优先级

> 人日为方案估算，按一名熟悉本仓库的开发；含单元测试与基准接线，不含候选 A 的隐藏窗口硬解 spike。

| 优先级 | 条目 | 内容 | 估算人日 |
| --- | --- | --- | --- |
| P0 | 调度器 + 丢帧计数 | 渲染端 `LatestFrameScheduler` 接入双 sink；去掉每帧 DOM 写入；统计 ref | 1.5 |
| P0 | 不可见降温 | 面板 / 窗口隐藏 → `pause_stream`；恢复 → `resume_stream` + 等关键帧；主进程门控转发 | 1.5 |
| P0 | 重连清理 + 退避重试 | 旧会话清理、错误分类、K 次退避、耗尽落快照；epoch / seq 标记 | 2.0 |
| P0 | 基准第一层（vitest bench） | 调度器 / 档位 / 克隆负载三组 bench | 1.5 |
| P1 | 自适应反馈闭环 | `stream_stats` 上报、档位控制器、下一会话套用；schema 扩字段 | 2.0 |
| P1 | 批量执行器 | per-device FIFO + 全局上限 + 批次取消；macro / 安装 / 截图接入 | 2.5 |
| P1 | 定向发送 | 全窗广播改为按 viewer 订阅发送；多窗回归断言 | 1.0 |
| P1 | 基准第二层（E2E 探针） | `stream-e2e.mjs`：fps / 间隔 / 首帧 / RSS / CPU / 丢帧 / IPC 往返；多设备 N=1/2/4 | 2.0 |
| P2 | 长时稳定性与 GPU 丢失防护 | 10/30 分钟曲线、上下文丢失重配、监控告警埋点 | 1.5 |
| P2 | 候选 A 硬解 spike（仅在基准证明软解不达标时启动） | 安全隐藏窗口 + VideoDecoder + ImageBitmap 回传 + 降级回落 | 3.0（spike，不计入主干承诺） |

**P0 小计 ≈ 6.5 人日；P1 小计 ≈ 7.5 人日；P2 小计 ≈ 1.5 人日（不含硬解 spike）。**

P0 先把「不积压、不空转、可恢复、可测量」落地；P1 补自适应与批量并发；P2 视基准结果决定是否投入硬解隔离路线。
