# R1 开源应用商店候选调研（Android 面板）

> 范围：只为 Cherry Studio Android 面板做**调研与文档**，不修改任何既有代码、不做自研商店客户端。
> 查询日期：**2026-12-08（Asia/Shanghai）**。所有 stars、日期、体积、许可证均来自下文标注的 API / 仓库页面；取不到的项写「未核实」，不做估算填充。
> 宿主背景：Cherry Studio 为 Electron 桌面端（AGPL-3.0），Android 面板经 adb 驱动本机 AVD（Android 15，1080×2400）与真机；面板已具备拖拽 APK 安装（`adb install -r`）、远端 URL 下载安装（`installApkFromUrlDirect`）、包列表/启动/停止/卸载、截图录屏与宏。
> 既定决策（不可违背）：不做自研商店客户端；可考虑内置开源商店源码；**不代理 Google Play**；**不内置破解/付费绕过**。

---

## 0. 结论与推荐

### 0.1 一句话结论

**推荐集成方式 B：不内置任何商店客户端 APK，只复用 F-Droid 官方仓库的 `index-v2.json` 索引，自绘极简列表；列表选定后由面板现有链路下载 APK 并走 `adb install -r` 安装。**

设备侧兜底客户端若必须装一个：**主选 Neo Store**，备选 Droid-ify（注意其作者已公告 2026 年内停更）。**Obtainium 不适合做目录型商店**，仅适合「按上游 release 跟踪单个应用更新」的次要场景。**Aurora Store 排除**（代理 Google Play、涉及账号与设备数据上报，详见 §3.5）。

### 0.2 为什么是「F-Droid 索引 + 自绘列表」最适配本面板

面板的三个目标约束是 **adb 驱动 / 无人值守倾向 / 自绘列表**，对照下来：

1. **自绘列表**：F-Droid `index-v2.json` 是单文件全量索引，字段覆盖应用名、多语言简介、图标、版本名/版本号、APK 文件名、**sha256 校验值**、体积、minSdk、分类、反特性标注，足够画一个极简列表；不需要把任何商店 UI 代码拉进宿主。
2. **无人值守倾向**：列表选定后的下载与安装走面板**现有 adb 链路**（`installApkFromUrlDirect` → `adb install -r`），不依赖设备上客户端内的安装器弹窗。需要如实说明：**Android 普通安装流程本身有用户确认环节**；`adb shell pm install` / `adb install` 在 shell 权限下可绕过安装器确认，root/Shizuku 是设备侧另一条静默路径，但普通第三方客户端内的 Session Installer 仍会弹确认（§4.1）。
3. **adb 驱动**：索引方案下面板直接 HTTP 取 JSON、取 APK，再用 adb 安装，链路最短；客户端方案还需要先侧载客户端、再用 intent 唤起详情页，多一层设备侧状态。
4. **法务与体积**：索引数据不是 copyleft 代码，宿主 AGPL-3.0 包内不引入 GPL 客户端源码；也不需要为商店客户端付出 5.7–88.6 MiB 的随包体积（§2 表）。

### 0.3 客户端兜底排序（仅当确需在设备上装一个可浏览的商店）

| 排序 | 候选 | 一句话理由 | 主要保留风险 |
| --- | --- | --- | --- |
| 主选 | **Neo Store** | 近 6 个月活跃（pushed 2026-12-06，release 2026-10-23）；APK 仅 5.70 MiB；F-Droid 系 intent 齐全；Kotlin 单体 | minSdk 26（Android 8.0+）；GPL-3.0 vendor 需履行分发义务 |
| 备选 | **Droid-ify** | 同样轻量（5.72 MiB）、intent 齐全、minSdk 23 兼容面更广 | **作者 README 公告 2026 年内停更，可能延至 2027 Q1**；GitHub 仅为 Codeberg 镜像 |
| 次场景 | **Obtainium** | 上游 release 直装、deep link 完善、星标最多 | 无静态目录索引；APK 体积大（arm64 32.51 MiB / universal 88.63 MiB）；内置支持若干非自由第三方源，需在配置层面收口 |
| 排除 | **Aurora Store** | — | 代理 Google Play；账号体系；设备/应用列表上报 Google；违反 Google Play ToS 风险 |

### 0.4 硬性筛选条件命中一览（详见 §2、§3）

| 条件 | F-Droid 官方客户端 | Droid-ify | Neo Store | Obtainium | Aurora Store |
| --- | --- | --- | --- | --- | --- |
| 开源许可证可随 AGPL-3.0 分发 | ✅ GPL-3.0 | ✅ GPL-3.0 | ✅ GPL-3.0 | ✅ GPL-3.0 | ✅ GPL-3.0（但用途排除） |
| 不依赖 Google Play 账号、不代理 Play | ✅ | ✅ | ✅ | ✅ | ❌ 代理 Play，账号体系 |
| 可被 adb / intent 驱动 | ✅ | ✅ | ✅ | ✅ | ✅（但用途排除） |
| 提供可复用索引 API 供自绘列表 | ⚠️ 自身不产出索引；消费 F-Droid 仓库索引 | ⚠️ 同左 | ⚠️ 同左 | ❌ 无静态目录索引；配置目录无 APK/哈希字段 | ❌ 无公开可复用索引 |
| 近 6 个月有维护 | ✅ 提交活跃，稳定 release 偏旧 | ⚠️ 提交活跃但项目停更公告 | ✅ 活跃 | ✅ 活跃 | ✅ 活跃（但排除） |

---

## 1. 筛选条件与判定方法

### 1.1 硬性条件（来自任务定义）

1. **开源且许可证允许随 AGPL-3.0 应用分发/内置**：接受 GPL-3.0、Apache-2.0、MIT 等；GPL-3.0 与 AGPL-3.0 兼容，但 vendor 时须写清分发义务（§5.1）。许可证以仓库 `LICENSE` / `COPYING` 文件原文为准，API 的 SPDX 标识仅作旁证。
2. **不依赖 Google Play 账号、不代理 Play 商店**。
3. **可被 adb 或 intent/deep link 驱动**：至少支持 `adb install`、intent 打开应用详情页、一键下载安装；能无人值守更好，但须如实说明 Android 安装确认限制。
4. **提供可复用索引 API**（`index-v1.json` / `index-v2.json` 之类），支撑「只取索引、自绘极简列表」；字段至少核对：应用名、图标、版本、下载地址、校验值。
5. **记录 release APK 体积与最近 6 个月维护活跃度**。

### 1.2 判定方法与数据口径

- **仓库元数据**：GitHub 走 `api.github.com/repos/{owner}/{repo}`（`stargazers_count`、`license.spdx_id`、`pushed_at`、`archived`）；GitLab 走 `gitlab.com/api/v4/projects/{path}`（`star_count`、`last_activity_at`）。
- **Release 与 APK 体积**：GitHub `/releases/latest` 的 asset `size`（字节）；GitLab release 链接 HEAD 取 `Content-Length`；体积同时给字节与 MiB（1 MiB = 1024² 字节）。
- **包名 / minSdk**：读仓库 `build.gradle(.kts)` 的 `applicationId` 与 `minSdk`；包名以 release flavor 后缀后的实际安装包名为准。
- **intent / deep link**：读 `AndroidManifest.xml` 注册的 `intent-filter`（scheme/host/pathPattern）；Obtainium 补充核对官方 Wiki deep link 文档。
- **维护活跃度**：以 `pushed_at`、最新 release 日期、`since=2026-06-08` 的 commits 首页条数（满 100 记为「≥100 次」，未翻页统计精确总数）三者合看；停更公告以 README 原文为准。
- **索引字段**：对照 F-Droid `index-v2.json` 官方文档与 fdroidserver 测试 fixture 核对字段；Obtainium 目录核对其站点仓库内按应用拆分的 JSON 配置。
- **未实测项**：所有 intent 唤起、安装确认行为均**未在 AVD/真机上实测**，结论基于 manifest 注册与上游文档，已在 §6 标注。

### 1.3 Android 安装确认限制（如实说明）

- 普通第三方应用通过 Package Installer 安装 APK 时，系统会弹出安装确认界面；这是 Android 平台行为，不是商店客户端可单独消除的。
- 可绕过确认的路径：① adb/shell 权限下 `adb install` / `pm install`（面板现有链路）；② 设备 root；③ Shizuku/特权安装。客户端自身若接入 Root/Shizuku 安装方式，可在具备对应环境时静默安装。
- 本次调研未在设备上验证各客户端在 Android 15 上的实际弹窗行为（§6）。

---

## 2. 候选对比表

> 查询日期 2026-12-08。体积为最新 release 的 release APK；「—」表示不适用，「未核实」表示本次未取到可信数据。

| 候选 | 仓库（完整 URL） | 许可证（LICENSE 文件） | Stars | 最新 release（版本 / 日期） | APK 体积 | 包名 | minSdk | 需 Google 账号 / 代理 Play | 索引 API | intent / deep link（manifest 核实） | 近 6 个月活跃度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F-Droid 官方客户端 | https://gitlab.com/fdroid/fdroidclient | GNU General Public License v3.0（GPL-3.0） | 2708（GitLab star_count） | 1.23.2 / 2026-02-18 | 12,426,276 B ≈ **11.85 MiB** | `org.fdroid.fdroid`（applicationId `org.fdroid` + release 后缀 `.fdroid`） | 24（Android 7.0） | 否 / 否 | 自身不产出目录索引；消费 F-Droid 仓库 `index-v2.json` | `market://details?id=<pkg>`；`https://f-droid.org/packages/<pkg>`（App Link）；`fdroidrepos://` 加仓库 | 提交活跃（since 2026-06-08 ≥100），`last_activity` 2026-12-07；但稳定 release 为 2026-02-18，已约 9.5 个月未发版 |
| Droid-ify | https://github.com/Droid-ify/client （Codeberg 镜像：https://codeberg.org/droidify/client ） | GNU General Public License v3.0（GPL-3.0） | 7871 | v0.7.8 / 2026-09-12 | 5,997,579 B ≈ **5.72 MiB**（universal） | `com.looker.droidify` | 23（Android 6.0） | 否 / 否 | 自身不产出目录索引；消费 F-Droid 兼容仓库索引 | `fdroid.app://details?id=<pkg>`；`market://details?id=<pkg>`；`market://search?q=`；`https://f-droid.org/packages/<pkg>`；`fdroidrepo(s)://` 加仓库 | 提交活跃（≥100），`pushed_at` 2026-11-22；**README 公告项目 2026 年内停更，可能延至 2027 Q1** |
| Neo Store | https://github.com/NeoApplications/Neo-Store | GNU General Public License v3.0（GPL-3.0，文件名 `COPYING`） | 5815 | 1.3.3 / 2026-10-23 | 5,971,935 B ≈ **5.70 MiB**（universal） | `com.machiav3lli.fdroid` | 26（Android 8.0） | 否 / 否 | 自身不产出目录索引；消费 F-Droid 兼容仓库索引（内置约 100 个仓库，README） | `fdroid.app://details`；`market://details?id=<pkg>`；`market://search?q=`；`https://f-droid.org/packages/<pkg>`；`fdroidrepo(s)://` 加仓库 | 提交活跃（≥100），`pushed_at` 2026-12-06，release 2026-10-23 |
| Obtainium | https://github.com/ImranR98/Obtainium | GNU General Public License v3.0（GPL-3.0，文件名 `LICENSE.txt`） | 22362 | v1.7.5 / 2026-11-23 | universal 92,933,557 B ≈ **88.63 MiB**；arm64-v8a 34,089,646 B ≈ **32.51 MiB**；armeabi-v7a 30,333,624 B ≈ 28.93 MiB；x86_64 36,223,647 B ≈ 34.55 MiB | `dev.imranr.obtainium` | 26（Android 8.0） | 否 / 否（直连上游 GitHub/GitLab/F-Droid/HTML 等） | **无商店级静态索引**；众包目录 `apps.obtainium.imranr.dev`（站点仓库 https://github.com/ImranR98/apps.obtainium.imranr.dev ）按应用拆分 JSON，字段为 id/url/author/name/icon/categories/description；**无静态 APK 直链、版本号、sha256**，下载地址与哈希运行时向上游 release 解析 | `obtainium://add/<url>`；`obtainium://app/<url编码JSON>`；`obtainium://apps/<数组JSON>`；`obtainium://refresh[?id=<pkg>]`；`obtainium://open?id=<pkg>`；支持 `ACTION_SEND` / `PROCESS_TEXT` 分享源链接 | 提交活跃（≥100），`pushed_at` 2026-11-23，release 2026-11-23 |
| Aurora Store（反例，排除） | https://gitlab.com/AuroraOSS/AuroraStore | GNU General Public License v3.0（GPL-3.0） | 2314 | 4.8.5 / 2026-11-28 | **未核实**（release 内上传链接 HEAD 404；官网直链本次未连通，§6） | `com.aurora.store` | 23（Android 6.0） | **是**：代理 Google Play 目录；登录可选本人 Google 账号或匿名共享 dummy 账号（token dispenser） | 无公开可复用索引；目录经逆向 Play API 实时取 Play 数据 | `market://details?id=<pkg>`；拦截 `http(s)://market.android.com`、`http(s)://play.google.com` | 提交活跃（≥100），`last_activity` 2026-12-07，release 2026-11-28 |

### 2.1 索引 API 字段够用性核对（自绘列表视角）

| 字段需求 | F-Droid `index-v2.json`（仓库索引，客户端通用） | Obtainium 众包目录配置 |
| --- | --- | --- |
| 应用名 | ✅ `metadata.name`（按 BCP 47 语言码本地化） | ✅ `name` |
| 图标 | ✅ `metadata.icon`（按语言码 → `{name, sha256, size}`），与仓库地址拼接成图标 URL | ✅ `icon`（直链 URL） |
| 版本 | ✅ `versions[*].manifest.versionName` / `versionCode` | ❌ 无版本字段（运行时取上游最新 release） |
| 下载地址 | ✅ `versions[*].file.name`，与 `repo.address` 拼接为 APK URL | ❌ 无 APK 直链（`url` 是上游仓库/页面地址） |
| 校验值 | ✅ `versions[*].file.sha256`；另有 `index-v2.json.asc` GPG 签名与 signer-index | ❌ 配置内无 sha256；可选 `allowedSigningCertHashes`（签名哈希，非 APK 哈希） |
| 体积 | ✅ `file.size`（字节） | ❌ |
| 额外可用 | 简介/描述/分类/作者/网站/反特性/usesSdk.minSdkVersion/添加与更新时间 | 分类、描述、作者、上游源 URL |

> F-Droid 索引入口（官方文档，§3.1 来源）：`https://f-droid.org/repo/index-v2.json`、`https://f-droid.org/repo/index-v1.json`（v1 封装在签名 JAR `index-v1.jar` 内）；单应用 JSON：`https://f-droid.org/api/v1/packages/<packageName>`。本次环境直连 `index-v2.json` 超时，线上可达性与文件实际体积未核实（§6）。

---

## 3. 逐候选证据

> 每条数据后附来源 URL；API 数据均为 2026-12-08 查询。

### 3.1 F-Droid 官方客户端（org.fdroid.fdroid）

- **仓库**：https://gitlab.com/fdroid/fdroidclient （描述："Android client application"；默认分支 `master`）
- **许可证**：仓库 `LICENSE` 文件首行为 "GNU GENERAL PUBLIC LICENSE Version 3, 29 June 2007" → **GNU General Public License v3.0（GPL-3.0）**。来源：`https://gitlab.com/fdroid/fdroidclient/-/raw/master/LICENSE`（2026-12-08 读取）。
- **Stars / 活跃度**：GitLab API `star_count=2708`；`last_activity_at=2026-12-07`；`since=2026-06-08` commits 首页满 100（≥100）。来源：`https://gitlab.com/api/v4/projects/fdroid%2Ffdroidclient`、`/repository/commits?since=2026-06-08T00:00:00Z`。
- **最新 release**：GitLab release `1.23.2`，`released_at=2026-02-18`；附件 `org.fdroid.fdroid_1023052.apk` 与 `.asc`。来源：`https://gitlab.com/api/v4/projects/fdroid%2Ffdroidclient/releases`；APK 下载 `https://gitlab.com/fdroid/fdroidclient/-/package_files/286373490/download`（HEAD 200，`Content-Length=12426276`，2026-12-08）。
- **包名 / minSdk**：`app/build.gradle.kts`：`applicationId = "org.fdroid"`，release flavor 后缀 `.fdroid`（安装包名 `org.fdroid.fdroid`，与 APK 文件名一致）；`minSdk = 24`，`targetSdk = 37`。来源：`https://gitlab.com/api/v4/projects/fdroid%2Ffdroidclient/repository/files/app%2Fbuild.gradle.kts/raw?ref=master`。
- **驱动方式**（manifest 注册核实，`app/src/main/AndroidManifest.xml`）：
  - `ACTION_VIEW` + `market` scheme，host `details` → `market://details?id=<包名>`；
  - App Link：`https://f-droid.org`、`staging.f-droid.org`、`cloudflare.f-droid.org`，pathPattern `/.*/packages/.*`；`https://fdroid.link`；
  - `fdroidrepos://`（含大写 `FDROIDREPOS`）添加仓库。
  - adb 侧载：`adb install -r <apk>`；唤起详情：`adb shell am start -a android.intent.action.VIEW -d "market://details?id=<pkg>" org.fdroid.fdroid`。**实际弹窗行为未上机实测（§6）**。
- **Google 账号 / Play 依赖**：未见 Google 账号登录入口；定位为 F-Droid 仓库客户端。未做全量依赖审计（§6）。
- **索引 API**：客户端本身不产出目录索引；它同步的 F-Droid 仓库索引即 §2.1 所列 `index-v2.json` 体系。官方文档：https://f-droid.org/en/docs/All_our_APIs/ （本次抓取镜像页 `https://uniqx.gitlab.io/jekyll-fdroid/en/docs/All_our_APIs/`，2026-12-08）。
- **风险与法务注意点**：
  - GPL-3.0：若 vendor 其源码或随包分发 APK，须保留 LICENSE、版权声明、标注修改，并提供对应源码（§5.1）。
  - 「F-Droid」名称与图标为 F-Droid 项目标识，我方包内不得复用做品牌（§5.3）。
  - 稳定 release 已 9.5 个月未更新；若设备侧长期驻留，需自行评估上游发版节奏。
  - 索引经 GPG/JAR 签名，自绘列表方案下建议校验索引签名与 APK sha256。

### 3.2 Droid-ify（com.looker.droidify）

- **仓库**：https://github.com/Droid-ify/client （API `full_name=Droid-ify/client`；描述 "Clutterfree F-Droid client, [mirror] https://codeberg.org/droidify/client"）。README 原文："Currently source code exists in both GitHub and Codeberg, although GitHub is just a mirror for the Codeberg repo now."
- **许可证**：仓库 `LICENSE` 文件首行为 GPL v3.0 全文 → **GNU General Public License v3.0（GPL-3.0）**；GitHub API `license.spdx_id=GPL-3.0` 旁证。来源：`https://api.github.com/repos/Droid-ify/client`、raw LICENSE（2026-12-08）。
- **Stars / 活跃度**：`stargazers_count=7871`；`pushed_at=2026-11-22`；`created_at=2022-07-04`；未归档；`since=2026-06-08` commits 首页满 100。来源：GitHub API（2026-12-08）。
- **最新 release**：`v0.7.8`，`published_at=2026-09-12`（非 prerelease）；asset `app-release.apk`，`size=5997579` B（5.72 MiB），下载量 110,412。来源：`https://api.github.com/repos/Droid-ify/client/releases/latest`。
- **包名 / minSdk**：`app/build.gradle.kts`：`applicationId = "com.looker.droidify"`；`minSdk = 23`；`versionName = "0.7.8"`。
- **驱动方式**（manifest 核实）：
  - `fdroid.app` scheme + host `details`；`market` scheme + host `details` / `search`；
  - App Link：`https://f-droid.org` / `www.f-droid.org` / `staging.f-droid.org`（`/app/.*`、`/packages/.*`、`/.*/packages/.*`）、`https://apt.izzysoft.de/fdroid/index/apk/.*`、`https://droidify.eu.org/app/.*`、`https://droidify.app/app/.*`；
  - `fdroidrepo://` / `fdroidrepos://` 加仓库；
  - 安装方式 README 列出 Session / Root / Shizuku 三种（来源：README，2026-12-08 读取）。
- **Google 账号 / Play 依赖**：无 Play 账号体系；未做全量依赖审计（§6）。
- **索引 API**：自身不产出目录索引；消费 F-Droid 兼容仓库索引（同 §2.1 字段）。
- **风险与法务注意点**：
  - **停更公告**：README 原文 "Project is on hold for rest of 2026. I am taking a break for little while. The break might spill to first quarter of 2027." 选型需把该不确定性计入。
  - 仓库迁移中：GitHub 为 Codeberg 镜像，issue 在 GitHub、PR 在 Codeberg；vendor 源码时应记录上游 canonical 地址。
  - GPL-3.0 分发义务同 §5.1；品牌名称/图标不得复用。
  - Shizuku/root 静默安装依赖设备环境，AVD 上默认不具备。

### 3.3 Neo Store（com.machiav3lli.fdroid）

- **仓库**：https://github.com/NeoApplications/Neo-Store （描述："An F-Droid client with modern UI and an arsenal of extra features."）
- **许可证**：许可证文件名 `COPYING`，首行为 GPL v3.0 全文 → **GNU General Public License v3.0（GPL-3.0）**；GitHub API `spdx_id=GPL-3.0` 旁证。来源：`https://api.github.com/repos/NeoApplications/Neo-Store`、`/contents/COPYING`（2026-12-08）。
- **Stars / 活跃度**：`stargazers_count=5815`；`pushed_at=2026-12-06`；`created_at=2021-03-07`；未归档；`since=2026-06-08` commits 首页满 100。
- **最新 release**：`1.3.3`，`published_at=2026-10-23`；asset `Neo_Store_1.3.3_release.apk`，`size=5971935` B（5.70 MiB），下载量 27,153。来源：`https://api.github.com/repos/NeoApplications/Neo-Store/releases/latest`。
- **包名 / minSdk**：根 `build.gradle.kts`（单模块）：`applicationId = "com.machiav3lli.fdroid"`；`minSdk = 26`，`targetSdk = 36`；`versionName = "1.3.3"`。
- **驱动方式**（manifest 核实，`src/main/AndroidManifest.xml`）：
  - `fdroid.app` scheme；`market` scheme + host `details` / `search`；
  - App Link：`https://f-droid.org`、`fdroid.link`、`staging.f-droid.org`、`www.f-droid.org`、`apt.izzysoft.de`（对应 pathPattern）；
  - `fdroidrepo://` / `fdroidrepos://`（含大写变体）加仓库；
  - 注册 `APPLICATION_PREFERENCES`、`SHOW_APP_INFO`。
- **Google 账号 / Play 依赖**：无 Play 账号体系；未做全量依赖审计（§6）。
- **索引 API**：自身不产出目录索引；消费 F-Droid 兼容仓库索引；README 称内置约 100 个仓库。
- **风险与法务注意点**：
  - GPL-3.0 分发义务同 §5.1；「Neo Store」名称与图标不得复用做我方品牌。
  - minSdk 26：Android 8.0 以下设备不可装（本面板目标 AVD 为 Android 15，不受影响；真机兼容矩阵需另核）。
  - 静默安装是否接入 Shizuku/root：本次未在代码中逐条核实（§6）。

### 3.4 Obtainium（dev.imranr.obtainium）

- **仓库**：https://github.com/ImranR98/Obtainium （描述："Get Android app updates straight from the source."；主页 https://obtainium.imranr.dev ）
- **许可证**：许可证文件名 `LICENSE.txt`，首行为 GPL v3.0 全文 → **GNU General Public License v3.0（GPL-3.0）**；GitHub API `spdx_id=GPL-3.0` 旁证。
- **Stars / 活跃度**：`stargazers_count=22362`；`pushed_at=2026-11-23`；`created_at=2022-08-11`；未归档；`since=2026-06-08` commits 首页满 100。
- **最新 release**：`v1.7.5`，`published_at=2026-11-23`；APK 分 ABI 与通用包（体积见 §2 表），每个 APK 附 `.idsig`、`.sha256`、`.sha256.sig`。来源：`https://api.github.com/repos/ImranR98/Obtainium/releases/latest`。
- **包名 / minSdk**：`android/app/build.gradle.kts`：`applicationId = "dev.imranr.obtainium"`；`minSdk = 26`；F-Droid flavor 后缀 `.fdroid`。Wiki 验证信息同包名（来源：https://wiki.obtainium.imranr.dev/ ）。
- **驱动方式**（manifest + 官方 Wiki 核实）：
  - `obtainium://add/<url>` 或 `obtainium://add?url=<url>`：预填添加应用页；
  - `obtainium://app/<url编码JSON>` / `obtainium://apps/<URL编码JSON数组>`：导入配置（**弹出确认对话框后才加入，非静默**）；
  - `obtainium://refresh` / `obtainium://refresh?id=<id>`：触发更新检查；
  - `obtainium://open?id=<包名>`：打开已跟踪应用详情页；
  - `ACTION_SEND` / `PROCESS_TEXT`：把分享的源链接转成 `obtainium://add/...`。
  - 来源：https://wiki.obtainium.imranr.dev/deep_links/ ；manifest `android:scheme="obtainium"`。
- **Google 账号 / Play 依赖**：不依赖 Google 账号；直连 GitHub/GitLab/Forgejo(Codeberg)/F-Droid/SourceHut/Jenkins/APKMirror(track-only)/HTML 等源。**注意**：README 另列 APKPure、Aptoide、Uptodown、Huawei AppGallery、Tencent App Store、RuStore 等非自由第三方源；若集成必须在配置层只允许 F-Droid/GitHub/GitLab 类源，否则触碰 §5.2 边界。来源：https://wiki.obtainium.imranr.dev/zh/sources/ 、README。
- **索引 API**：无商店级全量目录索引。众包目录站点 `apps.obtainium.imranr.dev`（仓库 https://github.com/ImranR98/apps.obtainium.imranr.dev ），数据落在 `public/data/apps/{simple,complex}/<id>.json`；样本字段（`app.alextran.immich.json`，2026-12-08 读取）：`configs[].id/url/author/name/preferredApkIndex/additionalSettings`、`icon`、`categories`、`description.en`。**无版本号、无 APK 直链、无 APK sha256**；下载地址与校验值在运行时由上游 release 解析。站点聚合接口是否存在后端 JSON 未核实（§6）。
- **风险与法务注意点**：
  - Flutter 应用，APK 体积显著大于原生 F-Droid 客户端（universal 88.63 MiB）；随包侧载代价高。
  - 部分源依赖网页抓取，上游页面结构变化即失效（README Limitations 原文）。
  - GPL-3.0 分发义务同 §5.1；「Obtainium」名称/图标不得复用。
  - 定位是「上游 release 跟踪器」，不是目录商店；与面板「自绘极简列表」目标不匹配。

### 3.5 Aurora Store（com.aurora.store）—— 反例，排除

- **仓库**：https://gitlab.com/AuroraOSS/AuroraStore （描述："An unofficial FOSS client to Google Play."）
- **许可证**：仓库 `LICENSE` 文件为 GPL v3.0 全文 → **GNU General Public License v3.0（GPL-3.0）**。许可证本身兼容，但**用途触碰硬性排除条件**。
- **Stars / 活跃度**：GitLab `star_count=2314`；`last_activity_at=2026-12-07`；`since=2026-06-08` commits 首页满 100。
- **最新 release**：`4.8.5`，`released_at=2026-11-28`；release 描述内含三个上传 APK（主包 / hw / preload），本次 HEAD 均 404，体积未核实（§6）。来源：`https://gitlab.com/AuroraOSS/AuroraStore/-/releases/4.8.5`。
- **包名 / minSdk**：`app/build.gradle.kts`：`applicationId = "com.aurora.store"`；`minSdk = release(23)`（Android 6.0）；`targetSdk = release(37)`。
- **驱动方式**（manifest 核实）：`market://` scheme；拦截 `http/https://market.android.com`、`http/https://play.google.com`。
- **排除依据（逐条对应硬性条件 2）**：
  1. **代理 Google Play 目录**：README 原文 "Aurora Store enables you to search and download apps from the official Google Play store"；"All the apps, app descriptions, screenshots and other content in Aurora Store are directly accessed, downloaded and/or displayed from Google Play."（来源：https://gitlab.com/AuroraOSS/AuroraStore/-/blob/master/README.md ）
  2. **账号体系**：可登录本人 Google 账号，或用 token dispenser 发放的匿名共享 dummy 账号；Wiki 明确匿名会话依赖志愿者/开发者提供的共享 Google 账号，可能限流、失效。来源：https://auroraoss.com/wiki 。
  3. **设备与应用数据上报 Google**：隐私口径下列出 IP、已安装应用列表、搜索词、设备型号/Android 版本/屏幕/处理器等；F-Droid 将其标注 Tracking 与 Non-Free Network Services 反特性（第三方综述与 F-Droid 条目，本次未直接拉取 F-Droid 反特性页核实，§6）。
  4. **ToS 风险**：项目 FAQ 原文 "Google retains full rights to block any account under their Google Play Terms of Service, because using Aurora Store clearly violates their terms of services."
  5. **脆弱性**：底层 Play API 为逆向工程，Google 侧变更可能导致失效（README Limitations）；不能下载/更新付费应用。
- **结论**：即便 GPL-3.0 许可证兼容，也违反「不代理 Google Play」「不依赖 Play 账号」的既定决策，**不进入候选短名单**；其索引不可复用，目录数据经 Play 实时返回，无公开静态索引。

---

## 4. 两种集成方式对比与推荐

### 4.1 方式 A：vendor 客户端源码 / 随包侧载安装一个商店 APK

**形态**：把某个 F-Droid 系客户端（Neo Store / Droid-ify）源码纳入 resources，或随包携带其 release APK，首次进入面板时 `adb install -r` 侧载；后续用 intent 唤起详情页，由客户端完成下载安装。

| 维度 | 评估 |
| --- | --- |
| 列表 UI | 复用客户端自带界面；我方不自绘，但 UI 风格、交互、语言受上游约束 |
| adb 驱动 | 可 `adb install` 侧载；`am start -a VIEW -d market://details?id=<pkg>` 唤起详情（manifest 已注册，行为未上机实测） |
| 无人值守 | **有限**：客户端内下载后的安装走其 Package Installer 流程，普通环境仍弹安装确认；只有 Root/Shizuku 路径可静默，AVD 默认不具备。面板现有 `adb install` 链路反而更可控 |
| 索引/目录 | 客户端同步 F-Droid 仓库索引；我方拿不到干净的数据层做自绘 |
| 体积 | 随包 APK：Neo 5.70 MiB / Droid-ify 5.72 MiB / F-Droid 官方 11.85 MiB / Obtainium 32.51–88.63 MiB；另需预留客户端自身数据与缓存 |
| 法务 | GPL-3.0 copyleft：随包分发须附 LICENSE/COPYING、版权声明、改动说明与源码获取方式；组合进 AGPL-3.0 宿主后整体按 AGPL-3.0 条款对外提供（§5.1） |
| 维护 | 跟随上游发版升级；Droid-ify 有停更公告；F-Droid 官方客户端稳定发版偏慢 |
| 品牌 | 不得把上游名称/图标用于我方产品品牌（§5.3） |

**适用场景**：明确需要设备上保留一个可手动浏览、搜索、管理多仓库与后台更新的完整商店；我方愿意承担 GPL 义务与随包体积。

### 4.2 方式 B：只复用索引 API，自绘极简列表，走现有 adb 安装链路（推荐）

**形态**：面板直接拉取 F-Droid `index-v2.json`（可配镜像/第三方 F-Droid 仓库），在面板内自绘列表（图标、名称、版本、体积、来源、反特性标注）；选定后远端下载 APK，校验 sha256，再调用现有 `installApkFromUrlDirect` / `adb install -r` 安装。

| 维度 | 评估 |
| --- | --- |
| 列表 UI | 完全自控，极简；字段见 §2.1 |
| adb 驱动 | 不依赖设备侧客户端；HTTP 取索引/APK + adb 安装，链路最短、最易审计 |
| 无人值守 | 安装走 shell 权限的 adb 链路，规避客户端内安装器弹窗；下载前可做体积/签名/权限预检（与面板现有安全设计衔接） |
| 索引/目录 | 仅取索引数据，不引入客户端代码；可本地缓存、diff 更新；索引签名与 APK sha256 可校验 |
| 体积 | 不随包携带商店 APK；仅缓存图标与索引 |
| 法务 | 宿主包内不包含 GPL 客户端源码，不触发客户端 copyleft 分发义务；索引数据与内容仍需注明来源仓库（§5.3） |
| 维护 | 我方自绘层需自行处理多仓库合并、版本排序、签名校验、反特性展示；上游索引格式由 fdroidserver 维护，结构稳定 |
| 局限 | 目录仅覆盖所接入仓库内应用；无商店评论/评分（索引含描述、截图路径，不含评论）；第三方仓库质量需自行把关 |

### 4.3 推荐

- **主推荐：方式 B**。与面板「adb 驱动 + 无人值守倾向 + 自绘列表」三个目标逐项对齐；法务面最干净；体积最小。
- **方式 A 仅作为设备侧兜底**：若后续确认需要离线浏览、多仓库后台更新、手动管理已装应用，再按 §0.3 排序引入 Neo Store（主）/ Droid-ify（备），并在引入前补齐 §5.1 的分发物料。
- **Obtainium 不进入上述两条主线**；如要做「指定应用跟踪上游 release 更新」的小工具，可单独立项评估，且源白名单收口到 GitHub/GitLab/F-Droid。

---

## 5. 法务与分发边界

### 5.1 许可证兼容与分发义务（GPL-3.0 → AGPL-3.0 宿主）

- 五个候选仓库 LICENSE 文件均核实为 **GPL-3.0**（§3）。GPL-3.0 与 AGPL-3.0 兼容：AGPL-3.0 可吸纳 GPL-3.0 代码，组合作品整体按 AGPL-3.0 条款发布；反向把 AGPL 代码并入纯 GPL 项目则不允许——本宿主是 AGPL-3.0，方向成立。
- **若 vendor 源码或随包分发 GPL-3.0 二进制（方式 A），必须随包附带**：
  1. 完整 LICENSE / COPYING 文本（各上游文件名不同：`LICENSE`、`COPYING`、`LICENSE.txt`，按仓库原样保留）；
  2. 版权声明与作者保留（仓库头部版权行，不得删除）；
  3. 对上游所做修改的说明（patch/改动清单）；
  4. 对应完整源码的获取方式（源码地址 + 有效期承诺，GPL 源代码提供义务）；
  5. 保留上游第三方依赖的各自许可证声明（客户端内可能打包的 Apache/MIT 等组件，需在 ABOUT/licenses 清单中一并归集）。
- 方式 B 只取索引数据、不复制客户端代码时，不触发上述客户端 copyleft 义务；但索引内容的版权归各仓库与应用作者，列表中应注明来源仓库。
- 未核实项：各客户端传递依赖的许可证清单未逐一审计；方式 A 落地前需跑一遍依赖许可证归集（§6）。

### 5.2 三条不可逾越的边界（对应既定决策）

1. **不代理 Google Play**：不接入 Aurora 类 Play 代理客户端；不中转 Play 页面/链接/目录；不展示仅 Play 渠道且无自由分发许可的应用；设备与宿主都不建立 Play 账号会话。
2. **不内置破解/付费绕过**：不分载补丁、Mod、去校验、破解版 APK；不绕过付费、签名校验、授权验证；目录只取自由仓库（F-Droid 类）索引；Obtainium 类多源工具若引入，源白名单必须排除非自由第三方商店与破解托管站。
3. **遵守上游 license 与商标**：
   - 源码/二进制分发按 §5.1 附齐物料；
   - 「F-Droid」「Droid-ify」「Neo Store」「Obtainium」「Aurora Store」名称与各自图标、标识归上游项目所有，我方产品名、面板 UI、宣传物料中不得复用为我方品牌；引用时以上游名义标注来源；
   - 不修改上游签名后冒充官方构建；随包 APK 应保留上游签名并可核对指纹（Obtainium Wiki 已给出签名 SHA-256 示例，其他客户端落地时补核）。

### 5.3 索引使用的注意点

- F-Droid 索引与 APK 经 GPG/JAR 签名；自绘列表建议校验索引签名、APK sha256（索引 `file.sha256`）与签名证书，不下载无校验值的包。
- 第三方仓库（如 IzzyOnDroid 等）质量与反特性标注不一，接入前需逐个评估；反特性（Ads、Tracking、Non-Free 等）应在列表中如实展示，不隐瞒。

---

## 6. 未核实项

> 以下条目本次调研未取到可信证据，落地决策前需补齐；不得以本表推断替代实测。

1. **Aurora Store 4.8.5 APK 体积**：release 页面上传链接（`/uploads/<hash>/AuroraStore-4.8.5.apk` 等三个变体）HEAD 返回 404；`auroraoss.com` 直链本次网络未连通。体积未核实。
2. **`index-v2.json` 线上可达性与文件体积**：本环境直连 `https://f-droid.org/repo/index-v2.json`（HEAD 与 Range 抓取均超时）；URL 与字段结构依据官方文档与 fdroidserver 测试 fixture（§2.1 来源），实际响应大小、更新频率未在本环境核实。
3. **intent 唤起与安装确认的上机行为**：各客户端 `market://` / `fdroid.app://` / `obtainium://` 唤起、详情页跳转、下载后安装是否弹确认，均未在 Android 15 AVD 或真机上实测；结论基于 manifest 注册与上游文档。
4. **Neo Store 静默安装方式**：是否接入 Shizuku/root 安装，本次未在仓库代码中逐条核实；Droid-ify 的 Session/Root/Shizuku 为 README 列明。
5. **Obtainium 目录聚合接口**：站点是否提供全量 apps JSON 聚合端点未核实；本次只核实到站点仓库内按应用拆分的配置 JSON（§3.4）。
6. **客户端全量依赖许可证**：各客户端传递依赖的许可证清单未归集审计；方式 A 落地前需补做。
7. **Google Play Services 依赖审计**：除 Aurora 外，其余候选未见账号登录入口，但未做全量 gradle 依赖与 manifest 权限审计来排除 Play Services 相关组件。
8. **F-Droid 反特性条目原文**：Aurora 的 Tracking / Non-Free Network Services 标注来自第三方综述转述，本次未直接拉取 f-droid.org 上 Aurora 条目的反特性页核实。
9. **近 6 个月提交精确计数**：commits 接口仅取首页（per_page=100），满 100 记为「≥100」，未翻页统计精确总数；活跃度判断同时参考 `pushed_at` 与 release 日期。

---

### 附：主要数据来源（2026-12-08 查询）

- GitHub API：`https://api.github.com/repos/Droid-ify/client`、`/releases/latest`；`https://api.github.com/repos/NeoApplications/Neo-Store`、`/releases/latest`；`https://api.github.com/repos/ImranR98/Obtainium`、`/releases/latest`
- 仓库页面：https://github.com/Droid-ify/client ；https://codeberg.org/droidify/client ；https://github.com/NeoApplications/Neo-Store ；https://github.com/ImranR98/Obtainium ；https://gitlab.com/fdroid/fdroidclient ；https://gitlab.com/AuroraOSS/AuroraStore
- GitLab API：`https://gitlab.com/api/v4/projects/fdroid%2Ffdroidclient`、`/releases`；`https://gitlab.com/api/v4/projects/AuroraOSS%2FAuroraStore`、`/releases`
- F-Droid API 文档：https://f-droid.org/en/docs/All_our_APIs/
- Obtainium Wiki：https://wiki.obtainium.imranr.dev/deep_links/ ；https://wiki.obtainium.imranr.dev/zh/sources/ ；目录仓库 https://github.com/ImranR98/apps.obtainium.imranr.dev
- Aurora 官方说明：https://auroraoss.com/wiki ；https://auroraoss.com/aurora-store ；https://gitlab.com/AuroraOSS/AuroraStore/-/blob/master/README.md
