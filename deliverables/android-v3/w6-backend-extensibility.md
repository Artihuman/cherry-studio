# Android 子系统：后端能力与外部功能扩展深化方案（W6）

**日期**：2026-12-08
**范围**：主进程能力面与对外扩展（安装/文件/媒体/脚本/服务环境/AI 工具面/长任务与资源）。不管视觉、不管手势手感。
**非范围**：编解码与输入通道优化（沿用调研文档 §10/§11 已落地的 scrcpy H.264 + control socket 链路）；宿主机代码执行环境（仓库已有 `bun/uv/uvx` 捆绑，属 code-cli 能力，不在本方案重复造）。
**约束**：本方案只做设计，不修改任何既有文件；所有"已有"结论均指到真实函数与行号，所有"新增"均给出复用理由、估算行数与验证方法。

证据口径：行号来自当前主干工作区 `D:\code\cherry-studio`，引用格式 `文件:行号`；调研结论沿用 `docs/dev/android-mirroring-research.md`（下称 research）与 `deliverables/android-v3/w1-environment.md`（下称 w1）。

---

## 0. 结论与 Top-5 改动

1. **安装链路从"单次 `adb install -r` 黑盒"补成"校验 → 分阶段进度 → 结构化失败原因"**：复用现有 `installApk`/`installApkFromUrl` 链路与 `net.fetch` 下载管线，新增 ZIP 结构校验、sha256 可选比对、`-d` 降级开关与 `INSTALL_FAILED_*` 错误码映射；收益：拖拽/URL 安装的失败可被面板与 AI 可读、可重试，不再只回显一段 adb 原文。
2. **补齐"本地文件分享进模拟器并由目标 App 打开"与相册导入导出**：复用 `pushToSharedFolder`/`pullFromSharedFolder` 既有文件通道，新增媒体扫描广播与 `ACTION_VIEW` 唤起（含高版本 `file://` 受限的回退分支）；收益：图片/文档/安装包能落到设备可见位置并被相册/目标 App 接收，而不只是推到一个共享目录。
3. **AI/MCP 工具面沿"单一 schema 双端注册"原则补缺口**：现有 6 个工具在 MCP server 与 ai-sdk builtin 两处注册、schema 唯一来源在 `src/main/ai/tools/android.ts`；本轮只在该文件补 action（URL 安装、文件打开、截图落盘、包详情、硬件未暴露项），两端各加薄转发；收益：AI 能完整走完"观察 → 装应用 → 传文件 → 打开 → 验证"闭环，不复制第二套业务逻辑。
4. **长任务收口：安装会话去重 + AbortSignal 全链路 + 产物磁盘治理**：复用 per-device `Mutex`、`probeAndroidStorage` 与 mediaManager 既有的会话 Map 模式，新增安装会话登记表与产物目录保留策略；收益：并发安装不互踩、中断可回收、录屏/截图产物不会在 temp 目录无限堆积。
5. **内网穿透/外部服务环境：明确"不做内置客户端，只给文档指引"**：仓库现状无任何隧道/frp/ngrok/cloudflared 代码或依赖；收益：规避外部二进制分发的许可证、体积与公网暴露合规风险，设备接入继续只走既有 adb 直连与 `connectRemote` 反向链路。

**落地总原则**：P0 只做补丁式加固（不改公开 IPC 签名，新字段全部可选）；P1 才补工具面与长任务治理；P2 应用目录、相册增强、宏断言、剪辑入口均为可选增量，可单独合入、单独回滚。

---

## 1. 现状能力清单

> 表内"现状"均为已落地代码；"缺口"为本方案要补的点，估算行数见 §3。

| # | 能力 | 现状（函数 / 落点路径:行号） | 缺口 |
| --- | --- | --- | --- |
| 1 | 拖拽安装 APK | 面板 `handleDrop` 过滤 `.apk` → `window.api.file.getPathForFile` → `installApk`（`src/renderer/components/android/AndroidEmulatorPane.tsx:396-406`；`src/renderer/hooks/android/useAndroidEmulator.ts:229-238`）；IPC `android.install_apk`（`src/main/ipc/handlers/android.ts:39-40`；schema `src/shared/ipc/schemas/android.ts:327-337`）；服务 `installApkDirect`（`AndroidEmulatorService.ts:1139-1150`）；执行 `installApk`（`actions/androidActions.ts:177-193`），命令 `adb install -r`（`:184`），路径校验 `validateApkPath`（`adb/adbClient.ts:182-199`） | 无签名/哈希校验；无安装进度（单次 `execFile`，120 s 超时 `:185`）；无降级开关；失败仅回显 stdout/stderr 原文（`:188-191`），无结构化错误码；`-r` 覆盖行为未显式化 |
| 2 | URL 安装 | `installApkFromUrlDirect`（`AndroidEmulatorService.ts:1152-1163`）；`installApkFromUrl`（`actions/androidActions.ts:282-312`）：仅允许 http/https（`:289`），`net.fetch`（`:300`）+ `pipeline` 落临时目录（`:304-307`），finally 清理暂存目录（`:310`）；IPC `android.install_apk_url`（`handlers/android.ts:41-42`；schema `android.ts:338-348`） | 下载后无哈希/结构核对；无下载进度；中断后暂存目录回收只靠 finally，未验证残留；未接入 §1-1 的校验与错误码 |
| 3 | 应用包管理 | `listPackages`（`actions/androidActions.ts:147-164`）、`uninstallApp`（`:195-208`）、`launchApp`（`:210-236`，先 `resolve-activity` 回落 `monkey`）、`stopApp`（`:238-246`）、`clearAppData`（`:248-256`）、`openAppInfo`（`:258-280`）；Direct 门面 `AndroidEmulatorService.ts:1130-1194`；AI 路由 `manageApp`（`:1084-1116`） | 无包详情读取（版本号、签名、权限、前台 activity、安装来源）；AI schema 仅覆盖 list/launch/stop/pull 与 install/uninstall/push（`src/main/ai/tools/android.ts:102-143`），`clearAppData`/`openAppInfo` 未进 AI 工具 |
| 4 | 文件推入 / 拉出 / 列目录 | 通用 `pushFile`（`actions/androidActions.ts:314-327`）、`pullFile`（`:329-342`）；共享目录 `listDeviceFiles`（`hardware/virtualHardware.ts:168-184`）、`pushToSharedFolder`（`:186-203`，远端根 `/sdcard/Download/CherryShared` `:9`）、`pullFromSharedFolder`（`:205-220`）；Direct 门面 `AndroidEmulatorService.ts:1421-1448`；IPC `android.list_shared_files` / `push_shared_file` / `pull_shared_file`（`handlers/android.ts:100-116`） | 无 intent 唤起目标 App；无媒体库扫描广播；目录枚举仅限共享目录，无 DCIM/Pictures 相册分区；无"打开方式"选择链路 |
| 5 | 录屏 | `AndroidMediaManager.startRecording`（`media/mediaManager.ts:53-76`，`screenrecord --time-limit 180` `:61`）、`stopRecording`（`:78-115`，`pkill -INT` 收尾 `:84`，pull MP4 `:108`，清远端 `:111`）；Direct `startRecordingDirect`/`stopRecordingDirect`（`AndroidEmulatorService.ts:1342-1352`）；产物落 `feature.android.temp/captures`（`mediaManager.ts:104-106`） | 180 s 硬上限无配置；无时长/大小/进度事件；产物目录无配额与过期清理；导出目录不可选（沿用 androidRoot temp，见 §2.3） |
| 6 | 截图 | `saveScreenshotToFile`（`mediaManager.ts:41-51`）；帧采集 `captureScreenFrame`（`observation/screenCapture.ts:95-170`，raw screencap + nativeImage 编码优先 `:103-135`，PNG 回落 `:137`）；Direct `saveScreenshotDirect`（`AndroidEmulatorService.ts:1334-1340`）、`captureScreenshotDirect`（`:1450`） | 落盘目录同 captures；AI 侧只能拿到 observe 的 base64，`saveScreenshotDirect` 未暴露给 AI |
| 7 | 直播（RTMP） | `startLiveStream`（`mediaManager.ts:117-157`）：rtmp/rtmps 正则校验（`:119`），`exec-out screenrecord --output-format=h264 -`（`:124`），外部 `ffmpeg` 经 PATH spawn（`:129-133`），stdout→stdin 管道（`:143`）；`stopLiveStream`（`:159-173`）；状态 `getStatus`（`:31-39`）；Direct `AndroidEmulatorService.ts:1354-1366` | ffmpeg 缺失仅 `logger.warn`（`mediaManager.ts:135-137`），返回契约不表达 capability；无重连；无录制与直播互斥状态细化 |
| 8 | 硬件模拟 | `setGpsLocation`（`hardware/virtualHardware.ts:44-63`，`emu geo fix`）、`setBatteryState`（`:65-86`）、`resetBatteryState`（`:88-93`）、`setNetworkProfile`（`:95-110`，`emu network`）、`setHttpProxy`（`:112-139`）、`setSensorValue`（`:141-154`，`emu sensor`）、`syncClipboardToDevice`（`:156-166`）；Direct `AndroidEmulatorService.ts:1368-1419` | `emu *` 控制台命令仅本机 AVD 可用，真机/远端的降级未在返回值表达；proxy/sensor/clipboard/battery-reset 未进 AI act schema（`src/main/ai/tools/android.ts:81-99`） |
| 9 | 观察（画面 + 层级） | `dumpUiHierarchy`（`observation/uiHierarchy.ts:187-226`，`/dev/tty` 直读 `:193`，临时文件回落 `:205-216`）；`parseUiHierarchyXml`（`:110-182`，40 k 字符截断 `:5`，不可信提示 `:8-9`）；`observeDevice`（`AndroidEmulatorService.ts:920-955`），快照按 deviceId 缓存坐标映射（`:928-940`） | 无前台包名 / 当前 focus 窗口读取；无控件状态断言能力；层级截断后无二次定位手段 |
| 10 | 输入与宏 | `sendTap`/`sendLongPress`/`sendSwipe`/`sendText`/`sendKeyEvent`（`actions/androidActions.ts:49-145`）；Direct fast path 优先走 scrcpy control socket，回落 adb input（`AndroidEmulatorService.ts:1196-1245`，`controlSession` `:1251-1255`）；宏 `executeMacroSteps`（`:1257-1305`，repeat 钳制 1–20 `:1264`，abort 检查 `:1268`，wait 可中断 `:1286-1297`）；`runMacro`/`runMacroDirect`（`:1307-1332`）；DSL 类型 `src/shared/android/gaming.ts:42-74` | 宏仅 6 种步骤（tap/long_press/swipe/key/text/wait），无启动应用/停止应用步骤、无元素断言、无条件与循环；不做图灵完备 DSL（见 §2.5） |
| 11 | Shell 执行 | `runDeviceShell`（`actions/androidActions.ts:344-357`，30 s 超时 `:353`，空命令拒绝 `:351`）；服务 `runShell`（`AndroidEmulatorService.ts:1118-1126`，输出 32 k 截断 `:91`、`:1123-1124`）；AI 侧审批门 `ANDROID_APPROVAL_REQUIRED_TOOL_NAMES`（`src/shared/ai/androidTools.ts:21-24`）；schema 命令上限 4000 字符（`src/main/ai/tools/android.ts:145-148`） | 无命令白/黑名单或风险分级；无超时分级；命令日志未落审计；设备侧 shell 在 userdebug 镜像权限很高，边界需文档化（§2.5、§6） |
| 12 | MCP / AI 工具注册 | 6 个工具：`android_devices`/`android_observe`/`android_act`/`android_app`/`android_app_mutate`/`android_shell`（`src/shared/ai/androidTools.ts:3-17`）；MCP 端 `mcp/androidMcpServer.ts:37-217`；ai-sdk builtin 端 `src/main/ai/tools/adapters/aiSdk/builtin/AndroidTools.ts:61-257`；schema 与描述唯一来源 `src/main/ai/tools/android.ts:15-192`；审批策略注册 `src/main/ai/toolApproval/builtinToolPolicyRegistry.ts:169-170` | 工具面未覆盖：URL 安装、文件打开/媒体扫描、截图落盘、包详情、proxy/sensor/clipboard/电池复位；双端转发存在结构重复（现状可接受，新增工具必须复用同一 schema，禁止再分叉） |
| 13 | 磁盘与产物空间 | `probeAndroidStorage`（`storage/diskSpace.ts:57-77`，`bavail` 可认领块 `:68`）；阈值 4 GiB / 10 GiB（`:19`、`:22`），分级 ok/low/critical/unknown（`:36-40`）；IPC `android.get_storage_status`（`src/main/ipc/handlers/androidStorage.ts:43`；schema `src/shared/ipc/schemas/androidStorage.ts:27-44`） | 阈值只服务首次 setup 门禁；captures/shared 产物目录无占用统计、无保留期清理；安装/下载暂存未做空间预检 |
| 14 | 设备接入与探测 | `listDevicesAndAvds`（`AndroidEmulatorService.ts:512-556`）；`connectRemote`（`:765`）/`disconnectRemote`（`:797`）；serial 类型判定 `isRemoteSerial`/`parseAdbDevices`（`adb/adbClient.ts:134-161`）；连接参数校验 `validateRemoteHostPort`（`:171-180`） | 三档（本机 AVD / 真机 / 远端 adb）能力探测与降级没有对外契约；哪些硬件模拟命令在真机不可用未声明 |
| 15 | 视频流与回落 | `ScrcpyVideoSession`（`stream/scrcpyVideoSession.ts`）；`startVideoStream`（`AndroidEmulatorService.ts:1495`）、种子帧 `:1563`、`fallBackToSnapshot` `:1587`、`captureAndBroadcastFrame` `:1635` | 沿用 research §4/§10/§11 结论，本方案不重复优化；仅在能力矩阵（§2.7）引用其分档结论 |
| 16 | 路径与日志规范 | 路径统一 `application.getPath('feature.android.*')`（`src/main/core/paths/pathRegistry.ts:363-384`）；日志 `loggerService.withContext(...)`（`mediaManager.ts:11`、`AndroidEmulatorService.ts:86`）；跨进程类型进 `src/shared/`（CLAUDE.md:117） | 新增产物/暂存目录必须继续走 pathRegistry，禁止 `app.getPath()`/`os.homedir()` 自造路径 |

**既有依赖核对**（`package.json`）：无 `ffmpeg`/`ffprobe` npm 包，直播 ffmpeg 为外部 PATH 二进制（`mediaManager.ts:130`）；图像库 `sharp 0.35.5`（`:177`）仅图像用途；`node-stream-zip 1.15.0`（`:494`）、`async-mutex ^0.5.0`（`:404`）、`fast-xml-parser 5.12.1`（`:454`）、`zod 4.6.6`（`:183`）；`@yume-chan/*` 四个包（`:396-399`）服务 scrcpy 链路。`resources/binaries/win32-x64/` 现有捆绑仅 `git/bun/uv/uvx/rg/mise`，无媒体转码二进制。

---

## 2. 目标能力面

### 2.1 外部 APK 拖拽 / URL 安装：校验、进度、覆盖、降级、失败原因

**方案取舍**

- 不引入 `apksigner`/`aapt`/build-tools：托管 SDK 现状未捆绑 build-tools（w1 §1.4 JDK 未实测），拉一套构建工具体积与许可证成本不划算；**签名一致性校验**改由安装返回码 `SIGNATURE_MISMATCH` 在设备侧判定，主机侧只做结构与哈希校验。
- 校验分三级：① 文件结构（ZIP 魔数 + 可读 central directory，复用 `node:fs`，不引解压库）；② 可选 sha256 比对（仅当调用方/清单提供预期哈希时）；③ 设备侧安装结果映射为结构化 verdict。
- 覆盖安装沿用现状 `-r`（保留数据）；**降级安装**新增 `-d` 开关，默认关闭并在 UI/AI 层标注风险；`-g`（授予运行时权限）不启用，保持设备默认授权流程。
- 进度：`adb install` 本身不吐进度行，按阶段上报 `staging → verify → push → install → done`，百分比为阶段估算而非字节级；事件复用既有 `android.setup_progress` 同类广播模式（schema `android.ts:168-173`）。
- 失败原因映射 `INSTALL_FAILED_ALREADY_EXIST` / `VERSION_DOWNGRADE` / `SIGNATURE_MISMATCH` / `INSUFFICIENT_STORAGE` / `INVALID_APK` / `INSTALL_PARSE_FAILED_*` / `UNKNOWN`，消息保留原文便于排障。

**落点与复用链路**

- 新增 `actions/apkVerifier.ts`：结构校验 + 可选 sha256（`node:crypto`，先例 `src/main/data/db/restore/hashDbFile.ts:13`；w1 §1.5 记录 `scripts/download-binaries.js:472-474` `verifyHash()` 模式）。
- 修改 `actions/androidActions.ts`：`installApk` 增加 options（`reinstall`/`allowDowngrade`/`signal`），失败走 verdict 映射；`installApkFromUrl` 复用现有下载管线 `:282-312`，在安装前插入校验。
- 修改 `AndroidEmulatorService.ts`：`installApkDirect`/`installApkFromUrlDirect` 透传 options 与进度回调；安装会话登记表见 §2.8。
- IPC：schema `src/shared/ipc/schemas/android.ts` 增补 verdict 输出与进度事件；handler `src/main/ipc/handlers/android.ts:39-42` 透传新可选字段。

**TS 签名（新增，跨进程类型进 `src/shared`）**

```ts
// src/shared/ipc/schemas/android.ts（类型草案，zod 字段省略）
type ApkInstallFailure =
  | 'ALREADY_EXIST' | 'VERSION_DOWNGRADE' | 'SIGNATURE_MISMATCH'
  | 'INSUFFICIENT_STORAGE' | 'INVALID_APK' | 'PARSE_FAILED' | 'UNKNOWN'

interface ApkInstallOptions {
  reinstall?: boolean          // 默认 true，对应现状 -r
  allowDowngrade?: boolean     // 默认 false，true 时追加 -d
  expectedSha256?: string     // 可选；提供则安装前比对
  signal?: AbortSignal
}

type ApkInstallVerdict =
  | { ok: true; packageName: string; output: string; stagedPath: string }
  | { ok: false; code: ApkInstallFailure; message: string; output: string }
```

### 2.2 应用商店安装：取舍结论

**结论：P2 只做"应用目录 + 一键安装"，不做内置商店客户端，不直连 Google Play。**

| 选项 | 取舍 | 理由 |
| --- | --- | --- |
| 内置开源商店客户端（APK 捆绑/移植） | **不做** | 商店 APK 体积、合规维护、与 AGPL-3.0 分发边界复杂；本仓库定位是投屏/控制子系统，不是应用分发渠道 |
| adb 调起设备侧商店 | **不做（不承诺）** | 依赖设备预装特定商店包名，真机 ROM 差异大；`am start` 拉起后仍需用户在商店内完成下载授权，主机侧无法闭环 |
| 应用目录 + 一键安装（**推荐**） | **P2 最小实现** | 目录条目 = `name / apkUrl / expectedSha256? / sourceLabel`；选中后整条复用 §2.1 的 URL 安装链路（`installApkFromUrl` `actions/androidActions.ts:282-312`），条目数据来自用户自填或可配置镜像清单；不内置爬取、不硬编码任何第三方商店域名 |

**明确不假设直连 Google Play**：research `:97` 已记录本机 GitHub HTTPS release 直连被阻断；Google Play 在国内网络与无 GMS 镜像 AVD 上均不可用，方案里不出现 Play 下载路径。

**落点**：目录清单属用户数据，走 Preference 而非 SQLite（无多端同步需求，CLAUDE.md Data 边界）；安装动作复用现有 `android.install_apk_url` 路由，不新增安装执行器。

### 2.3 内部文件打开与媒体管理

**方案取舍**

- **分享进模拟器并由目标 App 打开**：先 `pushToSharedFolder`（`hardware/virtualHardware.ts:186-203`）落 `/sdcard/Download/CherryShared`，再发 `am start -a android.intent.action.VIEW -d <uri> -t <mime>`。
- FileProvider：**不在主机侧内置 FileProvider APK**。Android 7+ 对 `file://` URI 有限制，部分 App 会抛 `FileUriExposedException`；务实策略是两级回落：① 尝试 VIEW 唤起；② 唤起失败则返回"文件已推入共享目录，可在设备文件管理器中打开"，并附远端路径。`content://` 授权需要设备端配套 App/Provider，超出 adb 能力边界，不承诺。
- MIME 推断：扩展名 → MIME 内联小表（先例 `src/main/utils/downloadAsBase64.ts:14` 的图片表，但该表仅图片、不复用）；未知 MIME 不传 `-t`，让系统按 URI 类型解析。
- **相册导入**：push 后发 `am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d file://<path>`，让相册/图库可见；**相册导出**：枚举 `/sdcard/DCIM`、`/sdcard/Pictures` 与共享目录，复用 `pullFromSharedFolder` 通道拉到本机。
- **录屏/截图产物落盘位置**：继续走 `application.getPath('feature.android.temp')`（`pathRegistry.ts:363-367`），实测落在 E 盘 `E:\Develop\Android\temp`（w1:130）；**不新增 C 盘 userData 散落路径**。产物目录治理见 §2.8。

**落点与复用链路**

- 修改 `actions/androidActions.ts`：新增 `openWithApp`（VIEW 唤起 + 回落）、`scanMediaFile`（扫描广播）。
- 修改 `hardware/virtualHardware.ts`：新增相册目录枚举（复用 `parseLsOutput` `:19-42` 与 `validateRemotePath` `:11-17`）。
- 修改 `AndroidEmulatorService.ts`：`openFileDirect`、`importToGalleryDirect`、`exportFromGalleryDirect` 门面，复用 per-device Mutex `:258`。
- IPC：schema 新增 `android.open_file`、`android.import_media`、`android.export_media`；handler 透传。

**TS 签名（草案）**

```ts
// actions/androidActions.ts
async function openWithApp(
  adbPath: string, deviceId: string, remotePath: string,
  options: { mime?: string; signal?: AbortSignal }
): Promise<{ launched: boolean; reason?: 'view_failed' | 'no_handler'; remotePath: string }>

async function scanMediaFile(
  adbPath: string, deviceId: string, remotePath: string, signal?: AbortSignal
): Promise<void>
```

### 2.4 音视频：录屏 / 直播 / 剪辑入口

**现状核对结论**：仓库无 ffmpeg npm 依赖、无捆绑 ffmpeg 二进制；直播 ffmpeg 走外部 PATH（`mediaManager.ts:129-133`），缺失时仅 warn（`:135-137`）；`sharp` 仅图像。**本轮不新引任何媒体转码依赖。**

| 子能力 | 结论 | 落点与复用 |
| --- | --- | --- |
| 录屏 | 已有，保留 `screenrecord` 链路 | 补：产物路径回传前端可定位；180 s 上限作为已知边界保留（设备端 `screenrecord` 限制，research `:35` 记录无上限的是 scrcpy 路线，不属本方案） |
| 直播 | 已有 RTMP 链路 | 补：`getStatus` 返回值增加 `ffmpegAvailable: boolean` 能力位（启动前 `which ffmpeg` 等价探测，缺失时前端给出"请安装 ffmpeg"提示，替代现状静默 warn）；不做内置 ffmpeg 捆绑（§5） |
| 剪辑入口 | **P2 仅做"产物定位/系统播放器打开"，不做应用内时间线剪辑** | 复用既有落盘路径，经系统默认应用打开产物 MP4/PNG；若未来需要切片/转码/水印，再按 §5 的依赖评估流程单独立项，沿用直播那条"外部二进制 PATH + 能力探测 + 缺失降级"模式 |

### 2.5 代码开发 / 脚本执行：边界与宏 DSL

**runShell 能力边界（明确不是任意命令后门）**

- 作用域：只在**设备侧**执行 `adb -s <id> shell <command>`；主机进程侧不开 shell、不 spawn 宿主机命令。`execFile` 保持 `shell: false`（`adbClient.ts:26`），参数数组传递；注意远端 shell 仍会解析整串命令，因此命令合法性校验只到长度/空串/日志审计，不宣称能阻断设备侧提权。
- 现状边界：30 s 超时（`actions/androidActions.ts:353`）、32 k 输出截断（`AndroidEmulatorService.ts:91`、`:1123-1124`）、4000 字符命令上限（`ai/tools/android.ts:147`）、AI 调用需审批（`shared/ai/androidTools.ts:21-24`）。
- 本轮加固（P0）：① 命令与结果写 `loggerService` 审计日志（含 deviceId、截断后命令）；② 维护一份显式拒绝/高风险命令提示清单（`rm -rf /`、`pm disable` 关键组件、`settings put global` 安全相关项等），命中时在 AI 路径要求二次确认，设备直连路径给出警告但不静默阻断；③ 超时保持 30 s 上限，不开放长驻 shell。
- **不做**：不开放交互式 shell 会话、不开放宿主机脚本执行、不把宏 DSL 扩成脚本引擎。

**宏系统最小 DSL 边界**

- 现状步骤类型：`tap / long_press / swipe / key / text / wait`（`shared/android/gaming.ts:42-74`），repeat 1–20、steps ≤100（`:79-80`；服务侧钳制 `AndroidEmulatorService.ts:1264`）。
- 保留边界：DSL 是**声明式步骤序列**，不是编程语言；无变量、无表达式、无网络/文件读写步骤。
- P2 可选增补（仅声明式）：`launch_app`（包名）、`stop_app`（包名）、`assert_element`（复用 observe 快照的 elementId 与文本，命中/未命中作为步骤结果回传，不抛异常中断整段宏）。
- 宿主机代码/脚本执行环境：仓库 `resources/binaries/win32-x64/` 已捆绑 `bun/uv/uvx`，属 code-cli 范畴，本方案不接管、不重复建设。

### 2.6 内网穿透 / 服务环境：做 / 不做 / 文档指引

**结论：不做内置隧道客户端；不捆绑外部隧道二进制；只在文档中给出边界与自备指引。**

- 现状证据：`src/` 全量 grep 无 `frp / ngrok / cloudflared / tunnel` 命中；`package.json` 无相关依赖。
- 不做的理由：
  1. **合规与安全**：穿透把设备/服务暴露到公网，鉴权、日志、责任归属超出本地工具边界；应用为 AGPL-3.0，捆绑第三方隧道二进制需逐一核对许可证与源码可获取性（research §5 `:82-86` 基线）。
  2. **体积与打包**：隧道客户端多为平台相关原生二进制，按 CLAUDE.md:95-97 规则只能进 `dependencies` 并整包拷贝，违背"少而精"。
  3. **已有等价链路**：本机回环用 `adb forward`（设备→主机）；反向接入用既有 `connectRemote`（`AndroidEmulatorService.ts:765`，host/port 校验 `adbClient.ts:171-180`），这是"远端 adb 连到本机"，不是公网穿透。
- **文档指引内容**（P2，随用户手册一节，不进主进程代码）：说明 `adb forward`/`adb reverse` 适用场景；若用户自行部署 frp/cloudflared/ngrok，需自备二进制与账号，应用不代为配置、不存储隧道凭证；列出风险提示（暴露面、日志、合规）。

### 2.7 能力探测与降级矩阵（三档）

沿用 research §4（`:73-80`）结论，结合当前代码实测链路。"可用"指现有代码路径已走通；"降级"指回退到备选通道；"不可用"指该档设备不支持该能力。

| 能力面 | 本机 AVD（应用启动 / `emulator-*`） | 真机（USB/无线 adb） | 远端 adb（`host:port`，`isRemoteSerial` `adbClient.ts:134`） |
| --- | --- | --- | --- |
| 视频通道 | scrcpy H.264 优先（`scrcpyVideoSession.ts`）；回落 `screencap` 静态抓帧（`fallBackToSnapshot` `:1587`）；research §4 的 gRPC 直采为备选未落地 | scrcpy 优先；回落静态抓帧 | 同真机；网络抖动时快照兜底 |
| 输入通道 | scrcpy control socket fast path（`controlSession` `:1251-1255`）；回落 `adb shell input` | 同左 | 同左；远端延迟叠加在 adb 往返上 |
| GPS 模拟 | 可用：`emu geo fix`（`virtualHardware.ts:58`，走 emulator 控制台） | **不可用**：`emu` 控制台只对本机 emulator 开放；返回降级提示 | **不可用**，同真机 |
| 网络限速/延迟 | 可用：`emu network`（`:102-109`） | **不可用** | **不可用** |
| 传感器模拟 | 可用：`emu sensor`（`:150`） | **不可用** | **不可用** |
| 电池状态 | 可用：`dumpsys battery set`（`:73-85`），真机可读到部分状态 | 部分可用（设置类命令受 ROM 权限限制，结果回传原值） | 同真机 |
| HTTP 代理 | 可用：`settings put global http_proxy`（`:121-137`），三档命令通道一致 | 可用（命令通道一致） | 可用 |
| 剪贴板同步 | 可用：`cmd clipboard set`（`:162`） | 部分可用（ROM 限制） | 部分可用 |
| 安装 / 推拉文件 / shell | 可用（adb 通道） | 可用 | 可用（带宽受远端链路影响） |
| 观察（截图 + 层级） | 可用 | 可用 | 可用 |

**契约要求**：服务侧新增 capability 描述（设备档位 + 不可用能力列表），随 `listDevicesAndAvds` 结果回传；不可用能力在 Direct 方法返回结构化降级原因，而不是抛一条 adb 报错。

### 2.8 长任务与资源：并发安装、取消、磁盘占用

- **并发安装**：现状同设备操作走 per-device Mutex（`AndroidEmulatorService.ts:258-265`），安装在互斥内执行（`:1145`）；跨设备天然并行。缺口：同一路径重复触发安装无去重，安装过程无会话登记表。方案：新增 `installSessions: Map<deviceId, InstallSession>`（模式照搬 `mediaManager.ts:28` 的 recordings/liveStreams Map），登记 stagedPath、阶段、AbortController；同设备同路径二次触发复用进行中会话，不同路径排队进既有 Mutex。
- **AbortSignal 取消**：现状 actions 普遍接收 `signal`（如 `installApk` `:181`），`execBinaryText` 透传 `signal`（`adbClient.ts:24`）；宏 wait 已可中断（`:1286-1297`）；媒体会话 `dispose` 清理子进程（`mediaManager.ts:175-187`）。补齐：URL 下载中断后暂存目录清理纳入会话登记表回收入口；安装会话 abort 后尝试终止对应 adb 子进程，设备侧残留 pm 会话由下次 `listPackages` 校验。
- **产物磁盘占用**：复用 `probeAndroidStorage`（`diskSpace.ts:57`）；新增产物目录（captures/shared）占用统计与保留策略：按最后访问时间清理超过 N 天的旧产物，阈值沿用 androidRoot 所在卷；安装/下载前做一次空间预检，低于 `ANDROID_SETUP_MINIMUM_BYTES`（`diskSpace.ts:19`）时拒绝并提示。**不调整 4/10 GiB 既有阈值**（w1 §1.5 记录 6 例单测保持通过）。

---

## 3. 改动清单

> 行数为估算（新增为主）；"依赖工作流"指合入前需要跑的既有校验入口。所有新公开类型进 `src/shared/ipc/schemas/android.ts`；日志走 `loggerService`；路径走 `application.getPath`。

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/main/features/android/actions/apkVerifier.ts` | 新增 | ZIP 结构校验；可选 sha256 比对（`node:crypto`）；错误码解析纯函数，不碰 adb，可单测 | ~70 | `pnpm test:main` 新增 verifier 单测；无新依赖 |
| `src/main/features/android/actions/androidActions.ts` | 修改 | `installApk` 增加 `reinstall/allowDowngrade/expectedSha256` options 与 verdict 返回；`installApkFromUrl` 接入校验；新增 `openWithApp`、`scanMediaFile`；拒绝/高风险命令清单 | ~110 | 沿用 `execBinaryText` 通道；`adbClient.test.ts` 旁补 actions 单测 |
| `src/main/features/android/AndroidEmulatorService.ts` | 修改 | 安装会话登记表 + 去重；`installApkDirect`/`installApkFromUrlDirect` 透传 options/进度；`openFileDirect`/`importToGalleryDirect`/`exportFromGalleryDirect`；设备 capability 描述；产物清理钩子 | ~130 | `AndroidEmulatorService.test.ts` 补会话与降级用例；per-device Mutex 不变 |
| `src/main/features/android/media/mediaManager.ts` | 修改 | `getStatus` 增加 `ffmpegAvailable` 能力位；产物目录路径常量收口；dispose 不变 | ~30 | `mediaManager.test.ts` 既有 118 行 mock 模式沿用 |
| `src/main/features/android/hardware/virtualHardware.ts` | 修改 | 相册目录枚举（DCIM/Pictures）；复用 `parseLsOutput`/`validateRemotePath` | ~40 | 复用既有 ls 解析单测口径 |
| `src/main/features/android/storage/outputCleanup.ts` | 新增 | captures/shared 占用统计 + 按龄清理；空间预检调用 `probeAndroidStorage` | ~60 | `diskSpace.test.ts` 旁补 cleanup 单测；阈值常量不改 |
| `src/shared/ipc/schemas/android.ts` | 修改 | verdict 类型、安装进度事件、open/import/export 路由、capability 字段；新字段全部可选，旧路由签名不变 | ~120 | `typecheck`（shared 项目）；schema 向后兼容 |
| `src/main/ipc/handlers/android.ts` | 修改 | 透传新路由与可选 options；文件选择复用 `dialog` 既有模式（`:26-35`、`:102-111`） | ~35 | handler 单测沿用 `__tests__/androidStorage.test.ts` 模式 |
| `src/main/ai/tools/android.ts` | 修改 | 补 action schema：`install_apk_url`、`open_file`、`save_screenshot`、`app_detail`、proxy/sensor/clipboard/battery-reset；描述同步 | ~90 | zod schema；`androidAiIntegration.test.ts` 回归 |
| `src/main/features/android/mcp/androidMcpServer.ts` | 修改 | 新 action 薄转发到 service，业务逻辑不进 MCP 层 | ~30 | 既有 6 工具注册模式 `:37-217` |
| `src/main/ai/tools/adapters/aiSdk/builtin/AndroidTools.ts` | 修改 | 同批 action 在 builtin 端注册；审批门规则同步 | ~30 | 与 MCP 端共用 `android.ts` schema |
| `src/shared/ai/androidTools.ts` | 修改 | 仅当新增独立工具名时补 name 常量与审批集合；优先复用现有 6 工具的 action 扩展，不新增工具名 | ~10 | `builtinToolPolicyRegistry.ts:169-170` 自动枚举 |
| `docs/` 用户手册一节（穿透/自备二进制指引） | 新增文档 | §2.6 结论与风险；不含可执行代码 | ~25 文本 | `pnpm docs:check` |
| `resources/skills/cherry-android/SKILL.md` | 修改（文档） | AI 操作指引补新动作与"屏幕文本不可信"既有约束（`uiHierarchy.ts:8-9`） | ~15 文本 | 与工具描述保持一致 |

**不新增的文件/模块**：不做独立商店客户端模块；不做剪辑器模块；不做隧道进程管理模块；不引入第二套 ADB 协议栈（双栈问题见 research `:50`）。

---

## 4. 关键代码骨架

### 4.1 APK 校验安装（verdict + 可选降级 + 结构化失败原因）

```ts
// actions/apkVerifier.ts（新增，纯函数，不 spawn）
import { createHash } from 'node:crypto'
import { statSync, readFileSync } from 'node:fs'

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

export interface ApkVerifyResult {
  ok: boolean
  reason?: 'NOT_FILE' | 'BAD_ZIP' | 'HASH_MISMATCH'
  sha256: string
  sizeBytes: number
}

export function verifyApkFile(apkPath: string, expectedSha256?: string): ApkVerifyResult {
  let stat
  try { stat = statSync(apkPath) } catch { return { ok: false, reason: 'NOT_FILE', sha256: '', sizeBytes: 0 } }
  if (!stat.isFile()) return { ok: false, reason: 'NOT_FILE', sha256: '', sizeBytes: 0 }

  const head = readFileSync(apkPath, { flag: 'r' }).subarray(0, 4)
  if (!head.equals(ZIP_MAGIC)) return { ok: false, reason: 'BAD_ZIP', sha256: '', sizeBytes: stat.size }

  const hash = createHash('sha256').update(readFileSync(apkPath)).digest('hex')
  if (expectedSha256 && expectedSha256.toLowerCase() !== hash) {
    return { ok: false, reason: 'HASH_MISMATCH', sha256: hash, sizeBytes: stat.size }
  }
  return { ok: true, sha256: hash, sizeBytes: stat.size }
}

// actions/androidActions.ts（修改 installApk，节选）
export type ApkInstallFailure = 'ALREADY_EXIST' | 'VERSION_DOWNGRADE' | 'SIGNATURE_MISMATCH'
  | 'INSUFFICIENT_STORAGE' | 'INVALID_APK' | 'PARSE_FAILED' | 'UNKNOWN'

function mapInstallFailure(output: string): ApkInstallFailure {
  if (output.includes('ALREADY_EXIST')) return 'ALREADY_EXIST'
  if (output.includes('VERSION_DOWNGRADE')) return 'VERSION_DOWNGRADE'
  if (output.includes('SIGNATURE_MISMATCH')) return 'SIGNATURE_MISMATCH'
  if (output.includes('INSUFFICIENT_STORAGE')) return 'INSUFFICIENT_STORAGE'
  if (output.includes('INSTALL_PARSE_FAILED')) return 'PARSE_FAILED'
  if (output.includes('INVALID_APK') || output.includes('Failed to parse')) return 'INVALID_APK'
  return 'UNKNOWN'
}

export async function installApk(
  adbPath: string, deviceId: string, apkPath: string,
  options: { reinstall?: boolean; allowDowngrade?: boolean; expectedSha256?: string; signal?: AbortSignal } = {}
) {
  const resolved = validateApkPath(apkPath)
  const verify = verifyApkFile(resolved, options.expectedSha256)
  if (!verify.ok) return { ok: false, code: verify.reason as ApkInstallFailure, message: verify.reason!, output: '' }

  const args = ['-s', deviceId, 'install']
  if (options.reinstall ?? true) args.push('-r')
  if (options.allowDowngrade) args.push('-d')
  args.push(resolved)

  const result = await execBinaryText(adbPath, args, { timeoutMs: 120_000, signal: options.signal })
  const output = `${result.stdout}\n${result.stderr}`.trim()
  if (!output.includes('Success')) {
    return { ok: false, code: mapInstallFailure(output), message: output, output }
  }
  return { ok: true, stagedPath: resolved, sha256: verify.sha256, output }
}
```

### 4.2 本地文件分享进模拟器并由目标 App 打开

```ts
// actions/androidActions.ts（新增，复用既有 pushFile 通道）
const EXT_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.apk': 'application/vnd.android.package-archive'
}

function mimeFor(fileName: string): string | undefined {
  const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase()
  return EXT_MIME[ext]
}

export async function openWithApp(
  adbPath: string, deviceId: string, localPath: string,
  options: { remoteDir?: string; mime?: string; signal?: AbortSignal } = {}
): Promise<{ launched: boolean; reason?: 'view_failed' | 'no_handler'; remotePath: string }> {
  // 复用共享目录推送链路（virtualHardware.pushToSharedFolder 同源 adb push）
  const remotePath = options.remoteDir
    ? `${options.remoteDir}/${path.basename(localPath)}`
    : `${ANDROID_SHARED_DIR}/${path.basename(localPath)}`
  await pushFile(adbPath, deviceId, localPath, remotePath, options.signal)

  const mime = options.mime ?? mimeFor(localPath)
  const intent = ['-s', deviceId, 'shell', 'am', 'start',
    '-a', 'android.intent.action.VIEW', '-d', `file://${remotePath}`]
  if (mime) intent.push('-t', mime)

  try {
    const res = await execBinaryText(adbPath, intent, { timeoutMs: 8_000, signal: options.signal })
    if (res.stdout.includes('No Activity found')) return { launched: false, reason: 'no_handler', remotePath }
    return { launched: true, remotePath }
  } catch {
    // 高版本 file:// 受限或无接收方：文件已落地共享目录，回退为手动打开
    return { launched: false, reason: 'view_failed', remotePath }
  }
}

export async function scanMediaFile(
  adbPath: string, deviceId: string, remotePath: string, signal?: AbortSignal
): Promise<void> {
  await execBinaryText(adbPath, [
    '-s', deviceId, 'shell', 'am', 'broadcast',
    '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', `file://${remotePath}`
  ], { timeoutMs: 8_000, signal })
}
```

> 注：`ANDROID_SHARED_DIR` 常量引自 `hardware/virtualHardware.ts:9`；骨架省略 import 与 zod schema 绑定，落地时按 §3 清单补齐。

---

## 5. 复用与依赖

**复用（不重复造轮子）**

- adb 执行通道：`execBinaryText`/`execBinaryBuffer`（`adb/adbClient.ts:16-73`），所有新命令走这里，保持 `shell: false`、`windowsHide`、超时与 signal 透传。
- 文件通道：`pushFile`/`pullFile`（`actions/androidActions.ts:314-342`）、`pushToSharedFolder`/`pullFromSharedFolder`/`listDeviceFiles`（`hardware/virtualHardware.ts:168-220`）。
- 下载管线：`net.fetch` + `pipeline`（`actions/androidActions.ts:300-307`），URL 安装/目录清单条目复用，不重写下载器。
- 哈希：`node:crypto`（内置），先例 `src/main/data/db/restore/hashDbFile.ts:13`、`scripts/download-binaries.js:472-474`。
- 并发与取消：per-device `Mutex`（`AndroidEmulatorService.ts:258-265`）、既有 AbortSignal 透传模式、媒体会话 Map（`mediaManager.ts:28-29`）。
- 磁盘：`probeAndroidStorage`（`storage/diskSpace.ts:57-77`）与 4/10 GiB 阈值，只引用不调整。
- AI 双端注册：schema/描述唯一来源 `src/main/ai/tools/android.ts`；MCP（`mcp/androidMcpServer.ts`）与 builtin（`AndroidTools.ts`）只做薄转发；工具名与审批集合在 `src/shared/ai/androidTools.ts` 集中维护。
- 路径：`application.getPath('feature.android.*')`（`pathRegistry.ts:363-384`）；日志：`loggerService.withContext`。
- 既有测试模式：`mediaManager.test.ts` 的 fakeChild mock、`diskSpace.test.ts` 的 statfs mock、`androidAiIntegration.test.ts` 的工具注册断言。

**新依赖评估**

- **本方案不新增 npm 运行时依赖。** 结构校验用内置 `node:fs`/`node:crypto`；MIME 用内联表；DSL 类型沿用 zod（已有 `:183`）。
- **ffmpeg 维持外部 PATH 二进制，不捆绑**：现状直播已如此（`mediaManager.ts:130`）；捆绑 ffmpeg 体积约 80 MB+ 且需区分 LGPL/GPL 构建与许可证随附，违背 CLAUDE.md:95-97 的依赖规则。剪辑/转码需求留待单独立项评估 `ffmpeg-static` 一类方案，并同步记录许可证、体积与 asarUnpack 要求。
- **不引入 apksigner/aapt/build-tools**：签名判定交由设备侧安装返回码；主机侧不下载 Android 构建工具链。
- **不引入隧道客户端**（§2.6）。
- 若未来复用 `@yume-chan/*` 能力扩展，版本与协议锁步沿用 w1 §1.3 清单机制，不在本方案新增。

---

## 6. 风险与回滚

| 风险 | 说明 | 缓解 / 回滚 |
| --- | --- | --- |
| runShell 滥用 | 设备侧 shell 在 userdebug AVD 权限高；AI 可发起文件删除、设置篡改等动作 | 保持审批门（`shared/ai/androidTools.ts:21-24`）；命令/结果写审计日志；高风险清单二次确认；不开放宿主机 shell、不开放交互式会话。回滚：清单与日志为增量，移除即恢复现状 |
| APK 安全 | 未知来源 APK 仍可能含恶意代码；主机侧校验不替代杀毒 | 校验结论只标结构/哈希状态，不做安全背书；降级安装显式提示数据风险；`expectedSha256` 由调用方提供，主机不内置信任白名单 |
| 降级安装数据风险 | `-d` 覆盖旧版本可能触发数据兼容问题 | 默认关闭 `allowDowngrade`；UI/AI 调用需显式传参；verdict 回传 `VERSION_DOWNGRADE` 便于提示 |
| FileProvider / VIEW 兼容 | Android 7+ `file://` 受限，部分 App 不接收 | 两级回落（VIEW → 共享目录手动打开），返回 `view_failed`/`no_handler`；不承诺 content:// 授权 |
| 内网穿透合规 | 任何公网暴露都带来鉴权与日志责任 | 不内置、不捆绑、不存凭证；文档明确自备与风险；现有 `connectRemote` 仅用于受信远端 adb 接入 |
| 并发安装残留 | abort 后设备侧 pm 会话可能残留 | 会话登记表跟踪；下次 `listPackages` 校验状态；回滚到单 Mutex 串行安装（现状行为） |
| 产物堆积 | 录屏/截图/暂存占用 E 盘卷 | 复用 `probeAndroidStorage` 预检；按龄清理 captures/shared；阈值常量不改 |
| AI 工具面分叉 | 双端注册易出现 schema/描述不一致 | 强制 schema 只写在 `ai/tools/android.ts`；两端测试同跑 `androidAiIntegration.test.ts` |
| 打包后路径/二进制 | 新增产物目录须落在 androidRoot 卷 | 继续走 pathRegistry；不新增 `app.getPath()` 直调；回滚时新路由可选字段不影响旧消费者 |

**回滚总则**：所有新 IPC 路由与 schema 字段为增量可选；删除对应 handler/门面方法即可回到现状；既有 E2E（`control-e2e.mjs` 16 断言、`video-e2e.mjs` 14 断言，w4:412）不得因本方案改动失效。

---

## 7. 验收标准

> 命令 cwd 为仓库根 `D:\code\cherry-studio`；设备序列号以实测 `adb devices` 为准（spike 环境 `emulator-5554`，w1:133）。

| 能力 | 验证命令 / 脚本 | 期望输出 |
| --- | --- | --- |
| APK 结构校验 | `pnpm test:main src/main/features/android/__tests__/` 中新增 `apkVerifier` 用例：合法 ZIP / 非 ZIP / 哈希不符 三例 | 三例全过；`BAD_ZIP`/`HASH_MISMATCH` verdict 正确 |
| 覆盖安装（现状回归） | 应用内拖入同一 APK 两次；或 `adb -s emulator-5554 install -r <apk>` | 第二次返回 `Success`；verdict `ok: true` |
| 降级安装 | 显式 `allowDowngrade: true` 安装更低版本；不传该参数装更低版本 | 允许路径成功；默认路径返回 `VERSION_DOWNGRADE` |
| 失败原因映射 | 安装一个损坏 APK / 存储不足场景（测试镜像） | verdict `code ∈ {INVALID_APK, PARSE_FAILED, INSUFFICIENT_STORAGE, ...}`，`message` 保留原文 |
| URL 安装 | `android.install_apk_url` 传入 http(s) APK 地址；断网/非法协议 | 合法链路安装成功；非 http(s) 抛现有错误（`actions/androidActions.ts:289`）；下载中断暂存目录被清理 |
| 文件分享打开 | 推送一张 PNG 后调 `open_file`；再推送一个无接收方的类型 | 图片进入相册/可被图库打开（`MEDIA_SCANNER_SCAN_FILE` 广播无错）；无接收方返回 `no_handler`，远端路径仍回传 |
| 相册导出 | `export_media` 枚举 DCIM/Pictures 后 pull | 本机 shared 目录出现对应文件；远端列表与 `ls -la` 一致（沿用 `parseLsOutput` 口径） |
| 录屏产物 | `android.start_recording` → `stop_recording` | MP4 落在 `feature.android.temp/captures`（E 盘 androidRoot 卷内），远端 `/sdcard` 临时文件被清理（`mediaManager.ts:111`） |
| 直播能力位 | 无 ffmpeg 环境调 `android.get_media_status`；有 ffmpeg 环境启动直播 | 返回 `ffmpegAvailable: false/true`；false 时前端提示安装 ffmpeg，不再仅静默 warn |
| Shell 边界 | AI 路径调 `android_shell` 命中高风险清单；直连路径执行普通 `pm list packages` | 高风险命中要求审批/警告；普通命令返回截断后输出（≤32 k 字符，`AndroidEmulatorService.ts:1123`）；无宿主机命令被执行 |
| 宏 DSL | 跑既有 `runMacroDirect` tap/swipe/wait 序列；新增 `assert_element`（P2） | 既有 repeat 1–20、steps ≤100 边界不变；断言步骤结果回传且不中断整段宏 |
| 三档能力矩阵 | 分别接本机 AVD、真机、远端 adb，读设备 capability 描述 | 真机/远端返回 `gps/network/sensor: unavailable`；安装/文件/shell/观察标记可用 |
| 并发与取消 | 同设备连续触发两次同路径安装；安装中途 abort | 第二次复用进行中会话；abort 后无残留子进程，`listPackages` 状态一致 |
| 磁盘预检 | 低于 4 GiB 卷上触发安装/下载 | 返回 `INSUFFICIENT_STORAGE`/磁盘 `critical` 提示，不写入半成品 |
| AI 工具闭环 | `pnpm test:main src/main/features/android/__tests__/androidAiIntegration.test.ts` | 6 个既有工具注册与审批门不变；新 action 在 MCP 与 builtin 双端均可调用，schema 一致 |
| 既有回归 | `node E:\Develop\Android\temp\e2e\control-e2e.mjs`；`node E:\Develop\Android\temp\e2e\video-e2e.mjs` | 16 + 14 项断言全过（w4:412） |
| 静态校验 | `pnpm typecheck`（shared/main）；`pnpm docs:check`（文档小节） | 无类型错误；文档链接/结构通过 |

---

## 8. 工作量与优先级

> 人日为单人估算，不含真机/远端 adb 设备排队时间；P0 为闭环必需，P1 为体验与治理补齐，P2 为可选增量。

| 优先级 | 条目 | 对应 § | 估算人日 |
| --- | --- | --- | --- |
| **P0** | APK 校验 + verdict 错误码 + 降级开关 + 路径/哈希校验 | §2.1、§4.1 | 1.5 |
| **P0** | 文件分享打开（VIEW + 回落）+ 媒体扫描广播 | §2.3、§4.2 | 1.5 |
| **P0** | Shell 审计日志 + 高风险清单 + 边界文档 | §2.5、§6 | 0.5 |
| **P1** | 安装进度事件 + 会话去重 + Abort 回收 + 产物清理/空间预检 | §2.8 | 1.5 |
| **P1** | AI/MCP 工具面补齐（URL 安装、文件打开、截图落盘、包详情、硬件未暴露项） | §2.7、§3 | 1.5 |
| **P1** | 三档设备 capability 探测与降级契约 | §2.7 | 1.0 |
| **P1** | 直播 ffmpeg 能力位 + 录屏产物路径回传 | §2.4 | 0.5 |
| **P2** | 应用目录 + 一键安装清单（不自建商店） | §2.2 | 1.0 |
| **P2** | 相册目录枚举与导出增强 | §2.3 | 1.0 |
| **P2** | 宏声明式增补（launch_app/stop_app/assert_element） | §2.5 | 0.5 |
| **P2** | 剪辑入口（产物定位/系统播放器打开） | §2.4 | 0.5 |
| **P2** | 内网穿透文档指引（无代码） | §2.6 | 0.25 |

**合计**：P0 ≈ 3.5 人日；P1 ≈ 4.5 人日；P2 ≈ 3.25 人日。建议合入顺序：P0 安装与文件两条链路并行 → P1 工具面与长任务治理 → P2 按需摘取；每个条目独立可回滚，不阻塞既有 scrcpy 链路迭代。
