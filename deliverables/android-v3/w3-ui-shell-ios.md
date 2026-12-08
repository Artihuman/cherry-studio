# 安卓右列面板：前端外壳视觉与 iOS 化深化方案（W3）

**日期**：2026-12-07
**范围**：只管视觉 / 布局 / 动效；不含输入行为、指针映射、IPC 与状态逻辑重设计；本方案不修改任何既有文件，落地时再按改动清单执行。
**现状基线**：面板为右列对话面板内嵌一列，非独立窗口；视频由 WebCodecs / WASM 直写同一 `<canvas>`，`<img>` 只做布局与指针命中；外壳当前为纯色卡片 + 真实 1px 边框 + 手写分段/滑杆/搜索/空状态，无进出动效。
**评审口径**：能否只靠 **token + Tailwind 类名 + 少量本地复合组件** 实现——不新增 UI 库、不改全局样式、不向共享 token 契约推进页面级新色，是最高权重。

> 来源标注约定：【代码常量】= 直接读源码得到的类名/行号/结构；【token 契约】= `packages/ui/docs/design-token-system.md`、`variable-catalog.md`、根 `DESIGN.md` 与 `packages/ui/src/styles/*` 中的既有规则；【推断】= 由代码结构推断、未在运行时测量。

> 挂载事实【代码常量】：面板是右列对话面板的内嵌一列（`src/renderer/pages/home/components/TopicRightPane.tsx:160-162` 的 `TopicAndroidRightPanel` → `AndroidEmulatorPane`），不是独立窗口；宽度走 `inspector` 默认预设（`src/renderer/components/chat/shell/paneLayout.ts:70-76,91`，最小 255px，默认 280px，无上限），窄宽度按 320 / 400 / 480 px 三档验收。
> 视频事实【代码常量】：WebCodecs / WASM 直写同一个 `<canvas>`（`src/renderer/hooks/android/useAndroidVideoSurface.ts:136-186,191-193`），帧不经过 React state；`<img>` 只承担布局与指针命中，视频态用 `opacity-0` 淡出，**不得改为 `visibility:hidden`**（会吞掉指针 / 滚轮 / 键盘事件，见 `AndroidEmulatorPane.tsx:872-874` 注释）。
> 设计约束对齐【token 契约】：本方案遵循根 `DESIGN.md` 的中性优先、语义色、内容优先、表面层级、共享组件、明暗独立、可访问性方向；iOS 化只体现在圆角、描边分层、层级与动效手感上，**不另立一套设计系统**，不向共享 token 契约推进页面级新色。

## 0. 结论与 Top-5 改动

| # | 改动（一句话） | 视觉收益 | 性能/工程收益 |
|---|---|---|---|
| 1 | 表面外框由真实 `border` 改为 `ring-1 ring-inset ring-border-subtle`，层级按 `background → background-subtle → card → popover` 归位 | 描边与填充分层，窄框不抖动，暗色下边界不发灰 | ring 不占布局尺寸，避免 `border-*` 引起的宽度重排；全部走已有语义 token |
| 2 | 屏幕框 / 抽屉 / 卡片 / 控件 / 圆形 chip 对齐共享圆角阶梯（xl 14 / lg 10 / md 8 / full），替代现在 `rounded-md/lg/sm` 混用 | 连续圆角观感接近 squircle，层级一眼可辨 | 纯类名替换，无新增样式层 |
| 3 | 视频 `<canvas>` 独立合成层隔离（`contain-layout contain-paint transform-gpu will-change-transform`），玻璃表面不与视频区相交 | 浮层 chip 有统一毛玻璃质感 | 保证直播流（目标 47.6fps）解码不被毛玻璃/阴影拖累；canvas 不触发父层逐帧重算 |
| 4 | 两处手写分段控件与原生 `range` / 手写搜索框 / 手写空状态，替换为 `@cherrystudio/ui` 已导出的 `SegmentedControl`、`Slider`、`SearchInput`、`EmptyState` | 控件外观与全产品一致，选中态用共享填充/描边 | 零新组件、零新依赖；复用共享键盘导航与焦点契约 |
| 5 | 抽屉 / 状态条 / 画面出现补 CSS transition（iOS 近似缓动 220/160/150ms），并接 `prefers-reduced-motion` | 进出有层次、按压有反馈，不与内容竞争注意力 | 不引入动画库；`motion/react` 虽已在 bundle（见 §5），外壳仍优先纯 CSS |

---

## 1. 现状证据

### 1.1 `src/renderer/components/android/AndroidEmulatorPane.tsx`（1168 行）

| 位置 | 现状类名 / 结构摘录 | 不符合点（对照 DESIGN.md 与 iOS 外壳惯例） |
|---|---|---|
| `:441` | `flex h-full min-h-0 flex-col bg-background` | 根层纯色 `background`，未声明与视口凹槽层的表面关系；本身可接受，作为层级图地面层保留 |
| `:443` | 顶工具栏 `flex shrink-0 items-center gap-1.5 border-border-subtle border-b px-2.5 py-1.5` | 真实 `border-b` 参与布局高度；工具条无独立表面/半透明层，与下方视口仅靠 1px 线分隔 |
| `:447` | `SelectTrigger size="sm" className="h-7 w-full text-xs"` | 高度/字号手写，未复用共享控件尺寸语义；窄宽下选择器占满整行 |
| `:472` | `PopoverContent align="end" className="w-64 space-y-2.5 p-3"` | 浮层内容未走 `popover` 表面契约的圆角/阴影惯例（对比共享 `popover` 浮层） |
| `:514` / `:530` / `:543` | 开关按钮 `variant={appsOpen ? 'secondary' : 'ghost'}` 等 | 选中态依赖 `secondary` 填充，符合共享按钮契约；保留，仅统一图标尺寸与圆角 |
| `:586` | Agent 控制条 `flex shrink-0 items-center gap-2 border-border-subtle border-b bg-background-subtle px-3 py-1.5 text-xs` | 状态条真实 `border-b`；表面用 `background-subtle` 但无进入/高亮过渡 |
| `:619-623` | 错误/忙碌条 `border-b`；错误 `border-error-border bg-error-subtle text-error-subtle-foreground`，忙碌 `border-border-subtle bg-background-subtle text-muted-foreground` | 反馈族 token 用对了；但状态条条件挂载即出现/消失，无淡入淡出；`border-b` 占布局 |
| `:651-653` | 视口 `relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto overscroll-contain bg-background-subtle p-3`；拖拽态 `ring-2 ring-primary ring-inset` | 凹槽层 `background-subtle` 定位正确；拖拽高亮用 `primary` 2px 环，比共享选中/焦点描边重，且语义上是悬置态而非选中态 |
| `:673` | 存储警告卡 `flex w-full items-start gap-1.5 rounded-md border border-warning-border bg-warning-subtle px-2 py-1.5 text-left text-[11px] text-warning-subtle-foreground` | 圆角 `md` 与外层卡片不一致；11px 裸字号；反馈族配对正确（保留） |
| `:711` | AVD 卡片 `space-y-1.5 rounded-lg border border-border bg-card p-2.5` | 真实 `border border-border` 做外框；可用 inset ring；圆角与 §1.2 内部卡片 `rounded-md` 不统一 |
| `:790` | 已保存远程端点卡片 `space-y-1.5 rounded-lg border border-border bg-card p-2.5` | 同上 |
| `:836-849` | `data-ui="android-emulator.screen-frame"` 屏幕框容器，内联 `style` 定宽高，`relative flex items-center justify-center` | 容器无圆角/描边归属；圆角落在内层 `img`/`canvas` 上，缩放时描边与圆角分属两层 |
| `:869` | 命中层 `<img>`：`cursor-crosshair select-none rounded-lg border border-border bg-card object-contain shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-primary/60` | ① 焦点环用 `primary/60` 而非共享 `--ring`（DESIGN.md §6：焦点用 ring 角色，避免页面自造色）；② 真实 `border` 外框；③ 静态 `shadow-sm` 压在屏幕框上；④ 圆角 `lg` |
| `:882-889` | 视频 `<canvas>`：`pointer-events-none absolute inset-0 h-full w-full rounded-lg object-contain`，非视频态 `hidden` | 无任何合成层隔离提示（`contain` / `transform-gpu` / `will-change`）；与 `img` 圆角需保持一致；`aria-hidden` 已正确 |
| `:960` | 缩放手柄 `absolute right-0.5 bottom-0.5 z-10 flex size-4 cursor-nwse-resize ... rounded-sm bg-card/85 ... shadow-sm hover:bg-primary hover:text-primary-foreground focus-visible:ring-2 focus-visible:ring-primary/60` | 焦点环同样用 `primary/60`；hover 实色翻转 `bg-primary`；`rounded-sm` 与其它浮层 chip 不一致；半透明 `bg-card/85` 是已有正确先例 |
| `:972` | 拖拽覆盖层 `pointer-events-none absolute inset-3 flex items-center justify-center rounded-lg border-2 border-primary border-dashed bg-background/80 font-medium text-primary text-xs` | 2px 虚线主色描边偏重；半透明底无模糊；作为临时悬置态可收敛为 `border-dashed border-strong` + `bg-background/80` |
| `:980` | 底部控制条 `shrink-0 space-y-1.5 border-border-subtle border-t bg-card px-2.5 py-2` | 真实 `border-t`；`bg-card` 不透明；两组工具按钮（导航键 / 音量截屏）间距与对齐未归组 |
| `:1107` | 分辨率 `Badge variant="secondary" className="px-1.5 py-0 text-[10px]"` | 10px 裸字号，低于可读阶梯；信息徽章建议 11px 本地 caption 或 12px `body-xs` |

### 1.2 `src/renderer/components/android/AndroidToolboxDrawer.tsx`（646 行）

| 位置 | 现状类名 / 结构摘录 | 不符合点 |
|---|---|---|
| `:178` | 抽屉根 `flex h-64 shrink-0 flex-col border-border-subtle border-t bg-card` | 固定 `h-64`（256px）；真实 `border-t`；不透明 `card`；条件挂载（`AndroidEmulatorPane.tsx:1132-1165`）即出现，无进入/退出动效 |
| `:182` | 选项卡条 `flex items-center gap-1 border-border-subtle border-b px-2.5 py-1.5` | 真实 `border-b`；选项卡为手写按钮组 |
| `:183-236` | 三个 `role="tab"` 的 `Button size="sm" variant={tab === ... ? 'secondary' : 'ghost'} className="h-6 px-2 text-xs"`，配手写 roving tabindex（`:115-135` 注释说明为何不用原生 tab 语义） | 已有共享 `SegmentedControl`（`packages/ui/src/components/primitives/segmented-control.tsx:24-70`）可替代；现有手写键盘逻辑是有意决策，替换时须保留方向键 / Home / End 行为 |
| `:239` | `ScrollArea className="min-h-0 flex-1" contentProps={{ className: 'p-2.5' }}` | 滚动容器复用正确；内部卡片表面需与 §1.1 统一 |
| `:278` | 宏卡片 `space-y-1.5 rounded-md border border-border-subtle bg-background p-2` | 圆角 `md`、真实细边框、`background` 底，与 `:593` 共享文件卡片同构；应统一为卡片层 token 与圆角 |
| `:324` / `:621` | 列表 `divide-y divide-border-subtle` | 分隔线用法正确，保留 |
| `:381-388` | 电池电量原生 `<input type="range" className="w-24 accent-primary">` | 未复用共享 `Slider`（`packages/ui/src/components/primitives/slider.tsx:252`）；外观不受主题/圆角契约控制 |
| `:588` | 保存路径行 `truncate rounded bg-background px-2 py-1 font-mono text-[11px] text-muted-foreground` | 圆角 `rounded`（=4px 兼容别名）；11px 裸字号 |
| `:593` | 共享文件卡片 `space-y-1.5 rounded-md border border-border-subtle bg-background p-2` | 同 `:278` |

### 1.3 `src/renderer/components/android/AndroidAppsDrawer.tsx`（233 行）

| 位置 | 现状类名 / 结构摘录 | 不符合点 |
|---|---|---|
| `:59` | 抽屉根 `flex h-64 shrink-0 flex-col border-border-subtle border-t bg-card` | 同 §1.2 `:178` |
| `:60` | 头部 `flex flex-wrap items-center gap-1.5 border-border-subtle border-b px-3 py-1.5` | 真实 `border-b`；头部在窄宽下 `flex-wrap` 后工具按钮换行，未做优先级收敛 |
| `:66-91` | 手写分段：`flex items-center rounded-md border border-border-subtle bg-background p-0.5` 内两个 `Button`（用户/系统） | 与共享 `SegmentedControl` 外观重复造轮子；容器圆角 `md`、真实边框 |
| `:92-99` | 手写搜索：`relative ml-auto min-w-28 flex-1 max-w-44` + 绝对定位 `Search` 图标 + `Input className="h-6 pl-6 text-xs"` | 已有共享 `SearchInput`（`packages/ui/src/components/composites/search-input/index.tsx:29-35`，含清除按钮契约） |
| `:136` | URL 安装行 `flex items-center gap-1.5 border-border-subtle border-b bg-background/60 px-3 py-1.5` | 条件展开行真实 `border-b`；半透明底无模糊 |
| `:159` | 空状态 `px-3 py-4 text-center text-muted-foreground text-xs` | 已有共享 `EmptyState`（`packages/ui/src/components/composites/empty-state/index.tsx:79-149`，含图标/标题/描述/主次动作契约） |
| `:163` | 应用行 `flex items-center gap-1 px-3 py-1.5 text-xs`；`:161` `divide-y divide-border-subtle` | 行内 5 个 `icon-sm` 幽灵按钮，窄宽下拥挤；行表面无 hover/选中层级（当前为纯静态行，P1 再评估 hover） |

### 1.4 `src/renderer/components/android/AndroidGamingOverlay.tsx`（113 行）

| 位置 | 现状类名 / 结构摘录 | 不符合点 |
|---|---|---|
| `:51` | 覆盖层 `absolute inset-0 ${editing ? 'cursor-crosshair bg-background/15' : 'pointer-events-none'}` | 编辑态半透明蒙层无模糊；蒙层直接压在视频/截图上，需保证不在此层加 backdrop-filter |
| `:60` | 方向键盘 `absolute flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border text-[10px] font-semibold shadow-sm transition-colors`；激活 `border-primary bg-primary/40 text-primary-foreground`，常态 `border-border bg-card/75 text-foreground` | 圆形 chip 形态正确；10px 裸字号；`bg-card/75` 半透明底；激活态 `primary/40` 填充偏实；仅 `transition-colors`，无按压/出现过渡 |
| `:96` | 按键 chip `absolute flex min-w-7 h-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border px-1.5 font-mono text-[11px] font-semibold shadow-sm transition-colors`；激活 `border-primary bg-primary text-primary-foreground` | 与方向键盘同构；11px 裸字号；常态 `bg-card/80` |
| `:107` | 待落点提示 `pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md border border-primary bg-card px-2 py-1 text-[11px] font-medium text-primary shadow-md` | 浮层提示圆角 `md`、主色描边；应归到 popover 浮层圆角/阴影惯例 |

### 1.5 Hook 中与 UI 状态相关的字段（`useAndroidEmulator.ts`，625 行）

只读不改动，列为视觉分支依据：

- 表面/占位分支：`environment?.adbPath`（`AndroidEmulatorPane.tsx:654` 无 ADB 态）、`selectedDevice?.state`（`device` / `offline` / `unauthorized`，`AndroidEmulatorPane.tsx:427-438`）、`frame` 与 `video.mode`（截图 / 视频 / 加载态，`AndroidEmulatorPane.tsx:835,964-968`）。
- 状态条：`activeControl`（`:558-561`）、`error` / `busyMessage` / `setupProgress` / `storageStatus` / `mediaStatus` / `lastSavedPath`。
- 抽屉显隐是面板本地 state：`appsOpen` / `toolboxOpen`（`AndroidEmulatorPane.tsx:175-176`），不属于 hook；动效只绑这两个布尔与上述分支。
- `useAndroidVideoSurface.ts:197-199`：`mode: 'video' | 'snapshot' | null`、`size`、`supported`；画面出现/断流占位动画以 `mode` 与 `frame` 为条件，不改解码链路。

### 1.6 现有右列外壳惯例（对照基线，`src/renderer/components/chat/panes/`）

- `profile/ProfilePaneFrame.tsx:27-55`：根 `flex h-full min-h-0 flex-col`；标题栏 `h-(--navbar-height)`；内容 `ScrollArea min-h-0 flex-1`；关闭按钮 `size-8 rounded-full ... hover:bg-accent hover:text-foreground`。
- `profile/ProfilePaneParts.tsx:26`：分组卡片 `rounded-xl border border-border-subtle px-3 py-1`；`:124` 卡片按钮 `focus-visible:ring-2 focus-visible:ring-ring`；`:160-167` 标签页用 `SegmentedControl size="sm"`。
- 结论：共享右列惯例是 **subtle 细边框 + 圆角卡片 + `ring-ring` 焦点环 + SegmentedControl + ScrollArea**；android 面板应向这套基线对齐，而不是引入 iOS 独有的新表面色。

---

## 2. 目标视觉规范

### 2.1 设计立场（与 DESIGN.md 的兼容性说明）

- DESIGN.md §5 明确：深度优先用背景色分层，阴影只给浮层与交互反馈；**不要发明页面级 glass / scrim / blur token**。因此本方案：
  - 不向 `CHERRY_PRODUCT_VARIABLE_TOKENS` / 共享契约推进任何新色、新模糊、新阴影 token；
  - 毛玻璃仅用于已有先例的窄场景（工具条、浮层 chip、手柄），取值通过本地 owner-local 变量表达，见 §2.4；
  - 组件代码只消费 §2.2 的已有语义 token，不写 `dark:` 色板分支、不硬编码 hex / rgb / oklch。
- iOS 化落点：连续圆角阶梯、hairline 分层描边、fill/stroke 两层表达、克制的缓动与层级留白；配色仍走 Cherry 语义色。

### 2.2 复用的已有共享 token（名称 / 浅色 / 深色 / 用途）

> 解析值来源：`packages/ui/src/styles/tokens/colors/providers.css`、`shadcn.css`、`product.css`；组件只写 Tailwind 语义工具类，不直接引用 `--cs-*`。

| Token（工具类） | 浅色解析 | 深色解析 | 用途 |
|---|---|---|---|
| `background` / `foreground` | 白 / `oklch(0.213 0 0)` | `oklch(0.209 0 0 / 0.55)` / `oklch(0.931 0 0)` | 面板地面层 / 主文本 |
| `background-subtle` | `oklch(0 0 0 / 0.02)` | `oklch(1 0 0 / 0.02)` | 视口凹槽层、安静表面 |
| `card` / `card-foreground` | 白 / `oklch(0.145 0 0)` | neutral-900 / `oklch(0.985 0 0)` | 抽屉、控制条、内嵌卡片 |
| `popover` / `popover-foreground` | 白 / `oklch(0.145 0 0)` | neutral-800 / `oklch(0.931 0 0)` | 浮层：PopoverContent、手柄、待落点提示 |
| `secondary` / `secondary-foreground` | `oklch(0 0 0 / 0.05)` / `oklch(0.205 0 0)` | `oklch(1 0 0 / 0.1)` / `oklch(0.985 0 0)` | 选中/按下的安静填充 |
| `muted` / `muted-foreground` | 黑 5% / `oklch(0.556 0 0)` | 白 10% / `oklch(0.708 0 0)` | 安静底 / 次要可读文本 |
| `accent` / `accent-foreground` | 黑 5% / `oklch(0.205 0 0)` | 白 10% / `oklch(0.985 0 0)` | 悬停表面 |
| `foreground-tertiary` | `oklch(0.669 0 0)` | `oklch(0.559 0 0)` | 元数据、空状态弱文本（不用于关键操作） |
| `foreground-disabled` | 同 tertiary | 同 tertiary | 禁用前景 |
| `border` | `oklch(0 0 0 / 0.1)` | `oklch(1 0 0 / 0.1)` | 默认结构线 |
| `border-subtle` | `oklch(0 0 0 / 0.04)` | `oklch(1 0 0 / 0.05)` | 最细 hairline、卡片外框 ring |
| `border-strong` | `oklch(0 0 0 / 0.2)` | `oklch(1 0 0 / 0.2)` | 强调结构线、拖拽虚线 |
| `border-selected` | `oklch(0 0 0 / 0.3)` | `oklch(1 0 0 / 0.3)` | 选中态描边（不与焦点环混用） |
| `ring` | primary 40% mix transparent | primary 45% mix transparent | 键盘焦点环唯一来源 |
| `input` | 同 `border` | 同 `border` | 输入框描边 |
| `primary` / `primary-foreground` | 运行时主色 + 对比前景 | 同左 | 真正主操作 / 选中强调，不做装饰色 |
| `destructive` / `destructive-foreground` | red-500 / 白 | 同左 | 危险动作填充 |
| `error` 族（`error-subtle` / `error-subtle-foreground` / `error-border`） | 浅红底/字/边 | 深红底/字/边 | 系统错误反馈（勿与 destructive 混用） |
| `warning` 族 | 琥珀底/字/边 | 深琥珀底/字/边 | 警告（存储、未授权） |
| `success` / `info` 族 | 绿 / 蓝 subtle 配对 | 深绿 / 深蓝 subtle 配对 | 成功、提示 |
| `link` | blue-600 | blue-400 | 可点文本（本面板基本不用） |

### 2.3 层级图（表面 / 描边 / 阴影归属）

```text
background ────────────────────────────── 面板地面层（root，纯色）
  └─ background-subtle ────────────────── 视口凹槽（帧画布所在区域）
       └─ card ────────────────────────── 抽屉 sheet、底部控制条、内嵌卡片
            └─ popover ────────────────── Popover 浮层、手柄 chip、待落点提示

系统层级对应：本面板不使用 `sidebar`（导航专区表面，归左侧栏）；
`panel` = card 层抽屉/卡片；`toolbar` = 顶部工具条与底部控制条（bar 层）；
`sheet` = 内嵌抽屉（Apps / Toolbox）；浮层 = popover。
fill/stroke 分层：常态 = 安静表面 + `muted-foreground` 图标；
悬停 = `accent` 表面；选中/展开 = `secondary` 填充 + `foreground`；
强调描边才用 `border-selected`；chromatic `primary` 只给真正主操作/选中。

描边规则：
· 独立表面外框 → ring-1 ring-inset ring-border-subtle（不占布局尺寸）
· 上下相邻面分隔 → border-t / border-b border-border-subtle（1px 分隔线，保留）
· 选中态 → ring-1 ring-inset ring-border-selected
· 键盘焦点 → focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring
阴影规则：
· 内嵌抽屉 / 卡片 → 不投阴影（DESIGN.md §5：表面色先于阴影）
· 浮层 chip / 手柄 → shadow-xs
· popover 浮层 → shadow-md
```

### 2.4 本地 owner-local 变量（仅 android 目录样式表，不进共享契约）

> 治理依据：`design-token-system.md` §3.6 / `variable-catalog.md` §5.3 —— 页面/特性私有变量留在自有样式表，不声明为 `@cherrystudio/ui` 公共语义。落地文件建议：`src/renderer/components/android/android-pane.css`（与已有 `EmojiPicker.css` 同属组件本地样式先例）。

| 本地变量 | 取值（引用已有语义 token，不写死色值） | 用途 |
|---|---|---|
| `--android-bar-bg` | `color-mix(in srgb, var(--card) 78%, transparent)` | 工具条 / 控制条半透明底 |
| `--android-bar-blur` | `blur(8px) saturate(1.1)` | 工具条毛玻璃半径（仅条，不压视频区） |
| `--android-chip-bg` | `color-mix(in srgb, var(--card) 85%, transparent)` | 浮层 chip / 手柄底 |
| `--android-chip-blur` | `blur(4px)` | chip 轻模糊 |
| `--android-sheet-radius` | `var(--radius-xl)`（14px） | 抽屉 / 面板容器圆角 |
| `--android-card-radius` | `var(--radius-lg)`（10px） | 内嵌卡片圆角 |
| `--android-control-radius` | `var(--radius-md)`（8px） | 输入/小控件圆角 |
| `--android-ease-out` | `cubic-bezier(0.32, 0.72, 0, 1)` | iOS 近似出场缓动（减速） |
| `--android-ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | 退场缓动（加速） |
| `--android-duration-sheet` | `220ms` | 抽屉 / 大面板进出 |
| `--android-duration-quick` | `150ms` | 悬停、选中、状态条高亮 |
| `--android-drawer-height` | `16rem`（现 `h-64`） | 抽屉高度，唯一布局尺寸变量 |

### 2.5 字号阶梯（对齐共享 `typography.css`，不新增全局字号）

| 角色 | 共享 token / 工具类 | 行高 | 现状对照 |
|---|---|---|---|
| 标题 / 设备名 | `text-body-md`（16px，`--cs-font-size-body-md`） | 24px | 现 `text-sm` 设备名偏轻，P1 评估 |
| 正文 / 控件 | `text-body-sm`（14px） | 24px | 现控制按钮 `text-xs` 偏密，保留密集态时降一档 |
| 辅助文本 / 表格行 | `text-body-xs`（12px） | 20px | 现 `text-xs`，对齐 |
| 密集徽章 / 路径 | 本地 caption 11px（仅徽章、等宽路径，不用于正文） | 16px | 现 `text-[11px]` / `text-[10px]` 收敛到 11px |
| 字重 | regular 400 / medium 500 / bold 700 | — | 导航与标签用 medium，内容 regular |

> 不引入 SF 字号独占阶梯；仓库字体族为 Inter（`--cs-font-family-body/heading`），不换字体。iOS 11/13/15/17 阶梯到现有 token 的映射：11 → 本地 caption 11（徽章/路径）；13 → `body-xs` 12（窄宽密集态）或 `body-sm` 14；15 → `body-sm` 14；17 → `body-md` 16。差值落在现有 12/14/16 档内，不新增全局字号。

### 2.6 圆角 / 描边 / 模糊参数

| 对象 | 圆角 | 描边 | 模糊 / 表面 |
|---|---|---|---|
| 屏幕框（img + canvas 同圆角） | `--radius-lg`（10px） | `ring-1 ring-inset ring-border-subtle` | 无模糊（视频层） |
| 抽屉 sheet | `--radius-xl`（14px）顶部两角；底部与面板齐平可不用圆角 | `border-t border-border-subtle` | `--android-bar-bg` 轻透明，不加模糊（抽屉不压视频） |
| 内嵌卡片 | `--radius-lg`（10px） | `ring-1 ring-inset ring-border-subtle` | `card` 纯色 |
| 输入框 / 小按钮 | `--radius-md`（8px） | 走共享 Input/Button 契约 | — |
| chip / 圆形键盘 / 头像 | `rounded-full` | 常态 `border-border`，激活 `border-primary` | `--android-chip-bg` + `--android-chip-blur` |
| popover 浮层 | `--radius-lg`（10px） | 共享 Popover 契约 | `popover` 纯色 + `shadow-md` |

> Squircle 说明：CSS 无法直接表达 iOS 连续超椭圆角；本方案用现有圆角阶梯做近似，不引入 `border-radius` 超椭圆公式或第三方圆角库。若后续要连续圆角，作为共享组件层的独立设计决策，不在本面板单独立项。

### 2.7 动效与手感（纯 CSS，时长 / 缓动表）

| 场景 | 时长 | 缓动 | 过渡属性 | 备注 |
|---|---|---|---|---|
| 抽屉 / sheet 进入 | 220ms | `--android-ease-out` | `opacity, transform`（translateY 6px → 0） | 条件挂载时从下方轻微浮入 |
| 抽屉 / sheet 退出 | 160ms | `--android-ease-in` | `opacity, transform`（translateY 4px） | 退出短于进入 |
| 工具按钮悬停 / 按下 | 150ms | `ease-out`（与共享 Button `button.tsx:11` 一致） | `background-color, color, border-color` | 沿用 Button 自带过渡，不覆写 |
| 选项卡 / 分段选中 | 150ms | `ease-out` | `color, background-color, box-shadow` | 复用 SegmentedControl 自带过渡 |
| 状态条出现 / 高亮切换 | 150ms | `ease-out` | `background-color, color, border-color, opacity` | 不做高度动画（避免布局抖动） |
| 画面出现 / 快照↔视频切换 | 200ms | `ease-out` | `opacity` | img/canvas 交叉淡入；不做缩放 |
| 游戏 chip 激活态 | 150ms | `ease-out` | `background-color, border-color, color` | 现 `transition-colors` 扩展即可 |
| 全局降级 | — | — | `@media (prefers-reduced-motion: reduce)`：`transition-none` | 对齐 DESIGN.md §6 与共享组件 `motion-reduce:animate-none` 先例（`drawer.tsx:76`） |

- 不引入 framer-motion / 新动画库：`motion`（`motion/react`）已在根依赖与 `@cherrystudio/ui`（`package.json`：`motion ^12.42.0`），且已被 `primitives/spinner.tsx:2`、`primitives/toast.tsx:2`、`composites/page-side-panel/index.tsx:3` 使用；本面板外壳仍以 CSS transition 为主，不新增对 `motion/react` 的引用。

---

## 3. 改动清单

> 估算行数为落地时的改动量预估；本方案阶段不改代码。工作流默认：先改类名/本地样式 → 跑面板单测 → 按 `pnpm check --plan` 圈定范围 → 变更文件 lint/format。

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
|---|---|---|---|---|
| `src/renderer/components/android/android-pane.css` | 新增 | §2.4 本地变量、`.android-bar` / `.android-chip` 表面、抽屉进出过渡、reduced-motion 降级；不写色值字面量 | ~70 | 纯新增本地样式表，不进共享 token 契约；`theme:check` 不受影响 |
| `AndroidEmulatorPane.tsx` | 修改 | ① 工具条 `:443` 接 `.android-bar`；② 视口 `:651` 保留凹槽层；③ 屏幕框 `:869` 焦点环改 `ring-ring`、外框改 inset ring、圆角统一 `lg`；④ canvas `:882-889` 加合成层隔离类；⑤ 手柄 `:960` 焦点环与 chip 表面归位；⑥ 控制条 `:980` 接 `.android-bar`；⑦ 状态条/占位接 150ms 淡入；⑧ 徽章字号收敛 | ~55（类名调整为主，不动逻辑） | 保留 `data-ui` 钩子、顶层子节点顺序、`img opacity-0` 模式；跑 `AndroidEmulatorPane.test.tsx` |
| `AndroidToolboxDrawer.tsx` | 修改 | ① 根 `:178` 表面/圆角/高度变量化；② `:183-236` 手写选项卡换 `SegmentedControl`（保留 roving tabindex 行为）；③ `:381-388` 原生 range 换 `Slider`；④ 两处卡片 `:278,:593` 统一卡片层；⑤ 路径行圆角/字号收敛 | ~70（含控件替换） | 先确认 SegmentedControl 的 `options/value/onValueChange` 能承载现有三个 tab；键盘导航行为由共享组件承接或保留手写 |
| `AndroidAppsDrawer.tsx` | 修改 | ① 根 `:59` 表面/圆角；② `:66-91` 手写分段换 `SegmentedControl`；③ `:92-99` 换 `SearchInput`；④ `:159` 空状态换 `EmptyState`（compact）；⑤ 行内按钮组窄宽对齐 | ~60 | 复用 `SearchInput` 的 `onClear/clearLabel` 契约；空状态 i18n 文案沿用现有 key |
| `AndroidGamingOverlay.tsx` | 修改 | ① chip 圆角/字号/半透明底统一到 `.android-chip`；② 激活态 fill/stroke 分层；③ 待落点提示归 popover 浮层；④ 过渡属性补全 | ~25 | 不改动点击/落点/编辑交互；覆盖层不加 backdrop-filter |
| （无）共享包改动 | 不修改 | 不向 `packages/ui` 新增组件、token 或导出；本地复合外壳（若需要）只在 android 目录内定义 | 0 | 若落地时发现 SegmentedControl/Slider 缺必要 API，按 DESIGN.md §2 先走共享组件 API 改进评审，不在面板下游复刻 |

### 3.1 可能的本地复合组件（不进 `@cherrystudio/ui`）

- `AndroidPaneBar`：工具条 / 控制条外壳，组合半透明表面 + 分隔线 + 工具按钮插槽。
  - 为什么现有不够：`@cherrystudio/ui` 无通用 Toolbar 复合组件；`ImagePreviewToolbar`（`index.ts:125`）绑定图片预览域，不可复用；`PageHeader` / `PageSidePanel` 面向整页与导航区。
  - 边界：仅 android 目录内部使用；属性只透传 `children` 与 `placement="top" | "bottom"`，不向外导出。

---

## 4. 关键代码骨架

### 4.1 毛玻璃工具条容器（本地变量 + 语义类名）

```tsx
// AndroidEmulatorPane.tsx（骨架，仅展示外壳类名组合；按钮/Tooltip 结构保持现状）
import { cn } from '@cherrystudio/ui/lib/utils'

// 顶部工具条：半透明 card 表面 + 轻模糊，作为 flex 兄弟层，不与视频区相交
<div
  data-ui="android-emulator.toolbar"
  className={cn(
    'android-bar flex shrink-0 items-center gap-1.5 border-border-subtle border-b px-2.5 py-1.5'
  )}>
  {/* Smartphone 图标 + Select + Popover + 一组 Tooltip/Button，结构不变 */}
</div>

// 底部控制条：同一表面变体，placement=bottom 只换分隔线方向
<div
  data-ui="android-emulator.controls"
  className="android-bar android-bar--bottom shrink-0 space-y-1.5 border-border-subtle border-t bg-card px-2.5 py-2">
  {/* 文本输入行 + 导航键/音量行，结构不变 */}
</div>
```

```css
/* android-pane.css（owner-local；值全部引用语义 token，不写死色值） */
:root {
  --android-bar-bg: color-mix(in srgb, var(--card) 78%, transparent);
  --android-bar-blur: blur(8px) saturate(1.1);
  --android-chip-bg: color-mix(in srgb, var(--card) 85%, transparent);
  --android-chip-blur: blur(4px);
  --android-ease-out: cubic-bezier(0.32, 0.72, 0, 1);
  --android-ease-in: cubic-bezier(0.4, 0, 1, 1);
  --android-duration-sheet: 220ms;
  --android-duration-quick: 150ms;
}

.android-bar {
  background: var(--android-bar-bg);
  backdrop-filter: var(--android-bar-blur);
  -webkit-backdrop-filter: var(--android-bar-blur);
}

.android-chip {
  background: var(--android-chip-bg);
  backdrop-filter: var(--android-chip-blur);
  -webkit-backdrop-filter: var(--android-chip-blur);
}

@media (prefers-reduced-motion: reduce) {
  .android-sheet,
  .android-chip {
    transition: none;
  }
}
```

### 4.2 视频层隔离（canvas 独立合成层，禁止祖先毛玻璃压帧）

```tsx
{/* AndroidEmulatorPane.tsx:882-889 —— 仅调整 className；ref/aria-hidden/pointer-events-none 保持 */}
<canvas
  ref={video.canvasRef}
  aria-hidden
  data-ui="android-emulator.screen-video"
  className={cn(
    // 独立合成层：布局/绘制自包含，不与父层互相触发重算
    'pointer-events-none absolute inset-0 h-full w-full rounded-lg object-contain',
    'contain-layout contain-paint transform-gpu backface-hidden will-change-transform',
    // 显式关闭该层及其祖先链上可能继承的模糊/阴影动画
    '[backdrop-filter:none]',
    video.mode === 'video' ? '' : 'hidden'
  )}
/>

{/* 命中层 img 保持现有契约：视频态 opacity-0，绝不改 visibility:hidden（:872-874 注释） */}
<img
  ref={surfaceRef}
  role="application"
  aria-label={/* 现有 i18n */ ''}
  className="cursor-crosshair select-none rounded-lg ring-1 ring-inset ring-border-subtle bg-card object-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
  /* ...事件绑定保持不变 */
/>
```

隔离规则（落地评审逐条核对）：

1. 毛玻璃元素（`.android-bar` / `.android-chip`）与视频矩形**不相交**：工具条/控制条是 flex 堆叠兄弟，抽屉在控制条之下；浮层 chip 若叠在视频上，只允许 `--android-chip-blur` 4px，且数量受控。
2. 视频祖先链上不出现 `backdrop-filter`、不做阴影/描边动画；`contain-paint` 裁剪溢出绘制。
3. 解码直写 canvas（`useAndroidVideoSurface.ts:59-73,136-186`）不经过 React state；外壳改动不得为画面分支引入逐帧 setState。
4. `will-change-transform` 只加在 canvas 与有位移动画的抽屉上，不在静态卡片上滥用（避免长期占用合成层内存）。

---

## 5. 复用与依赖（`@cherrystudio/ui` 实际导出对照）

> 导出清单核对自 `packages/ui/src/components/index.ts` 与各组件源文件。

| 面板需求 | 已有导出（真实名称） | 现状 | 结论 |
|---|---|---|---|
| 工具/危险/幽灵/选中按钮 | `Button`（variant: `default` `destructive` `outline` `secondary` `emphasis` `ghost` `link`；size: `default` `sm` `lg` `icon` `icon-sm` `icon-lg` `icon-navbar`，`button.tsx:19-43`） | 已复用 | 保留；不本地造按钮 |
| 图标提示 | `Tooltip`（`content` / `delay`，`index.ts:28-37`） | 已复用 | 保留 |
| 远程连接浮层 | `Popover` `PopoverContent` `PopoverTrigger` | 已复用 | 保留 |
| 设备 / GPU / 相机 / 网络选择 | `Select` `SelectTrigger` `SelectContent` `SelectItem` `SelectValue` | 已复用 | 保留 |
| 文本 / 网址输入 | `Input`；复合 `SearchInput`（`composites/search-input`，含 `onClear`/`clearLabel`） | `Input` 已复用；搜索框手写 | P1 搜索框换 `SearchInput`，其余输入保留 `Input` |
| 徽章 | `Badge` | 已复用 | 保留，字号收敛 |
| 进度 / 加载 / 骨架 | `Progress`、`Spinner`、`Skeleton` | `Progress`/`Spinner` 已用；`Skeleton` 未用 | 占位态可补 `Skeleton` 行 |
| 空状态 | `EmptyState`（`illustration` / `icon` / `title` / `description` / `actionLabel` / `secondaryLabel` / `compact`） | 手写 | P1 应用到 AppsDrawer 空列表与无设备占位 |
| 抽屉滚动 | `ScrollArea` | 两个抽屉已复用 | 保留 |
| 分段选择（用户/系统、三个工具页） | `SegmentedControl`（`options` `value` `onValueChange` `size="sm" | "default"`） | 两处手写 | P1 替换；保留现有键盘可达性 |
| 电量滑杆 | `Slider`（`slider.tsx:252`，Radix 原语） | 原生 `<input type="range">` | P1 替换 |
| 分隔线 | `Divider`、`Separator`（`index.ts:9`、`separator` 导出） | 用 `divide-border-subtle` | 行分隔保留；跨区 hairline 可评估 `Divider` |
| 布局容器 | `Box` `Center` `ColFlex` `Flex` `RowFlex` `SpaceBetweenRowFlex`（`index.ts:68`） | 手写 flex | 窄宽对齐时可选用，不强制 |
| 状态点 / 在线指示 | `IndicatorLight` | 未用 | P2 录制 / 推流 / 在线状态可换 |
| 圆形图标按钮封装 | `ImageToolButton`（memo + Tooltip + 圆形 Button） | 未用 | 备选；语义绑定图片预览，不强行套用 |
| 菜单行 | `MenuList` `MenuItem` `MenuDivider` | 未用 | P2 行内溢出菜单备选（替代拥挤的 5 个图标按钮） |
| 开关 / 复选 / 单选 | `Switch`、`Checkbox`、`RadioGroup` | 未用 | 按需复用，不新写 |
| 抽屉 / 模态 | `Drawer`（vaul，fixed 全屏/侧滑 + overlay，`drawer.tsx:9-93`）；`Dialog` | 当前为内嵌堆叠面板 | **不复用**：现有抽屉是右列内 flex 堆叠，`Drawer` 是 portal 全屏浮层，交互模型不同；升级为真侧滑抽屉列为 P2 独立评审 |
| Sheet 组件 | 无导出（`index.ts` 无 Sheet） | — | 不新写本地 Sheet；内嵌面板继续用卡片层表达 |
| 通用工具栏 | 无；`ImagePreviewToolbar` 绑定图片预览域 | — | 本地 `AndroidPaneBar`（§3.1），不进共享包 |
| 动画库 | `motion/react` 已随 `spinner`/`toast`/`page-side-panel` 在 bundle | 面板未引用 | 不新增依赖；外壳用 CSS transition |

**依赖结论**：零新增 npm 依赖；零共享包导出变更；本地仅可能新增一个 android 目录内复合外壳。

---

## 6. 风险与回滚

### 6.1 合成层与视频性能

- **风险**：`backdrop-filter` 会为元素创建离屏合成层；若毛玻璃祖先与实时 canvas 相交，每一帧解码都可能触发背景重算，掉帧。
- **控制**：§4.2 隔离规则；玻璃层不压视频矩形；canvas `contain-layout contain-paint transform-gpu will-change-transform`；抽屉/工具条不加动画阴影；滚动容器（`ScrollArea`）内部不嵌套模糊。
- **度量**：直播态（目标 47.6fps）下主线程长任务 < 50ms；`canvas.dataset.decodedFrames`（`useAndroidVideoSurface.ts:69,172`）增长不中断；DevTools Layers 面板中视频层独立、无祖先模糊层。

### 6.2 滚动与布局性能

- **风险**：抽屉固定 `h-64` + 内部 `ScrollArea`；若在滚动行上使用半透明背景、大圆角动画或 `will-change`，滚动掉帧。
- **控制**：行表面纯色；过渡只走 `color/background-color/opacity`；`will-change` 不落在滚动行；抽屉高度集中到 `--android-drawer-height` 单一变量。

### 6.3 打包体积

- **风险**：引入新组件库或动画库增大 renderer 包体。
- **控制**：本方案全部为已有 token / Tailwind 类名 / 已有共享组件；`motion` 不新增引用；无新依赖。CSS 增量约 70 行本地样式。

### 6.4 暗色对比度

- **风险**：`bg-card/85`、`bg-background/60`、`bg-background/15` 等半透明叠在深色 surface 上对比不足；11px 弱文本在暗色下发灰。
- **控制**：正文/控件前景用 `foreground` / `muted-foreground`；`foreground-tertiary` 只给元数据；不削弱前景语义色（DESIGN.md §3：前景用实色角色，不靠 opacity 降语义）；暗色下逐一对 §1 列出的 chip、徽章、路径行做对比度复核（正文 ≥ 4.5:1，大字/图标 ≥ 3:1）。

### 6.5 测试契约与回滚

- **必须保留**：`data-ui="android-emulator.pane"`、`.screen-frame`、`.screen-video`、`.toolbox-drawer`、`.apps-drawer`、`.gaming-overlay` 钩子；现有测试 `AndroidEmulatorPane.test.tsx:208` 以 `[data-ui="android-emulator.pane"] > div:nth-child(3)` 定位视口——**新增包装层只能放在条件分支内或最外层，不得改变无条件渲染节点的先后顺序**。
- **必须保留**：`img` 命中层与 `opacity-0` 淡出模式；`role="application"`、`sr-only` 键盘提示、`aria-pressed`、`role="tab"/"tabpanel"` 语义。
- **回滚路径**：所有视觉改动为类名替换 + 一个本地 CSS 文件；回滚 = 还原 TSX 类名并删除 `android-pane.css`，不动 hook、IPC、状态与输入逻辑。若共享组件替换（SegmentedControl/Slider/SearchInput）出回归，单独回退该控件到现状手写实现，不影响其余外壳改动。
- **治理红线**：不把 `--android-*` 提升为共享 product token；不硬编码 hex/rgb/oklch；不新增 `dark:` 色板分支；不改生成的 `theme.css`。

---

## 7. 验收标准

### 7.1 截图对比点（浅色 / 深色 × 宽度 320 / 400 / 480 px）

1. 无 ADB 环境态（`environment?.adbPath` 为空，`AndroidEmulatorPane.tsx:654`）。
2. 离线 / 未授权占位态（`offline` / `unauthorized`，`:427-438`）。
3. 在线视频态：屏幕框、浮层手柄、底部控制条、游戏覆盖层 chip。
4. 应用抽屉开合、工具箱抽屉三页（gaming / hardware / media）。
5. APK 拖拽悬置覆盖层。
6. 窄宽 320px：工具条不折行溢出，抽屉头部工具按钮可换行且不遮挡搜索框。

### 7.2 E2E / 单测断言

- 既有 `AndroidEmulatorPane.test.tsx` 全部通过；设备选择、文本发送、导航键、AI 控制停止、应用启动/清数据/信息/卸载、URL 安装、宏运行、媒体保存、音量键、比例切换、未授权/离线文案、存储警告等用例行为不变。
- DOM 断言：
  - `[data-ui="android-emulator.screen-video"]` 存在，`aria-hidden`，`pointer-events-none`；
  - 视频态命中 `<img>` 带 `opacity-0`（非 `visibility:hidden`）；
  - 抽屉 `role="tab"` / `role="tabpanel"` 关联关系保留；开关按钮 `aria-pressed` 保留；
  - 键盘 Tab 可到达屏幕框与所有图标按钮，`focus-visible` 环可见且颜色解析到 `--ring`。

### 7.3 可量化样式检查

| 检查项 | 标准 | 检查方式 |
|---|---|---|
| 颜色字面量 | 新增类名/样式无 hex、rgb、rgba、oklch 写死；无 `--color-*` 消费 | lint / 代码评审 + `theme:check` |
| 焦点环颜色 | 计算值来源于 `var(--ring)`，非 `primary/60` 本地比例 | DevTools computed style 抽样 |
| 视频层隔离 | canvas computed：`contain: layout paint`、`will-change: transform`、合成层独立；祖先链 `backdrop-filter: none` | DevTools Layers / computed style |
| 视频区模糊层数 | 与视频矩形相交的元素中 `backdrop-filter` 数量为 0（chip 除外且 ≤4px） | 样式遍历 |
| 对比度 | 正文 ≥ 4.5:1，大字/图标 ≥ 3:1，浅色/深色双模式 | 对比度工具抽样 chip、徽章、路径行、空状态 |
| 圆角归属 | 屏幕框 10px、抽屉 14px、卡片 10px、控件 8px、chip 全圆角 | computed `border-radius` 抽样 |
| 动效降级 | 开启 `prefers-reduced-motion` 后无过渡/位移动画 | 仿真媒体查询 + 渲染检查 |
| 帧率 | 直播态相对改动前无掉帧回归；长任务 < 50ms | Performance 录制对比 |

---

## 8. 工作量与优先级

| 优先级 | 范围 | 估算 | 说明 |
|---|---|---|---|
| **P0** | token/表面层级归位；hairline inset ring 替换真实外框；焦点环改 `ring-ring`；canvas 合成层隔离；本地 CSS 变量骨架；保留测试契约 | 1.5 – 2 人日 | 不改交互、不换控件；先落地视觉基线与性能隔离，可独立验收回滚 |
| **P1** | 工具条/控制条/chip 毛玻璃与表面质感；§2.7 动效表落地（含 reduced-motion）；两处手写分段换 `SegmentedControl`；原生 range 换 `Slider`；搜索框换 `SearchInput`；空状态换 `EmptyState`；字号/圆角统一；窄宽对齐 | 2 – 2.5 人日 | 依赖 P0 的表面变量；控件替换需核对共享组件 API 与键盘行为 |
| **P2** | 抽屉是否升级为共享 `Drawer`/侧滑 sheet 的独立评审；行内溢出菜单（`MenuList`）替代拥挤图标组；`IndicatorLight` 状态点；连续圆角 squircle 预研；可选噪声纹理（默认关闭） | 1 – 1.5 人日 | 大多为评审/备选项，不阻塞 P0/P1 验收 |

**合计：4.5 – 6 人日**（不含共享组件 API 改进；若 SegmentedControl/Slider 暴露不足，上游改造工作量另计）。
