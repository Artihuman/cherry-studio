# Agent Note: Agent 产物面板画布内核

Status: proposed

[English](2026-12-06-artifact-pane-canvas-core.md) | 中文

## 问题

Cherry Studio 的 Agent 产物面板已经能预览文本、图片、文档、代码和实时 HTML，但没有可编辑的视觉工作区来组织内容。用户和 Agent 无法通过同一套文件流程创建一个可持久保存的文本与图形文档。Opentu 证明了以画布为中心的交互模型，但若导入它的 Web/PWA 外壳、模型路由、Service Worker 和品牌，会复制 Cherry Studio 已有的职责，并引入无关基础设施。

## 提案

为带版本的 `.canvas.json` 文件增加延迟加载的画布编辑器，并提供三个入口：独立画布页、Agent 产物面板和 Agent 工具。第一层只实现边界明确的少量基础元素：

- 从产物面板在当前工作区中新建画布。
- 添加并选中矩形、文本、流程图节点、思维导图节点、连接线、图片、音频、视频、画框和 SVG。
- 拖动已选中元素。
- 通过有向或普通连接线连接两个图节点。
- 通过紧凑属性面板编辑矩形/节点尺寸和文本内容。
- 使用键盘或工具栏删除已选中元素。
- 通过现有的 `FileEditSessionManager` 保存完整文档，因此冲突处理、自动保存、刷新、恢复和文件观察继续由现有文件编辑体系负责。
- 使用严格的 `schemaVersion: 1` JSON 文档，包含稳定元素 ID、画布尺寸、元素几何信息和文本。无效文档仍作为纯文本保留，绝不进入可视化编辑器。
- 通过 Cherry Studio 的共享 UI 原语和语义设计 token 渲染。组件不包含 Opentu 品牌、素材、模型调用、凭据、Service Worker、插件运行时或云服务依赖。
- 通过类型化 IpcApi 提供 create/open/apply-patch，并提供 Agent 内置工具。读取/打开不需要写入确认；创建/补丁必须审批。Agent 对话修改使用结构化操作、可信 Agent 会话工作区和 revision CAS；模型不会获得任意文件系统路径权限。
- 工作区 `.canvas.json` 文件是唯一可编辑权威。SQLite `canvas` 表只镜像身份和可查询元数据（`workspaceId`、相对路径、revision、内容哈希、元素数、时间），不保存可编辑几何。文件已提交但索引写入失败时会显式返回 `mirrorPending`；随后打开或文件编辑提交会修复。
- 只在文件写入提交后广播 `canvas.changed`。每个画布入口订阅该类型化事件并刷新文件会话或 DataApi 镜像；漏掉事件时，重新打开文件或 refetch 索引即可恢复。
- 独立画布页可作为内部浏览器/Computer Use 目标。通用 UI 自动化可以操作该页面，但语义化创建/补丁仍必须使用已校验的画布命令，不得绕过 revision 或工作区检查。

Opentu 源码审查仅作为行为参考。实现会按照 Cherry Studio 的 TypeScript 和 Renderer 架构重新表达，不导入其应用外壳，也不复制品牌素材。若实质性复用了源代码算法，必须保留 MIT 声明，并注明 Copyright (c) 2025 ljquan。

PPT 导出、图像/视频/音频生成、任务队列、知识库集成、iframe 工具、协作和任意插件执行均不在本 Spec 内。图表继续通过画布中带类型的节点/连接线模型编辑；Mermaid 解析、自动布局和幻灯片转换仍不在范围内。

## 备选方案

- 整包移植 Opentu 的 `drawnix` 包：第一层拒绝，因为它带有独立画布模型、store、插件、依赖、生成素材和与 Cherry Studio 文件/UI 职责重叠的假设。
- 用 webview 托管 Opentu：拒绝，因为会形成第二套应用，把持久化与 Cherry 的文件恢复隔离，并留下不清晰的安全与更新责任。
- 把画布状态放进 Cache 或 Preference：拒绝，因为画布是工作区里的用户创建、持久化结构数据，所有权属于文件。
- 用 SVG 作为持久化源：拒绝，因为第一层需要稳定元素 ID 和带类型的几何；以后可由 JSON 权威数据导出 SVG。

## 验收标准

- AC1 — 在 Agent 产物面板选择「新建画布」后，会在当前工作区创建可写的 `.canvas.json` 文件并立即打开，文件仍在文件树中可见（验证：renderer、Electron；责任人：implementer）
- AC2 — 有效画布在可视化编辑器中支持矩形和文本的添加、选中、拖动、编辑和删除，几何更新保持确定性（验证：renderer；责任人：implementer）
- AC3 — 无效 JSON、未知 schema 版本和不支持的元素类型仍可作为原始文本访问而不使面板崩溃；用户修正文件后可重新作为画布打开（验证：renderer；责任人：implementer）
- AC4 — 画布编辑沿用现有文件编辑会话，遵守自动/手动保存偏好，关闭再打开后内容保留，并保留已有的外部修改冲突与恢复界面（验证：renderer、Electron；责任人：implementer）
- AC5 — 画布内核不引入模型供应商、凭据、网络、云服务、Opentu 品牌或第三方视觉素材路径（验证：源码审查；责任人：implementer）
- AC6 — 画布编辑器延迟加载；未打开画布时，产物面板不加载其模块（验证：unit、renderer；责任人：implementer）
- AC7 — 新增的所有用户可见文案都存在于全部 Renderer 语言包且无占位符（验证：i18n gate；责任人：implementer）
- AC8 — 定向 Renderer 测试、改动文件 lint/format、Node typecheck，以及 Electron 新建/编辑/重开场景通过（验证：renderer、unit、Electron；责任人：implementer）
- AC9 — 独立 `/app/canvas` 页面能列出已注册工作区与镜像画布、创建画布，并编辑与产物面板相同的文件权威（验证：renderer、Electron；责任人：implementer）
- AC10 — Agent canvas 工具只向 Agent 会话提供，从会话解析可信工作区；读取/打开无需写入确认，创建/补丁必须审批，且不接受任意工作区路径（验证：unit、Agent runtime；责任人：implementer）
- AC11 — UI 和 Agent patch 共用严格 operation schema 与 CAS；过期 revision 必须失败且不修改文件或镜像，已提交 patch 只发出一次 `canvas.changed`（验证：unit、IPC；责任人：implementer）
- AC12 — SQLite mirror 仅为派生读模型：不保存可编辑文档 body；索引失败时文件提交显式返回 `mirrorPending`，下一次打开或文件编辑提交会修复该行（验证：database、IPC；责任人：implementer）
- AC13 — Agent 修改画布后，另一个已打开的 Renderer 画布入口同步更新；漏掉事件后重新打开仍加载文件 revision（验证：Electron；责任人：implementer）
- AC14 — 通用浏览器/Computer Use 自动化仅针对内部画布页，且不存在第二条 Renderer→文件写入路径，也不能绕过画布命令校验（验证：源码审查、Electron；责任人：implementer）
- AC15 — 流程图和思维导图节点可在独立页面和产物面板中创建、连接、拖动、编辑、删除和重新打开（验证：renderer、Electron；责任人：implementer）
- AC16 — Agent patch 可添加、更新、重连、标注和删除节点/连接线；连接线端点必须是两个不同的现存节点，删除节点时同步删除关联连接线（验证：unit、IPC；责任人：implementer）
- AC17 — 用户可在独立页面或产物面板导入受支持的位图；文件会复制到当前工作区，在画布中显示，并支持移动、缩放、替代文本编辑、删除和重新打开（验证：renderer、Electron；责任人：implementer）
- AC18 — Agent 图片 patch 只接受可信工作区内的受支持相对图片路径；外部路径、越界、缺失或非图片路径会被拒绝且画布不变（验证：unit、IPC；责任人：implementer）
- AC19 — 用户可在独立页面或产物面板导入受支持的音频/视频，使用原生控件播放，并支持移动、缩放、标题编辑、删除和重新打开（验证：renderer、Electron；责任人：implementer）
- AC20 — Agent 音视频 patch 只接受可信工作区内的受支持相对媒体路径；外部路径、越界、缺失或类型错误路径会被拒绝且画布不变（验证：unit、IPC；责任人：implementer）
- AC21 — 用户可创建多个 16:9 画框、在画框间导航、随画框移动其关联内容、向当前画框直接添加内容、编辑标题并重新打开文档（验证：renderer、Electron；责任人：implementer）
- AC22 — 用户和 Agent 可添加工作区相对 SVG；Renderer 在显示前清除活动内容和外部引用；缺失或非图片引用会被拒绝且画布不变（验证：renderer、unit、IPC、Electron；责任人：implementer）

## 风险

- 自定义编辑器容易膨胀成第二套画布引擎。第一层刻意限制元素类型，并排除选区变换、自动图布局、撤销、协作和导入/导出。
- 拖动不能把每次指针移动都直接落盘。编辑器只更新文件会话草稿，由现有自动保存所有者控制持久化。
- JSON 校验必须在隐藏文件前失败关闭。原始文本回退保留可恢复性，但会把损坏内容暴露在代码编辑器中。
- 新画布是工作区文件，因此自动参与 Agent 的常规文件权限、备份、导出、删除和附件行为。
- 视觉交互需要真实 Electron 指针验证；组件测试只能证明状态转换，不能证明拖动手感、裁切或焦点表现。
- 文件与 SQLite 无法原子提交。因此本 Spec 明确文件为权威，并返回 `mirrorPending`；镜像失败绝不伪装成静默成功。
- 浏览器/Computer Use 自动化的语义保证弱于结构化 Agent patch。结构化命令仍是唯一权威写 API；UI 自动化只是视觉工作流回退，不是绕过校验的后门。
- 图连接线按节点身份保存，而不是按端口几何保存。移动节点会重新计算可见连线；复杂路由、边手柄和循环仍不在本层范围内。
- 图片元素引用已复制的工作区文件而不是内嵌字节。因此重命名或删除源文件会显示明确的不可用状态，直到修复画布引用。
- 音频与视频使用已复制的工作区相对文件和 Renderer 原生播放控件。播放状态是临时状态；画布只持久化身份、几何和标题。
- 画框是持久化的画布元素，而不是第二套幻灯片文件格式。导航只改变 SVG viewBox；移动画框会移动关联元素，删除画框则把其中内容保留在主画布上。
- SVG 源仍是工作区文件。显示前由 DOMPurify 移除脚本、外部内容、动画和外部引用；SVG 内容不会以原始 DOM 插入，也不会原样发送到 Renderer URL。
