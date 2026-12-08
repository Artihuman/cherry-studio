# 安卓右列面板：人机交互逻辑与输入链路深化方案（W4）

**日期**：2026-12-07
**范围**：只管行为 / 手势 / 输入映射；不含视觉样式改版，不含主进程流协议重设计。
**现状基线**：scrcpy control socket fast path 已接通，tap 端到端 p50 2 ms（实测，10 次 1–3 ms）；本方案在不破坏这条低延迟链路的前提下，补齐手势判定、本地回显、背压、CJK 输入与精度问题。
**评审口径**：输入管线必须三件事齐全——**本地先回显**、**单一提交路径**、**有背压**。

> 来源标注约定：【实测】= `docs/dev/android-mirroring-research.md` 第 9/10/11 节记录的真机/AVD 测量；【代码常量】= 直接读源码得到的阈值/默认值；【推断】= 由代码结构推断、未在运行时测量。

---

## 0. 结论与 Top-5 改动

| # | 改动（一句话） | 延迟 / 成功率收益 |
| --- | --- | --- |
| 1 | 把现有"松手才判定"的两段式 pointer 处理重构为显式指针状态机（IDLE→ARMED→DRAG/LONG_PENDING），按下即本地高亮触点，松手才向设备提交；tap 仍保持 down+up 背靠背，**不插 hold**。 | 维持 tap p50 ≈ 2 ms 量级【实测基线】；消除"按下后等松手才反馈"的感知延迟；长按/滑动误判率下降。 |
| 2 | 在渲染端加有界输入队列 + 背压：move 采样合并、命令上限丢弃策略、断流排队/丢弃策略；所有命令走同一条提交路径。 | 快速连点/连续滑动时命令不串行堆积；避免现状 snapshot 回落时一次 tap 排队到 300 ms+【实测描述，docs L164】；fast path 成功率不被队列阻塞拖垮。 |
| 3 | CJK 文本给可落地的双通道选路：ASCII 走 `injectText`；非 ASCII 优先设备剪贴板粘贴，其次 ADBKeyboard B64 广播；按目标 IME 能力自动选路，不要求用户换输入法。 | 解决现状"中文只进 IME 组合串、不入正文"【实测，docs L176】；CJK 可入正文，失败时给出明确通道原因而非静默丢字。 |
| 4 | 滑动从"按下→松手两点合成一条 swipe"改为 pointermove 节流采样上报轨迹；滚轮 delta 映射为速度 + 可选惯性衰减段。 | 长滑动轨迹贴合手指；采样间隔对齐主进程现有 `duration/16` 步长模型【代码常量，session L141】；滚动跟手度提升。 |
| 5 | 坐标换算消除 `object-contain` 内留白与 DPR 误差，旋转/折叠/分辨率变化后基于尺寸事件重算；控制通道未就绪时禁止输入。 | tap 落点从"按 img 外框比例"收敛到"按实际渲染画面比例"；避免 hasControl 未就绪时命令全部回落 adb 慢路径。 |

**不在本方案内**：多点触控捏合缩放、设备→主机剪贴板自动回读、光标文本命中级（需 uiautomator 命中测试）、按键组合宏——列入 P2。

---

## 1. 现状证据

### 1.1 渲染端手势与输入（`src/renderer/components/android/AndroidEmulatorPane.tsx`）

| 位置 | 现状行为 / 阈值 | 来源 |
| --- | --- | --- |
| L74–80 `PointerGestureStart` | 单槽位记录 `clientX/Y、devX/Y、startedAt`；无 pointerId 槽位、无 move 轨迹数组。 | 【代码常量】 |
| L211–227 `mapEventToDevicePoint` | `rect = getBoundingClientRect()`；设备宽高取 `selectedDevice.screenSize ?? frame ?? 1080/1920`；比例 clamp 0..1 后 `Math.round` 到设备像素。 | 【代码常量】 |
| L217–218 | 设备尺寸兜底 1080×1920，早于种子帧时使用。 | 【代码常量】 |
| L229–241 `handlePointerDown` | 仅 `button === 0`；`setPointerCapture(pointerId)`；记录起点。**无本地按压反馈**，未记录 pointerType（鼠标/笔/触控不分流）。 | 【代码常量】 |
| L243–261 `handlePointerUp` | 位移 `hypot(clientΔx, clientΔy)`；**位移阈值 8 CSS px**；**长按阈值 450 ms**；长按时长 `min(1500, elapsed)`；否则 tap；超出阈值走 swipe，时长 `clamp(elapsed, 150, 1500) ms`。 | 【代码常量】 |
| L263–282 `handleScreenWheel` | 忽略 `|deltaY| < 4`；**节流 80 ms**（`lastWheelAtRef`）；delta = `clamp(round(|deltaY*2|), 180, round(deviceHeight*0.35))`；固定 **160 ms** swipe；Y 钳制 `[40, H-40]`。无速度、无惯性。 | 【代码常量】 |
| L329–394 `handleScreenKeyDown` | `ctrl/meta/alt` 组合键直接跳过（L330）；keymap 命中后 `setActiveKeys` + **150 ms setTimeout** 熄灭高亮（L339–345、L359–365）；`Backspace→DEL`、`Enter→ENTER`、`Escape→BACK`；`key.length === 1` → `sendText`。**无 keyup 配对、无 `e.repeat` 守卫**。 | 【代码常量】 |
| L335–373 keymap 命中 | bindings 按数组顺序遍历，**首个匹配即 return**；tap 绑定 → `sendTap(ratio*设备尺寸)`；dpad → 以圆心 ±radius 发 **140 ms** swipe（L369）。 | 【代码常量】 |
| L396–406 `handleDrop` | 拖入 `.apk` → `getPathForFile` → `installApk`。与输入链路无关，保留现状。 | 【代码常量】 |
| L408–413 `handleSubmitText` | trim 后清空草稿并 `sendText(trimmed)`；**逐次提交，无 IME 组合态处理**。 | 【代码常量】 |
| L177–182 | keymap 开关/编辑态/profile/`activeKeys`/macros 全部为 React `useState`；profile 初始化为 `DEFAULT_KEYMAP_PRESETS`，**无持久化写入**（全仓库 renderer 侧无 preference 调用）。 | 【推断】（已全仓 grep 确认） |
| L850–876 表面元素 | `<img>` 承担全部 pointer/wheel/keyboard 命中；`cursor-crosshair`；`select-none`；视频模式下 `opacity-0` 但保留命中（L872–875 注释）。 | 【代码常量】 |
| L882–889 | `<canvas>` 纯视觉，`pointer-events-none`，不接事件。 | 【代码常量】 |
| — | 屏幕表面**未绑定** `pointermove / pointercancel / pointerleave / contextmenu`；无双击判定（L907 的 `onDoubleClick` 属于右下角缩放手柄，不是屏幕双击）。 | 【代码常量】（grep 确认） |

### 1.2 Hook 调用链（`src/renderer/hooks/android/useAndroidEmulator.ts`）

| 位置 | 链路 | 来源 |
| --- | --- | --- |
| L303–313 `sendTap` | `ipcApi.request('android.send_tap', { deviceId, x, y })`；catch 后 `setError`；调用方 `void` 发射，**不 await、不入队**。 | 【代码常量】 |
| L315–325 `sendLongPress` | `'android.send_long_press' { x, y, durationMs }`，默认 600 ms。 | 【代码常量】 |
| L327–344 `sendSwipe` | `'android.send_swipe' { fromX, fromY, toX, toY, durationMs }`，默认 250 ms。 | 【代码常量】 |
| L346–356 `sendText` | `'android.send_text' { text }`；空串直接丢弃。 | 【代码常量】 |
| L358–368 `sendKey` | `'android.send_key' { key: AndroidKeyCode }`。 | 【代码常量】 |
| L503–510 `syncClipboard` | `'android.sync_clipboard' { text }`，经 `runAction` 包 busy 态。 | 【代码常量】 |
| — | 链路**无输入队列、无背压、无断流缓存策略**；失败统一写错误条，不区分可重试/不可重试。 | 【推断】 |

### 1.3 主进程 fast path 与回落

**IPC 路由**（`src/main/ipc/handlers/android.ts`）：L53–62 分别路由 `sendTapDirect / sendLongPressDirect / sendSwipeDirect / sendTextDirect / sendKeyDirect`；L98–99 `sync_clipboard → syncClipboardDirect`。【代码常量】

**服务层**（`src/main/features/android/AndroidEmulatorService.ts`）：

| 位置 | 行为 | 来源 |
| --- | --- | --- |
| L1196–1201 `sendTapDirect` | 先 `controlSession()` 取视频会话，`video.tap()` 成功即返回；失败/无会话 → 取互斥锁走 adb `sendTap`。 | 【代码常量】 |
| L1203–1214 `sendLongPressDirect` | 同上：fast path `longPress`，回落 adb `input swipe` 同点。 | 【代码常量】 |
| L1216–1231 `sendSwipeDirect` | 同上；fast path `swipe`，回落 adb `input swipe`。 | 【代码常量】 |
| L1233–1238 `sendTextDirect` | fast path `text`，回落 adb `sendText`。 | 【代码常量】 |
| L1240–1245 `sendKeyDirect` | fast path `key`，回落 adb `keyevent`。 | 【代码常量】 |
| L1251–1255 `controlSession` | 会话存在 + `mode === 'video'` + `video.hasControl` 才给 fast path。 | 【代码常量】 |
| L1247–1249 注释 | fast path 手势**不取设备互斥锁**，不再排在 ~340 ms screencap 轮询后面。 | 【代码常量】 |

**会话层**（`src/main/features/android/stream/scrcpyVideoSession.ts`）：

| 位置 | 行为 / 常量 | 来源 |
| --- | --- | --- |
| L62–66 | `ACTION_DOWN=0 / UP=1 / MOVE=2`，`BUTTON_PRIMARY=1`，`POINTER_MOUSE=-1n`（**单指针**）。 | 【代码常量】 |
| L69–79 | 支持键码：HOME/BACK/ENTER/DEL/APP_SWITCH/VOLUME_UP/VOLUME_DOWN/POWER/MENU。 | 【代码常量】 |
| L108–110 `hasControl` | `!stopped && controller !== null && deviceWidth > 0 && videoWidth > 0`（三条件齐备）。 | 【代码常量】 |
| L121–126 `setDeviceSize` | 注入设备像素尺寸（来自种子 PNG）。 | 【代码常量】 |
| L129–132 `tap` | `press(x, y, 0)`，**down+up 背靠背，无 hold**。 | 【代码常量】 |
| L134–136 `longPress` | `press(x, y, max(120, durationMs))`。 | 【代码常量】 |
| L137–162 `swipe` | `duration = max(60, durationMs)`；**`steps = clamp(round(duration/16), 2, 48)`**；down → N 段 move（每段 sleep `duration/steps`）→ up；写失败返回 `false` 触发回落。 | 【代码常量】 |
| L164–176 `key` | `injectKeyCode` down+up，`repeat=0, metaState=0`。 | 【代码常量】 |
| L178–188 `text` | `injectText(text)`，失败返回 `false`。 | 【代码常量】 |
| L214–228 `press` | down；`holdMs > 0` 才 sleep；up。 | 【代码常量】 |
| L235–254 `touch` | 设备像素 → 编码帧坐标：`pointerX = clamp(round(x*videoWidth/deviceWidth), 0, videoWidth)`，Y 同理。 | 【代码常量】 |
| L288 | `clipboardAutosync: false`（scrcpy 自带剪贴板同步未启用）。 | 【代码常量】 |

**adb 回落动作**（`src/main/features/android/actions/androidActions.ts`）：

| 位置 | 行为 | 来源 |
| --- | --- | --- |
| L41–47 `encodeAdbAsciiText` | 仅允许 `0x20–0x7e`；非 ASCII 抛 `NON_ASCII_TEXT`。 | 【代码常量】 |
| L49–63 / L65–80 / L82–108 | adb `input tap / swipe(同点=长按) / swipe`。 | 【代码常量】 |
| L110–136 `sendText` | ASCII 走 `input text`；非 ASCII 走 `am broadcast -a ADB_INPUT_B64 --es msg <base64>`（**依赖目标机装了 ADBKeyboard**）；按 `result=0/-1` 判定未启用。 | 【代码常量】 |
| L138–145 `sendKeyEvent` | adb `input keyevent KEYCODE_*`。 | 【代码常量】 |
| `hardware/virtualHardware.ts` L156–166 | `syncClipboardToDevice`：`cmd clipboard set text`，超时 8 s；**仅主机→设备，无设备→主机回读**。 | 【代码常量】 |

### 1.4 实测基线（`docs/dev/android-mirroring-research.md` 第 11 节，emulator-5554 / Android 15 / 1080×2400）

| 指标 | 数值 | 来源 |
| --- | --- | --- |
| `android.send_tap` 端到端 p50（IPC + 注入） | **2 ms**（10 次，1–3 ms） | 【实测，docs L183】 |
| 纯 IPC 往返基线（no-op 路由） | 1 ms | 【实测，docs L184】 |
| 主进程侧注入耗时 | ≈ 1 ms | 【实测，docs L185】 |
| 同手势 `adb shell input tap` | **46–56 ms** | 【实测，docs L186】 |
| spike 阶段 `injectTouch` down+up | 0.39 ms vs adb tap 60 ms（约 150×） | 【实测，docs L120】 |
| 面板真实点击打开"设置" | 通过，前台包变为设置 | 【实测，docs L187】 |
| `send_swipe` 顶部下拉 | 通过，`mCurrentFocus` 变 `NotificationShade` | 【实测，docs L188】 |
| `send_key BACK` | 2 ms，SearchActivity 回到 Settings | 【实测，docs L189】 |
| 注入期间视频帧 | 6 → 440 持续增长，control 通道不影响视频 | 【实测，docs L190】 |

### 1.5 已知坑（必须在方案里正面承接）

1. **`visibility: hidden` 会吞掉交互**：视频模式下表面元素只能 `opacity-0`，不能 `invisible`【实测，docs L175】；E2E"面板真实点击打开设置"就是盯这条回归。
2. **中文 IME 组合串问题**：`injectText('battery')` 到达设备，但 Gboard 拼音把它当编码，落在候选/组合条而非 EditText 正文【实测，docs L176】；非 ASCII 在 adb `input text` 下同样如此。
3. **`uiautomator dump` 在动画/IME 弹出时失败**，且失败时 `/sdcard/ui.xml` 还是上一份【实测，docs L177】；E2E 断言不能依赖此时刻的层级树。
4. **fast path 依赖种子帧成功**：首帧截图失败则该会话输入全部走 adb，可用性优先、不卡住【实测，docs L194】。

---

## 2. 目标交互模型

### 2.1 手势判定状态机（单指针槽位，可扩展多 pointerId）

```
                       pointerdown(button 0)
   IDLE ───────────────────────────────────────► ARMED
    ▲                                            │  │
    │                                  ┌─────────┘  └──────────┐
    │                          move > SLOP(8px)            hold ≥ 450ms
    │                                  │                        │
    │                                  ▼                        ▼
    │                               DRAG ──pointerup──►  LONG_PENDING
    │                                  │                        │
    └──────────── pointercancel / up ──┴────────────────────────┘
```

- **ARMED**：按下即记录起点/时刻/pointerType；**立即触发本地按压反馈**（触点高亮/涟漪），不等待设备 ACK。尚未向设备发送任何事件。
- **DRAG**：位移超过 SLOP 后进入；此时才向设备发 `ACTION_DOWN`，随后按节流间隔上报 `ACTION_MOVE` 采样；`pointerup` 发 `ACTION_UP` 并提交一条 swipe 命令。
- **LONG_PENDING**：停留于 SLOP 内且持有满 450 ms；发 `ACTION_DOWN` 并保持；若在定时器到期前抬手 → 回退为 tap；到期后提交 longPress（时长按现状 `min(1500, elapsed)`）。
- **提交唯一性**：每个槽位从 ARMED 出发只提交一种结果（tap / longPress / swipe），`pointercancel` 一律放弃提交并清理本地反馈。
- **阈值默认值**（沿用现状代码常量，可调）：SLOP = 8 CSS px；长按 = 450 ms；长按上限 1500 ms；swipe 时长区间 [150, 1500] ms；move 采样间隔 16–32 ms。

### 2.2 输入管线图

```
┌─────────────── 渲染进程 ───────────────┐
│ Pointer/Wheel/Keyboard 事件             │
│        │                               │
│        ▼                               │
│ 指针状态机 (纯函数, 可单测)             │
│        │  判定: tap / longPress / swipe│
│        ▼                               │
│ 本地回显层 (触点涟漪 / 按压环 / 键高亮) │  ← 不 await 设备, 先画
│        │                               │
│        ▼                               │
│ 有界输入队列 (FIFO + 合并 + 背压)       │  ← 单一提交路径
│   · move 采样: 同槽位合并为最新点       │
│   · 容量 32; 溢出: 旧非 move 命令丢弃  │
│   · 断流: 暂停出队, 超 500ms 丢弃序列  │
│        │ ipcApi.request (现有通道)     │
└────────┼──────────────────────────────┘
         ▼
┌─────────────── 主进程 ─────────────────┐
│ Direct 方法: controlSession fast path   │
│   成功 → 控制 socket 注入; 失败 → adb   │
│   回落 (现有互斥锁 + adb shell input)   │
└─────────────────────────────────────────┘
```

三件事落点：
- **本地先回显**：回显层在状态机切换状态时同步触发，不等 IPC 返回；命令失败/回落只影响设备侧结果，不撤掉本地已画反馈（反馈在 up/cancel 时清理）。
- **单一提交路径**：状态机是唯一产出命令的地方；keymap、硬件键、滚轮全部翻译成同一组命令类型，不允许绕过队列直接 `ipcApi.request`。
- **有背压**：队列容量、合并规则、溢出/断流策略显式定义；队列满时拒绝新命令并在本地回显上给出"繁忙"态，不无限排队。

### 2.3 关键 TS 签名（草案，不改现有 IPC schema）

```ts
type GestureKind = 'tap' | 'longPress' | 'swipe'
type PointerSlotState = 'idle' | 'armed' | 'drag' | 'longPending'

interface PointerSlot {
  pointerId: number
  pointerType: 'mouse' | 'pen' | 'touch'
  startClient: { x: number; y: number }
  startDev: { x: number; y: number }
  startedAt: number
  state: PointerSlotState
  lastMoveAt: number
  lastMoveDev: { x: number; y: number } | null
}

type InputCommand =
  | { id: string; kind: 'tap'; x: number; y: number }
  | { id: string; kind: 'longPress'; x: number; y: number; durationMs: number }
  | { id: string; kind: 'swipe'; fromX: number; fromY: number; toX: number; toY: number; durationMs: number }
  | { id: string; kind: 'key'; key: AndroidKeyCode }
  | { id: string; kind: 'text'; text: string; route: 'injectText' | 'clipboard' | 'adbKeyboard' }

interface InputQueue {
  readonly capacity: number
  enqueue(cmd: InputCommand): 'accepted' | 'coalesced' | 'dropped'
  drain(): AsyncIterableIterator<InputCommand>
  clear(reason: 'cancel' | 'disconnect'): void
}

interface CoordinateMapper {
  toDevice(clientX: number, clientY: number): { devX: number; devY: number } | null
  invalidate(): void  // 旋转 / 尺寸变化 / 流重连后调用
}
```

### 2.4 各输入通道目标行为

**指针（鼠标/触控/笔统一）**
- 事件源统一走 Pointer Events；`pointerType` 仅用于阈值微调（触控 SLOP 可略大），不另立鼠标/触控两套逻辑。
- `pointercancel` 必须处理：逃逸窗口、失去捕获、设备断流时取消未提交手势。
- 双击：v1 检测两次 tap 间隔 ≤ 300 ms、位移 ≤ SLOP，第二次仍按普通 tap 立即上报（单指针模型下不合成双击事件）；双指手势列入 P2。
- hover：`pointermove`（未按下）更新光标形状；不可用时 `cursor-not-allowed`，拖拽中 `grabbing`。

**滚轮 → 滑动**
- 累计 `deltaY/deltaX`，按帧（rAF）产出滚动步，替代现状 80 ms 节流 + 固定 160 ms swipe。
- 速度由最近 3–5 个滚轮事件估算；停止后可追 2–3 段衰减 move（惯性，P1 可选开关）。
- 落点钳制沿用现状 `[40, H-40]`【代码常量，Pane L277–278】。

**键盘 → 设备键码**
- 保留现有 Backspace/Enter/Escape 映射；方向键、音量键后续可扩 `AndroidKeyCode` schema。
- 游戏键：`keydown` 入 `heldKeys`，`keyup` 移除；`e.repeat` 守卫避免连发；tap 绑定支持"按住=持续按压、松开=抬起"模式（profile 内可选）。
- `ctrl/meta/alt` 组合：v1 仍不转发到设备（现状 L330），避免宿主快捷键串扰；需要时在 keymap profile 里显式声明组合。

**文本输入（CJK 正面处理）**

| 通道 | 适用 | 做法 | 取舍 |
| --- | --- | --- | --- |
| A. `injectText`（fast path） | ASCII 可打印字符 | 现状链路，主进程 `session.text()`。 | 延迟最低（与 tap 同量级）；非 ASCII 在拼音 IME 下只进组合串【实测，docs L176】。 |
| B. 设备剪贴板 + 粘贴 | CJK/Unicode，普通 IME | 主进程先 `cmd clipboard set text`（复用 `syncClipboardToDevice`，virtualHardware L156–166），再向当前编辑器发粘贴动作（长按弹出粘贴菜单，或注入粘贴键码；按目标编辑器能力选）。 | 不依赖第三方输入法；多一步粘贴动作，且目标控件必须有可粘贴焦点；粘贴失败回退 C。 |
| C. ADBKeyboard B64 广播 | 目标机装了 ADBKeyboard | 复用 `androidActions.ts` L122–135 现有广播路径，base64 后 `ADB_INPUT_B64`。 | 直达输入框正文；前置条件是 ADBKeyboard 已安装并启用，未启用时返回明确错误。 |

选路顺序：ASCII → A；非 ASCII 探测默认输入法/ADBKeyboard 可用性，可用 → C，否则 → B；B 失败在错误条说明"剪贴板写入成功但粘贴未命中，请手动粘贴"。**不要求用户主动切换输入法**；输入法能力探测结果（ADBKeyboard 是否存在）在工具条状态里可见。本地草稿框只在提交时发送一次整串，不在拼音组词过程中逐键上报。

**剪贴板双向**
- 主机→设备：保留现有手动同步按钮；P1 增加"复制即同步"开关（写剪贴板 → 现有 `syncClipboardDirect`）。
- 设备→主机：v1 不做；scrcpy `clipboardAutosync` 现为 `false`【代码常量，session L288】，开启监听属 P2，并受 Android 10+ 剪贴板访问限制约束。

**光标形状（iOS 化方向，仅行为映射）**
- 默认：屏幕可交互 → `pointer`；不可交互（离线/无 control）→ `not-allowed`；拖拽中 → `grabbing`。
- 文本光标 `text`：需要知道当前焦点是否为编辑器（uiautomator 命中），列入 P2；v1 不猜。

### 2.5 精度与坐标换算

- **职责保持现状**：渲染端给设备像素，主进程换算到编码帧坐标（session L247–248）；本方案不改这条边界。
- **修内留白误差**：`<img>` 用 `object-contain`，外框矩形可能含上下/左右留白；`mapEventToDevicePoint` 要按画面实际宽高比反推渲染图在框内的偏移与尺寸，而不是直接用外框比例。【推断：现状 L215–220 用外框比例，letterbox 场景存在落点偏差】
- **尺寸失效重算**：监听流尺寸事件（`useAndroidVideoSurface.size`）、窗口 `ResizeObserver`、设备旋转/折叠/分辨率变化；失效后清掉缓存矩形与缓存设备尺寸。
- **DPR**：比例法本身对 DPR 免疫（CSS px 对 CSS px），但禁止拿 canvas 后备存储尺寸参与换算；坐标只对渲染画面矩形计算。
- **未就绪门禁**：控制通道未齐备（对应主进程 `hasControl` 三条件）时，表面进入不可输入态，避免命令全部回落 adb 46–56 ms 慢路径。

### 2.6 游戏 overlay：多点同时按下与冲突

现状问题（代码证据见 1.1 L335–373、overlay 全文）：
- 按键一次性触发，高亮靠 150 ms `setTimeout` 熄灭，无 keyup 配对；
- 同键多绑定时数组顺序首个命中即返回，无冲突提示；
- 无按住持续态，dpad 每次 keydown 发一条 140 ms swipe。

目标：
- `heldKeys: Map<string, BindingId>` 状态；keydown 登记（防 `e.repeat`），keyup 移除；tap 绑定可选 hold 模式（down/up 配对），dpad 按住期间持续输出小步 move 或摇杆增量。
- 冲突解析：同一物理键命中多个绑定 → profile 顺序首个生效；编辑器内标出冲突绑定并给出提示，不静默覆盖。
- profile 持久化从内存态迁到偏好存储（现状 L179 仅 `useState`）；schema 向后兼容，预设 `DEFAULT_KEYMAP_PRESETS` 不变。
- 多按键组合（如 Shift+技能）列入 P2。

---

## 3. 改动清单

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/renderer/components/android/gesture/pointerGestureMachine.ts` | 新增 | 纯函数状态机：槽位登记/判定/迁移、阈值常量、事件→命令翻译；不碰 DOM 与 IPC，可单测。 | ~180 | 先于 Pane 接线；状态机单测先行 |
| `src/renderer/components/android/gesture/inputQueue.ts` | 新增 | 有界 FIFO、move 合并、容量 32、溢出/断流策略、`drain()` 异步迭代；暴露埋点计数。 | ~120 | 队列单测（合并/溢出/清空）先行 |
| `src/renderer/components/android/gesture/coordinateMapper.ts` | 新增 | 画面矩形反推（去 letterbox）、尺寸失效重算、DPR 安全换算、未就绪门禁。 | ~90 | 依赖 `useAndroidVideoSurface.size` 与设备尺寸 |
| `src/renderer/components/android/AndroidEmulatorPane.tsx` | 修改 | 接状态机/队列/映射器；本地回显层；`pointercancel/leave/contextmenu`；滚轮速度与惯性；光标状态；keymap heldKeys 接线。 | ~260 | 前三个新模块落地后接线 |
| `src/renderer/hooks/android/useAndroidEmulator.ts` | 修改 | 命令发出走队列包装；补断流/错误分类；keymap profile 读写偏好存储；不改变现有五个 `send*` 对外签名。 | ~120 | 队列模块就绪；偏好存储接口确认 |
| `src/renderer/components/android/AndroidGamingOverlay.tsx` | 修改 | hold 态高亮由 `heldKeys` 驱动（去掉 150 ms setTimeout）；冲突绑定标注；编辑态与运行态事件分离。 | ~80 | hook 层 heldKeys 状态就绪 |
| `src/shared/android/gaming.ts` | 修改 | profile 增可选 `holdMode`；绑定冲突标注所需字段；schema 向后兼容。 | ~30 | 随 overlay 改动一起 |
| `src/main/features/android/actions/androidActions.ts` | 修改 | CJK 选路辅助：ADBKeyboard 可用性探测；剪贴板写入+粘贴动作编排；错误码区分通道失败。 | ~50 | 渲染端选路策略对齐 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 修改（行为面） | 多 pointerId 槽位预留；剪贴板监听接口预留；不动现有 tap/swipe/key/text 协议路径。 | ~60 | 仅 P1/P2 触达；fast path 现状不回归 |
| E2E / 单测 | 新增 | 状态机判定用例、队列背压用例、坐标映射用例；`control-e2e.mjs` 增补新断言（见 7.4）。 | ~150 | 随各模块交付 |

> 行数为估算，用于排期；实施时以不扩大既有文件职责为限。

---

## 4. 关键代码骨架

### 4.1 指针状态机 + 本地回显（≤60 行）

```ts
// pointerGestureMachine.ts —— 纯逻辑, DOM/IPC 由调用方接入
const SLOP_PX = 8              // 现状阈值【代码常量, Pane L251】
const LONG_PRESS_MS = 450      // 现状阈值【代码常量, Pane L252】
const MAX_HOLD_MS = 1500       // 现状上限【代码常量, Pane L253】

export type ResolvedGesture =
  | { kind: 'tap'; x: number; y: number }
  | { kind: 'longPress'; x: number; y: number; durationMs: number }
  | { kind: 'swipe'; fromX: number; fromY: number; toX: number; toY: number; durationMs: number }

export function onDown(slot: PointerSlot, pt: DevPoint, now: number): void {
  slot.state = 'armed'
  slot.startDev = pt
  slot.startedAt = now
  // 本地回显: 调用方在此画按压环, 不等待设备 ACK
}

export function onMove(slot: PointerSlot, pt: DevPoint, client: ClientPoint, now: number): void {
  if (slot.state === 'armed' && Math.hypot(client.x - slot.startClient.x, client.y - slot.startClient.y) > SLOP_PX) {
    slot.state = 'drag' // 进入拖拽: 调用方此时才发 ACTION_DOWN
  }
  if (slot.state === 'drag') slot.lastMoveDev = pt // move 采样由队列合并为最新点
}

export function onUp(slot: PointerSlot, pt: DevPoint, now: number): ResolvedGesture | null {
  const elapsed = now - slot.startedAt
  const moved = slot.lastMoveDev !== null
  if (!moved && elapsed >= LONG_PRESS_MS) {
    return { kind: 'longPress', x: slot.startDev.x, y: slot.startDev.y, durationMs: Math.min(MAX_HOLD_MS, elapsed) }
  }
  if (!moved) return { kind: 'tap', x: slot.startDev.x, y: slot.startDev.y }
  const durationMs = Math.min(1500, Math.max(150, elapsed)) // 现状区间【代码常量, Pane L258】
  return { kind: 'swipe', fromX: slot.startDev.x, fromY: slot.startDev.y, toX: pt.x, toY: pt.y, durationMs }
}

export function onCancel(slot: PointerSlot): null {
  slot.state = 'idle'
  slot.lastMoveDev = null
  return null // 放弃提交, 清理本地反馈
}
```

### 4.2 有界队列 + 背压（≤60 行）

```ts
// inputQueue.ts —— 单一提交路径; move 采样合并, 溢出显式丢弃
const CAPACITY = 32
const MOVE_KINDS = new Set(['swipe-move'])

export class BoundedInputQueue implements InputQueue {
  private buf: InputCommand[] = []
  readonly capacity = CAPACITY

  enqueue(cmd: InputCommand): 'accepted' | 'coalesced' | 'dropped' {
    if (MOVE_KINDS.has(cmd.kind)) {
      const i = this.buf.findIndex((c) => c.kind === 'swipe-move' && c.id === cmd.id)
      if (i >= 0) { this.buf[i] = cmd; return 'coalesced' }
    }
    if (this.buf.length >= this.capacity) {
      const firstNonMove = this.buf.findIndex((c) => !MOVE_KINDS.has(c.kind))
      if (firstNonMove >= 0) this.buf.splice(firstNonMove, 1) // 丢最旧非 move
      else return 'dropped'
    }
    this.buf.push(cmd)
    return 'accepted'
  }

  async *drain(): AsyncIterableIterator<InputCommand> {
    while (this.buf.length) yield this.buf.shift()!
  }

  clear(reason: 'cancel' | 'disconnect'): void {
    this.buf = reason === 'disconnect' ? [] : this.buf.filter((c) => !MOVE_KINDS.has(c.kind))
  }
}
```

---

## 5. 复用与依赖

**复用现有代码（不另起炉灶）**
- Hook 层 `sendTap / sendLongPress / sendSwipe / sendText / sendKey`（useAndroidEmulator L303–368）：队列只做前置缓冲与合并，命令形状与 IPC 通道不变。
- 主进程 fast path + adb 回落分层：`sendTapDirect` 等五个方法与 `controlSession`（Service L1196–1255）原样复用；状态机/队列不感知回落细节。
- 现有 keymap schema 与预设：`shared/android/gaming.ts` 的 tap/dpad 绑定、`DEFAULT_KEYMAP_PRESETS`；overlay 现有 `activeKeys` 高亮机制升级为 `heldKeys`，视觉节点结构保留。
- 现有剪贴板写入：`syncClipboardToDevice`（virtualHardware L156–166）作为 CJK 通道 B 的底层动作。
- 现有 ADBKeyboard 广播回落：`androidActions.ts` L122–135 作为通道 C。
- 现有表面元素双 sink 布局：`<img>` 接事件、`<canvas>` 纯视觉（Pane L850–889）保持不变。

**不引新库**
- 手势判定、队列、坐标映射全部用原生 DOM Pointer Events + React 实现；不引入手势库、不引入状态管理库。
- 解码/推流链路（WebCodecs / tinyh264）不改动。

**外部依赖确认**
- CJK 通道 C 依赖目标机 ADBKeyboard（现状已是此前提）；通道 B 依赖目标编辑器接受粘贴。
- 偏好存储复用应用现有设置持久化通道，不新增存储后端。

---

## 6. 风险与回滚

| 风险 | 触发场景 | 缓解 | 回滚 |
| --- | --- | --- | --- |
| 误触：按压轻微抖动被判定为滑动 | 手颤/触控噪声超过 SLOP | SLOP 沿用 8 px；拖拽判定要求位移持续而非单帧尖峰；`pointercancel` 放弃提交。 | 状态机阈值集中常量，可快速调回；队列/状态机可按开关旁路，退回现有两段式判定。 |
| 误触：长按被识别成双击/连续 tap | 慢按快抬 | 长按定时器与 tap 互斥；双击判定只在两次都走 tap 路径后成立。 | 双击检测列为 P1 可选，关闭即单 tap 行为。 |
| 双触发：keymap 绑定与硬件键分支都发命令 | 同一键在 profile 与默认分支同时命中 | 状态机单一提交路径；keymap 命中后 `preventDefault` 并 return；默认硬件键分支只在未命中时执行；`e.repeat` 守卫。 | 保留现有分支顺序作为兜底路径；开关关闭 keymap 即恢复现状。 |
| 队列积压导致命令乱序/延迟 | 快速连点、连续滑动、设备慢 | move 合并；容量上限；溢出丢旧非 move；断流超 500 ms 清空序列；命令带时间戳便于诊断。 | 队列可旁路为直连（等价现状 `void request`）。 |
| 坐标换算改动画布命中 | 去 letterbox 反推后比例算错 | 单测覆盖 fit/fill/自定义尺寸三态；E2E 真实点击断言守门。 | 映射器可切回外框比例模式。 |
| CJK 通道写入剪贴板但未粘贴 | 目标控件无粘贴焦点/编辑器不响应 | 通道 B 失败返回明确错误；回退通道 C；错误条区分"剪贴板已写"与"粘贴未命中"。 | 文本通道可退回现状 `injectText`（ASCII）+ 提示，不阻塞其他输入。 |
| 回归"看得见点不动" | 表面元素被设为 `visibility:hidden` 或被 canvas 抢事件 | 沿用 L872–875 注释约束；E2E"面板真实点击打开设置"必须保留并通过。 | 该断言失败即阻断合入。 |
| 主进程 fast path 被新逻辑干扰 | 会话层改动影响 down/up 时序 | tap 仍 down+up 背靠背，**不插 hold**【实测约束，docs L170】；多指针/剪贴板接口预留不动现有路径。 | 会话层改动可单独回退，渲染端不受影响。 |

**E2E 守门要求**：现有 `E:\Develop\Android\temp\e2e\control-e2e.mjs`（16 项断言）与 `video-e2e.mjs`（14 项）必须继续全过；cwd 为仓库根。其中"用面板真实点击打开设置"是防 `visibility:hidden` 回归的断言，新交互代码不得绕过它（必须走真实 pointerdown/up，不能用合成 click 替代）。

---

## 7. 验收标准

### 7.1 延迟（对照实测基线）

| 指标 | 目标 | 基线 | 来源 |
| --- | --- | --- | --- |
| tap 端到端 p50 | ≤ 3 ms | p50 2 ms（1–3 ms） | 【实测，docs L183】 |
| tap 端到端 p95 | ≤ 8 ms | 待补测基线（当前仅 10 次样本） | 本方案新增测量 |
| fast path 不可用时回落 | 仅回落 adb，不卡死、不静默丢命令 | adb tap 46–56 ms | 【实测，docs L186】 |
| 本地按压反馈 | pointerdown 后同一帧内出现，不等待 IPC | 现状无反馈 | 【推断】 |

### 7.2 滑动轨迹采样

- swipe 段数符合主进程模型：`steps = clamp(round(duration/16), 2, 48)`【代码常量，session L141】；渲染端 move 采样间隔 16–32 ms。
- 轨迹端点误差 ≤ 设备 8 px；钳制边界 `[40, H-40]` 与现状一致。
- 连续拖拽时队列 move 命令合并为最新点，不出现逐点堆积。

### 7.3 误触与稳定性

- 标注样本集 ≥ 200 次手势（tap / 长按 / 滑动 / 抖动干扰），误判率 < 1%；误判定义：手势类型与标注不一致。
- 队列满/断流场景无未捕获 Promise 拒绝、无崩溃；断开重连后残留反馈被清理。
- 注入输入期间视频帧计数持续增长，control 通道不影响出帧【实测对照，docs L190】。

### 7.4 E2E 断言清单（在现有 16 + 14 项之上增补）

1. 真实 pointerdown/up 打开设置（保留现有防回归断言）。
2. 长按停留 ≥ 450 ms 触发 `send_long_press`，时长 ≤ 1500 ms。
3. 位移 > 8 px 走 `send_swipe`，时长落在 [150, 1500] ms。
4. 拖拽过程产生多条 move 采样序列，端点与抬起位置一致。
5. 滚轮事件映射为垂直 swipe，方向与 `deltaY` 一致。
6. 键盘 Backspace/Enter/Escape 仍映射 DEL/ENTER/BACK；`e.repeat` 不产生重复命令。
7. keymap tap 绑定按下/抬起配对；dpad 按住期间输出持续 move；同键冲突首个生效且编辑器标注。
8. ASCII 文本走 `injectText`；CJK 文本按选路落到剪贴板或 ADBKeyboard 通道，失败返回明确错误码。
9. 坐标映射：fit / fill / 自定义尺寸三态下，画面中心点击落点为设备中心 ±1 px。
10. 旋转或流尺寸变化后，映射器重算，旧坐标不残留。
11. 控制通道未就绪时表面为不可输入态，不发出 `send_*` 命令。
12. 断流后队列清空/暂停，重连不补发过期手势。

---

## 8. 工作量与优先级

| 优先级 | 内容 | 估算 |
| --- | --- | --- |
| **P0**（不做则"无感交互"不成立） | 指针状态机（ARMED/DRAG/LONG_PENDING）+ 本地回显；有界队列与背压；坐标映射去 letterbox + 未就绪门禁；`pointercancel` 处理；单测与现有 E2E 回归。 | 3.5 人日 |
| **P1**（体验补齐） | move 轨迹采样上报；滚轮速度 + 惯性（可开关）；CJK 三通道选路与探测；keymap hold 模式 + 冲突标注 + profile 持久化；主机→设备剪贴板复制即同步；光标状态（pointer/grabbing/not-allowed）。 | 4.5 人日 |
| **P2**（能力扩展，后排期） | 多指针/双指手势与捏合；设备→主机剪贴板回读；双击语义事件；文本光标命中级；按键组合宏；方向键/音量键 schema 扩展。 | 3.0 人日 |

**合计**：P0 3.5 + P1 4.5 + P2 3.0 ≈ **11 人日**（不含长时间稳定性观察与真机矩阵测试）。

**实施顺序建议**：P0 状态机/队列/映射器先出纯逻辑单测 → 接 Pane 并跑通现有 E2E → P1 通道与游戏键态 → P2 扩展。每一步保持 fast path down+up 时序不变，tap 延迟基线不回退。
