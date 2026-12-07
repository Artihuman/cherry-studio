# 安卓投屏/模拟器开源项目调研与借鉴方案

状态：调研完成，待决策实施
调研方式：GitHub API 取活跃度/许可证，拉取关键源码与协议文档核对

## 1. 调研结论

star 高的"安卓模拟器"项目基本帮不上忙——它们要么是 QEMU/system 级模拟器（AOSP emulator、Android-x86），要么是 Linux 容器方案（Waydroid、redroid），都不可能塞进 Electron 应用里替换现有 AVD。**真正值得借鉴的是"投屏"这条线**：把手机/模拟器的画面高效搬到桌面并反向输入。

其中 `Genymobile/scrcpy` 是事实标准：156,783 stars，Apache-2.0，仍在活跃更新，QtScrcpy（33.2k）、escrcpy（12.6k）、ws-scrcpy（2.6k）全部基于它。它的核心思路是**设备端用 MediaCodec 硬编，宿主端只收 H.264 裸流**——编码不占宿主 CPU，内存占用极小，这也是"性能强劲、内存占用小"的根源。我们现在的瓶颈恰好是宿主端每帧做一次 `adb screencap` + 像素搬运。

| 项目 | Stars | 许可证 | 语言 | 最近推送 | 对我们的价值 |
| --- | --- | --- | --- | --- | --- |
| Genymobile/scrcpy | 156,783 | Apache-2.0 | C | 2026-12-06 | **协议与架构蓝本**（设备端编码 + 裸流） |
| barry-ran/QtScrcpy | 33,201 | Apache-2.0 | C++ | 2026-10-15 | 多设备管理、窗口/键鼠映射的产品化参考 |
| viarotel-org/escrcpy | 12,577 | Apache-2.0 | JavaScript | 2026-12-07 | **Electron 集成参考**：进程拉起、设备列表、参数 UI |
| yume-chan/ya-webadb | 3,321 | MIT | TypeScript | 2026-12-04 | **现成 TS 客户端**：`@yume-chan/scrcpy` 2.3.0 / `adb-scrcpy` 2.3.2 / `scrcpy-decoder-webcodecs` |
| DeviceFarmer/stf | 4,713 | Apache-2.0 | TypeScript | 2026-12-07 | Node 服务端设备状态机（ready/using/busy）、多设备调度 |
| NetrisTV/ws-scrcpy | 2,636 | MIT | TypeScript | 2026-11-16 | **Node/TS 端最像我们的实现**：起 scrcpy-server、四套解码器 |
| openstf/minicap | 1,860 | NOASSERTION | C++ | 2024-06-04 | JPEG 帧流兜底方案（低内存、帧率低），已停更 |
| google/android-emulator-container-scripts | 2,122 | Apache-2.0 | Python | 2026-10-06 | 容器化 AVD，与本机场景无关 |

注：`jackpal/Android-Terminal-Emulator`（3.1k）是终端模拟器，同名不同物，排除；`redroid`/`Waydroid` 是 Linux 容器 Android，Windows 桌面不可用，排除。

## 2. 值得直接借鉴的三层

### L1 协议层：scrcpy 的帧协议（Apache-2.0，可直接实现）

官方 `doc/develop.md` 明确写了客户端要解析的东西，且提供"独立服务器"模式，不需要 scrcpy 桌面端：

- 连接方式：`adb push scrcpy-server.jar` → `adb forward tcp:<port> localabstract:scrcpy` → 设备端 `app_process` 起服务；也可用 `adb reverse` 反连。
- 视频 socket：先 4 字节 codec id（`h264`），每次会话 12 字节 **session packet**（宽高，旋转时重发），之后每个 **media packet** 带 12 字节帧头：`media flag(1) | config flag(1) | keyframe flag(1) | PTS(61) | size(32)`。
- `raw_stream=true` 可关掉全部头，直接吐裸 H.264——但我们更该用带头模式，因为需要 PTS 做丢帧判断、需要 keyframe 标志做重连。

这套协议比我们原方案的 `screenrecord` 强在四点：没有 180 秒上限、码率/分辨率/帧率可协商、支持真机与模拟器、config packet（SPS/PPS）单独下发便于解码器重建。

### L2 现成实现：ya-webadb 的 TypeScript 客户端（MIT）

它不只是"能抄"，可以直接当依赖用，包结构已按职责拆好：

```
adb-scrcpy            # 用 @yume-chan/adb 引导 scrcpy 会话
scrcpy                # 协议解析（版本、options、视频流）
scrcpy-decoder-webcodecs  # WebCodecs 解码器
scrcpy-decoder-h264bsd    # 纯 WASM 软解兜底
fetch-scrcpy-server   # 下载/校验 server jar
media-codec           # codec 元信息
```

风险：它自带一套纯 JS 的 ADB 协议栈（`@yume-chan/adb`），与我们现有的 `adb.exe` 子进程层是**双栈**。建议先用它做 0.5 天可行性 spike（不落主干），验证画面与延迟；验证通过后，主干仍自研最小客户端（300–400 行，直接复用我们已有的 adb 通道），避免长期背两套 ADB。

### L3 服务端架构：ws-scrcpy / STF

- ws-scrcpy 的 `src/server/goog-device/ScrcpyServer.ts`：进程拉起、`nohup app_process`、按进程名查 PID、版本不匹配时替换 server，正是我们 `AndroidEmulatorService` 缺的那层"流进程生命周期"。
- ws-scrcpy 的解码器矩阵（MSE / Broadway / TinyH264 / WebCodecs）说明一件事：**Electron 里 WebCodecs 是首选，WASM 软解只作兜底**。
- STF 的设备状态机（ready / using / busy + 断线重连 + 多消费者）值得借到我们的多设备管理里：现在我们的 `StreamSession` 只有 viewers 计数和 failures，没有"设备被别处占用/断线重连"的建模。

## 3. 对我们代码的具体改进

| 优先级 | 改造 | 借鉴来源 | 落点文件 | 预期收益 |
| --- | --- | --- | --- | --- |
| P0 | 视频通道：scrcpy-server + H.264 裸流 → WebCodecs 解码 → canvas | scrcpy 协议 + ya-webadb 解码器 | 新增 `features/android/stream/scrcpySession.ts`、`scrcpyProtocol.ts` | 30–60 fps，宿主零编码、内存 < 50 MB |
| P0 | 输入通道：常驻 control socket 替代 `adb shell input` | scrcpy control 协议 | 新增 `stream/controlChannel.ts`，替换 `actions/androidActions.ts` 的点击/滑动 | 单次操作从 ~100–200 ms（每次起进程）降到 ~20–40 ms |
| P1 | 帧调度：最新帧胜出、可见性暂停、失败退避 | ws-scrcpy / STF | `AndroidEmulatorService` stream session | 不再排队、不空转 |
| P1 | 渲染：canvas + rAF 合并，去掉 `data:` URL | ws-scrcpy WebCodecs player | `AndroidEmulatorPane.tsx`、`useAndroidEmulator.ts` | 消除每帧全量重渲染与字符串解码 |
| P1 | 本机模拟器快速路径：保留已实测的 gRPC 直采（15–20 fps） | Google emulator gRPC | 新增 `stream/emulatorGrpc.ts` | 模拟器免装 server、免 push jar |
| P2 | 设备状态机：ready/using/busy、断线重连、多消费者 | DeviceFarmer/stf | `AndroidEmulatorService` + `shared/ipc/schemas/android.ts` | 多设备/多窗口不再互相踩 |
| P2 | server 版本管理：按设备 ABI/版本推送对应 jar，校验版本号 | ws-scrcpy `ScrcpyServer.ts` | `stream/scrcpyServerInstaller.ts` | 升级不再手改 |

关于"内存占用小"：真正的杠杆不是客户端优化，而是**把编码交给设备端 MediaCodec**（scrcpy 路线）或**让模拟器自己出帧**（gRPC 路线）。现在 10.4 MB/帧裸像素在 Node 里过一遍，再 base64 一次，本身就是内存与 GC 的主要来源。

## 4. 两条路的取舍（结合上一轮实测）

| 场景 | 推荐通道 | 依据 |
| --- | --- | --- |
| 本应用启动的 AVD | **gRPC 直采**（已实测 15–20 fps） | 零推送、零解码器，实现最小 |
| 真机 / 远端 adb / Android Studio 启的模拟器 | **scrcpy-server**（实测 22–28 fps） | gRPC 覆盖不到，且码率可控 |
| 兜底（无 gRPC 又无 jar） | 现有 `adb screencap` + canvas 优化 | 从 1 fps 抬到 2–3 fps |

两者共用同一套渲染底座（canvas + 二进制载荷 + 最新帧丢弃），所以先做底座不会浪费。

## 5. 许可证与合规

- 本项目是 **AGPL-3.0**。Apache-2.0 与 MIT 均可并入，但需保留版权声明：scrcpy 的 `LICENSE` 与 `NOTICE` 必须随分发包提供；`scrcpy-server.jar` 属 Apache-2.0 二进制，同样要附许可证文本并可获取源码。
- `@yume-chan/*` 为 MIT，可直接作为 npm 依赖，保留 LICENSE 即可。
- 不建议复制 GPL-2.0-only 项目的代码（与本项目许可证不兼容）；`openstf/minicap` 标注 NOASSERTION，若要用需先确认其实际许可证。

## 6. 工作量与验证

- 0.5 天：spike —— 用 `@yume-chan/adb-scrcpy` 打通 AVD 画面（不进主干），记录 fps/延迟/内存。
- 3 天：主干实现 —— 协议客户端 + server 安装/拉起 + WebCodecs 解码 + canvas 渲染 + 输入 socket。
- 1 天：回落与测试 —— gRPC/静态抓帧/scrcpy 三通道能力探测与降级，单测（协议解析、版本校验、断线重连），真机 E2E 回归。
- 验收：模拟器 ≥ 15 fps、真机 ≥ 30 fps；点击延迟 < 100 ms；主进程 RSS 增量 < 60 MB；断流 3 秒内自动恢复。

## 7. 风险与未验证项

1. **server jar 获取**：本机 GitHub HTTPS 直连被阻断（API 可用、raw/release 不通）。需要选定分发方式（随包内置 / 国内镜像 / 首次启动下载并校验 sha256）。
2. **server jar 获取**：官方 release 直连不通，本次经 `gh-proxy.com` 镜像拿到 `scrcpy-server-v3.3.3`（90 KB）验证通过；正式实现需要内置或做带 sha256 校验的首启下载。ws-scrcpy vendor 的 jar 是改造版（`1.19-ws8`），不能当官方 server 用。
3. **协议版本漂移**：scrcpy 4.x 的 session/media packet 结构在 2.x 有过变化，客户端与 jar 必须同版本锁定，需在代码里做强校验。
4. **Electron 打包**：jar 与 `app_process` 调用要走 `asarUnpack`，否则打包后读不到。
5. **Windows 进程树**：`adb shell app_process` 是子进程再套远端进程，退出时要做双向清理，避免残留占屏。
6. **真机兼容**：部分厂商 ROM 的 MediaCodec 会返回异常尺寸或拒绝 `SurfaceControl`，需要 `downsize_on_error` 与降级路径。

## 8. 建议的下一步

先做 0.5 天 spike（L2 现成库跑通 AVD），拿真实 fps/延迟/内存数字，再决定主干是"自研最小客户端"还是"长期依赖 `@yume-chan/*`"。这与上一轮的方向不冲突：gRPC（模拟器）+ scrcpy（真机）+ 静态抓帧（兜底）是三档并存，共用渲染底座。

## 9. spike 实测结果（2026-12-07，emulator-5554，Android 15 / 1080×2400）

环境：`@yume-chan/adb` + `adb-scrcpy` + `scrcpy` 2.3.0，server jar 3.3.3（经镜像获取），Node 22，headless AVD，连续滑动注入动作。脚本在 `E:\Develop\Android\temp\scrcpy-spike\`（`probe.mjs`、`probe-input.mjs`、`probe-webcodecs2.cjs`）。

| 配置 | 实测帧率 | 码率 | 平均帧大小 | 首帧延迟 | 帧间隔 p50 / p95 |
| --- | --- | --- | --- | --- | --- |
| 540p / 4 Mbps | **28.3 fps** | 0.90 Mbps | 4.0 KB | 149 ms | 20.8 / 100.5 ms |
| 1080p / 4 Mbps | **24.4 fps** | 1.58 Mbps | 8.1 KB | 310 ms | 29.0 / 107.4 ms |
| 1080p / 8 Mbps | 21.9 fps | 1.26 Mbps | 7.2 KB | 4884 ms（异常值，见下） | 32.3 / 107.6 ms |

- 启动成本：push jar 15 ms；`AdbScrcpyClient.start` 到出画 149–310 ms。
- Node 解复用进程 RSS ≈ 55 MB（不含解码与渲染），10 秒连续推流无内存增长。
- **输入通道**（同一会话内对比，12 次取中位）：scrcpy `injectTouch`（down+up）**0.39 ms** vs `adb shell input tap` **60 ms**，差 150 倍。
- **WebCodecs 可用性**：Electron 45.2.2（Chromium 156）渲染进程 `VideoDecoder` 存在，`avc1.42E01E` / `avc1.4D401E` / `avc1.640028` 三个 H.264 profile 全部 `supported=true`，GPU 为 RTX 4060 Ti（D3D11）。注意 WebCodecs 只在 **secure context** 可用：`data:` 页面下 `VideoDecoder` 为 `undefined`，`file://` 与 `http://localhost` 正常——我们的应用两种加载方式都满足。
- 1080p/8 Mbps 那次首帧 4.9 s 是异常值，同一条链路另外两次都是 149/310 ms，推测是上一会话 server 进程尚未完全退出导致端口/虚显竞争，实现时必须做"旧 server 清理 + 超时重试"。

对照上一轮两条通道：

| 通道 | 实测帧率 | 单帧载荷 | 宿主编码开销 | 覆盖范围 |
| --- | --- | --- | --- | --- |
| 现状 adb screencap | 1 fps | 22 KB | 有（10.4 MB 像素搬运 + JPEG） | 所有设备 |
| emulator gRPC 直采 | 15–20 fps | 10.4 MB 裸像素 | 缩放/编码 24 ms | 本机 AVD |
| **scrcpy H.264** | **22–28 fps** | **4–8 KB** | **零** | **AVD + 真机 + 远端** |

结论：scrcpy 路径实测成立，帧率与 gRPC 同档（都受这台 AVD 自身出帧能力限制，p50 帧间隔 20–32 ms 说明链路本身能到 30+ fps），但带宽低 3 个数量级，且唯一能覆盖真机。

待补测：Electron 内 WebCodecs 解码 + canvas 渲染的端到端帧率与延迟（需把流接到渲染进程，属于实现阶段第一件事）。

## 10. 接入实现与端到端实测（2026-12-07）

链路已经接进应用，不再只是 spike：主进程 `ScrcpyVideoSession`（推 jar → reverse 通道 → 解 H.264 包）→ IPC 二进制帧事件 `android.video_packet` / `android.stream_mode` → 渲染端 `useAndroidVideoSurface` 解码并画到 `<canvas>`。截图轮询保留为兜底，`fallBackToSnapshot()` 在 scrcpy 起不来或中途退出时接管。

三个只有落地时才会踩到的约束：

1. **设备端 jar 必须叫 `scrcpy-server.jar`**。换成 `cherry-scrcpy-server.jar` 时 `app_process` 直接 `Aborted`（exit 134），`AdbScrcpyClient.start` 抛 `scrcpy server exited prematurely`；改回标准名即恢复。会话结束时 server 自己会删掉这个 jar。
2. **主窗口跑在 `webSecurity: false` 下，`VideoDecoder` 是 `undefined`**——即使 `isSecureContext` 为 `true`、同一进程里新建默认 webPreferences 的窗口又能拿到 `VideoDecoder`。根因是主窗口为了让 file:// 附件与 webview 工作关掉了 web security，Chromium 因此不暴露 WebCodecs。同一个 `EncodedVideoChunk` 仍然存在，所以只看它会被误导。
3. 因此渲染端做成双 sink：有 `VideoDecoder` 走 WebCodecs（2D canvas，零拷贝 VideoFrame），没有就走 `@yume-chan/scrcpy-decoder-tinyh264`（WASM 软解 + YUVCanvas/WebGL）。两者都直接画进同一个 `<canvas>`，`<img>` 只保留布局与指针/键盘交互，不参与推流。

实测（同一台 AVD，720p 上限 / 4 Mbps 码率，6 秒窗口，抖动来自 `adb shell input swipe` 持续注入）：

| 指标 | 数值 |
| --- | --- |
| 渲染进程收到的 H.264 数据帧 | **47.6 fps**（287 帧 / 6.03 s） |
| WASM 解码并画到 canvas 的帧 | **47.6 fps**（287 帧，零丢帧，`framesSkipped` 未增长） |
| 单帧载荷 / 码率 | 0.9 KB / 0.36 Mbps |
| 首帧到 `stream_mode=video` | 约 2.6 s（含 push jar + server 启动 + 首帧关键帧） |
| 编码尺寸 | 328×720（竖屏，长边压到 720） |
| video 模式下的截图轮询 | 0 次（只有启动时那 1 帧种子图，用于先把布局撑起来） |
| 关闭应用后的设备端进程 | 无残留（`ps -A` 无 scrcpy 条目） |

E2E 脚本 `E:\Develop\Android\temp\e2e\video-e2e.mjs`，14 项断言全过，截图 `video-mode.png` 里右列面板显示的是真机画面。canvas 是 WebGL 上下文，故验证用元素截图哈希（6 次采样 6 个不同哈希）而不是 `getImageData`。

已知边界：WASM 软解在 720p/50fps 下 CPU 占用尚可，但没有跑过长时（>10 分钟）稳定性；输入通道仍走 `adb shell input`（60 ms），scrcpy control socket（0.39 ms）尚未接。

## 11. 输入通道切到 scrcpy control socket

画面接通后，剩下最贵的一环是输入：点击/滑动/按键全部走 `adb shell input`，每次要 fork 一个 `app_process`（实测 p50 46–60 ms），而且和截图轮询抢同一个设备互斥锁——在 snapshot 回落状态下一次 tap 能排队到 300 ms 以上。

### 实现

- `ScrcpyVideoSession` 打开 `control: true`，`client.controller` 换成结构化的 `ControlWriter`（不直接依赖 `@yume-chan/scrcpy` 的类型，它只是传递依赖）。
- 坐标换算：渲染端给的是**设备像素**，server 要的是**编码帧坐标**，所以 `pointerX = x * videoWidth / deviceWidth`。设备尺寸来自种子帧那张 PNG 的真实尺寸（`captureScreenFrame()` 的 `deviceWidth/deviceHeight`），经 `setDeviceSize()` 注入；control 通道、设备尺寸、首帧尺寸三者齐备，`hasControl` 才为 true。
- `tap` = down + up 背靠背（和官方客户端一致，**不要**为了"按稳"插 60 ms hold，否则单次 tap 立刻回到 60 ms 量级）；`longPress` 才 sleep；`swipe` = down + N 段 move（`steps = clamp(round(duration/16), 2, 48)`）+ up；`key` = injectKeyCode down+up；`text` = injectText。
- 服务层 `sendTapDirect / sendLongPressDirect / sendSwipeDirect / sendTextDirect / sendKeyDirect` 先试 fast path，**不取设备互斥锁**——手势不再排在 340 ms 的 screencap 后面；`ScrcpyVideoSession` 返回 `false`（无 controller、尺寸未知、写入抛错）时原样回落到 `adb shell input`，行为与之前完全一致。

### 本轮踩到的坑

1. **`visibility: hidden` 会把交互一起吞掉**。视频模式下原先把 `<img>` 设成 `invisible` 让位给 canvas，结果 img 不再接收 pointer/wheel/keyboard 事件（画面能看不能点）。改成 `opacity-0`：视觉上让位，命中测试照常。E2E 里"用面板真实点击打开设置"这条断言就是为了盯这个回归。
2. **text 注入在中国区拼音输入法下只会进组合串**。`injectText('battery')` 确实到达设备，但 Gboard 拼音把它当成编码，落在候选/组合条而不是输入框正文（截图 `control-text-after.png` 里能直接看到 `battery | batter | 把 | 吧`）。这不是实现缺陷，是 scrcpy 文本注入与中文 IME 的固有交互；要验证"文本到了设备"，看 IME 组合条或换英文布局，别盯着 EditText 的 `text` 属性。
3. **`uiautomator dump` 在界面动画/输入法弹出时会失败**，而且失败时 `/sdcard/ui.xml` 还是上一份，看起来像"两次 dump 一模一样"。脚本里改成先 `rm -f` 再 dump，失败重试。

### 实测（同一台 AVD，1080×2400，Android 15）

| 指标 | 数值 |
| --- | --- |
| `android.send_tap` 端到端 p50（IPC + 注入） | **2 ms**（10 次，1–3 ms） |
| 纯 IPC 往返基线（no-op 路由） | 1 ms |
| 主进程侧注入耗时 | ≈ 1 ms |
| 同手势 `adb shell input tap`（脚本内测量） | 46–56 ms |
| 面板真实点击（鼠标 down/up）打开"设置" | 通过，前台包变为设置 |
| `send_swipe` 从顶部下拉 | 通过，`mCurrentFocus` 变成 `NotificationShade` |
| `send_key BACK` | 2 ms，前台窗口从 SearchActivity 回到 Settings |
| 注入输入期间视频 | 帧数持续增长（6 → 440），未被 control 通道影响 |

E2E 脚本 `E:\Develop\Android\temp\e2e\control-e2e.mjs`，16 项断言全过；证据截图 `control-mode.png`、`control-text-before/after.png`。

已知边界：`injectText` 的非 ASCII 文本在拼音 IME 下同样只进组合串（与 adb `input text` 一致）；长按时长上限 1500 ms（渲染端已截断）；输入 fast path 依赖 seed 帧成功，若首次截图失败则该会话的输入全部走 adb（可用性优先，不会卡住）。
