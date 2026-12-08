# 第二波实施记录：W5 → W4 → W6 → W7（按刀分节，每刀可单独回滚）

> 顺序按用户拍板：W5（epoch+seq）→ W4（交互手感）→ W6（安装/文件/工具面）→ W7（调度）。
> W8 二级守卫随各刀落，不单独排后。
> 每刀独立：改动文件互不重叠（重叠处按刀分节标注），回滚命令逐刀给出。
> 验收口径：`pnpm` 门禁（typecheck / lint / oxfmt / 单测）+ 30 项真机 E2E（control 16 + video 14）。

---

## 刀 0：S0 供应链排除行（已完成，先于本波）

**改动**：`pnpm-workspace.yaml` `minimumReleaseAgeExclude` 中 `electron@45.2.2` 之后插入 3 行注释 + 1 条目。

```yaml
  # Pre-existing lockfile/registry mismatch, not introduced by this change: this Linux-only
  # optional dependency is absent from the registry manifest at its locked version, so pnpm
  # refuses to run any script that resolves the graph (ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION).
  - "@node-datachannel/linux-x64-gnu@0.33.7"
```

**验证**：`pnpm test:main src/main/features/android` 恢复可跑（49→51 项，见刀 1）。供应链策略检查通过：
`✓ Lockfile passes supply-chain policies (3035 entries in 11.8s)`。**后续门禁全部改回 `pnpm` 脚本**，不再用
`node_modules/.bin` 直调。

**回滚**：删除该 4 行（3 行注释 + 1 条目）。

---

## 刀 1：W5 epoch + seq + 刷新守卫 + E2E 设备复位前置

### 为什么

现状只有 `deviceId` 可比：同设备重连/重启后，旧会话迟到的 config 包会让 `useAndroidVideoSurface` 的
`write()` 走 `reset()` 重建解码器（`useAndroidVideoSurface.ts:105-110` 旧码），旧帧就被画进新会话。
`pts` 是设备时钟，跨会话不单调，不能当序号用。

### 改动（5 个源码文件 + 2 个测试 + 2 个 E2E 脚本）

| 文件 | 改动 | 行数 |
| --- | --- | --- |
| `src/shared/ipc/schemas/android.ts` | `androidVideoPacket` 加 `epoch`/`seq`（必填）；`androidFrame` 加 `epoch?`（截图不带）；`androidStreamMode` 加 `epoch` | +14 |
| `src/main/features/android/AndroidEmulatorService.ts` | `StreamSession` 加 `epoch`/`seq`；`streamEpoch` 计数器（`++this.streamEpoch`，永不复用）；`onPacket` 逐包戳 `{...packet, epoch, seq: session.seq++}`；三处 `stream_mode` 广播带 `epoch`；种子帧与快照帧带 `epoch` | +34/−9 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 新增 `ScrcpyVideoChunk = Omit<AndroidVideoPacket,'epoch'|'seq'>`，会话不自己编号（编号权归服务层） | +6/−2 |
| `src/renderer/hooks/android/useAndroidVideoSurface.ts` | `epochRef/seqRef/droppedRef`；旧 epoch 丢弃、新 epoch 拆解码器、`seq <= last` 丢弃；丢帧计数写 `canvas.dataset.droppedFrames`（给 E2E 读）；切设备重置三者并卸载 sink | +54/−8 |
| `src/renderer/hooks/android/useAndroidEmulator.ts` | `refresh` 加票据守卫（`ticket !== refreshSeqRef.current` 直接丢弃，含 `setLoading`）；`packages/sharedFiles/mediaStatus` 按 `activeDeviceIdRef` 校验响应归属；`captureScreenshot` 校验 `next.deviceId`；`android.frame` 加 epoch 单调守卫；切设备同时清 packages/sharedFiles/mediaStatus | +56/−12 |
| `src/main/features/android/__tests__/AndroidEmulatorService.test.ts` | 新增 2 条：seq 单调三连、重开会话换 epoch 且 seq 归零；原 3 条精确断言改 `objectContaining` | +112/−30 |
| `src/renderer/hooks/android/__tests__/useAndroidVideoSurface.test.tsx` | 新增 3 条：旧 epoch 丢包、新 epoch 拆解码器、同 epoch 乱序/重放丢弃并计 `droppedFrames` | +60 |

**兼容性**：渲染端守卫对缺字段的旧主进程包放行（`packet.epoch ?? 0`、`packet.seq ?? seqRef+1`），
版本混跑不会冻结画面。

### E2E 设备复位前置（`E:\Develop\Android\temp\e2e\*.mjs`）

`resetToHome(phase)`：`am force-stop com.android.settings` + `am force-stop com.google.android.settings.intelligence`
+ `KEYCODE_WAKEUP` + `wm dismiss-keyguard` + `KEYCODE_HOME`，并把落地包名打 `INFO`。

- control-e2e：`start`（开流前）、`pre-click`（点 Settings 图标前）、`pre-key`（BACK 断言前）三处调用；
- video-e2e：`start` 一处调用。

顺带修掉脚本自身的非幂等断言（不是产品问题，但不修就永远红）：

1. 文本注入前 `uiautomator dump` 只拿到 4 个节点（半渲染页）→ 重试 4 次 × 1.2 s。
2. BACK 断言原来紧接 IPC resolve 采样，读的是按键生效前的状态 → 改成最多 3 s 轮询到 activity 变化。
3. BACK 断言的起点不可控（上一次操作把设备停在哪都有可能）→ 改为 `am start android.settings.WIFI_SETTINGS`
   起一个确定子页，再注入 BACK，期望回到 launcher。这样断言的是"注入的键真的驱动了导航"，而不是运气。
4. video-e2e 的 `stream_mode` 监听注册晚于 `start_stream`，且面板自己也开了一条流（会话已存在就不会再广播
   mode）→ 模式断言改为「事件 或 面板自身 canvas 可见」双证据，断言数不变（14）。
5. 运动激励从单向上划改为上下交替、持续覆盖整个测量窗口；否则滑动收敛到同一屏，像素采样不再变化。
6. 计数注册提前到 `start_stream` 之前。

### 真机 E2E 真实数字（2026-12-08，Cherry_Pixel_API_35 / emulator-5554，reboot 后）

| 套件 | 结果 | 关键读数 |
| --- | --- | --- |
| control-e2e | **16/16**（连续两次） | tap p50 **1–2 ms**；control **1–2 ms** vs adb **56–100 ms**；输入期间帧 6 → 600–702 |
| video-e2e | **14/14**（连续两次） | **47.9 / 50.3 fps**（288 / 303 帧 / 6.02 s）；9.3–9.6 KB/帧；3.76–3.85 Mbps；decodedFrames 288–303；首帧 ~2.5 s |
| epoch/seq 证据（INFO） | **epochs=[1]，seqBreaks=0，lastSeq=552–569，canvasDropped=0** | 单会话单纪元、无回绕、渲染端零丢包 |
| 单元测试 | main **51/51**（+2）、renderer **16/16**（+3） | 12.6 s / 10.5 s |
| 门禁 | `typecheck:web` exit 0；oxlint 0/0（121 rules）；eslint 干净；oxfmt 全通过 | — |

**设备侧真相（必须记）**：中途两次 E2E 大面积失败（0 帧、mode 无事件），原因不在代码——`adb shell dumpsys window`
返回 `Can't find service: window`，即 system_server 崩过（logcat 可见 `17847` 重新初始化）。`adb reboot` 后
同一构建连续两次 16/16 + 14/14。真机 E2E 的前置条件应包含"system_server 存活"，已写进复位步骤的排障说明。

### 回滚

```powershell
git checkout -- src/shared/ipc/schemas/android.ts `
  src/main/features/android/AndroidEmulatorService.ts `
  src/main/features/android/stream/scrcpyVideoSession.ts `
  src/renderer/hooks/android/useAndroidVideoSurface.ts `
  src/renderer/hooks/android/useAndroidEmulator.ts `
  src/main/features/android/__tests__/AndroidEmulatorService.test.ts `
  src/renderer/hooks/android/__tests__/useAndroidVideoSurface.test.tsx
```
（E2E 脚本在仓库外，回滚不影响构建。）

---

## 刀 2：W4 指针状态机 + 有界队列 + 去 letterbox + CJK 三通道

### 为什么

旧实现把每次 pointer 事件直接换算成设备坐标：没有 slop（轻点抖动变成双击前的误触）、没有长按判定、
没有滑动时长约束，滚轮与按键各自绕过队列；`clientToDevice` 对 letterbox 外区域做 clamp，边缘点会被
贴到屏幕内（现场证据：点面板右侧的 letterbox 区，设备收到 `x=1092` 越界坐标）。CJK 文本走
`input text` 在非 ASCII 上静默失败。

### 改动

| 文件 | 改动 |
| --- | --- |
| `src/renderer/components/android/gesture/pointerGestureMachine.ts`（新） | SLOP 8px / LONG_PRESS 450ms / 指针上限 1500 / swipe 时长 [150,1500]；`beginGesture(input)` 不带 slot 参数，`moveGesture`/`endGesture`/`cancelGesture`/`createIdleSlot` |
| `src/renderer/components/android/gesture/inputQueue.ts`（新） | `BoundedInputQueue` 容量 32、scroll 合并、溢出丢最旧非 scroll、`stats` 计数 |
| `src/renderer/components/android/gesture/coordinateMapper.ts`（新） | `containedRect` + `clientToDevice`；letterbox 外返回 `null`（不再 clamp）；`Math.round(rx*width)` 后再 clamp 到 `width-1` |
| `AndroidEmulatorPane.tsx` | `frameRef`、`slotRef`、本地按压环 `data-ui="android-emulator.press-echo"`、`onPointerMove/Cancel/LostPointerCapture`、`submit → pumpQueue`（单 pump + try/catch 防卡死）、`devicePixelSize` memo；key/tap/text/硬件键/滚轮一律入队；`e.repeat` 守卫；切设备 `inputQueue.clear()` |
| `AndroidEmulatorService.ts` / `androidActions.ts` | CJK 三通道：ASCII → `injectText`/adb；非 ASCII → `ime list -s` 判 ADBKeyboard（`adbKeyboardCache`）→ 通道 C 广播，否则通道 B `syncClipboardToDevice` + `KEYCODE_PASTE`；schema 与两张 keycode 表新增 `PASTE`(279) |

### 修掉的坑（都属实现自身）

1. `beginGesture` 最初仍收 slot 参数 → 改签名，slot 由调用方持有，状态机只管手势。
2. `containedRect` 读 `box.x` 在测试桩（只有 left/top）下是 `undefined` → 加 `originX/originY` 归一。
3. 映射用 `width-1` 会让 `0.8 × 2000` 变成 1599 → 改 `round(rx*width)` 再 clamp，保住既有坐标期望。
4. 队列异步化后 pane 测试的同步断言失效 → 改 `await waitFor`。

### 真机 E2E 真实数字（letterbox 探针为 W4 新增）

| 套件 | 结果 | 关键读数 |
| --- | --- | --- |
| letterbox-e2e | **7/7** | 右边缘 `tap:1076,1200`（上限 1079，越界值 1092 已消失）、左边缘 `tap:4`、下边缘 `tap:540,2396`（上限 2399）、中心 `tap:540,1200`、图外点击 `lastInput=""` |
| control-e2e | **16/16** | 输入期间帧 6 → 622 |
| video-e2e | **14/14** | 47.9 fps / 288 帧 |
| 单元测试 | main 51/51、renderer **29/29**（gesture 13 条） | — |

### 回滚

```powershell
git checkout -- src/renderer/components/android/AndroidEmulatorPane.tsx `
  src/renderer/components/android/__tests__/AndroidEmulatorPane.test.tsx `
  src/shared/ipc/schemas/android.ts src/main/features/android/actions/androidActions.ts `
  src/main/features/android/stream/scrcpyVideoSession.ts
Remove-Item -Recurse -Force src/renderer/components/android/gesture, src/renderer/components/android/__tests__/gesture.test.ts
```

---

## 刀 3：W6 APK 预检安装 / 文件打开 / shell 审计

### 改动

| 文件 | 改动 |
| --- | --- |
| `src/main/features/android/actions/apkVerifier.ts`（新） | `verifyApk(filePath, expectedSha256?)` → `{ok,size,sha256,reason?:'EMPTY_FILE'|'NOT_A_ZIP'|'TRUNCATED_ZIP'|'SHA256_MISMATCH'}`；`sha256File`；本地查 zip 头 + 从尾部回扫 EOCD 判截断 |
| `androidActions.ts` | `InstallApkOptions{reinstall,allowDowngrade,expectedSha256,signal}`；安装前预检（不通过直接抛，不触达 adb）；`-d` 仅显式允许降级时加；**失败分类读得到真错误**（见下）；`classifyInstallOutput` 6 类；`openFileOnDevice` + `guessMimeType`；`ShellRisk` + `classifyShellCommand` |
| `AndroidEmulatorService.ts` | `installApkDirect`/`installApkFromUrlDirect` 透传选项并返回 `sha256`；新增 `openFileDirect`；`runShell` 审计（`deviceId`/`risk`/命令截断+凭据脱敏/耗时/字节/失败原因） |
| `src/shared/ipc/schemas/android.ts` | `install_apk`/`install_apk_url` 增 `expectedSha256`（64 hex 正则）、`allowDowngrade`，输出增 `sha256?`；新增 `android.open_file` |
| `src/main/ipc/handlers/android.ts` | 三条路由接线 |
| renderer | `useAndroidEmulator.openFile`（拒绝即结果，不报错）；`AndroidToolboxDrawer` 共享文件行加"在设备上打开"；i18n（en/zh-cn/zh-tw） |
| 测试 | `apkVerifier.test.ts` 5 条（真造 zip 字节）；`androidActionsClassify.test.ts` 6 条 |

### 本刀抓到的真缺陷

`adb install` 失败时进程退出码非 0，`execBinaryText` 直接 reject —— 于是 `classifyInstallOutput`
在真实失败路径上**从未执行**，签名冲突和解析失败会以同一串原始 stderr 抛到面板。
修法：安装调用包 `try/catch`，用 `error.message`（其中带 stderr）分类后再抛 `Install failed (SIGNATURE_MISMATCH): …`；
`openFileOnDevice` 同理（`am start` 无 Activity 时退出码非 0，但那是预期结果，不是传输失败）。

### 真机 E2E 真实数字（新增 `w6-e2e.mjs`）

| 断言 | 读数 |
| --- | --- |
| 共享目录夹具 | `cat` 回读 `e2e` |
| `open_file` 返回裁决而不抛异常 | `{opened:false, message:"…no app accepted the open request…"}`（模拟器确实无 text/plain 的 `file://` 处理者，这就是要如实上报的结果） |
| 文本文件改名 `.apk` | `APK rejected (NOT_A_ZIP)`，**33 ms** 返回（未发起 adb 安装） |
| 正确 zip + 错哈希 | `APK rejected (SHA256_MISMATCH)`，带实际 sha256 与期望值 |
| 正确 zip + 正确哈希 | 到达设备并由设备裁决：`Install failed (PARSE_FAILED): … INSTALL_PARSE_FAILED_UNEXPECTED_EXCEPTION` |
| **w6-e2e 合计** | **7/7** |

### 回滚

```powershell
git checkout -- src/main/features/android/actions/androidActions.ts `
  src/main/features/android/AndroidEmulatorService.ts `
  src/shared/ipc/schemas/android.ts src/main/ipc/handlers/android.ts `
  src/renderer/hooks/android/useAndroidEmulator.ts `
  src/renderer/components/android/AndroidToolboxDrawer.tsx `
  src/renderer/components/android/AndroidEmulatorPane.tsx `
  src/renderer/i18n/locales/en-us.json src/renderer/i18n/locales/zh-cn.json src/renderer/i18n/locales/zh-tw.json
Remove-Item src/main/features/android/actions/apkVerifier.ts, src/main/features/android/__tests__/apkVerifier.test.ts, src/main/features/android/__tests__/androidActionsClassify.test.ts
```

---

## 刀 4：W7 最新帧胜出 + 可见性降温

### 为什么

WASM 解码器的 writable 是异步的，旧实现每包一个 `.then()` 往同一条链上追加：积压时链无限增长，
最终画出来的是几秒前的画面。反过来，窗口最小化时主进程照旧每帧广播，没人看的帧把渲染进程和 IPC 都占满。

### 改动

| 文件 | 改动 |
| --- | --- |
| `src/renderer/hooks/android/stream/latestFrameScheduler.ts`（新） | 单槽 latest-wins：最多 1 个在途写 + 1 个等待帧；config 包永不丢（等待中的旧帧让位）；config 后的第一帧进 `afterConfig` 槽，不丢也不乱序；`stats{received,dropped,written,maxDepth,lastIntervalMs}` |
| `useAndroidVideoSurface.ts` | 两个 sink 的 `write` 改为返回 `Promise`；tinyh264 返回链尾，WebCodecs 同步完成；`sink + scheduler` 一起建/拆；统计改为 **500 ms 节流** 写 `dataset`（`decodedFrames/schedulerDropped/schedulerDepth/schedulerMaxDepth/schedulerIntervalMs`），不再每帧写 |
| `AndroidEmulatorService.ts` | `StreamSession` 加 `hidden`/`paused`/`gatedPackets`；`setStreamVisibility()`：全部 viewer 隐藏才 paused；暂停期 `onPacket` 直接计数丢弃（不缓冲）、快照轮询跳过 `screencap`；恢复时调 `requestKeyFrame()` 并清零计数 |
| `scrcpyVideoSession.ts` | 新增 `requestKeyFrame()`（control message `resetVideo`），失败只记 debug，不影响流 |
| schema + handler | `android.set_stream_visibility {deviceId,viewerId,visible} → {paused}` |
| `useAndroidEmulator.ts` | 监听 `visibilitychange`，按 `document.visibilityState` 上报；卸载时补一次 `visible:true` 防脏标记跨会话 |
| 测试 | `latestFrameScheduler.test.ts` 5 条；service 2 条（单 viewer 暂停/恢复、多 viewer 保持转发） |

### 真机 E2E 真实数字（video-e2e 新增 2 条断言，14 → 16）

| 断言 | 读数 |
| --- | --- |
| 隐藏窗口停止转发 | 3 s 窗口内新增 **0 帧**（在途帧都已落完） |
| 可见窗口恢复转发 | 2.5 s 内 **105–113 帧**；`schedulerDropped=0`、`schedulerDepth=1`、`schedulerMaxDepth=1`（槽位从未超过 1） |
| 画布解码速率 | **47.9 fps / 288 帧 / 6.01 s**；51.9 fps 编码侧；9.3 KB/帧；3.95 Mbps |
| epoch/seq | `epochs=[1] seqBreaks=0 lastSeq=546 canvasDropped=0` |

### 回滚

```powershell
git checkout -- src/renderer/hooks/android/useAndroidVideoSurface.ts `
  src/renderer/hooks/android/useAndroidEmulator.ts `
  src/renderer/hooks/android/__tests__/useAndroidVideoSurface.test.tsx `
  src/main/features/android/AndroidEmulatorService.ts `
  src/main/features/android/stream/scrcpyVideoSession.ts `
  src/main/features/android/__tests__/AndroidEmulatorService.test.ts `
  src/shared/ipc/schemas/android.ts src/main/ipc/handlers/android.ts
Remove-Item -Recurse -Force src/renderer/hooks/android/stream
```

---

## 四刀收尾：最终门禁（同一构建，2026-12-08）

| 项 | 结果 |
| --- | --- |
| control-e2e | **16/16** |
| video-e2e | **16/16**（含 W7 两条新断言） |
| letterbox-e2e | **7/7**（右边缘 `1076` ≤ 1079，边缘点不再出界） |
| w6-e2e | **7/7** |
| 真机 E2E 合计 | **46/46**（原定 30 项 = control 16 + video 14，本轮 video 增至 16，另加 letterbox 7 + W6 7） |
| 单测 | main **64/64**、renderer **34/34** |
| 门禁 | `typecheck:web` exit 0；`typecheck:node` 仅剩既有 `CanvasTool.test.ts:584` TS2352（另一条工作流的未跟踪文件）；oxlint 0/0（121 rules）；eslint 干净；oxfmt 全通过 |

**仍未提交**：所有改动留在工作区，按刀回滚互不影响。canvas 工作流的未跟踪改动（`packages/ui`、
`src/main/ai/tools/.../CanvasTool.test.ts`）未被触碰。

**下一段（尚未动代码）**：商店（F-Droid `index-v2.json` 自绘列表 + 每条目 sha256 预检 + Neo Store 作为条目、
不代理 Play、不内置绕过）与隧道（模式 C v1：检测 + 引导 + 一键启停本机二进制，上游只绑 127.0.0.1、
默认不暴露 adb 5555、会话 TTL 30 min、随机可撤销 token、默认关闭、不随包 cloudflared）。

---

## 商店 v1（F-Droid `index-v2.json` 自绘列表）

### 结构

- `src/main/features/android/store/storeIndex.ts`：`parseStoreIndex`（15 字段条目 + `StoreIndexMeta`，BCP47 名称/摘要回落、`maxApps` 默认 20000）、`selectInstallTarget`（取带 `file.name` 的最大 versionCode，并用 `SHA256_HEX_PATTERN` 复核 64 hex）。
- `src/main/features/android/store/storeCache.ts`：原子写（tmp → rename）、坏 JSON / 结构不符 → `null`、`clearStoreIndexCache`。
- service：`STORE_INDEX_URL='https://f-droid.org/repo/index-v2.json'`、20 s 超时、`getStoreIndex({refresh,locale})` cache-first；网络失败有缓存 → `source:'cache',stale:true,warning:'INDEX_NOT_UPDATED'`，无缓存 → `warning:'INDEX_UNAVAILABLE'`；`installFromStoreDirect` 先查缓存再 `selectInstallTarget`，`NOT_IN_INDEX` / `NO_SHA256` 直接拒装。
- 面板 `AndroidStorePanel.tsx`：表头（总数 Badge / 缓存或 stale Badge / 索引地址 / 搜索 / 刷新），行内名称、版本、大小、首个 antiFeature、安装按钮；无摘要行 `ShieldX` + disabled。

### 探针修复的真缺陷

缓存 payload 落盘后不重新校验，手改的 `apkSha256:'not-a-sha256'` 会被当成有效摘要并触发下载（实测 `net::ERR_CONNECTION_TIMED_OUT`）。修法：`selectInstallTarget` 用 64-hex 复核，非法按 `NO_SHA256`。

### 真机读数（AVD，37 项 A/B/C 探针中的 A 组）

| 断言 | 读数 |
| --- | --- |
| A1 冷读缓存 | `source:'cache', entries:3, stale:false, ageMs≈9.8s` |
| A2 列表三态 | withhash 64 hex / nohash `null` / badhash 12 hex |
| A3 无摘要安装 | `{installed:false, reason:'NO_SHA256'}` |
| A4 坏摘要安装 | 同上（修复生效） |
| A5 未索引包 | `NOT_IN_INDEX` |
| A6 强制刷新 | `source:'cache', stale:true, warning:'INDEX_NOT_UPDATED', error:'Index request timed out'` |

### 限制（明示）

本机到 f-droid.org 不可达（HEAD 20 s、API 45 s 均超时），因此 sha256 只能来自索引，取不到就不装；这是设计取舍，不是降级。

---

## 隧道 v1（检测 + 引导 + 一键启停，不随包）

- `tunnelProbe.ts`：`findBinary`（PATH → extraPaths；win32 依次 `.exe/.cmd/裸名`）、`probeTunnelBinaries` 绝不抛、`readBinaryVersion` 抽 `/\d+\.\d+\.\d+/`。
- `tunnelSession.ts`：`TUNNEL_SAFETY_DEFAULTS` 冻结（`127.0.0.1` / 30 min / 60 min / `[5555,5037]` / `exposeAdbByDefault:false` / `one-shot`）；`TunnelSessionManager{start,stop,kill,getStatus}`，校验顺序 = 已运行 → 非回环 host → port 1..65535 → 5555/5037 → ttl 夹取；cloudflared 命令 `tunnel --url http://127.0.0.1:<port> --no-autoupdate`；frpc 缺 remote 直接 throw；`/https?:\/\/\S+/` 抓首个 URL；TTL 到点自停；审计永不含 token 明文。
- 面板 `AndroidTunnelPanel.tsx`：状态 Badge、二进制版本、检测/刷新、端口、开启一次性隧道、一键切断、5/15/30/60 分钟 TTL、安全摘要一行、三语引导文案。

### 探针修复的两个真缺陷

- Windows `.cmd` shim：`spawn(resolved)` 报 `spawn EINVAL` → `needsShell = win32 && /\.(cmd|bat)$/`，`spawn(target,args,{shell:true})`。
- `cloudflared --version` 经 `.cmd` 静默失败 → `execBinaryText` 增加可选 `shell` 并透传，调用处对 `.cmd/.bat` 传 `true`。

### 真机读数（B 组）

| 断言 | 读数 |
| --- | --- |
| B1 未装状态 | `bundled:false`、`cloudflared:null`、`frpc:null` |
| B2 安全默认值 | `127.0.0.1` / 1800000 / 3600000 / `[5555,5037]` / false / one-shot |
| B3 未装即启动 | throw `cloudflared is not bundled. Install it (winget install --id Cloudflare.cloudflared) and reopen Settings…` |
| B4 stub 探测 | `{version:'2026.1.0', source:'path'}` |
| B5 启动 | `state:'running', publicUrl:'https://w8-stub-tunnel.example.com', upstream:'127.0.0.1:8080', token 32 hex` |
| B6 停止 | `idle`，token `null` |
| B7 端口 5555 | `Port 5555/5037 is blocked: adb has no authentication` |
| B8 TTL 2 s | 3 s 后 `idle` |

---

## URL 安全护栏 L1–L4

威胁模型：模型在 AVD 里开浏览器，页面用 302 / JS 跳转、短链、跳转门、`intent://` 深链把人带到钓鱼站。

| 层 | 实现 | 关键约束 |
| --- | --- | --- |
| L1 | `safety/urlPolicy.ts` `checkUrl` / `checkConnectHost` | 仅 http(s)、长度 2048、3 层解码、无 userinfo、无 IP 字面、无短链、跳转门检测、denylist 种子、13 种 `UrlBlockReason` |
| L2 | `safety/httpForwardProxy.ts` | 仅绑 127.0.0.1；逐跳 `checkUrl`；跳数按 `remoteAddress|user-agent` 60 s 窗口累计、上限 5；CONNECT 只校验主机名；被拒返回本地 403 占位页（HTML 转义、`no-store`）；**不做 MITM、不装 CA** |
| L3 | `safety/navigationWatcher.ts` | `adb forward` + `@chrome_devtools_remote` → `Page.frameNavigated` 取最终 URL；无目标时读地址栏兜底；source 记 `cdp` / `address-bar` / `none` |
| L4 | `safety/deviceProxy.ts` | 记录原始 `http_proxy` / 私有 DNS，关闭时精确还原（`null`/空 → delete，`:0` → 原样写回）；默认不改 DNS |
| 入口 | `safety/urlGuard.ts` `openUrlSafe` | 全仓唯一 web VIEW 点；L1 拒则不动 adb；放行 → 起代理 → 写 `http_proxy` 并回读校验 → intent → 落地校验失败即 `force-stop`；审计环形 200 条 |

### 真机读数（C 组）

| 断言 | 读数 |
| --- | --- |
| C1 基线 | `http_proxy=:0`（活体运行前可能残留 `10.0.2.2:<port>`，读值需归一化） |
| C2 L1 五种拦截 | `SCHEME` / `IP_LITERAL` / `SHORTENER` / `REDIRECT_GATE` / `DENYLIST` 全中 |
| C3 拒绝后副作用为零 | device proxy 仍 `:0`，`active:[]` |
| C4 放行 | `https://example.com/?w8=probe` → `{opened:true, blocked:false, source:'cdp', proxyPort:51088}` |
| C5 代理生效 | `proxyDuring='10.0.2.2:51088'` |
| C6 代理直连拒绝 | GET `http://evil.test/` → 403 占位页（含目标主机、无 `<script`）；GET `http://example.com/` → 200 |
| C7 CONNECT 拒绝 | `malware.test:443` → 403，审计 `phase:'in-transit', reason:'DENYLIST'` |
| C8 关闭还原 | `http_proxy=:0`、guard inactive、审计 `decision:'restored', reason='reason=user http_proxy=restored'`、adb 仍可用 |

### 探针踩坑（已内化）

- CONNECT 响应走 `connect` 事件而非 `response`；只听 `response` 会永久挂起。
- Chrome 首启 FRE 与通知提示会挡在前；点掉后 `@chrome_devtools_remote` 才出现。
- `uiautomator dump` 偶发 `Broken pipe`，需重跑或 `adb pull` 后本地解析。

---

## 右列面板与 UI 探针（8/8）

| 检查 | 结果 |
| --- | --- |
| D0 工具条入口 | `tabCount:1, mounted:true` |
| D1 面板可见 | `mounted:true, visible:true` |
| D2 商店面板可见 | ok |
| D3 缓存行数 | 3 |
| D4 无摘要行不可安装 | disabled ≥ 1 |
| D5 隧道面板可见 | ok |

截图：`store-panel.png`（表头「商店（F-Droid 索引）· 3 · 缓存索引 0 小时前更新 · https://f-droid.org/repo」+ With Hash / No Hash（红盾禁用）/ Neo Store 1.3.3 三行）、`tunnel-panel.png`（`隧道 idle` + 端口 + 开启一次性隧道（未装二进制时禁用）+ 一键切断 + 三语引导 + 「上游仅 127.0.0.1 · 会话 30 分钟后自动断开 · 已屏蔽 adb 端口 5555/5037 · 不随包分发二进制」+ 5/15/30/60 分钟）。

---

## 本轮提交（已推送，`4414c2d2..06d7320e`）

| 提交 | 内容 |
| --- | --- |
| `b6926fa1` | 商店模块 + 单测（12 条） |
| `012e5a02` | 隧道模块 + 单测（22 条） |
| `35d0ff36` | 护栏模块 + 单测（58 条） |
| `06d7320e` | service / IPC / schema / agent 工具 / 右列两面板 / 三语 locale |

### 门禁（同一工作树，Node 24）

| 项 | 结果 |
| --- | --- |
| `pnpm test:main src/main/features/android` | **17 files / 157 tests 通过** |
| `pnpm test:renderer src/renderer/components/android src/renderer/hooks/android` | **4 files / 34 tests 通过** |
| `pnpm typecheck:web` | exit 0 |
| `pnpm typecheck:node` | 仅剩既有无关 `CanvasTool.test.ts:584` TS2352 |
| `oxlint --deny-warnings`（android 全目录 + 接线文件） | **0 warnings / 0 errors（121 rules）** |
| `eslint`（android 主进程 + 组件） | 干净 |
| `oxfmt --check` | All matched files use the correct format |
| `electron-vite build` | 成功（UI 探针即跑在该构建产物上） |

### 回滚（整文件粒度，三块互不影响）

```powershell
# 三块一起下线
git revert --no-commit 06d7320e 35d0ff36 012e5a02 b6926fa1

# 只下线一块：revert 该块模块提交，再从 06d7320e 里挑掉对应方法、路由与面板
git revert --no-commit b6926fa1   # 商店
git revert --no-commit 012e5a02   # 隧道
git revert --no-commit 35d0ff36   # 护栏
```

更细的粒度：单块下线只需移除对应 `store/`、`tunnel/`、`safety/` 目录 + 该块 IPC 路由与面板，`AndroidEmulatorPane` 的工具条按钮可单独去掉。

---

## 本轮已知限制（下一步候选）

1. 隧道 v1 只驱动本机二进制，`frpc` 需自备公网服务端；内置 Quick Tunnel 的「零安装」路径未做。
2. 商店无分类/截图/权限视图，只有索引里的名称、版本、大小、antifeature。
3. L3 在 Chrome 未起 DevTools socket 时只能走地址栏兜底（`source:'address-bar'`），此时最终 URL 依赖 UI dump 的准确性。
4. `w7-render-perf-concurrency.md` §4.2 自适应档位仍未实施。
