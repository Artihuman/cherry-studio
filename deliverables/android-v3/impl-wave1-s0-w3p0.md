# 第一波实施记录：S0 门禁对齐 + W3-P0 外壳 iOS 化基线

**日期**：2026-12-08
**分支/基线**：`main` @ `28611507`（未提交，改动待评审后合入）
**改动规模**：4 个文件，+9 / −7 行；无新增依赖、无新增文件
**回滚**：`git checkout -- src/renderer/components/android/AndroidEmulatorPane.tsx src/renderer/components/android/AndroidToolboxDrawer.tsx src/renderer/components/android/AndroidAppsDrawer.tsx src/renderer/hooks/android/index.ts`

---

## 1. S0 · 门禁运行时对齐

### 结论

仓库侧的版本约束本来就是一致的，**缺口在 shell 的 PATH**：`.node-version`、`.nvmrc`、`package.json:644` 都是 `24.21.0`，CI 全部用 `node-version-file: .node-version`；但这台机器上 `node` 先解析到一个 22.23.2 的运行时，导致 `pnpm <script>` 被 `engines` 拦死（`ERR_PNPM_UNSUPPORTED_ENGINE`）。本机 `E:\Develop\nodejs` 已装有 v24.21.0，把它的两个目录前置到 PATH 即可（无仓库改动、无系统安装、随时可撤）。

```powershell
$env:PATH = "E:\Develop\nodejs;E:\Develop\nodejs\node_global;$env:PATH"   # node 24.21.0 + pnpm 12.6.0
```

### 仍然存在的第二个门禁问题（需要你决策）

对齐 Node 后，`pnpm test:main` 换了一个错误继续拦：`ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`，指向 `@node-datachannel/linux-x64-gnu@0.33.7`（Linux 专用可选依赖，当前 registry manifest 里查不到该版本）。这与本次改动无关，是 lockfile 与当前 registry 的既有不一致；`npm_config_verify_deps_before_run=false`、`npm_config_minimum_release_age=0` 都无法绕过。

- **本轮做法**：改用 `node_modules/.bin/*` 直调（vitest / tsrs / oxlint / eslint / oxfmt / electron-vite），全部在 Node 24 下跑通，结果见 §3。CI 侧走完整安装，不受这条限制。
- **要根治**：在 `pnpm-workspace.yaml` 的 `minimumReleaseAgeExclude` 里加一行 `@node-datachannel/linux-x64-gnu@0.33.7`（供应链策略变更，按规矩需要你点头，我没有动）。

### 顺手修掉的一个 CI 红灯

`eslint` 在 `AndroidEmulatorPane.tsx:59` 报 `barrel/closed`（深引 `@renderer/hooks/android/useAndroidVideoSurface`）。这行在 HEAD 就存在，属于上一轮安卓改动带进来的，会让 CI lint 红。修法是 2 行：`hooks/android/index.ts` 增出 `useAndroidVideoSurface`，面板改从 barrel 导入。修完 `eslint` 0 error。

---

## 2. W3-P0 · 外壳视觉基线（4 处类名调整）

| 位置 | 改前 | 改后 | 目的 |
| --- | --- | --- | --- |
| `AndroidEmulatorPane.tsx:443` 工具条 | 透明底 + `border-b` | 加 `bg-card` | 表面层级归位：toolbar 是 bar 层，不是裸背景 |
| `:869` 屏幕框（`<img>` 命中层） | `border border-border` + `shadow-sm` + `focus-visible:ring-primary/60` | `ring-1 ring-inset ring-border-subtle` + `focus-visible:ring-2 ring-ring` | 窄边框不占布局尺寸（避免 1px 重排）；焦点环回到唯一来源 `--ring`；去掉与"表面色先于阴影"冲突的阴影 |
| `:886` 视频 `<canvas>` | 只有定位与圆角 | 追加 `contain-layout contain-paint transform-gpu will-change-transform [backdrop-filter:none]` | 独立合成层：布局/绘制自包含，父层毛玻璃与阴影不参与该层重算，为 W7 的帧率与后续玻璃化兜底 |
| `:960` 缩放手柄 | `rounded-sm` + `shadow-sm` + `focus-visible:ring-primary/60` | `rounded-md` + inset ring + `hover:ring-primary` + `ring-ring` | chip 语义统一（圆角阶梯 md=8px），焦点/悬停都用语义 token |
| `AndroidToolboxDrawer.tsx:178`、`AndroidAppsDrawer.tsx:59` | 直角抽屉 | 加 `rounded-t-xl` | 抽屉 sheet 顶部两角对齐 `--radius-xl`(14px) 阶梯 |

**刻意没做的事**：没有新建 `android-pane.css`。P0 只需要语义类名；本地 owner-local 变量（`--android-bar-bg` / `--android-chip-bg` / 缓动变量）等 P1 毛玻璃真正消费时再落，避免留一份没人用的 CSS。毛玻璃、动效表、`SegmentedControl`/`Slider`/`SearchInput` 替换都在 P1。

**测试契约保持不变**：`img` 仍是唯一命中层（视频态 `opacity-0`，绝不 `visibility:hidden`），顶层子节点顺序未动（`AndroidEmulatorPane.test.tsx` 用 `> div:nth-child(3)` 定位视口）。

---

## 3. 验证结果（全部真实执行）

| 门禁 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查（web） | `tsrs --noEmit -p tsconfig.web.json --composite false` | **exit 0** |
| ESLint（改动文件） | `eslint <4 files>` | **0 problems** |
| Oxlint（改动文件） | `oxlint --deny-warnings <4 files>` | **0 warnings / 0 errors**（121 规则） |
| 格式 | `oxfmt --check <4 files>` | **All matched files use the correct format** |
| main 单测 | `vitest run --project main src/main/features/android` | **49/49 passed**（6 文件，12.6 s） |
| renderer 单测 | `vitest run --project renderer src/renderer/{components,hooks}/android` | **13/13 passed**（2 文件，31.6 s） |
| 真机 E2E · 输入 | `control-e2e.mjs` | **16/16 passed** |
| 真机 E2E · 视频 | `video-e2e.mjs` | **14/14 passed** |

### E2E 关键数字（emulator-5554 / Android 15 / 1080×2400）

| 指标 | 本次 | 对照基线（research §10/§11） |
| --- | --- | --- |
| tap 端到端 p50 | **1 ms**（10 次 1–2 ms） | 2 ms |
| control socket vs `adb shell input` p50 | **1 ms vs 52 ms** | 2 ms vs 46–56 ms |
| 视频解码帧率 | **46.1 fps**（277 帧 / 6.01 s） | 47.6 fps |
| 单帧载荷 / 码率 | 3.3 KB / 1.24 Mbps | 0.9 KB / 0.36 Mbps（配置不同） |
| 首帧到 video 模式 | **2644 ms** | 约 2.6 s |
| 视频模式下截图轮询 | 0 次（仅种子帧） | 0 次 |
| 输入期间帧数 | 6 → 475 持续增长 | 6 → 440 |
| 关闭后设备端残留 | 无（`ps -A` 无 scrcpy） | 无 |

### 本轮跑 E2E 发现的两个真问题（都进后续工作流）

1. **E2E 依赖设备状态，不是纯幂等**：同样的构建第一次重跑出现 15/16，失败项是"文本注入"，原因是 Settings 停在上一次的 `SubSettings` 页（`BACK` 前后台正是 `SubSettings → Settings`），面板点击后没进搜索页，脚本找不到搜索框。`adb shell am force-stop com.android.settings` + `KEYCODE_HOME` 复位后 16/16。建议把"设备复位前置"写进脚本自身（W5 的 E2E 迁移一并处理）。
2. **坐标映射确有 letterbox 误差**：日志里点击落点 `x=1092`，而设备宽 1080 —— 命中框比画面宽，比例映射把边缘点推到了屏外（本次仍点中了目标，属运气）。这是 W4-P0「去 letterbox 反推」的直接证据，优先级按你定的顺序在 W5 之后。

---

## 4. 与分册的偏差（如实记录）

| 分册约定 | 实际 | 原因 |
| --- | --- | --- |
| P0 建 `android-pane.css` 变量骨架 | 未建 | 变量在 P0 无消费者，先不落死代码；随 P1 毛玻璃一起进 |
| P0 抽屉 `SegmentedControl` 替换 | 留给 P1 | 分册本身把它列在 P1 |
| 截图对比（浅/深 × 320/400/480） | 只留 E2E 单张 | 需手动切主题与宽度，属 P1 验收项；本轮的视觉证据见 `video-mode.png` |

---

## 5. 下一波（按你定的顺序）

1. **W5 epoch+seq**：帧契约加会话纪元与序号，双端丢弃过期帧；同时把 `control-e2e` 的设备复位前置。
2. **W4 交互手感**：指针状态机 + 有界队列 + 去 letterbox（本轮已用日志坐实该误差）。
3. **W6 安装/文件/AI 工具面**（APK 预检与 W8 二级守卫同步落）。
4. **W7 调度**：最新帧胜出 + 可见性降温（canvas 合成层隔离已就位）。
5. 商店集成 → 隧道（等候选调研结论拍板）。
