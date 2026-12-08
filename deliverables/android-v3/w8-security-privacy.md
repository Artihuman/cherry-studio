# W8 安全、隐私与稳定性深化方案（Android 子系统）

> 范围：只管**安全 / 隐私 / 健壮性**。不做性能调优，不做功能新增。
> 本文件只做方案，不修改任何既有代码。所有结论均给出 `路径:行号` 证据；每条控制都附可验证方法（单测 / 脚本 / 手工步骤），无法验证的控制不列入。
> 评审口径：区分「已有能力」与「需新增」；不承诺做不到的安全能力（不承诺杀毒、不承诺云端信誉判定、不承诺零误报）。

---

## 0. 结论与 Top-5 改动

| # | 改动 | 一句话 | 消减的风险 |
| --- | --- | --- | --- |
| 1 | **IPC 契约二级校验：设备归属 + 远端路径根目录 + URL 策略** | 在现有 zod 解析之后、handler 执行之前，新增领域守卫：`deviceId` 必须在当前在线设备/AVD 列表内；共享文件远端路径必须落在 `/sdcard/Download/CherryShared` 下；APK 下载 URL 走策略白名单/提示分类 | 消除渲染端（或被注入的页面）把 adb 命令指向错误设备、越出共享目录读写设备任意路径、从不明来源直装 APK 的链路 |
| 2 | **APK 安装前本地静态预检（不做杀毒）** | 安装前在暂存目录做：体积上限、ZAP/zip 魔数、签名方案存在性、高危权限组合清单、本地哈希黑名单；结果分「可装 / 警告后可装 / 拒绝」，不做云端扫描、不保证无恶意 | 拦截明显损坏、伪装成 APK 的文件与已知哈希样本；把「权限/来源风险」显式暴露给用户决策 |
| 3 | **runShell 命令面收口：设备 shell 命令白名单/拒绝表 + 留痕 + 复核确认** | 在 `runDeviceShell` 出口前做命令分类；高危/未识别命令要求二次确认并写入本地审计记录；保持「shell 不进直连 IPC 路由」的现状 | 限制 AI 智能体（或被提示注入的智能体）在设备上执行任意 shell；可追溯谁在什么时间对哪台设备跑了什么 |
| 4 | **落盘数据最小化与生命周期管理：截图/录像/拉取文件加 TTL、可见位置、清理入口** | 暂存目录（`feature.android.temp` 下 `captures/`、`shared/`、`apk-url-*`）登记清单，过期自动清理；UI 暴露「打开目录 / 全部删除」；远程残留录像在会话结束/异常路径上兜底删除 | 降低屏幕敏感内容（聊天、验证码、相册画面）长期滞留在磁盘与设备 `/sdcard` 的概率 |
| 5 | **子进程与设备侧残留清理闭环 + 供应链校验补位** | 会话停止/销毁/崩溃三路都清理设备侧 scrcpy 进程与残留 jar/mp4；随包 jar 启动前做 sha256 校验；运行时下载的 platform-tools/JDK/系统镜像记录来源与校验值 | 崩溃后设备侧 `app_process` 残留占屏、磁盘残留；随包二进制被替换/损坏在启动期即暴露 |

**总体判断**：Android 子系统的入口防线已经存在两层——发送方校验（`validateSender`）与 zod 入参解析（`IpcRouter`），MCP/AI 路径的高危工具也已有审批门控。主要缺口集中在：**领域级归属/路径/URL 校验缺失**、**APK 来源与内容无预检**、**设备 shell 无命令分类与留痕**、**截图录像落盘无生命周期管理**、**设备侧残留清理只覆盖正常退出路径**。

---

## 1. 现状证据

### 1.1 主窗口 webSecurity 配置：成因与影响面

**证据**：`src/main/core/window/windowRegistry.ts:88-98`（Main 预设）

```ts
webPreferences: {
  contextIsolation: true,
  nodeIntegration: false,
  // Hosted webviews and file:// attachments still require sandbox/webSecurity off;
  // the preload smoke proves sandboxing only without a webview.
  sandbox: false,
  webSecurity: false,
  webviewTag: true,
  backgroundThrottling: false
}
```

- **成因（代码注释自述，L91-92）**：宿主 `<webview>` 与 `file://` 附件预览需要关闭 sandbox/webSecurity；注释同时说明 preload 冒烟只验证了无 webview 场景下的 sandbox。
- **同配置蔓延**：`SubWindow` L255-263（`sandbox:false / webSecurity:false / webviewTag:true`）、`QuickAssistant` L324-330、`SelectionAgent` L557-564（`webSecurity:false`）。
- **容易混淆的一点（已核实）**：`src/main/services/MainWindowService.ts:472` 的 `webPreferences.webSecurity = true` 是 `will-attach-webview` 事件里给**被挂载的 webview** 设的，不是主窗口自身；同段 L463-475 还按安全画像剥离/替换 preload、关 `nodeIntegration`、开 `contextIsolation/sandbox`、按画像校验 `params.src`（L449-461）。
- **发送方闸门现状**：`src/main/core/security/validateSender.ts:133-150` 拒绝 webview 子 WebContents（L138）、拒绝子帧（L147）、只信任应用自身渲染端 URL（L149）；注释 L122-125 明确承认运行环境是 `webviewTag:true + webSecurity:false + MiniApps 渲染任意远程 URL` 的组合。

**触发条件 → 影响**：

- 触发：主窗口（或 SubWindow/QuickAssistant）内的托管远程内容、`file://` 附件、任意 iframe/子帧在 `webSecurity:false` 下被加载。
- 影响：同源策略放宽，`file://` 与远程来源之间可互相读取；主窗口上下文被 XSS 或附件 HTML 命中时，攻击面比 `webSecurity:true` 大。`validateSender` 挡住的是「到达 IPC 通道」这一步，挡不住窗口内 Web 层面的跨源读取。
- **WebCodecs 可用性的结构化取舍**（基线事实：主窗口当前配置下 WebCodecs `VideoDecoder` 在主窗口为 `undefined`）：

| 维度 | 维持现状（主窗口 `webSecurity:false`） | 翻转为 `webSecurity:true` |
| --- | --- | --- |
| 托管 webview / `file://` 附件 | 现有加载路径可用（注释 L91-92 的直接原因） | `file://` 附件与跨源 webview 大概率被 CORS/混合内容策略阻断，需要改走分区隔离方案 |
| Web 同源隔离 | 弱 | 强 |
| WebCodecs 解码 | 当前主窗口不可用（投屏解码走 scrcpy 包 + 兜底抓帧，见 `stream/scrcpyVideoSession.ts`） | 需实测：开启后解码器是否可用、附件预览是否回归 |
| 代价 | 安全面留缺口 | 必须先把不可信内容迁到独立沙箱窗口（参照 `WindowType.McpBrowser` L161-175：`sandbox:true`、独立 partition），不能直接翻转主窗口开关 |

**结论**：本方案不要求立即翻转主窗口 `webSecurity`（会破坏既有附件/小程序路径，属高风险改动）；先做「不可信内容进独立沙箱窗口 + 既有 webview 画像加固保持现状」，WebCodecs 可用性由后续 spike 实测后再决定是否翻转。

### 1.2 IPC 入口校验现状

**路由与解析**：`src/main/ipc/IpcRouter.ts:33-36` 对每个路由 `def.input.safeParse(input)`，失败抛 `VALIDATION_FAILED`；`src/main/ipc/IpcApiService.ts:57` 先跑 `validateSender`，再 `router.dispatch`（L76）。

**Android 路由接线**：`src/main/ipc/handlers/android.ts:7-119`，handler 把解析后的入参直接交给服务方法，中间无领域级复核。

**契约定义**：`src/shared/ipc/schemas/android.ts`

| 参数 | 现状校验（行号） | 缺口 |
| --- | --- | --- |
| `deviceId` | `deviceIdInput = z.string().min(1).max(256)`（L190），各路由复用（如 L292、L322） | 只校验长度；不校验是否属于当前在线设备/已存远端端点。`deviceId` 最终作为 `adb -s <serial>` 的 argv 元素透传（`adb/adbClient.ts:22-33`，`shell:false`），宿主机无 shell 拼接注入，但可被指向未预期的 serial |
| `packageName` | `packageNameInput` 正则 `/^[a-zA-Z0-9_]+(\.[a-zA-Z0-9_]+)+$/`（L191） | 已有格式约束；未与设备已装包名单比对（非必须） |
| `apkPath`（本地安装） | schema 仅 `z.string().min(1)`（L327-331）；主机侧 `validateApkPath`（`adb/adbClient.ts:182-199`）校验 `.apk` 后缀、存在、普通文件 | 无签名/权限/体积预检；路径无主机根目录约束（可读任意用户可读文件） |
| `url`（URL 直装） | schema `z.url()`（L338-342）；`actions/androidActions.ts:288-291` 只允许 `http:/https:` | 无来源信誉提示、无体积上限、无 Content-Type/魔数校验、无哈希/签名校验；见 1.4 |
| `remoteDir` / `remotePath` | schema `z.string().min(1).max(512)`（L538-557）；`hardware/virtualHardware.ts:11-17` `validateRemotePath` 拒绝 `..`、反斜杠、换行/NUL | 见 1.5：未约束到共享目录根 |
| `localPath`（推送） | schema `z.string().min(1).optional()`（L545-550） | 主机侧无目录根约束；`pushToSharedFolder` 仅取 `path.basename` 拼远端目录（`virtualHardware.ts:192-193`） |
| `rtmpUrl` | schema `z.string().trim().min(1).max(512)`（L469-475）；`media/mediaManager.ts:119` 正则 `^rtmps?:/​/` | 协议白名单已有；无目标可达性/确认弹窗 |
| 坐标/时长/传感器/GPS/电量 | schema 内有数值区间（L384-530） | 区间约束已具备；设备归属复核缺失（同 `deviceId`） |

**触发条件 → 影响**：

- 触发：渲染端（或借道被注入页面、越权 webview 客户）调用 `android.install_apk` / `install_apk_url` / `pull_shared_file` / `push_shared_file` 等路由。
- 影响：入参能过 zod 格式关，但「设备对不对、路径越不越界、来源可不可信」在主进程没有第二道闸；当前威胁前提是发送方已通过 `validateSender`，因此属于**纵深防御缺口**，不是已确认的直连漏洞。

### 1.3 runShell：任意命令执行面

**证据**：

- 服务出口：`src/main/features/android/AndroidEmulatorService.ts:1118-1126`

```ts
async runShell(owner: AndroidControlOwner, deviceId: string, command: string): Promise<string> {
  const signal = this.assertAgentControlAllowed(deviceId, owner)
  const adbPath = await this.requireAdbPath(signal)
  return this.getMutex(deviceId).runExclusive(async () => {
    const output = await runDeviceShell(adbPath, deviceId, command, signal)
    if (output.length <= MAX_SHELL_OUTPUT_CHARS) return output
    return `${output.slice(0, MAX_SHELL_OUTPUT_CHARS)}\n... (truncated at ...)`
  })
}
```

- 执行点：`actions/androidActions.ts:344-357` `runDeviceShell`：`adb -s <deviceId> shell <trimmed>`。`execFile` 以 argv 数组方式起 `adb`（`adb/adbClient.ts:22-33`，`shell:false`），**宿主机没有 shell 拼接**；但 `trimmed` 整串进入**设备端 Android shell**，设备侧会解释 `; | && $() `` ` 等元字符。
- 调用方：仅 MCP/AI 工具 `android_shell`（`mcp/androidMcpServer.ts:202-217`）；`src/main/ipc/handlers/android.ts` **没有**暴露 shell 直连路由（已逐行核对，119 行内无 shell 命令路由）。
- 已有门控：`ANDROID_APPROVAL_REQUIRED_TOOL_NAMES` 含 `ANDROID_SHELL_TOOL_NAME` 与 `ANDROID_APP_MUTATE_TOOL_NAME`（`src/shared/ai/androidTools.ts:21-23`）；审批策略测试 `__tests__/androidAiIntegration.test.ts:169-171` 断言 shell 工具 `approval === 'required'`。
- 命令面缺口：无命令白名单/拒绝表；无按命令类型的分级；除控制归属记录（`controls` Map，`AndroidEmulatorService.ts:219`）外，shell 调用**没有独立审计留痕**；输出截断只控返回长度（`MAX_SHELL_OUTPUT_CHARS`），不控敏感内容是否进错误日志（见 1.6）。

**触发条件 → 影响**：

- 触发：AI 智能体通过 `android_shell` 工具被执行提示注入，或审批通过后模型自行拼出高危命令（`pm uninstall`、`settings put`、`rm`、`am broadcast`、读取 `/data/` 下应用私有目录等）。
- 影响：在设备上执行未分类的任意 shell；事后只能看到控制归属，看不到具体命令与结果的可追溯记录。
- 边界说明：审批门控已存在于 MCP/AI 链路；本方案补的是**命令分类、拒绝表、留痕与复核**，不重复造审批系统。

### 1.4 installApkFromUrlDirect：远端 URL 直装

**证据**：

- 服务：`AndroidEmulatorService.ts:1152-1163`，无预检直接转 `installApkFromUrl`。
- 下载与安装：`actions/androidActions.ts:282-312`

```ts
const parsed = new URL(rawUrl)
if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
  throw new Error('Only http:// or https:// APK URLs are supported')
}
const tempParent = application.getPath('feature.android.temp')
// ... mkdtemp → net.fetch(parsed.toString(), { signal }) → pipeline 写本地暂存
return await installApk(adbPath, deviceId, localApk, signal)
```

- 缺口（逐条对应代码）：
  - 无来源分类/信誉提示：`new URL` 后只判协议（L288-291），无域名归类、无首次安装确认；
  - 无下载体积上限：`pipeline` 流式落盘，未设字节上限（L304-307）；
  - 无响应类型/魔数校验：不看 `Content-Type`，不校验 zip/APK 魔数；
  - 无完整性校验：不比对哈希；
  - 无签名/权限预检：直接进 `installApk`（L177-193），`adb install -r` 成功即返回 `installed:true`。
- 对比已有能力：本地文件安装走文件选择对话框（`handlers/android.ts:26-36`），来源是本机文件；URL 路径来源不可由文件对话框约束，风险更高。

**触发条件 → 影响**：URL 由渲染端/MCP 工具提供 → 下载任意 HTTP(S) 资源并在设备安装。在当前发送方闸门后，主要风险是「不可信/被篡改页面给的链接」与「引导用户点了来源不明的 APK 链接」；方案只做本地可判定的预检与提示，不接云端恶意库。

### 1.5 文件推拉：路径穿越与目录根约束

**证据**：`hardware/virtualHardware.ts`

```ts
// L9
export const ANDROID_SHARED_DIR = '/sdcard/Download/CherryShared'

// L11-17
export function validateRemotePath(remotePath: string): string {
  const trimmed = remotePath.trim().replace(/\\/g, '/')
  if (!trimmed.startsWith('/') || trimmed.includes('..') || /[\r\n\0]/.test(trimmed)) {
    throw new Error(`Invalid Android remote path: ${remotePath}`)
  }
  return trimmed
}
```

- `listDeviceFiles`（L168-184）：`remoteDir` 过 `validateRemotePath` 后直接 `shell ls -la <safeDir>`，未要求位于 `ANDROID_SHARED_DIR` 之下。
- `pullFromSharedFolder`（L205-220）：`validateRemotePath` 后直接 `adb pull <safeRemote> <本地暂存>`；本地落点 `path.join(sharedDir, path.basename(safeRemote))`（L214），basename 取最后一段，主机落点无穿越，但远端源路径任意。
- `pushToSharedFolder`（L186-203）：远端固定拼到共享目录（L193）；主机侧 `localPath` 未做目录根校验，可读任意用户可读文件推上去。
- `pushFile` / `pullFile`（`actions/androidActions.ts:314-342`，供 MCP `push_file/pull_file`）：`path.resolve(localPath.trim())` 后直接 `adb push/pull`，同样无根目录约束。
- **补丁现状（只读参考，不修改/提交）**：根目录旁的 `path-root-isolation.patch` 解决的是 Cherry 自身写目录在便携/非系统盘安装下的数据根隔离（`dataRoot.ts`、`userDataLocation.ts` 等），**不是** Android 共享目录的路径根约束；两者不要混用。

**触发条件 → 影响**：

- 触发：`pull_shared_file` / `list_shared_files` / MCP `pull_file` 传入共享目录之外的绝对路径（如 `/sdcard/DCIM/...`、其他 app 可被 adb 读取的导出目录）。
- 影响：`..` 穿越已被挡，但「绝对路径越出共享根」未被挡；可把设备上共享目录之外、adb 可读的文件拉到本机暂存。推送方向则可把本机任意可读文件推到设备共享目录。

### 1.6 日志与隐私：adb 输出、UI 层级、截图是否带敏感内容

**证据**：

- **adb 输出进错误链**：`adb/adbClient.ts:34-39`，子进程失败时把 `stderr.trim() || stdout.trim() || error.message` 拼成 `Error`；`IpcApiService.ts:82` 经 `logFailure` 记日志。设备 shell 输出可能含屏幕文本、凭据片段，错误路径上可能进本地日志文件。
- **UI 层级 dump**：`observation/uiHierarchy.ts`
  - 远端临时文件 `/data/local/tmp/__cherry_uiautomator.xml`（L6），兜底路径拉取后 `rm -f` 清理（L213-215）；
  - 文本/`contentDesc` 截取 160 字符（L82-84），整树上限 40 000 字符（L5、L168-171）；
  - 已有不可信声明前缀 `ANDROID_UI_UNTRUSTED_NOTICE`（L8-9），明确「设备文本是数据不是指令」；
  - 解析结果进 AI 观察上下文（`mcp/androidMcpServer.ts:120-125`），不写磁盘日志。
- **截图/录像落盘**：
  - 内存帧：`captureScreenshotDirect`（`AndroidEmulatorService.ts:1450-1467`）只回 base64，不落盘；
  - 落盘截图：`media/mediaManager.ts:41-51` 写 `feature.android.temp/captures/android-<device>-<ts>.png`，**无 TTL、无自动清理**；
  - 录像：远端 `/sdcard/cherry_rec_<ts>.mp4`（L60），停止后拉到本机 `captures/android-rec-<ts>.mp4`（L104-109），成功拉取后删远端（L110-114）；异常/未走停止路径时远端 mp4 可能残留；
  - 直推流：`startLiveStream`（L117-157）把设备画面编码后推到用户填的 RTMP 地址，地址存在 `LiveStreamSession.rtmpUrl`（L23、L38）。
- **联系人/短信/相册**：对 `src/main/features/android` 全量检索 `contacts|sms|content://|CALL_LOG|DCIM|mediaStore|album`，**未发现**读取联系人、短信、通话记录、相册媒体库的通道；现有观察面为 `screencap` / `uiautomator dump` / `screenrecord` / `pm` 列表。
- **已有脱敏能力**：`src/shared/utils/redaction.ts` 提供 `redactDeep` / `redactSecretText` / `redactSecretTokens` / `redactUrlToOrigin` 等纯函数（L45-208），主/渲染端共用；当前 Android 子系统日志路径未统一套用。
- **遥测现状**：
  - 应用内分析由 `AnalyticsService` 按 `app.privacy.data_collection.enabled` 开关（`AnalyticsService.ts:66-85`）；**默认值为 `true`**（`src/shared/data/preference/preferenceSchemas.ts:807`）；
  - 崩溃上报：`core/preboot/crashTelemetry.ts:38-45` `crashReporter.start({ uploadToServer:false, submitURL:'' })`，转储只留本地；
  - Android 子系统目录内未检索到 `track/capture/analytics` 上报调用（0 命中业务埋点）。

**触发条件 → 影响**：

- 触发：设备屏幕显示聊天内容、验证码、证件/相册画面；截图/录像长期留在 `captures/`；adb 报错把带文本的输出写进日志；智能体观察把 UI 文本带往 AI 上下文。
- 影响：敏感内容在本机磁盘、本地日志、远端 `/sdcard`、推流目的地四处可能留存；其中截图/录像无生命周期管理是当前最实的缺口。

### 1.7 稳定性：AbortController / 定时器 / 子进程清理点

**证据**：`AndroidEmulatorService.ts`

| 清理对象 | 位置 | 现状 |
| --- | --- | --- |
| 启动轮询定时器 `bootWatchers` | L221、L241-244 | `onDestroy` 全部 `clearTimeout` 并清空；单项 `scheduleBootWatch` 定时器 `unref?.()`（L749） |
| 流会话 `streams`（轮询 timer + scrcpy 会话） | L152-165、L245-250 | `onDestroy` 置 `stopped`、清 timer、`video.stop()` |
| 控制归属 `controls`（AbortController） | L144-150、L251-254 | `onDestroy` 逐个 `abort()` 并清空 |
| 媒体会话（录像子进程 / 推流双进程） | `mediaManager.ts:13-25`、`dispose()` L175-187 | `onDestroy` 调 `mediaManager.dispose()`；录像 `child.kill()`，推流 `adbChild/ffmpegChild` 双杀 |
| scrcpy 设备侧进程 | `stream/scrcpyVideoSession.ts:200-211` | `stop()` 只 `client.close()` 并置空 controller；**未见**对设备侧 `app_process`/残留 jar 的兜底清理 |
| 设备侧残留 jar | 同上 L23 `REMOTE_JAR_PATH = /data/local/tmp/scrcpy-server.jar`；README 记载会话结束会删 jar | 正常路径依赖库行为；崩溃/强杀路径无独立兜底删除 |
| 远端残留录像 | `mediaManager.ts:60`、L110-114 | 成功停止并拉取后删除；子进程异常退出、拉取失败、App 崩溃时远端 mp4 不保证清理 |
| adb 端口转发 | 全目录检索 `forward|reverse` 0 命中 | 当前 `@yume-chan` 走 adb server TCP 连接（`scrcpyVideoSession.ts:270-272`），**未注册主机 `adb forward/reverse`**；本方案无需处理主机转发残留 |
| 推流 ffmpeg 依赖 | `mediaManager.ts:129-133` | 直接 `spawn('ffmpeg', ...)`，依赖系统 PATH；`error` 事件停推流（L135-138），但未预检 ffmpeg 存在性 |

**触发条件 → 影响**：App 崩溃、强杀、设备掉线后重连、会话异常退出 → 设备侧 scrcpy `app_process` 可能继续占用 Surface/编码通道；`/data/local/tmp` 残留 jar；`/sdcard/cherry_rec_*.mp4` 残留。研究文档第 7 节第 5 条（`docs/dev/android-mirroring-research.md:101`）已记录「Windows 进程树：退出时要做双向清理，避免残留占屏」。

### 1.8 供应链与合规现状

- **随包 scrcpy jar**：`resources/scrcpy/scrcpy-server-v3.3.3.jar`（90,164 B，sha256 `7e70323ba7f259649dd4acce97ac4fefbaa8102b2c6d91e2e7be613fd5354be0`，记录于 `resources/scrcpy/README.md`），Apache-2.0，同目录带 `LICENSE`、`NOTICE`。
- **运行时校验现状**：`scrcpyVideoSession.ts:258-261` 仅 `fs.existsSync(jarPath)`，**启动前不比对哈希**。
- **运行时下载源**：platform-tools 镜像列表 `adb/adbLocator.ts:20-21`；JDK/系统镜像 `sdk/sdkManager.ts:21-22、50`；下载后未见随包式 sha256 记录值比对。
- **可复用的已校验下载**：`src/main/ai/localModel/acquisition/downloadEngine.ts:59-96` `streamToFileVerified`（边下边算 sha256，不匹配抛错）、L103-113 `fetchTextVerified`。
- **npm 依赖**：`package.json:396-399` `@yume-chan/adb` / `adb-scrcpy` / `adb-server-node-tcp` / `scrcpy-decoder-tinyh264`（MIT，见研究文档 L85）。
- **打包**：`electron-builder.yml:62` 全局排除 `LICENSE/NOTICE/README` 类文件；L80 `resources/**/*` 整体入包并 `asarUnpack`（L84），故 scrcpy 目录许可证随包；L107-108 `extraResources` 拷 `packages/ui/licenses`（现有 3 个 UI 依赖许可证文本）。
- **仓库许可证**：根 `LICENSE` 为 GNU AGPL-3.0（首行已核对）。研究文档第 5 节（L82-86）：Apache-2.0/MIT 可并入但须保留版权声明；不复制 GPL-2.0-only 代码；`openstf/minicap` NOASSERTION 待确认。
- **广告拦截能力**：全仓检索 `adblock|ad-block|blockAds|ruleset`，仅 `src/shared/utils/codeLanguages.ts:56` 命中语法别名（广告过滤规则语言高亮），**无广告拦截引擎/规则集**可复用。

---

## 2. 威胁模型与分层防护

| 资产 | 威胁 | 现有控制 | 缺口 | 目标控制（落点） |
| --- | --- | --- | --- | --- |
| 主进程 / 本机文件系统 | 渲染端或被注入页面借 IPC 越权调用 Android 能力 | `validateSender` 拒绝 webview/子帧/非自身 URL（`validateSender.ts:133-150`）；`IpcRouter` zod 解析（`IpcRouter.ts:33`） | 无领域级复核：设备归属、路径根、URL 策略 | IPC 二级守卫中间件（见 §4.1）：设备归属校验、远端路径收敛到共享根、URL 策略分类；失败返回 `VALIDATION_FAILED / FORBIDDEN`，不进 handler |
| 受连设备（AVD / 真机 / 远端 adb） | 命令/操作指向错误设备；设备 shell 被执行未分类命令 | 每设备互斥锁（`AndroidEmulatorService.ts:217`）；控制归属 `assertAgentControlAllowed`；MCP shell/变更工具审批 required（`androidTools.ts:21-23`） | shell 命令无分类/拒绝表；无独立审计记录；`deviceId` 不复核归属 | 命令分类器（只读探查 / 变更 / 高危）；高危未识别命令二次确认；审计记录写本地受控目录；`deviceId` 必须在在线列表内才可执行变更类操作 |
| 设备文件与本机暂存目录 | 路径穿越/越出共享目录读写；本机任意文件被推送上设备 | `validateRemotePath` 挡 `..`/反斜杠/换行（`virtualHardware.ts:11-17`）；暂存目录走 `application.getPath('feature.android.temp')` | 远端路径未收敛到 `ANDROID_SHARED_DIR`；推送侧主机路径无根约束 | 远端路径必须 `normalize` 后位于共享根之下；推送侧主机路径限制在应用暂存/用户显式选择的文件（对话框路径不二次推断） |
| 设备上安装的应用 | 从不明 URL 直装恶意/损坏 APK；伪装文件；高危权限组合 | 本地文件对话框选 APK；`validateApkPath` 后缀/存在/普通文件校验（`adbClient.ts:182-199`）；协议限 http/https（`androidActions.ts:288-291`） | 无体积/魔数/签名/权限/哈希预检；无来源提示 | APK 本地预检器（见 §4.2）：体积上限、zip 魔数、签名方案存在性、高危权限组合提示、本地哈希黑名单；分级「拒绝 / 警告确认 / 可装」 |
| 用户屏幕与个人数据 | 截图/录像/UI 文本/剪贴板内容进日志、长期滞留磁盘或远端 | UI 文本截断 + 不可信前缀（`uiHierarchy.ts:8-9、82-84`）；崩溃上报不上传（`crashTelemetry.ts:38-45`）；`redaction.ts` 脱敏纯函数 | 截图/录像无 TTL 与清理入口；adb 错误输出未统一脱敏；远端录像异常残留；推流地址无二次确认 | 落盘清单 + TTL 自动清理 + 手动删除入口；adb 错误文本经 `redactSecretText/redactSecretTokens` 再入日志；远端录像兜底清理；推流前确认目的地地址 |
| 随包/下载二进制 | jar 被替换或损坏；运行时下载件被篡改 | jar 文件名与客户端协议版本锁定（`scrcpyVideoSession.ts:16-23`、README 记录哈希）；下载走固定镜像列表 | 启动前不校验 jar 哈希；下载件无校验值记录 | jar 启动前 sha256 比对（期望值内置/随包清单）；运行时下载件补来源与校验值记录，可复用 `streamToFileVerified` |
| 进程与设备侧资源 | 崩溃/强杀后残留 scrcpy 进程、jar、录像；定时器/子进程泄漏 | `onDestroy` 清理 watcher/流/控制/媒体子进程（`AndroidEmulatorService.ts:238-256`、`mediaManager.ts:175-187`） | 设备侧 `app_process` 与残留文件无崩溃路径兜底；ffmpeg 未预检存在性 | 会话停止与重连时兜底清理设备侧进程/文件；启动时清扫遗留 `cherry_rec_*` 与旧 jar；推流前探测 ffmpeg |
| 合规义务 | AGPL 分发、第三方许可证与二进制清单缺失 | scrcpy LICENSE/NOTICE 随包；`packages/ui/licenses` 机制存在 | `@yume-chan` 等依赖许可证文本未列入打包清单；运行时下载二进制无来源清单 | 构建期生成第三方许可证与二进制清单（名称、版本、许可证、来源、哈希）；随包分发 |

### 分层模型（对应上表）

1. **进程边界**：不可信 Web 内容留在独立沙箱窗口（参照 `WindowType.McpBrowser` 配置）；主窗口既有 `webSecurity:false` 不立即翻转，先补 webview 画像与分区隔离。
2. **IPC 契约校验**：第一层 `validateSender`（已有）→ 第二层 zod（已有）→ 第三层领域守卫（新增：归属/路径/URL）。
3. **能力授权**：MCP/AI 审批门控（已有）；新增命令分级与高危二次确认；直连 IPC 不开放 shell。
4. **数据最小化**：观察文本截断（已有）；新增落盘 TTL、日志脱敏套用、远端残留兜底删除。
5. **供应链校验**：随包件哈希比对；下载件校验值与来源清单。

---

## 3. 改动清单

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/main/features/android/security/ipcGuards.ts`（新增） | 新增 | 领域守卫：`resolveOwnedDeviceId(deviceId, onlineList)`、`assertSharedRoot(remotePath)`、`assertDownloadUrlPolicy(url)`；纯函数可脱离 Electron 单测 | ~120 | vitest（参照 `__tests__/adbClient.test.ts` 模式） |
| `src/main/ipc/handlers/android.ts` | 修改 | 变更类/文件类/安装类路由在调服务前过守卫；守卫失败返回结构化错误，不抛原始路径 | ~30 | 复用 `IpcError` 错误码体系 |
| `src/shared/ipc/schemas/android.ts` | 修改 | `remotePath/remoteDir` 描述收敛到共享根；`apkUrl` 增加主机/长度补充约束；新增预检结果输出 schema | ~40 | zod；schema 类型同步到渲染端门面 |
| `src/main/features/android/security/apkInspector.ts`（新增） | 新增 | 本地预检：体积上限、zip 魔数、签名方案存在性、权限清单提取与高危组合标记、本地哈希黑名单；输出 `{ verdict: 'reject'\|'warn'\|'ok', findings[] }` | ~220 | 纯函数 + `node:fs`/`node:zlib`；单测用 fixture APK/伪装文件 |
| `src/main/features/android/actions/androidActions.ts` | 修改 | `installApk` / `installApkFromUrl` 安装前调用预检；URL 下载补体积上限与流取消；暂存目录失败也清理 | ~70 | 复用 `redactUrlToOrigin` 记日志 |
| `src/main/features/android/security/shellPolicy.ts`（新增） | 新增 | 命令分类：只读探查 / 变更 / 高危拒绝表；输出分级与审计记录结构；不做命令改写 | ~150 | 复用现有审批注册表（`toolApproval/`） |
| `src/main/features/android/AndroidEmulatorService.ts` | 修改 | `runShell` 接入分类器与审计落盘；变更类操作前复核设备归属；会话停止/重连触发设备侧兜底清理 | ~90 | 审计目录走 `application.getPath`；日志走 `loggerService` |
| `src/main/features/android/hardware/virtualHardware.ts` | 修改 | `validateRemotePath` 增加共享根收敛；`pushToSharedFolder` 主机路径二次约束 | ~30 | 现有单测补充越界用例 |
| `src/main/features/android/media/mediaManager.ts` | 修改 | 落盘清单登记；远端录像兜底删除；推流前 ffmpeg 探测；rtmp 地址记录脱敏 | ~80 | TTL 清理挂在服务 `onDestroy` 与启动清扫 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 修改 | 启动前 jar sha256 比对；`stop()` 与异常路径补设备侧进程/文件兜底清理 | ~50 | 期望值取自随包清单；失败拒绝启动 |
| `src/main/features/android/storage/artifactRegistry.ts`（新增） | 新增 | 截图/录像/拉取文件/暂存 APK 登记（路径、设备、时间、大小）；TTL 清扫与「打开目录/删除全部」数据源 | ~120 | 路径走 `application.getPath('feature.android.temp')` |
| `src/main/features/android/adb/adbLocator.ts`、`sdk/sdkManager.ts` | 修改 | 下载件补来源记录与可选校验值；可接入 `downloadEngine.streamToFileVerified` | ~60 | 供应链清单构建脚本 |
| `scripts/packaging/after-pack.js` 或新增 `scripts/packaging/thirdPartyNotices.js` | 新增/修改 | 构建期汇总 `@yume-chan/*`、scrcpy、UI 依赖许可证与二进制来源/哈希清单，写入 `licenses/` | ~100 | electron-builder `extraResources` 既有机制 |
| 测试：`features/android/__tests__/security/*.test.ts`（新增） | 新增 | 守卫、预检分级、命令分类、路径根、TTL 清扫的断言用例 | ~300 | vitest；不接真机 |

---

## 4. 关键代码骨架

### 4.1 IPC 入参校验中间件（领域守卫，纯函数 + 服务接入）

```ts
// src/main/features/android/security/ipcGuards.ts
import path from 'node:path'
import { ANDROID_SHARED_DIR } from '../hardware/virtualHardware'
import type { AndroidDeviceInfo } from '@shared/ipc/schemas/android'

export class GuardRejected extends Error {
  constructor(public code: 'unknown_device' | 'path_outside_root' | 'url_blocked', message: string) {
    super(message)
  }
}

/** 变更类操作前：deviceId 必须属于当前在线设备或已保存远端端点。 */
export function assertDeviceOwned(deviceId: string, devices: AndroidDeviceInfo[]): void {
  const hit = devices.some((d) => d.id === deviceId)
  if (!hit) throw new GuardRejected('unknown_device', `Device ${deviceId} is not connected`)
}

/** 远端路径必须归一化后位于共享根之下；拒绝 `..`、盘符风格与控制字符（沿用现有拒绝表）。 */
export function assertSharedRoot(remotePath: string): string {
  const normalized = remotePath.trim().replace(/\\/g, '/')
  if (!normalized.startsWith('/') || normalized.includes('..') || /[\r\n\0]/.test(normalized)) {
    throw new GuardRejected('path_outside_root', `Invalid Android remote path: ${remotePath}`)
  }
  const root = ANDROID_SHARED_DIR
  if (normalized !== root && !normalized.startsWith(`${root}/`)) {
    throw new GuardRejected('path_outside_root', `Path escapes shared dir: ${normalized}`)
  }
  return normalized
}

export interface UrlPolicy {
  protocol: 'https' | 'http'
  host: string
  /** 本地可判定的提示级别；不接云端信誉库。 */
  level: 'ok' | 'warn' | 'blocked'
}

/** URL 策略：只做协议/形态/明显内网与本地回环拦截；域名信誉留给用户确认。 */
export function classifyApkUrl(rawUrl: string): UrlPolicy {
  const parsed = new URL(rawUrl)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GuardRejected('url_blocked', 'Only http:// or https:// APK URLs are supported')
  }
  const host = parsed.hostname
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local') || /^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
    throw new GuardRejected('url_blocked', 'Private/loopback APK source is not allowed')
  }
  const level = parsed.protocol === 'http:' ? 'warn' : 'ok'
  return { protocol: parsed.protocol === 'https:' ? 'https' : 'http', host, level }
}
```

服务/handler 接入要点（不在本方案内改代码，仅描述落点）：`android.ts` 变更类路由先取 `service.listDevicesAndAvds()` 结果过 `assertDeviceOwned`；文件路由过 `assertSharedRoot`；URL 路由过 `classifyApkUrl`，`warn` 级要求调用方带确认标记（复用现有确认弹窗链路），`blocked` 直接拒绝。

### 4.2 APK 安装前本地预检（分级，不做杀毒）

```ts
// src/main/features/android/security/apkInspector.ts
import { createHash, type ReadStream } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'

export const APK_MAX_BYTES = 256 * 1024 * 1024 // 256 MiB，可配置

export interface ApkFinding {
  code: 'oversized' | 'not_zip' | 'risky_permission' | 'hash_blocked'
  detail: string
}
export interface ApkPrecheckResult {
  verdict: 'reject' | 'warn' | 'ok'
  findings: ApkFinding[]
  sha256: string
  packageSize: number
  permissions: string[]
}

const HIGH_RISK_PERMISSIONS = new Set([
  'android.permission.READ_SMS', 'android.permission.SEND_SMS',
  'android.permission.READ_CONTACTS', 'android.permission.CALL_PHONE',
  'android.permission.READ_CALL_LOG', 'android.permission.SYSTEM_ALERT_WINDOW'
])

export async function inspectApk(localPath: string, opts: { blockedHashes: Set<string> }): Promise<ApkPrecheckResult> {
  const findings: ApkFinding[] = []
  const stat = statSync(localPath)
  if (!stat.isFile()) throw new Error('APK path is not a regular file')
  if (stat.size > APK_MAX_BYTES) findings.push({ code: 'oversized', detail: `size ${stat.size} exceeds limit` })

  const hash = createHash('sha256')
  const head = await readHead(localPath)
  hash.update(head)
  // zip 魔数 PK；非 zip 直接拒绝。
  if (!head.subarray(0, 2).equals(Buffer.from('PK'))) {
    findings.push({ code: 'not_zip', detail: 'file is not a zip/APK container' })
  }
  if (opts.blockedHashes.has(hash.digest('hex'))) {
    findings.push({ code: 'hash_blocked', detail: 'sha256 matches local blocklist' })
  }
  // 权限取自二进制 AXML；解析未落地前 permissions 为空并标注降级，不谎称已审计。
  const permissions: string[] = []
  const risky = permissions.filter((p) => HIGH_RISK_PERMISSIONS.has(p))
  if (risky.length > 0) findings.push({ code: 'risky_permission', detail: `high-risk: ${risky.join(', ')}` })

  const reject = findings.some((f) => ['oversized', 'not_zip', 'hash_blocked'].includes(f.code))
  return { verdict: reject ? 'reject' : findings.length > 0 ? 'warn' : 'ok',
    findings, sha256: hash.digest('hex'), packageSize: stat.size, permissions }
}

function readHead(p: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream: ReadStream = createReadStream(p, { start: 0, end: 65535 })
    const chunks: Buffer[] = []
    stream.on('data', (c) => chunks.push(c as Buffer))
    stream.on('end', () => resolve(Buffer.concat(chunks)))
    stream.on('error', reject)
  })
}
```

**诚实边界（写进模块注释与 UI 文案）**：本预检不解析混淆/加壳样本，不做云端扫描，不判定「无病毒」；`warn` 仅表示存在需用户知悉的特征，`ok` 仅表示通过本地可判定项。二进制 AXML 权限提取未落地前，权限项为空并标注降级，不得显示「无高危权限」。

---

## 5. 复用与依赖

### 5.1 已有能力，直接复用

| 能力 | 位置 | 复用方式 |
| --- | --- | --- |
| 发送方校验 | `core/security/validateSender.ts:133-150` | 不改；新守卫在其后执行 |
| zod 入参解析 | `ipc/IpcRouter.ts:33-36` | 新增 schema 字段沿用现有 `defineRoute` 体系 |
| 敏感字段脱敏 | `shared/utils/redaction.ts:45-208` | adb 错误文本、rtmp URL、下载 URL 入日志前套 `redactSecretText / redactSecretTokens / redactUrlToOrigin` |
| 已校验下载流 | `ai/localModel/acquisition/downloadEngine.ts:59-113` | 运行时下载件需要哈希校验时复用 `streamToFileVerified`，不另写哈希流 |
| 工具审批注册表 | `ai/toolApproval/builtinToolPolicyRegistry.ts:29`、`shared/ai/androidTools.ts:21-23` | shell / 变更工具维持 required；新分级只补命令层分类，不重复造审批流 |
| 路径注册表 | `core/paths/pathRegistry.ts:363-375`（`feature.android.temp` 等） | 所有 Android 落盘目录走 `application.getPath`，不拼裸 `os.tmpdir()` |
| 日志服务 | `loggerService.withContext`（`AndroidEmulatorService.ts:8` 等） | 审计与清扫记录走同一 logger，不写独立文件句柄 |
| 设备互斥锁 | `AndroidEmulatorService.ts:217、258-265` | 守卫与预检在锁内/锁前按现有时序接入 |
| scrcpy 许可证随包 | `resources/scrcpy/LICENSE`、`NOTICE`；`electron-builder.yml:80、84` | 保持现状，不重复拷贝 |

### 5.2 需新增的依赖与边界

- **APK 清单/签名解析**：若要可靠提取二进制 AXML 权限与 v2/v3 签名块，需要评估一个纯 JS AXML/APK 解析库（或自研最小解析）；本轮方案允许先降级为「魔数 + 体积 + 哈希 + 文件名后缀」，权限提取作为 P1。
- **广告拦截**：仓库现状无任何规则集/引擎（§1.8 已核实）。webview 广告拦截属新能力：最小可行是请求级域名/路径规则表（ easylist 风格规则需引第三方规则文件，注意许可证与更新渠道）；**明确边界**：只拦展示型广告，不承担恶意脚本拦截；不承诺「去毒」。该子项建议单列 P2，不与安全预检混做。
- **不引入**：云端 AV API、设备端常驻扫描引擎、私有协议加固——超出本仓库现状与离线可用性，方案内不承诺。

---

## 6. 风险与回滚

| 风险 | 触发场景 | 缓解 | 回滚方式 |
| --- | --- | --- | --- |
| 守卫误伤正常流程 | 自定义设备 serial、含点号的远端目录、内网模拟器地址被 `assertDeviceOwned / assertSharedRoot / classifyApkUrl` 拒绝 | 守卫规则先以「记录 + warn」灰度一个版本；设备列表含已保存远端端点；内网拦截仅挡 APK 下载源，不挡 adb 连接 | 守卫函数从 handler 摘除即恢复现状；schema 字段保持可选兼容 |
| 路径根收敛影响既有文件操作 | 现有用户把文件放在共享目录外依赖 `pull_shared_file` 拉取 | 收敛前在文件列表 UI 标注可见根；越界路径给出明确错误而非静默失败 | 放宽 `assertSharedRoot` 为 warn-only 开关（偏好项默认收紧） |
| APK 预检误判 | 合法自签名/侧载应用被判 `warn`；AXML 解析降级导致权限信息缺失 | `warn` 不阻断安装，仅确认提示；降级状态在结果中显式标注 | 预检模块单独旁路：`verdict` 非 reject 即放行；黑名单为空表时不产生 reject |
| 确认弹窗过多 | shell 分级 + URL warn + 安装预检叠加，智能体回合内连续弹窗 | 分级合并：同一设备同一会话内同类确认记忆；只读探查不弹窗；弹窗文案区分「风险特征」与「拒绝原因」 | 命令分类器切回旧策略（全部走既有 MCP 审批） |
| 破坏现有 E2E / 真机回归 | 路径、设备归属、下载校验改动影响 `AndroidEmulatorService.test.ts` 与真机链路 | 现有单测先行补越界/拒绝用例；真机 E2E 用官方镜像与共享目录内 fixture APK 跑通后再收紧 | 新增守卫与旧路由并存，按偏好开关切流；出问题关闭开关即回退 |
| 供应链校验过严导致离线启动失败 | jar 哈希清单错误或随包件被打包流程改动 | 校验失败的提示区分「文件缺失」与「哈希不匹配」；清单由构建脚本生成而非手填 | 哈希比对降级为警告（保留 `existsSync` 现状），不阻断启动 |
| 审计落盘写入敏感内容 | shell 命令/输出本身含凭据 | 审计记录结构只存命令分类、时间、设备、命令长度；原始输出不落审计文件；入日志前脱敏 | 审计落盘可关闭，仅保留内存内控制归属记录 |

---

## 7. 验收标准

> 每条控制对应可执行断言；标注测试载体（vitest 单测 / 打包脚本断言 / 手工步骤）。

### 7.1 IPC 二级守卫

1. **设备归属**：单测——`assertDeviceOwned` 对在线列表内 serial 通过；对列表外 serial 抛 `unknown_device`。断言：handler 在守卫抛错时不被调用（mock 服务未命中）。
2. **路径根收敛**：单测——`assertSharedRoot('/sdcard/Download/CherryShared/a.txt')` 通过；`'/sdcard/DCIM/x.jpg'`、`'/sdcard/Download/CherryShared/../etc/x'`、含 `\r\n` 抛 `path_outside_root`。对照现有 `adbClient.test.ts:277-278` 补充共享根断言。
3. **URL 策略**：单测——`https://` 公网 `ok`；`http://` 公网 `warn`；`http://127.0.0.1`、`http://10.x`、`file://`、`ftp://` 抛 `url_blocked`。
4. **发送方闸门不回归**：现有 `validateSender` 相关测试全绿；新增 webview 客户调用 Android 路由仍被 `FORBIDDEN_SENDER` 拒绝。

### 7.2 APK 预检

5. **分级断言**：单测 fixture——正常 zip 结构 APK → `ok` 或 `warn`；大于 256 MiB → `reject/oversized`；非 zip 头 → `reject/not_zip`；命中本地哈希表 → `reject/hash_blocked`。
6. **降级诚实性**：单测——权限解析未落地时结果 `permissions: []` 且 findings 标注降级，不得出现「无高危权限」字样。
7. **安装链路**：手工——选一个本机正常 APK 走 `install_apk` 全流程可装；URL 路径对 `http://` 地址出现来源确认提示；拒绝级预检不触发 `adb install`（mock adb 断言未调用）。
8. **边界文案**：检查安装预检弹窗/结果文案，不含「杀毒」「保证安全」「无病毒」表述。

### 7.3 runShell 收口

9. **命令分类**：单测——`pm list packages`、`dumpsys window` 归只读；`pm uninstall`、`settings put`、`rm` 归高危/变更；未识别命令按未分级处理。
10. **审计记录**：单测——shell 调用生成审计条目（设备、时间、分级、命令长度），原始输出不写入审计文件；条目经脱敏函数处理。
11. **直连 IPC 不开放 shell**：检索 `handlers/android.ts` 与 preload 暴露面，断言无 shell 命令路由（现状保持）。
12. **审批不回归**：`androidAiIntegration.test.ts:146-183` 现有断言保持绿：shell 与 app-mutate `approval === 'required'`，observe/act/app 维持现有级别。

### 7.4 隐私与落盘生命周期

13. **落盘清单与 TTL**：单测——登记条目含路径/设备/时间/大小；过期条目被清扫函数移除；`captures/`、`shared/`、`apk-url-*` 三类目录均覆盖。
14. **远端录像兜底**：单测/脚本——模拟停止失败与拉取失败两条路径，断言最终调用远端 `rm -f cherry_rec_*`；启动清扫列出并清理遗留录像。
15. **日志脱敏**：单测——含 `sk-*`、`Bearer`、URL userinfo 的 adb 错误文本经脱敏函数后不出现明文；套用点在 adb 错误入 logger 之前。
16. **采集面核查**：代码检索断言 Android 子系统无联系人/短信/通话记录/相册媒体库读取通道（现状已核实，改动后回归检索仍为 0）。
17. **遥测**：断言 Android 子系统不调用分析上报接口；崩溃转储 `uploadToServer === false`（沿用 `crashTelemetry.test.ts:73` 断言口径）。

### 7.5 稳定性与供应链

18. **会话清理**：单测——流会话停止、服务 `onDestroy`、设备掉线重连三路径均调用 scrcpy 会话 `stop()`；异常路径触发设备侧残留文件清理。
19. **jar 哈希校验**：单测——内置期望值匹配时启动通过；篡改 fixture（改一字节）启动被拒并报哈希不匹配；缺失文件报缺失。
20. **残留清扫**：手工/脚本——杀掉 App 后检查设备 `/data/local/tmp/scrcpy-server.jar` 与 `cherry_rec_*`，下次启动清扫生效。
21. **ffmpeg 探测**：单测——PATH 无 ffmpeg 时推流在 `spawn` 前给出明确缺失提示，不留半启动会话。
22. **合规清单**：打包脚本断言产物内包含 scrcpy `LICENSE`/`NOTICE`；生成的第三方清单含 `@yume-chan/*` 四个包名称、版本、许可证；运行时下载二进制记录来源与哈希字段。

---

## 8. 工作量与优先级

| 优先级 | 条目 | 估算人日 | 说明 |
| --- | --- | --- | --- |
| **P0** | IPC 二级守卫（设备归属 + 共享根收敛 + URL 策略），含单测 | 2.0 | 纵深防御第一道；不改审批系统，可独立上线 |
| **P0** | APK 预检 v1：体积 / zip 魔数 / 哈希黑名单 / 来源提示（权限提取降级） | 2.5 | 拦截明显损坏与已知样本；权限解析留 P1 |
| **P0** | 落盘清单 + TTL 清扫 + 远端录像兜底清理 + 日志脱敏套用 | 2.5 | 隐私与残留风险最实的缺口 |
| **P1** | runShell 命令分类 + 审计留痕 + 高危复核确认 | 2.5 | 依赖现有审批注册表；需与 UI 确认文案对齐 |
| **P1** | scrcpy jar 启动前哈希校验 + 设备侧进程/文件崩溃路径兜底清理 | 1.5 | 供应链与稳定性闭环 |
| **P1** | AXML 权限清单提取与高危组合提示（补齐 §4.2 降级项） | 2.0 | 取决于解析库选型；不落地则保持 warn 降级标注 |
| **P1** | 运行时下载件来源/校验值记录，接入 `streamToFileVerified` | 1.5 | 与镜像源变更联动 |
| **P2** | 第三方许可证与二进制清单构建脚本；`@yume-chan` 许可证文本入包 | 1.5 | 合规完善项，不影响运行时安全 |
| **P2** | webview 请求级广告拦截规则表（独立子项，明确不含恶意脚本拦截承诺） | 2.0+ | 需先做规则源选型与许可证确认；不与预检捆绑 |
| **P2** | 主窗口 `webSecurity` 翻转可行性 spike（附件预览/WebCodecs 实测，参照 `McpBrowser` 沙箱窗口迁移） | 2.0 | 前置调研，结论出来前不动主窗口开关 |

**合计（P0）**：约 7.0 人日；**P0+P1**：约 17.0 人日；**含 P2**：约 22.5 人日（不含广告拦截规则源维护成本）。

**不在本方案承诺内**：设备端杀毒、云端恶意 APK 判定、零误报侧载拦截、WebCodecs 在 `webSecurity:true` 下必然可用、广告拦截覆盖全部恶意广告。
