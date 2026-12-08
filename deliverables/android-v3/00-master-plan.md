# 安卓子系统 v3 深化总方案（8 工作流 · 3 阶段 · 验收门槛）

**日期**：2026-12-07
**基线**：仓库 `D:\code\cherry-studio`，分支 `main`，HEAD `28611507`；AVD `Cherry_Pixel_API_35`（emulator-5554，1080×2400，Android 15，headless）
**范围**：安卓模拟器/投屏子系统的依赖环境、架构、前端、交互、中间件、后端能力、渲染性能、安全隐私八条工作流
**本轮交付**：八份可评审、可拆单、带验收口径的方案（3,867 行）+ 本总方案；**未改动任何源码**（`git status` 下 `src/main/features/android`、`src/renderer/{components,hooks}/android`、`shared/ipc/schemas/android.ts` 均为干净状态）
**依据**：用户既定约束「大改动先给方案再实施」与 `CLAUDE.md`「Substantial feature, architecture … work needs a proposed Spec before implementation」

---

## 0. 结论

1. **投屏与输入已经不是瓶颈，别再优化它们。** 现状实测渲染端 47.6 fps、零丢帧、0.9 KB/帧（720p/4 Mbps），tap 端到端 p50 **2 ms**（scrcpy control socket），首帧约 2.6 s，退出后设备无残留进程（`docs/dev/android-mirroring-research.md:146-156,179-190`）。用户要的"低延迟、流畅"在这一层已经"达标"，继续压帧率属于边际收益递减。
2. **真正的短板集中在四处**：① 外壳还是"工具面板"而不是 Apple 质感的"系统面板"（`AndroidEmulatorPane.tsx` 1168 行里 `border`/`rounded-md`/手写控件混用）；② 状态没有序号与租约概念，切设备/重连会串帧（`useAndroidVideoSurface.ts:229-238` 只按 `deviceId` 过滤，帧契约无 `epoch/seq`）；③ 帧通道**没有背压**，WASM sink 的 promise chain 无上限（`:167-173`），不可见时不停流；④ 能力面与安全边界都停在"能用"级——安装是 `adb install -r` 黑盒、`runShell` 无命令分类、截图录像落盘无生命周期。
3. **方案是增量的，不是重写。** 八条流共 **95.25 人日**（P0 32 / P1 42.25 / P2 21），另加环境对齐 0.5；其中前三个阶段 **≈64.75 人日** 就能把"质感 + 手感 + 可观测 + 安全底线"全部落地；每一刀都要求可单独合入、可单独回滚、且不破坏现有 30 项真机 E2E（16 项 control + 14 项 video）。
4. **"性能强劲"靠调度而不是靠换解码器。** 主窗口 `webSecurity:false`（`src/main/core/window/windowRegistry.ts:91-97`）决定 WebCodecs 在主窗口不可用，这是为了让 file:// 附件与 webview 工作付的代价；不改这个开关的前提下，收益来自"最新帧胜出 + 可见性降温 + 重连清理 + 自适应档位"，硬解隔离（隐藏 secure 窗口 + ImageBitmap 回传）只作为基准证明软解不达标时的 spike，不写进主干承诺。
5. **"防病毒"要诚实。** 能做的是安装前静态体检（魔数/体积/签名存在性/高危权限组合/本地哈希黑名单）+ 来源提示 + `runShell` 分类留痕；不做云端扫描、不承诺查杀、不承诺零误报（`w8-security-privacy.md:419-420,498`）。

---

## 1. 现状基线（全部实测或可复跑）

### 1.1 代码规模（不含测试）

| 文件 | 行数 | 备注 |
| --- | ---: | --- |
| `src/main/features/android/AndroidEmulatorService.ts` | 1,671 | god object：56 公开方法 + 25 私有方法 + 10 个私有 Map/Promise 字段 |
| `src/renderer/components/android/AndroidEmulatorPane.tsx` | 1,168 | 外壳 + 手势 + keymap + 抽屉装配全在一个组件 |
| `src/renderer/components/android/AndroidToolboxDrawer.tsx` | 646 | 工具箱 |
| `src/renderer/hooks/android/useAndroidEmulator.ts` | 625 | 16 个 `useState` / 5 个 `useEffect` / 4 个 `useIpcOn` |
| `src/main/features/android/sdk/sdkManager.ts` | 424 | 按需下载，版本未锁 |
| `src/main/features/android/actions/androidActions.ts` | 357 | adb 动作与回落 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 340 | 推 jar → reverse → 解包 → 控制 socket |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts` | 249 | 双 sink（WebCodecs / tinyh264） |
| 其余 13 个文件 | 1,776 | adb/observation/media/hardware/mcp/storage/drawer/overlay |
| **合计（21 个文件）** | **7,452** | 另有 8 个测试文件 |

### 1.2 测试与运行基线（本轮实测）

| 项 | 结果 | 采集方式 |
| --- | --- | --- |
| main 进程安卓单测 | **49 passed / 6 files**，5.9 s | `node_modules\.bin\vitest run --project main src/main/features/android` |
| renderer 安卓单测 | **13 passed / 2 files**，15.2 s | 同上，`--project renderer src/renderer/{components,hooks}/android` |
| 真机 E2E（历史记录） | control 16 项 + video 14 项全过 | `E:\Develop\Android\temp\e2e\control-e2e.mjs` / `video-e2e.mjs` |
| AVD 在线状态 | `emulator-5554  device` | `E:\Develop\Android\sdk\platform-tools\adb.exe devices` |
| `pnpm test:main` | **被拒绝**：`ERR_PNPM_UNSUPPORTED_ENGINE`（本机 Node v22.23.2，`package.json:644` 要求 `>=24.21.0 <25`） | 实跑记录；直接调 `node_modules/.bin/vitest` 可绕过 |

> 环境缺口（S0 必须先解决，否则 CI 与本地门禁不一致）：本机 Node 22 与仓库 `engines` 24.21 不符，`pnpm <script>` 全线被 pnpm 12.6.0 的引擎校验拦死。W1 的方案里把它归为"未实测的假设"（`w1-environment.md:37`），本轮已实测推翻该假设——**pnpm 会拦**。这一条并入 W1 的 P0。

### 1.3 现有能力清单（避免重复造轮子）

已存在且可用：拖拽 APK 安装（`AndroidEmulatorPane.tsx:396-406`）、URL 直装、`listPackages/launchApp/stopApp/clearAppData/uninstall`、录屏 / RTMP 直播 / 媒体状态、GPS / 电量 / 网络档位 / HTTP 代理 / 传感器 / 剪贴板、共享目录推拉、UI 层级 dump、宏（`runMacro`）、MCP 6 个工具 + AI builtin 工具、截图与快照兜底。
缺口（本轮方案处理的）：安装无校验与进度、文件"分享进设备并由 App 打开"缺失、shell 无分类留痕、产物无 TTL、AI 工具面覆盖不全、无应用目录。

---

## 2. 八条工作流总览

| # | 工作流 | 一句话目标 | P0 关键改动 | 人日（P0/P1/P2） | 方案 |
| --- | --- | --- | --- | --- | --- |
| W1 | 环境与供应链 | 让"装上去能跑"可复现、可校验 | `toolchainManifest` 清单 + jar 启动前 sha256 + 下载制品 staging→校验→rename + 探测缓存 | 1.5 / 2.5 / 1.5 = **5.5** | `w1-environment.md` |
| W2 | 基础架构与生命周期 | 1671 行服务瘦身为门面 + 设备状态机 + 租约 | 三刀纯搬运（BootWatcher→AgentControlRegistry→StreamController）+ 定时器/Abort 收口 + Android 域错误码 | 3.5 / 5.5 / 2.0 = **11** | `w2-core-architecture.md` |
| W3 | 前端外壳 iOS 化 | 从"工具面板"变成"系统面板" | inset hairline ring 替代 `border` + 圆角阶梯归位 + canvas 合成层隔离 + 共享控件替换 | 2.0 / 2.25 / 1.25 = **5.5** | `w3-ui-shell-ios.md` |
| W4 | 交互逻辑与输入 | 本地先回显、单一提交路径、有背压 | 指针状态机（ARMED/DRAG/LONG_PENDING）+ 有界队列 + 去 letterbox 坐标 + CJK 三通道 | 3.5 / 4.5 / 3.0 = **11** | `w4-interaction-input.md` |
| W5 | 中间件与状态监控 | 事件为主、过期帧可丢、指标可断言 | 帧契约 `epoch+seq` + 刷新序号守卫 + 指标采样器 + 高频帧零 React 渲染规则 | 4.5 / 5.5 / 3.0 = **13** | `w5-ipc-state-observability.md` |
| W6 | 后端能力与外部扩展 | 安装/文件/AI 工具面补齐，穿透明确不做 | APK 校验安装 + 文件分享打开 + shell 审计 + 单一 schema 双端注册 | 3.5 / 4.5 / 3.25 = **11.25** | `w6-backend-extensibility.md` |
| W7 | 渲染性能与并发 | 不积压、不空转、可恢复、可测量 | 最新帧胜出调度器 + 可见性降温 + 重连清理退避 + 批量执行器 + 基准两层 | 6.5 / 7.5 / 1.5 = **15.5** | `w7-render-perf-concurrency.md` |
| W8 | 安全隐私与稳定性 | 入口二级守卫 + 数据最小化 + 残留闭环 | IPC 设备归属/路径根/URL 策略 + APK 预检 + 落盘 TTL + 崩溃路径清理 | 7.0 / 10.0 / 5.5 = **22.5** | `w8-security-privacy.md` |
| — | 合计 | | | **95.25**（+硬解 spike 3） | 8 份 |

**每流的 Top-5 改动与代码骨架**在各分册的 §0 与 §4，评审时按分册逐条过；本总方案只做取舍与排序。

---

## 3. 三阶段路线与门槛

### S0 · 底座（16.5 人日，建议 2 周 / 4 人并行）

| 项 | 来自 | 人日 | 为什么必须先做 |
| --- | --- | --- | --- |
| jar 校验 + 清单 + 下载锁定 + 探测缓存 | W1 P0/P1 部分 | 2.5 | 后面所有"安装/推流"都建立在这层之上；jar 不校验等于把可执行文件推到设备 |
| 三刀搬运 + 生命周期收口 + 错误码 | W2 P0 | 3.5 | 后续状态机/租约只能在瘦身后的控制器上建，否则越改越乱 |
| `epoch+seq` + 刷新守卫 + 指标采样器 | W5 P0 | 4.5 | 没有序号，后面所有性能数字都无法归因；切设备串帧是当前真实竞态 |
| 最新帧调度 + 可见性降温 + 重连清理 + 基准两层 | W7 P0 | 6.5 | 压掉"积压/空转/4.9 s 首帧"三类问题；基准同时产出后续所有阈值基线 |
| Node 24 运行时对齐（本机 + CI） | 本轮实测缺口 | 0.5 | 否则 `pnpm test/lint/typecheck` 全线不可用，门禁形同虚设 |

**门槛（缺一不可）**：`vitest` 安卓 62 个用例全绿 → `control-e2e` 16 项 + `video-e2e` 14 项全过 → 渲染 fps ≥ 45（现 47.6）→ 首帧 p95 ≤ 3.5 s（现 2.6 s 均值、异常 4.9 s）→ 切设备 A→B 后 10 秒内无旧会话帧进入新画布（新增断言）。

### S1 · 体验（17.75 人日，建议 2 周 / 3 人）

| 项 | 来自 | 人日 |
| --- | --- | --- |
| token 归位 + hairline inset ring + 圆角阶梯 + canvas 合成层隔离 | W3 P0 | 2.0 |
| 玻璃质感 + 动效表（220/160/150 ms，含 `prefers-reduced-motion`）+ 共享控件替换 | W3 P1 | 2.25 |
| 指针状态机 + 本地回显 + 有界队列 + 坐标去 letterbox | W4 P0 | 3.5 |
| move 轨迹 + 滚轮惯性 + CJK 三通道 + keymap hold/冲突 | W4 P1 | 4.5 |
| 背压与事件合并 + 重连重放 + dev-only 指标面板 + E2E 迁入 Playwright | W5 P1 | 5.5 |

**门槛**：截图对比（浅/深 × 窄/宽 四态）通过评审 → tap p95 ≤ 8 ms、误判率 < 1%（≥200 样本）→ 新增 12 项交互断言 + 11 项指标断言可跑 → 视频 fps 不回退（玻璃层不与视频矩形相交，合成层隔离生效）。

### S2 · 能力与安全（30.5 人日，建议 3 周 / 4 人）

| 项 | 来自 | 人日 |
| --- | --- | --- |
| APK 校验安装 + 文件分享打开 + shell 审计 + AI/MCP 工具面补齐 | W6 P0+P1 | 8.0 |
| IPC 二级守卫 + APK 预检 + 落盘 TTL + 崩溃残留清理 | W8 P0 | 7.0 |
| 设备状态机 + 租约 + 断线重连 | W2 P1 | 5.5 |
| 自适应档位 + 批量执行器 + 定向发送 | W7 P1（含 E2E 探针基准 2.0） | 7.5 |
| 下载制品版本锁定 + staging 校验 + 探测缓存服务层接入 | W1 P1 | 2.5 |

**门槛**：8 类资产威胁模型逐条有断言（`w8-security-privacy.md` §7 共 22 条）→ 多设备 N=2/4 并发不互踩 → 10 分钟长时 RSS 曲线平稳 → 应用目录一键安装可从零装上一个真实 APK。

### 后续池（约 31 人日 = P2 21 + W8 P1 10，按需摘取）

多指针/双指、设备→主机剪贴板回读、内网穿透文档指引（明确不做内置客户端）、相册增强、宏声明式增补、squircle 预研、webview 广告拦截（仅展示型，不承诺恶意脚本拦截）、主窗口 `webSecurity` 翻转 spike、硬解隐藏窗口 spike（3 人日）。

---

## 4. 依赖与并行安全边界

```
W1(清单/校验) ─┬─► W6(安装校验复用同一哈希与 staging)
               └─► W8(供应链校验共用清单)

W2(瘦身) ──► W2 P1 状态机/租约 ◄── W5(device_state 事件消费)
   │
   └─► W7(StreamController 上的调度器)

W5(epoch/seq) ──► W7(重连/调度依赖序号) ──► W5 P1(背压复用同一上报通道)

W3(视觉) 与 W4(行为) 只共享 AndroidEmulatorPane.tsx：约定 W3 只改 className/结构包裹，
   W4 只改事件处理与 ref，两者不得同时改同一段 JSX；由同一人做最终接线。
```

**文件冲突矩阵（同一阶段内不可并行改同一文件）**

| 文件 | 会被 | 规避 |
| --- | --- | --- |
| `AndroidEmulatorPane.tsx` | W3、W4 | W3 先落 P0 外壳（结构冻结），W4 再接线；或同一人串行 |
| `AndroidEmulatorService.ts` | W1、W2、W7、W8 | W2 搬运先行并冻结公开签名；其余三流只加方法不做搬迁 |
| `scrcpyVideoSession.ts` | W7、W8（jar 校验）、W4（多指针预留） | W7 独占 P0；W8 只加启动前校验一行；W4 仅 P2 触达 |
| `shared/ipc/schemas/android.ts` | W2、W5、W6、W7 | 统一由 W5 出契约 PR，其余流只消费；新增字段一律可选 |

---

## 5. 跨流复用原则（"代码少而精、不重复造轮子"的落地清单）

**必须复用、禁止另写**

| 能力 | 复用对象 | 禁止 |
| --- | --- | --- |
| 事件分发 | `BaseService.registerDisposable/registerInterval`、`Emitter` | 新造事件总线 |
| 互斥 | `async-mutex`（`AndroidEmulatorService.ts:217,258-265`） | 自研锁 |
| 日志/指标 | `loggerService`、`diagnostics.ts` 滞后采样器、`redaction.ts` | `console.log`、自建指标后端 |
| 路径 | `application.getPath('feature.android.*')` | 手拼 `os.homedir()` |
| UI | `@cherrystudio/ui` 已导出的 `SegmentedControl/Slider/SearchInput/EmptyState/MenuList/IndicatorLight/ScrollArea` + 既有 `ProfilePaneFrame` 外壳惯例 | 面板内复刻第二套控件；新增 UI 库 |
| 手势/输入库 | 原生 Pointer Events | 引手势库 |
| 解码 | 现有双 sink（WebCodecs / tinyh264） | 引新解码器；改 `webSecurity` |
| 下载 | `scripts/download-binaries.js` 的 staging→sha256→rename；`downloadEngine` | 新下载框架 |
| AI 工具 | `src/main/ai/tools/android.ts` 单一 schema，MCP 与 ai-sdk 各加薄转发 | 第二套工具定义 |
| 测试 | Vitest 5 过滤器 + `tests/e2e/smoke` fixture | 新建测试框架 |

**依赖结论**：八条流合计 **0 个新增 npm 运行时依赖**（W6 明确不引 ffmpeg/转码库；W8 的 AXML 权限解析若不落地则走降级提示；W3 不引动画库，仓库已有 `motion` 但外壳优先纯 CSS）。

---

## 6. 风险登记册（Top 8）

| # | 风险 | 触发 | 缓解 | 归属 |
| --- | --- | --- | --- | --- |
| 1 | 视觉改版把 47.6 fps 拖回去 | 毛玻璃/阴影覆盖视频矩形，触发合成层抖动 | 视频 `contain-layout contain-paint transform-gpu` 独立层；玻璃层不与视频区相交；fps 作为合入门禁 | W3/W7 |
| 2 | 切设备串帧、重连写旧会话 | 无 `epoch/seq`，仅按 `deviceId` 过滤 | 契约加纪元与序号，双端丢弃过期包；A→B 断言 | W5/W7 |
| 3 | 输入手感"改坏了" | 状态机阈值/双触发/`visibility:hidden` 回归 | 保留"面板真实点击打开设置"断言；阈值集中常量；状态机纯函数单测 | W4 |
| 4 | 服务拆分期间功能漂移 | 1671 行搬迁 | 三刀纯搬运、公开签名与 IPC 路由零变化、每刀独立合入 | W2 |
| 5 | 安全加固误伤正常流程 | 设备归属校验过严、二次确认过多 | 默认放行本机 AVD 与已配对设备；确认只针对高危命令；白名单可配置 | W8 |
| 6 | 引擎版本不一致导致门禁失效 | 本机 Node 22 vs `engines` 24.21 | S0 第一件事对齐运行时；CI 与本地同版本 | W1 |
| 7 | jar/协议版本漂移 | 升级 `@yume-chan/*` 未同步 jar | 清单锁定 + 启动校验 + 版本不匹配时明确报错不静默降级 | W1/W8 |
| 8 | 长时（>10 分钟）软解不稳定 | WASM 解码器无长测 | P2 观察基线 + 10/30 分钟内存曲线；异常即切快照兜底 | W7 |

---

## 7. 需要你拍板的 6 个决策

1. **应用商店**：只做"应用目录 + 一键安装"（推荐，0 新依赖），还是内置开源商店客户端（体积/法律/维护成本另算）？——方案默认前者（`w6-backend-extensibility.md` §2.2）。
2. **内网穿透**：方案结论是**不做内置客户端，只给文档指引**（外部二进制 + 公网暴露 + 合规）。若坚持要，需要单独立项评估。
3. **硬解路线**：是否接受"软解为主 + 永不改主窗口 `webSecurity`"？若要硬解，需批准 3 人日 spike（隐藏 secure 窗口 + ImageBitmap 回传，每帧多两次 IPC）。
4. **安防边界**：确认"不做杀毒、不接云端信誉、只做本地静态预检 + 来源提示"这一口径；否则 W8 的范围与合规评估要重做。
5. **毛玻璃范围**：只在工具条/抽屉/chip 等浮层使用（推荐），还是外壳整体玻璃化（GPU 成本与可读性风险更高）？
6. **动手顺序**：先 S0（底座，16 人日）还是先 S1 的 W3 外壳（4 人日，用户可见变化最快）？技术上 S0 优先，观感上 W3 优先；建议"S0 前 3 天并行 W3-P0"。

---

## 8. 验收总表（门禁口径）

| 维度 | 指标 | 现状 | 目标 | 采集处 |
| --- | --- | --- | --- | --- |
| 帧率 | 渲染端 fps（720p/4 Mbps） | 47.6 | ≥ 45（不回退） | W7 `stream-e2e.mjs` |
| 首帧 | 到 `stream_mode=video` | 2.6 s / 异常 4.9 s | 均值 ≤ 3 s，p95 ≤ 3.5 s，无 4.9 s 类异常 | 同上 |
| 输入 | tap 端到端 p50 / p95 | 2 ms（10 次） | p50 ≤ 3 ms，p95 ≤ 8 ms | W4/W5 |
| 误判 | 手势类型误判率 | 未测 | < 1%（≥200 样本） | W4 |
| 内存 | 主进程 RSS 增量 | 未测（spike 约 55 MB 解复用） | < 60 MB 稳态 | W7 基准 |
| 恢复 | 断流自动恢复 | 未测 | ≤ 3 s，重试有日志 | W7/W8 |
| 状态正确 | A→B 切设备旧帧串入 | 存在竞态 | 0 次（10 s 窗口） | W5 |
| 安全 | 22 条控制断言 | 0 | 全过 | W8 §7 |
| 稳定 | 10 分钟流 | 未测 | 无丢帧增长、无 RSS 爬升 | W7 P2 |
| 回归 | 单测 / E2E | 62 项 / 30 项 | 全绿且随 S1 扩到 74 / 42 | 本轮实测 + 新增 |

---

## 9. 本轮不做什么（诚实边界）

- **不写代码**：遵守"大改动先方案后实施"与 `CLAUDE.md` 的 Spec 前置要求；本轮只产出方案，源码目录零改动。
- **不跑 E2E**：现有 30 项 E2E 依赖外部脚本（`E:\Develop\Android\temp\e2e\*.mjs`，cwd 必须是仓库根，脚本自己拉起 Electron），本轮没有改代码，故未复跑；S0 合入第一刀时必须复跑。
- **未实测项**：多设备并发的带宽/CPU、10 分钟长时内存、渲染进程 RSS、`apksigner` 可用性、ffmpeg 在 PATH 的可用性、打包产物内 LICENSE/NOTICE 是否被排除规则误删——各分册已逐条标注"未实测"并给出采集方法，不当作结论使用。
- **不做独立模拟器窗口**：所有方案都挂在右列面板内（用户明确约束）。
