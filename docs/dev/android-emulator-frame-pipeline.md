# 安卓模拟器画面帧传输与显示优化方案

状态：待评审（本阶段不改代码）
更新：已实测 emulator gRPC 通道，结论见第 1 节

## 1. 结论

**gRPC 可以，而且是目前最优的本机方案。**

实测：给 AVD 加 `-grpc <port>` 后，客户端直接 `getScreenshot`（RGBA8888）在连续滑动场景下 **15.1 fps**（p50 55 ms/次），并发 3 路轮询能到 **20.1 fps**（4.04 s 内 61 次请求、61 帧互不相同，确认是新鲜帧）。相比现在的 1 fps，是 15–20 倍提升，而且比 H.264 方案简单得多——没有编解码器、没有 180 s 续流、没有解码器重建，纯 Node 一个 HTTP/2 客户端即可。

三档通道的实测对比（同一台 AVD，1080×2400）：

| 通道 | 单帧成本 | 可达帧率 | 依赖 | 覆盖范围 |
| --- | --- | --- | --- | --- |
| 现状 `adb screencap` | 340–710 ms | ~1 fps | 无 | 所有设备 |
| **gRPC `getScreenshot`** | **55 ms（运动态）** | **15–20 fps** | 模拟器需带 `-grpc` 启动 | 本机模拟器 |
| `screenrecord` H.264 | 实时流 | 运动段 ~22 fps | 无 | 模拟器 + 真机 |
| gRPC `streamScreenshot`（流式 RPC） | — | PNG 5.5 fps / RGBA 0.8 fps | 同上 | 不可用，实测被限速 |

路线建议：**方案 A（渲染/IPC/调度底座）+ 方案 C（gRPC 直采）**，模拟器场景做到 15–20 fps，约 2.5–3 天。方案 B（H.264）只为真机与远端 adb 保留，如果近期只关心本机模拟器，可以先不做。

## 2. 实测基线（emulator-5554，1080×2400，2026-12-07）

采集侧（各 3 次）：

| 方式 | 耗时 | 单帧体积 |
| --- | --- | --- |
| `adb exec-out screencap`（raw RGBA_8888） | 339 / 380 / 706 ms | 10,368,016 B |
| `adb exec-out screencap -p`（PNG） | 674 / 679 / 682 ms | 1,380,345 B |
| `adb shell getprop`（纯往返基线） | 39 ms | — |

gRPC 侧（`-grpc 8555`，读到 `10,368,040 B`/帧 = 1080×2400×4 + 40 B 头）：

| 测试 | 结果 |
| --- | --- |
| `getScreenshot(RGBA8888)` 空闲，串行 20 次 | p50 33 ms，p95 42 ms，吞吐 28.8 fps |
| `getScreenshot(RGBA8888)` 空闲，并发 4 路 20 次 | 43.0 fps 吞吐（p50 90 ms/次） |
| `getScreenshot(PNG)` 空闲，串行 20 次 | p50 103 ms，9.6 fps |
| `getScreenshot(PNG)` 空闲，并发 4 路 20 次 | 33.8 fps 吞吐 |
| **`getScreenshot(RGBA8888)` 连续滑动，串行轮询 4 s** | **61 次 / 4.03 s = 15.1 fps，61 帧全部互异（新鲜）；p50 55 ms** |
| `getScreenshot(RGBA8888)` 连续滑动，并发 3 路 | **20.1 fps，61 次全部互异；p50 142 ms/次** |
| 同上，并发 6 路 | 19.8 fps（无增益，p95 347 ms），3 路是甜点 |
| `streamScreenshot(PNG)` 连续滑动 | 5.5 fps |
| `streamScreenshot(RGBA8888)` 连续滑动 | 0.8 fps（3 帧/3.6 s） |

端到端（上一轮真机 E2E，`intervalMs=200`）：4 s 内 4 帧 ≈ **1 fps**，JPEG base64 约 22 KB/帧（540×1200）。

主进程侧像素处理（`sharp`，已在 `dependencies`，N-API，无需为 Electron 重编译）：

| 操作（1080×2400 RGBA → …） | p50 | 输出 |
| --- | --- | --- |
| resize 540 宽 → raw RGBA | 16.0 ms | 2,592,000 B |
| resize 540 宽 → JPEG q75 | 23.9 ms | 31,770 B |
| resize 540 宽 → PNG | 55.9 ms | 598,594 B |
| 不缩放 → JPEG q75 | 12.8 ms | 80,073 B |

`screenrecord` H.264 参照（方案 B 用）：

| 场景 | 结果 |
| --- | --- |
| 静止 4 s | 56 KB，仅 1 个 IDR |
| 5 s + 连续往复滑动（约 2.9 s 有动作） | 1.93 MB / 66 帧，运动段 ≈ 22 fps，≈ 3.1 Mbps |

## 3. 瓶颈拆解（现状）

| 环节 | 现状 | 成本 | 判断 |
| --- | --- | --- | --- |
| 采集 | `adb exec-out screencap` | 340–710 ms | **硬瓶颈，占单帧 70%+** |
| 像素搬运 | 10.4 MB raw 进 Node，`rgbaToBgraCopy` 逐字节 JS 循环 | 约 50–150 ms（估算） | 可完全消除 |
| 处理编码 | `nativeImage.createFromBitmap` → `resize` → `toJPEG(75)` | 约 40–120 ms（估算） | 可下沉到 native（sharp 24 ms） |
| 载荷 | 22 KB base64 字符串 | 可忽略 | base64 多一次全串拷贝 |
| 渲染 | `AndroidEmulatorPane` 用 `<img src="data:image/jpeg;base64,…">` | 约 20–60 ms + 每帧全量重渲染 | 改 canvas 可消除抖动 |

两个结构性问题：

1. `captureAndBroadcastFrame` 末尾 `nextDelay = Math.max(40, session.intervalMs - elapsed)`，**周期 = max(intervalMs, 单帧耗时)**，所以 `intervalMs=120` 从未生效，1 fps 完全由采集决定。
2. `captureScreenshotDirect` 包在 `getMutex(deviceId).runExclusive()` 里，推流与点击、滑动、包列表、AI 观察全部串行；用户一点屏幕，帧循环就在排队里干等。

## 4. 方案 A：渲染 / 传输 / 调度底座（与采集通道无关）

这部分是 C 和 B 都要用的地基，2–3 天里的 1 天。

- **A1 载荷二进制化。** `AndroidFrame` 增 `Uint8Array` 字段，走结构化克隆（`ArrayBuffer` transfer），去掉 base64；`dataBase64` 只留 AI 观察等非实时路径。
- **A2 渲染改 canvas。** `<img src="data:…">` → `<canvas>` + `createImageBitmap`/`putImageData`，rAF 合并：每个动画帧只画"当前最新帧"，到达即覆盖、绝不排队。指针/滚轮/键映射仍以 `getBoundingClientRect()` 换算，逻辑不动。
- **A3 调度自适应。** EMA 跟踪单帧耗时，`interval = max(ema + 20ms, 120ms)`；面板不可见 / 窗口失焦 / 面板折叠时暂停；失败指数退避（保留 20 次停流上限）。
- **A4 解耦设备锁。** 采集走独立 lane，点击/滑动不再阻塞帧循环；手动截图、AI 观察仍互斥；推流在锁忙时跳过本帧而不是排队。
- **A5 可观测。** dev 模式面板角落显示 FPS + 单帧耗时；主进程每秒一条 `frameMetrics`（capture / convert / send 分段）。

## 5. 方案 C：emulator gRPC 直采（本机模拟器主路径）

目标：15–20 fps，零新依赖，纯 Node。

**C1 启动加参。** `buildEmulatorLaunchArgs`（`adbClient.ts:75`）加 `-grpc <port>`，端口按实例分配（`8554 + (consolePort - 5554)` 或首次空闲端口），同时加 `-grpc-use-token`。
注意：端口被占用时 emulator **静默不启 gRPC**（`-help-grpc` 明确说明），必须启动后主动探活，探不到就走回退。

**C2 安全。** 实测 gRPC 监听在 `0.0.0.0:8555` 且默认无鉴权——局域网内任何机器都能读屏、也能调用控制类 RPC。所以必须 `-grpc-use-token`，token 读 `%USERPROFILE%\.emulator_console_auth_token`（本机已存在），请求带 `authorization: Bearer <token>`。这是方案 C 的**硬前提**，不是可选项。

**C3 客户端实现。** 不引 `@grpc/grpc-js`：`EmulatorController/getScreenshot` 的请求/响应 proto 极小，用 `node:http2` + 手写 protobuf 编解码即可（本次探针已跑通，约 150 行）。只需两个消息：

```
ImageFormat { ImageFormat format = 1 }   // PNG=0, RGBA8888=1, RGB888=2
Image { format=1, width=2, height=3, bytes image=4, rotation=5 }
```

请求体固定 `08 01`（RGBA8888），响应 `field 4` 就是 10.4 MB 裸像素。

**C4 取帧策略。** 串行轮询 15 fps，3 路并发 20 fps。建议 2–3 路并发 + "最新帧胜出"丢弃策略（不排队），并用 `rotation` 字段处理旋转。

**C5 降载。** 10.4 MB/帧 × 20 fps = 208 MB/s 直接怼进渲染进程太重。实测 `sharp` resize 540 宽 → JPEG q75 只要 **24 ms / 31.8 KB**，或 → raw 2.59 MB 用 16 ms。推荐：主进程 sharp 缩放编码后只发 32 KB，渲染端零像素处理；如果追求无压缩瑕疵，发 2.6 MB raw 让 canvas `putImageData`（39 MB/s，也可接受）。
预算：55 ms 采集 + 24 ms 编码 ≈ 80 ms/帧 → 串行 12 fps；2–3 路并发采集 + sharp 并行 → **15–20 fps 可达**。

**C6 能力探测与回退。** 只对"本应用启动的 AVD"尝试 gRPC；Android Studio 启动的模拟器、真机、远端 adb 一律走原链路（A 优化后的静态抓帧）。gRPC 连续失败 3 次自动降级，UI 标注"已切换低帧率模式"。

## 6. 方案 B：H.264 流 + WebCodecs（真机 / 远端备选）

本机模拟器已被 C 覆盖，B 只在需要覆盖真机或远端 adb 时再做，3–5 天。

- 采集：长驻 `adb exec-out screenrecord --output-format=h264 --bit-rate 4000000 -`；
- 主进程只按 Annex-B 切 NAL 转发，不转码；
- 传输：`MessagePort` 分块二进制；
- 渲染：`VideoDecoder` → `VideoFrame` → canvas；
- 需处理 180 s 续流（缓存 SPS/PPS，等新流首个 IDR）、旋转重建解码器、失败降级。

## 7. 影响面

- `src/main/features/android/adb/adbClient.ts`：`buildEmulatorLaunchArgs` 加 `-grpc` / `-grpc-use-token`。
- 新增 `src/main/features/android/stream/emulatorGrpc.ts`：端口分配、探活、token、`getScreenshot` 客户端、并发调度。
- `src/main/features/android/AndroidEmulatorService.ts`：stream session 支持双通道（gRPC / adb 回退）、独立采集 lane、metrics、失败降级。
- `src/main/features/android/observation/screenCapture.ts`：保留为回退路径，接入 sharp 缩放编码替代 `rgbaToBgraCopy`。
- `src/shared/ipc/schemas/android.ts`：帧载荷二进制化、`start_stream` 增 `mode`、新增 `android.stream_metrics`。
- `useAndroidEmulator.ts` / `AndroidEmulatorPane.tsx`：canvas 渲染、rAF 合并、暂停条件、FPS HUD。
- 单测：protobuf 编解码、端口分配与探活、最新帧丢弃、降级路径、sharp 分支。

## 8. 验收标准

- 方案 A：同场景 `android.frame` ≥ 2 fps，采集期主进程 CPU 降 50%+，点击/滑动期间帧循环不中断（E2E：10 s 内 ≥ 15 帧，最大帧间隔 < 1.5 s）。
- 方案 C：连续滑动场景 **≥ 15 fps**（目标 20 fps），端到端延迟 < 200 ms，`-grpc` 不可用时自动回退且 UI 有提示，`netstat` 确认 8555 只有本机客户端连接。
- 通用：`node node_modules/vitest/vitest.mjs run src/main/features/android --project main` 全绿；`.\node_modules\.bin\tsrs.cmd --noEmit -p tsconfig.node.json --composite false`；`oxlint --deny-warnings`；既有真机 E2E 34 项不回退。

## 9. 需要拍板

1. 走 **A + C**（约 2.5–3 天，模拟器 15–20 fps），还是 **A + C + B**（再加 3–5 天，顺带解决真机/远端）。
2. 帧载荷口径：主进程 sharp 缩到 540 宽发 **32 KB JPEG**（省带宽、有轻微压缩），还是发 **2.6 MB raw**（无损、IPC 39 MB/s）。
3. 是否接受为模拟器固定开一个本地 gRPC 端口（带 token 鉴权）。这是 C 的前提。

## 10. 明确不做

- 不用 `streamScreenshot` 流式 RPC（实测被限速到 0.8–5.5 fps，比轮询差）。
- 不打包 ffmpeg / scrcpy-server。
- 本机模拟器不走 H.264（C 已经更快更简单）。

## 11. 复现方式

```powershell
$adb = "E:\Develop\Android\sdk\platform-tools\adb.exe"
# 现状采集成本
Measure-Command { & $adb -s emulator-5554 exec-out screencap > $env:TEMP\sc-raw.bin }
Measure-Command { & $adb -s emulator-5554 exec-out screencap -p > $env:TEMP\sc.png }

# gRPC 通道：AVD 需带 -grpc（-read-only 可与在跑的实例共存，否则先关掉旧的）
$emu = "E:\Develop\Android\sdk\emulator\emulator.exe"
& $emu -avd Cherry_Pixel_API_35 -read-only -port 5554 -grpc 8555 -no-window -no-audio -gpu swiftshader_indirect
node $env:TEMP\emu-grpc-fresh.mjs 8555 4        # 串行新鲜帧
node $env:TEMP\emu-grpc-fresh-conc.mjs 8555 3 3 # 并发 3 路
node $env:TEMP\sharp-bench.cjs                  # 缩放编码成本
```
