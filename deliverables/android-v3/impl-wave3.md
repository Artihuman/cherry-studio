# 第三波实施记录：W3-P1 玻璃层 / 长时稳定性 / 录屏

分支 `main`，提交区间 `24e8d842..6343e841`。三块互相独立，回滚见文末。

## 1. W3-P1 视觉收口

### 1.1 落地形态

新增 `src/renderer/components/android/android-pane.css`，只服务于右列面板，所有取值引用语义 token：

| 变量 | 值 | 用途 |
| --- | --- | --- |
| `--android-bar-bg` | `color-mix(in srgb, var(--card) 78%, transparent)` | 顶部工具条 |
| `--android-bar-blur` | `blur(8px) saturate(1.1)` | 顶部工具条 |
| `--android-sheet-bg` | `color-mix(in srgb, var(--card) 82%, transparent)` | 抽屉 / sheet |
| `--android-sheet-blur` | `blur(10px) saturate(1.05)` | 抽屉 / sheet |
| `--android-chip-bg` / `--android-chip-blur` | `85%` / `blur(4px)` | 游戏按键 chip（唯一叠在视频上的玻璃） |
| `--android-hairline` | `var(--border-subtle)` | 内描边 |

三类表面：

- `.android-bar`：半透明 + 单一 blur；底部栏改用 86% 的更实底色，读作"面板下沿"而非悬浮卡片。
- `.android-sheet`：顶角两圆角走共享阶梯（实测 `border-top-left-radius: 14px`），顶边用 `box-shadow: inset 0 1px 0 var(--android-hairline)` 画，**不占高度**；另加 `0 -6px 16px -10px` 的极浅上浮阴影表达层级。
- `.android-card`：嵌套卡片用 `inset 0 0 0 1px` 内描边 + 10px 圆角，替代此前的"第二套 border 写法"。

入场动画 `android-sheet-in`（220ms / `cubic-bezier(0.32,0.72,0,1)`，位移 6px），`prefers-reduced-motion: reduce` 下关闭。

**模糊预算**（这是硬约束，不是美学偏好）：工具条与抽屉都是视频矩形的 flex 兄弟，永远不覆盖 canvas，因此 `backdrop-filter` 只采样静态的面板底色；canvas 自身保持 `backdrop-filter: none` + `contain: strict` + `will-change: transform`，模糊层数量不随抽屉开关变化。唯一与视频重叠的玻璃是游戏 chip（≤4px，最多两个）。

### 1.2 共享控件收敛

| 位置 | 改前 | 改后 |
| --- | --- | --- |
| 工具箱三页签 | 三个 `Button` + 手写 roving tabindex + `role=tab` | `SegmentedControl`（`size=sm`），键盘语义由组件提供 |
| 应用抽屉 用户/系统 | 两个 `Button` 拼的假分段 | `SegmentedControl` |
| 电池电量 | 原生 `<input type=range>` | `Slider`（`aria-label` 带单位语义） |
| 充电开关 | `AC`/`BAT` 文本按钮 | `Switch size=xs` |
| 商店 / 应用搜索 | `Input` + 手贴 `Search` 图标 | `SearchInput`（自带清除按钮、`clearLabel`） |
| 空列表 | 一行灰字 | `EmptyState compact` |
| 隧道 TTL | 四个 `Button` | `SegmentedControl`（录制中禁用） |
| 抽屉内卡片 | 各处 `rounded-md border border-border-subtle bg-background` | `.android-card`（8 处） |

面板里不再有第二套自绘控件；`packages/ui` 已有的全部复用，缺的这次没有新增。

### 1.3 验收证据

**改前 / 改后同尺寸截图**（同一窗口、同一面板、同一滚动位置，`w9-store-before.png` / `w9-store-after.png`，588×约 260）：

- 改前：面板底色不透明、搜索框是裸 Input、无内描边。
- 改后：面板 82% 半透明 + 顶边内描边 + 上浮阴影、搜索框换成带清除的 `SearchInput`。

**计算样式读数**（`w9-visual-before.json` / `w9-visual-after.json`）：

| 元素 | 改前 | 改后 |
| --- | --- | --- |
| 工具条 backdrop | `none` | `blur(8px) saturate(1.1)` |
| 工具条 background | `oklch(1 0 0)` | `… / 0.78` |
| sheet backdrop | `none` | `blur(10px) saturate(1.05)` |
| sheet background | `oklch(1 0 0)` | `… / 0.82` |
| sheet shadow | `none` | `inset 0 1px 0 …` + 上浮阴影 |
| sheet 顶角半径 | `14px` | `14px`（阶梯未变，符合分册） |
| 游戏 chip | `null`（无绑定） | `blur(4px)` / `… / 0.85` |
| canvas backdrop | 运行时无 canvas，判为 n/a | 视频模式下仍为 `none` |

**帧率硬指标**（同一台 AVD、同一脚本 `video-e2e.mjs`、16 项全通过）：

| 阶段 | 解码 fps | 中继 fps | 帧数 | KB/帧 | Mbps | canvasDropped |
| --- | --- | --- | --- | --- | --- | --- |
| 改前（P0 + 三块功能） | 50.4 | 49.9 | 300 / 6.01s | 7.9 | 3.22 | 0 |
| 改后（本次玻璃层） | **56.7** | **55.2** | 332 / 6.01s | 9.0 | 4.08 | 0 |

两次都远高于 46 fps 的底线；改后更高来自设备动画差异（同一脚本、同一时长），不是玻璃层带来的收益——玻璃层没有让帧率下降，这一点与"模糊不覆盖视频"的实现一致。

> 需要如实说明的视觉边界：右列底色是纯色平面，抽屉与工具条背后没有可模糊的内容，所以"玻璃"在这里表现为半透明材料 + 内描边 + 上浮阴影，而不是透过它看到视频。要让模糊真正可见，必须让面板叠在视频上，那会直接违反上面的帧率预算，故未采用。真正压在画面上的玻璃只有游戏 chip。

## 2. 长时稳定性

脚本 `w9-stability.mjs`：连续推流 10 分钟（每 0.9s 一次 swipe 让编码器持续出帧），随后把窗口置为 hidden 10 分钟，最后恢复并验证重连。每 30s 采样一次：渲染进程 RSS（主进程 `app.getAppMetrics()` 的 Tab）、解码 fps、中继帧数、epoch/seq、scheduler 深度、JS 堆。

### 2.1 结论数字

| 指标 | 可见 10 分钟 | 隐藏 10 分钟 |
| --- | --- | --- |
| 采样数 | 21（含 0s 基线） | 21 |
| 渲染进程 RSS 首 → 末 | **66.6 → 66.7 MB（+0.1 MB）** | **66.7 → 66.7 MB（+0.0 MB）** |
| RSS 线性斜率 | **0.00 MB/min** | **0.00 MB/min** |
| JS 堆 | 77.6 MB 恒定（21 个采样零波动） | 77.6 → 64.8 MB（GC 回收） |
| 中继帧数 | 16,605 帧 | **0 帧** |
| 解码 fps | min 26.7 / avg 27.5 / max 27.9 | 0 |
| 丢帧 | canvasDropped 0、schedulerDropped 0 | 0 |
| scheduler 深度 | 恒为 1（maxDepth 1） | — |
| epoch | `[1]`，全程未重连 | — |
| seq 断裂 | 0 | — |

恢复后：5 秒内中继 **146 帧**，epoch 仍是 `[1]`，无重连、无 seq 断裂。

判定：**未见泄漏**（阈值 1.5 MB/min，实测 0.00）。隐藏期间靠 W7 的 `set_stream_visibility` 完全停帧（10 分钟 0 帧），恢复即续流，不需要重建会话。

### 2.2 解释与边界

- fps 均值 27.5 是"持续滑动"下的真实中继速率，不代表编码上限（P0 基线在满速动画时是 47.9–55 fps）。
- 本次运行没有出现 RSS 抬升，因此**没有就地修复的泄漏**；唯一的行为发现是隐藏期间 `schedulerDepth` 空转采样为 1，属既有实现语义（单槽 latest-wins 的常驻深度），非泄漏。
- 若后续要更长窗口，可直接复用脚本：`node w9-stability.mjs`，JSONL 逐行落盘，`w9-stability-summary.mjs` 出斜率与判定。

## 3. 录屏

### 3.1 三条路径的取舍

| 方案 | 依赖 | 产物 | 结论 |
| --- | --- | --- | --- |
| **设备端 `adb shell screenrecord`**（既有 `mediaManager`） | 无（adb 已在） | 设备侧 MP4，拉回本机 | **选它**：零依赖、真 MP4、与窗口是否可见无关 |
| WebCodecs `MediaRecorder`（canvas） | 无 | `video/webm`，Chromium 的 MediaRecorder 不产 MP4 | 否决：交付要求 MP4，转封装必须引入 ffmpeg；且窗口隐藏时帧率为 0，录出断片 |
| 复用 packet 流自写 MP4 | 需 mp4 muxer（新依赖） | MP4 | 否决：为 v1 引入 muxer 与 H.264 annexb→avcc 转换，风险与收益不成比例 |

结论：**不新增任何依赖**，沿用设备端 screenrecord，把它做成可验证的端到端能力。

### 3.2 本轮修的两处

1. **落盘位置**：录制文件原本写进 `feature.android.temp/captures`，临时目录可能被清理；新增 `feature.android.recordings`（用户根 / `recordings`，打包态 `android-recordings`），录制是用户产物，不该和缓存同生共死。
2. **停止时序**：`stopRecording` 原来等本地 adb 客户端退出就拉文件——本地进程退出与设备文件是否写完无关。改为：`pkill -INT` 后轮询设备 `pidof screenrecord` 直到进程消失（8s 超时再 `-KILL`），再等 300ms 让写入关闭，最后才 `pull`。探针实测停止后设备进程立即消失、文件 moov 完整。

> 排障记录：最初 20 项探针有 5 项红，全部指向"MP4 只有 `ftyp/free/mdat`、没有 `moov`"。逐层排查后确认是**探针的解析器**不认识 `mdat` 的 64 位长度（size 字段为 1 时后跟 8 字节 largesize），并非产品缺陷；`logcat` 里 `MPEG4Writer: MOOV atom was written to the file` 与设备侧 `final fsync()` 都是正常收尾。修正解析器后 20/20 全绿。上文的停止时序改造仍然保留——它修的是真实的竞态窗口。

### 3.3 端到端证据（20/20）

通过真实 UI 触发停止（面板 → 工具箱 → 媒体与共享 → 停止录制），路径从面板文案 `已保存: …` 读回，再用自写 MP4 box 解析器校验：

| 断言 | 读数 |
| --- | --- |
| 录制中设备进程 | `screenrecord` 1 个 |
| 录制中远端文件 | `cherry_rec_<ts>.mp4` 1 个 |
| 停止后面板显示 | `已保存: D:\code\cherry-studio\.android-env\recordings\android-rec-1796730821104.mp4` |
| 落盘大小 | 8,745,979 B（约 8.7 MB / 15.1s ≈ 4.6 Mbps） |
| box 树 | `ftyp → free → mdat(64bit) → moov`，`hasMoov:true`，brand `mp42` |
| 时长 | **14.482 s**（录制窗口 15.1s，差 0.6s） |
| 分辨率 | **1080 × 2400** |
| 编码 | **avc1**（H.264），timescale 10000 |
| 设备侧残留 | 拉回后已删除 |
| 停止后按钮状态 | 回到"录制 MP4" |
| 设备可用性 | `adb shell echo ok` 正常 |

截图：`w9-record-recording.png`（录制中，红色"停止录制" + 新分段控件 + 3 分钟说明）、`w9-record-media.png`。

### 3.4 明示限制

- 单次上限 **180 秒**（screenrecord `--time-limit`），到点自动停止；面板已在录制期间显示"单次最长 3 分钟，到点会自动停止，按停止即保存到本机"。需要更长录制时应走分段 + 外部拼接，本轮未做（拼接必然引入 ffmpeg）。
- 录的是**设备屏幕**，不是右列面板的 letterbox 视图；分辨率恒为设备原生（1080×2400）。
- 录制期间若设备进程被系统杀掉，停止路径会拿到一个可能未收尾的文件；当前策略是超时后仍拉回并在日志记 warn，不做静默伪造。

## 4. 门禁（同一工作树，Node 24）

| 项 | 结果 |
| --- | --- |
| `pnpm test:main src/main/features/android` | **157 passed** |
| `pnpm test:renderer src/renderer/components/android src/renderer/hooks/android` | **34 passed** |
| `pnpm typecheck:web` | exit 0 |
| `pnpm typecheck:node` | 仅剩既有无关 `CanvasTool.test.ts:584` TS2352 |
| `oxlint --deny-warnings`（android 主进程 + 组件 + 接线） | 0 warnings / 0 errors（121 rules，56 files） |
| `eslint`（android 主进程 + 组件） | 干净 |
| `oxfmt --check` | All matched files use the correct format |
| 真机 E2E | video 16/16；recording 20/20；visual 8/9（canvas 项在非视频模式判 n/a） |
| `electron-vite build` | 成功（所有探针均跑在该产物上） |

`zzdebug.test.ts` 已删除；`CanvasTool.test.ts:584` 属另一工作流，未触碰。

## 5. 提交与回滚

| 提交 | 内容 |
| --- | --- |
| `e32a5d91` | 玻璃层 + 共享控件收敛（渲染层 + 三语 locale） |
| `6343e841` | 录屏落盘目录 + 停止时序（主进程 media/path） |

```powershell
# 只回退玻璃层与控件收敛
git revert --no-commit e32a5d91

# 只回退录屏落盘/停止时序
git revert --no-commit 6343e841
```

长时稳定性本轮没有代码改动（未发现泄漏），回滚无对象。

## 6. 复现入口

```powershell
cd D:\code\cherry-studio
$env:PATH = "E:\Develop\nodejs;E:\Develop\nodejs\node_global;$env:PATH"
node E:\Develop\Android\temp\e2e\w9-visual.mjs after     # 视觉读数 + 截图
node E:\Develop\Android\temp\e2e\video-e2e.mjs          # 帧率 16 项
node E:\Develop\Android\temp\e2e\w9-record.mjs          # 录屏 20 项
node E:\Develop\Android\temp\e2e\w9-stability.mjs       # 20 分钟长跑
node E:\Develop\Android\temp\e2e\w9-stability-summary.mjs
```

产物：`w9-visual-*.json`、`w9-store-*.png`、`w9-toolbox-*.png`、`w9-apps-*.png`、`w9-record-report.json`、`w9-stability.jsonl`、`w9-stability-summary.json`。
