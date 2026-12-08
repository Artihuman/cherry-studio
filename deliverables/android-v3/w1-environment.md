# W1 · 安卓模拟器/投屏子系统 — 整体依赖环境与供应链基线（深化方案）

**日期**：2026-12-07
**范围**：Android SDK / platform-tools(adb) / emulator / AVD 的探测、安装、版本锁定与缓存；scrcpy-server jar 的分发、版本管理、校验与许可证；运行环境（Node/pnpm、打包依赖分层、E 盘约束、profile、端口与残留进程、首启探测耗时）；可复现性（健康验证命令、探测缓存与失效策略）。
**非范围**：UI/交互、scrcpy 流协议实现、解码与渲染链路、设备/会话生命周期编排（见 W2）。
**约束**：本方案只做设计，不改仓库既有文件；所有切分均可单独合入并跑通现有 E2E。
**证据口径**：行号均来自当前主干工作区 `D:\code\cherry-studio`，引用格式为 `文件:行号`；实测值标注来源命令，未实测项显式标注。

> 基线信息：仓库 `D:\code\cherry-studio`，分支 `main`，HEAD `28611507`；项目许可证 AGPL-3.0。凡标注「未实测」的条目均未在本机跑过对应命令；凡属推断的内容均显式标注为假设。

---

## 0. 结论与 Top-5 改动

**结论**：安卓子系统的探测、安装、链路拉起已可工作（AVD `Cherry_Pixel_API_35` 实测 47.6 fps、tap p50 2 ms、关闭后设备无残留进程，见 `docs/dev/android-mirroring-research.md:150-156,183`）；供应链侧的主要缺口是：按需下载的 SDK 制品（cmdline-tools / platform-tools / JDK / system image）**版本未锁定、下载后无 sha256 校验**；随包 jar 虽已记录哈希但运行时**不校验**；探测结果每次现算、无缓存与失效策略；端口占用与残留进程只有事后 `emu kill`，无启动前检查。

| # | 改动（一句话） | 预期收益（尽量给数字） |
| --- | --- | --- |
| 1 | 新增一份集中的 `toolchainManifest`：锁定 jar 版本+sha256、cmdline-tools build 号、platform-tools、JDK 17、system image 与 `@yume-chan/*` 版本，单点维护 | 制品可复现；升级时只改一处；避免「repo2-3.xml 解析到 latest」导致同一台机器两次装到不同 cmdline-tools（现状 `sdkManager.ts:263-280`） |
| 2 | 会话启动前对随包 jar 做 sha256 校验，哈希不符直接拒绝推流并记 error，区分「缺失」与「损坏」 | 杜绝被篡改/损坏 jar 推到设备执行；校验本身为本地哈希计算，实测量级 < 5 ms（90,164 B 文件，假设；未实测） |
| 3 | 按需下载制品走「staging 暂存 → sha256 校验 → rename 落位」的既有模式（复用 `scripts/download-binaries.js:625-645`），并在清单里登记哈希 | 中断下载不留半成品；镜像回落（腾讯云 → Google）失败时不会把损坏包装进 SDK 根 |
| 4 | 探测结果（adb/emulator/sdkmanager/avdmanager/java 路径与版本）纳入带 TTL 与失效键的内存缓存，路径偏好变更、SDK 根变更、安装/卸载后主动失效 | 重复打开面板不再每次 spawn `adb version`（现状 5 s 超时上限，`AndroidEmulatorService.ts:282`）；`listDevicesAndAvds` 的 8 s + 每设备 4 s 探测（`:521,:527,:543`）可在 TTL 内复用 |
| 5 | 补一条只读的环境健康核对路径：复用现有 IPC `android.get_environment` 与现有单测/打包校验命令，不新增 CLI 框架；P2 再评估启动前端口占用与旧 server 残留探测 | 首启环境问题可在一个命令/一次 IPC 调用内定位；把 research 记录的「旧 server 未退出导致首帧 4.9 s 异常」（`android-mirroring-research.md:122`）从偶发问题变成可观测项 |

---

## 1. 现状证据

### 1.1 运行时与包管理锁定

- `package.json:643-646`：
  ```json
  "engines": { "node": ">=24.21.0 <25" },
  "packageManager": "pnpm@12.6.0+sha512.3ef68f951cb111ac204b4a5a16f0b2ddf0da56a96e0413e81d855d9f0b55ef926714709028e1cd00c405c2c5fb7b9e8ec4dc46777c805d0373c2f2ff00fd20ec"
  ```
- `.nvmrc` / `.node-version`：均为 `24.21.0`（实测文件内容）。
- 实测本机 shell：`node v22.23.2`、`pnpm 12.6.0`。pnpm 版本与 `packageManager` 一致；shell Node 版本低于 engines 下界。**假设**：开发机通过 nvm/fnm 切换或 Electron 内置 Node 运行时承载主进程；pnpm 是否被 engines 拦截未实测（pnpm 默认不强制 engines，除非 `engine-strict`）。
- `package.json:396-399`：`@yume-chan/*` 四个包全部在 **devDependencies**：
  ```
  "@yume-chan/adb": "2.6.4",
  "@yume-chan/adb-scrcpy": "2.3.2",
  "@yume-chan/adb-server-node-tcp": "2.5.2",
  "@yume-chan/scrcpy-decoder-tinyh264": "2.1.0",
  ```
- `pnpm-lock.yaml:10529,25227,25264`：传递依赖 `@yume-chan/scrcpy@2.3.0`。
- `CLAUDE.md:95-97`（Main-Process Dependencies 规则）：新包进 `devDependencies`，主构建打包；只有原生代码、按路径加载自身包文件、从包内 spawn 二进制、需与外部包共享单例（R1–R4）才进 `dependencies`。`@yume-chan/*` 为纯 JS、被主 bundle 打包，现状归类符合规则。

### 1.2 SDK / cmdline-tools / platform-tools / emulator / AVD 探测与安装

**探测解析** — `src/main/features/android/adb/adbLocator.ts`：

- `:19-22` 镜像源（腾讯云 AndroidSDK → dl.google.com）；`:24-28` platform-tools 归档名按平台取 `platform-tools-latest-*.zip`（**latest，未锁版本**）；`:30` 解压总量上限 256 MiB。
- `:36-47` `ResolvedAndroidBinaries` 字段：`adbPath / adbSource / emulatorPath / managedPlatformToolsInstalled / managedPlatformToolsDir / sdkRoot / sdkManagerPath / avdManagerPath / javaPath / managedSdkDir`。
- `:132-203` `resolveAndroidBinaries()` 解析顺序：设置覆盖（`app.android.adb_path` / `app.android.sdk_path`，`:134-135`）→ 环境变量与标准 SDK 目录（`:114-126`）→ 托管目录 → PATH（`findExecutableInEnv`，`:162,:177,:186,:187,:189`）。`adbSource` 取值 `setting | env | managed | missing`，与 `src/shared/ipc/schemas/android.ts:94` 的 zod enum 一致。
- `:205-236` `extractZipSafely()`：拒绝符号链接条目（`:212-214`）、防路径穿越（`:215-218`）、累计大小上限（`:223-226`）。
- `:241-294` `installManagedPlatformTools()`：双镜像依次 `net.fetch`（`:257-273`）→ 解压 → 校验 `adb` 存在（`:279-282`）→ `rm` 旧目录后 `rename` 落位（`:285-287`）。**无版本号记录、无哈希校验**。

**SDK 包管理** — `src/main/features/android/sdk/sdkManager.ts`：

- `:20-23` SDK 仓库镜像源；`:25-29` cmdline-tools 回落归档名（win/mac/linux `commandlinetools-*-11076708_latest.zip`，build 号 11076708 已写死为回落值）。
- `:34-37` `getRecommendedSystemImage()`：`system-images;android-35;google_apis;x86_64`（arm64 取 `arm64-v8a`）。
- `:58-111` `installManagedJdk()`：从 Adoptium API 拉取 **JDK 17 latest**（`:50`，URL 无版本/哈希锁定），zip/tar.gz 解压后校验 `java` 存在（`:103-105`）。
- `:113-127` 包 ID / AVD 名正则校验；`:129-150` `parseSdkInstalledPackages()` 解析 `sdkmanager --list_installed`。
- `:152-154` `resolveManagedAvdHome()`（`ANDROID_AVD_HOME` 优先）；`:156-172` `buildSdkEnv()` 注入 `ANDROID_HOME / ANDROID_SDK_ROOT / ANDROID_AVD_HOME / ANDROID_USER_HOME / ANDROID_EMULATOR_HOME / JAVA_HOME`，把缓存与配置重定向到所选根，避免落到 C 盘（注释 `:163-165`）。
- `:179-252` `runSdkTool()`：Windows `.bat` 走 `cmd.exe /d /s /c`（`:192-196`），默认超时 60 s（`:208-211`），进度解析百分比（`:217-228`）。
- `:254-281` `resolveCmdlineToolsUrls()`：拉 `repository2-3.xml` 正则匹配 `commandlinetools-<plat>-(\d+)_latest.zip`，**取最大 build 号**（`:268-271`），失败再回落 11076708。无版本锁定、无哈希。
- `:286-351` `installManagedCmdlineTools()`：下载 → 安全解压 → 候选根探测 `sdkmanager`/`avdmanager`（`:323-331`）→ 非 Windows `chmod 0o755`（`:333-337`）→ 落位 `cmdline-tools/latest`（`:339-342`）。
- `:353-366` 列已装包（超时 30 s）；`:368-387` 装包（stdin 自动 `y`×24，`:381`；超时 20 min，`:382`）；`:389-408` 建 AVD（`--force`，`:398`；stdin `no`，`:403`；超时 60 s）；`:410-424` 删 AVD。

**服务层编排** — `src/main/features/android/AndroidEmulatorService.ts`：

- `:214-216` 服务注册：`@Injectable('AndroidEmulatorService')`、`@ServicePhase(Phase.WhenReady)`，继承 `BaseService`。
- `:222-226` 三个内存去重 Promise：`installPromise` / `cmdlineInstallPromise` / `setupPromise`（仅进程内去重，不持久化）。
- `:277-302` `getEnvironmentStatus()`：解析二进制后 spawn `adb version`，超时 5 s（`:282`），`parseAdbVersion` 解析（`:283`）。
- `:395-491` `setupEnvironment()` 一键编排，进度步：`checking` 5%（`:401`）→ `jdk` 15%（`:405`）→ `cmdline_tools` 35%（`:411-415`）→ `sdk_packages` 40–84%（`:436-456`）→ `avd` 85%（`:464-468`）→ `done` 100%（`:480`）。必装包 `['platform-tools', 'emulator', recommendedImage]`（`:426`）；缺 AVD 时默认名 `Cherry_Pixel_API_35`、设备 `pixel_7`（`:463,:472`）。
- `:493-510` `installPlatformTools()`：安装后回读 `adb version`（超时 5 s，`:499`）。
- `:512-556` `listDevicesAndAvds()`：`adb devices -l` 超时 8 s（`:521`）；逐在线设备 `wm size` 超时 4 s（`:527-531`）；`emulator -list-avds` 超时 8 s（`:543-548`），SDK 环境变量经 `buildSdkEnv` 传入（`:542`）。
- `:760` 停止模拟器走 `adb -s <serial> emu kill`（超时 8 s）。
- `:238-256` `onDestroy()`：清定时器、停视频会话、中断控制句柄；**不杀 adb server、不清理 emulator/qemu 子进程**（现状依赖设备侧会话自清理，research `:156` 实测无残留）。

**磁盘探测** — `src/main/features/android/storage/diskSpace.ts`：

- `:19` 最低 4 GiB；`:22` 推荐 10 GiB；`:36-40` 分级 `ok / low / critical`；`:47-55` 首启目录不存在时向上找最近存在的祖先；`:57-77` `probeAndroidStorage()` 用 `bavail`（可认领块，`:68`）而非 `bfree`，异常回落 `unknown`（`:74-76`）。

**路径与数据根** — `src/main/core/paths/pathRegistry.ts`、`src/main/core/paths/androidDataRoot.ts`：

- `androidDataRoot.ts:14` 配置文件名 `android-data-root.json`；`:31-41` 同步读取（非法配置忽略）；`:44-51` 原子写（`.tmp` + rename）；`:55-61` 清除覆盖。
- `pathRegistry.ts:60-70`：`androidRoot = resolveAndroidDataRoot()`，SDK 根为 `<root>/sdk`，工具链根为 SDK 根的父目录；`:363-384` 各 `feature.android.*` 路径（temp / platform_tools / sdk / jdk / avd / home）；未选根时开发态落到仓库 `.android-env/`，打包态落到 `appUserDataToolchain`（`:365-378`）。
- `pathRegistry.ts:95` `app.root.resources`（asar 内资源根，与 `extraResources` 不同位置，注释 `:94`）。

### 1.3 scrcpy-server jar 分发与版本管理

**制品与随包清单**（`resources/scrcpy/`，实测目录）：

| 文件 | 大小（实测） | 说明 |
| --- | --- | --- |
| `scrcpy-server-v3.3.3.jar` | 90,164 B | 未修改的官方 server 制品 |
| `LICENSE` | 11,358 B | Apache-2.0 全文 |
| `NOTICE` | 468 B | Genymobile 版权与重分发说明（`:1-10`） |
| `README.md` | 1,044 B | 制品来源、哈希、锁步约定、消费方 |

- 实测 jar sha256：`7E70323BA7F259649DD4ACCE97AC4FEFBAE8102B2C6D91E2E7BE613FD5354BE0`，与 `README.md:5` 记录的 `7e70323b…5354be0` 一致。
- `README.md:3-6`：来源 `https://github.com/Genymobile/scrcpy/releases/download/v3.3.3/scrcpy-server-v3.3.3`，Apache-2.0；`:10-13` 说明为何不进 `resources/binaries/` 下载缓存（`verifyBundledBinaries` 会拒绝手放文件）；`:15-17` 要求 jar 与 `@yume-chan/adb-scrcpy` 的 `AdbScrcpyOptions3_3_3` 锁步。
- `README.md:20` 写设备端路径 `/data/local/tmp/cherry-scrcpy-server.jar`；**与代码不一致**：`scrcpyVideoSession.ts:23` 实际为 `REMOTE_JAR_PATH = '/data/local/tmp/scrcpy-server.jar'`。文档漂移，需修正（research `:142` 记录设备端必须用标准名 `scrcpy-server.jar`）。

**代码取路径与拉起** — `src/main/features/android/stream/scrcpyVideoSession.ts`：

- `:16` `SERVER_JAR_FILENAME = 'scrcpy-server-v3.3.3.jar'`；`:17` `SERVER_JAR_DIR = 'scrcpy'`；`:23` 设备端路径；`:24-25` adb 主机 `127.0.0.1`、默认端口 `5037`。
- `:256-261` `start()` 取 jar 路径：`path.join(application.getPath('app.root.resources'), SERVER_JAR_DIR, SERVER_JAR_FILENAME)`，仅 `fs.existsSync` 判断；**无哈希校验、无版本号与客户端选项类的一致性断言、无离线/镜像回落分支**（jar 随包内置，现状也不需要运行时下载）。
- `:263-268` 动态 `import()` 三个 `@yume-chan` 包（ESM-only，主 bundle 为 CommonJS，注释 `:88-90`）；`:270` 端口可取 `ANDROID_ADB_SERVER_PORT` 环境变量覆盖；`:277-280` `pushServer` 推流；`:282-292` `AdbScrcpyOptions3_3_3({ video, audio:false, control:true, clipboardAutosync:false, maxSize, videoBitRate, maxFps })`；`:294` `AdbScrcpyClient.start(adb, REMOTE_JAR_PATH, scrcpyOptions)`。

**打包规则** — `electron-builder.yml`：

- `:80` `files` 末位 `- "resources/**/*"`：纳入全部 resources 并从 asar 解包；`:81` 排除 `resources/devtools/**`。
- `:84` `asarUnpack: resources/**`；`:85` 排除 devtools。
- `:62` 全局排除 `LICENSE / NOTICE.txt / README.md` 等制品合规文件；该排除在前、`:80` 的 resources 纳入在后。**未实测**打包产物内 `resources/scrcpy/LICENSE`、`NOTICE` 是否保留（electron-builder 模式优先级需在一次 `build:unpack` 后核对）。
- 既有合规先例：`:109-110` 把 `src/main/ai/voice/localAdapters/NOTICE.txt` 经 `extraResources` 显式带出。

**许可证基线** — `docs/dev/android-mirroring-research.md`：

- `:84` 本项目 AGPL-3.0；Apache-2.0 / MIT 可并入，但须保留版权声明；scrcpy 的 LICENSE/NOTICE 必须随分发包提供，jar 属 Apache-2.0 二进制，需附许可证文本并可获取源码。
- `:85` `@yume-chan/*` 为 MIT。
- `:97-100` 已记录风险：官方 release 直连不通（经 `gh-proxy.com` 镜像拿到 90 KB server）；客户端与 jar 必须同版本锁定；Electron 打包 jar 须走 `asarUnpack`。

### 1.4 本机实测环境（2026-12-07，Windows）

| 项 | 实测值 | 来源/命令 |
| --- | --- | --- |
| SDK 根 | `E:\Develop\Android\sdk`，子目录 `cmdline-tools / emulator / licenses / platform-tools / system-images / .temp / .knownPackages` | 目录列举 |
| system image | `system-images\android-35\google_apis\x86_64` | 目录列举 |
| adb | `Android Debug Bridge version 1.0.41` / `Version 37.0.3-16887417`，路径 `E:\Develop\Android\sdk\platform-tools\adb.exe` | `adb version` |
| AVD | `E:\Develop\Android\avd\Cherry_Pixel_API_35.avd` + `Cherry_Pixel_API_35.ini`；AVD 根 `E:\Develop\Android\avd`，配套 `E:\Develop\Android\home`、`E:\Develop\Android\temp` | 目录列举 |
| E 盘空间 | 可用 312,061,718,528 B（≈290.6 GiB），总量 418,760,355,840 B（≈390.0 GiB） | `Win32_LogicalDisk` |
| 开发 profile | 环境变量 `CS_DEV_PROFILE_ROOT=D:\CherryStudioDev`（E2E 脚本注入） | `E:\Develop\Android\temp\e2e\control-e2e.mjs:82`；读取逻辑 `src/main/core/paths/constants.ts:28` |
| E2E 脚本 | `control-e2e.mjs`（16 项断言，research `:192`）、`video-e2e.mjs`（14 项断言，research `:158`）；脚本内 `ADB`/`SERIAL=emulator-5554` 见 `control-e2e.mjs:10-11`；`electron.launch({ args: ['.'] })`，cwd 必须为仓库根（`:77-78`） | 目录列举 + 文件 |
| Java/JDK | 未实测（本机 shell 未查 `java -version`；托管 JDK 目录在 `E:\Develop\Android` 下未见 `jdk` 子目录） | — |
| adb server / emulator 进程 | 未实测（未枚举本机进程与 5037 端口占用） | — |
| 打包产物合规文件 | 未实测（未跑 `build:unpack` 核对 asar.unpacked） | — |

### 1.5 既有测试与校验入口

- 单元测试（Vitest，main 项目）：
  - `src/main/features/android/__tests__/sdkManager.test.ts`（2 例：`buildSdkEnv` 路径与 `ANDROID_AVD_HOME` 覆盖）
  - `src/main/features/android/storage/__tests__/diskSpace.test.ts`（6 例：分级、`bavail`、祖先回落、异常 unknown）
  - `src/main/features/android/__tests__/adbClient.test.ts`
  - `src/main/features/android/__tests__/AndroidEmulatorService.test.ts`（含 `setupEnvironment` 编排 `:235`、流传输 `:454`、control fast path `:547` 等 describe）
  - `src/main/features/android/__tests__/mediaManager.test.ts`、`androidAiIntegration.test.ts`
- 脚本命令（`package.json`）：`:67` `download:binaries`（`node scripts/download-binaries.js`，内含 `verifyBundledBinaries`，`download-binaries.js:775,:863,:955`）；`:108` `test:main`；`:124` `typecheck`；`:43` `check`；`:94` `test`。
- 下载/哈希既有模式：`scripts/download-binaries.js:472-474` `verifyHash()`（`crypto.createHash('sha256')`）；`:595-646` `downloadTool()`：staging 暂存（`:625`）→ 下载 → `verifyHash`（`:632,:639`）→ `commitStaged` 落位（`:644`）；清单字段 `sha256` 见 `:217,:252`。

---

## 2. 目标设计

### 2.1 供应链分层

```
┌─────────────────────────────────────────────────────────────────┐
│ L3 运行态  环境变量注入(buildSdkEnv) / adb 5037 / emulator 端口   │
│           / 会话生命周期 / 退出清理(emu kill + 会话 stop)          │
├─────────────────────────────────────────────────────────────────┤
│ L2 探测解析  resolveAndroidBinaries: 设置 > 环境/标准目录 > 托管 │
│           > PATH；结果带 TTL 缓存 + 失效键（偏好/根变更、安装卸载）│
├─────────────────────────────────────────────────────────────────┤
│ L1 分发     随包内置: scrcpy-server jar(resources/**, asarUnpack) │
│           按需下载: platform-tools / cmdline-tools / JDK17 /     │
│           system image；双镜像回落；staging→sha256→rename 落位  │
├─────────────────────────────────────────────────────────────────┤
│ L0 制品锁定  toolchainManifest: jar 版本+sha256、cmdline-tools    │
│           build、platform-tools、JDK17、system image、           │
│           @yume-chan/* 版本与 Options 协议类的锁步关系          │
└─────────────────────────────────────────────────────────────────┘
```

分层不变量：

- L0 是唯一版本事实源；代码不出现第二个硬编码版本号（现状 `sdkManager.ts:26-28`、`scrcpyVideoSession.ts:16` 这类字面量收敛到清单）。
- L1 下载制品必须「先校验、后落位」；随包制品在会话启动前校验哈希。
- L2 缓存只读 L1/L3 的解析结果，不缓存安装/下载状态。
- L3 不引入新的进程管理策略；清理仍复用现有 `emu kill` 与会话 `stop()`，只补启动前只读探测。

### 2.2 环境健康状态机

```
                 ┌──────────┐
        启动/刷新 │ PROBING  │  resolveAndroidBinaries + adb version
                 └────┬─────┘
        ┌─────────────┼──────────────────────┬──────────────────┐
        ▼             ▼                      ▼                  ▼
     OK          PARTIAL                 MISSING            CORRUPT
  adb+emulator   adb 在, 缺 emulator/     无 adb；可走       jar 哈希不符 /
  路径+版本可解析 sdkmanager/JDK；可走     installPlatform    sdkmanager 损坏
                 Tools / setupEnvironment   Tools / 安装      / 版本与清单不符

安装编排状态（沿用 setupEnvironment 现有进度步，不新增对外契约）：
CHECKING → JDK → CMDLINE_TOOLS → SDK_PACKAGES → AVD → DONE
                                                  └→ ERROR（可重试，Promise 去重清空）
```

状态判定只依赖 `ResolvedAndroidBinaries` 与磁盘报告（`probeAndroidStorage`），不触碰流协议。

### 2.3 接口签名（拟新增/收敛，TS）

```ts
// L0: 制品锁定清单（纯数据，无服务依赖）
export interface ToolchainArtifactLock {
  /** 随包 jar 文件名，须与 resources/scrcpy/ 实际制品一致 */
  jarFileName: string
  /** 设备端固定名（research:142：app_process 拒绝其他名字） */
  jarRemotePath: string
  /** 随包 jar 的 sha256（小写 hex），与 README.md:5 记录值一致 */
  jarSha256: string
  /** 客户端协议选项类，与 jar 版本锁步 */
  scrcpyProtocol: '3.3.3'
  cmdlineToolsBuild: number
  platformToolsArchive: Partial<Record<NodeJS.Platform, string>>
  jdk: { version: '17'; variant: 'temurin' }
  systemImageAbi: string
  yumeChan: Record<'adb' | 'adb-scrcpy' | 'adb-server-node-tcp' | 'scrcpy-decoder-tinyh264', string>
}

// L1: 制品校验结果（复用 node:crypto，不引新依赖）
export interface ArtifactVerifyResult {
  ok: boolean
  reason?: 'missing' | 'hash_mismatch' | 'size_mismatch'
  expectedSha256: string
  actualSha256?: string
  bytes: number
}

// L2: 探测缓存条目；失效键覆盖偏好、SDK 根、已安装制品集合
export interface ProbeCacheKey {
  adbPathPreference: string
  sdkPathPreference: string
  sdkRoot: string | null
}
export interface ProbeCacheEntry {
  resolved: ResolvedAndroidBinaries
  adbVersion: string | null
  capturedAt: number
  invalidation: ProbeCacheKey
}

// 拟挂载到服务层的只读方法签名（不改现有 IPC 输出 schema）
export interface AndroidEnvironmentProbe {
  /** 带 TTL 的探测；force=true 跳过缓存 */
  probe(signal?: AbortSignal, force?: boolean): Promise<AndroidEnvironmentStatus>
  /** 安装/卸载/偏好变更后调用，丢弃缓存 */
  invalidate(): void
}
```

> 约束：`android.get_environment` / `android.install_platform_tools` / `android.setup_environment` 的输入输出 schema（`android.ts:194-219`）保持不变；缓存是服务层内部实现，IPC 契约零变更。

---

## 3. 改动清单

| 文件 | 新增/修改 | 要点 | 估算行数 | 依赖工作流 |
| --- | --- | --- | --- | --- |
| `src/main/features/android/sdk/toolchainManifest.ts` | 新增 | L0 清单：jar 版本/文件名/sha256、cmdline-tools build、platform-tools 归档名、JDK17、system image abi、`@yume-chan/*` 版本与协议类锁步；纯数据 + 常量校验 | ≈40 | 无新依赖；`node:crypto` 仅在消费方使用 |
| `src/main/features/android/stream/scrcpyVideoSession.ts` | 修改 | `start()` 推流前按清单校验 jar 存在性 + sha256 + 字节数；`hash_mismatch`/`missing` 抛出分类错误；移除散落的版本字面量，改读清单；补注释说明与 `AdbScrcpyOptions3_3_3` 锁步 | ≈25 修改 | 复用 `application.getPath('app.root.resources')`、`loggerService`；不动控制/解码路径 |
| `src/main/features/android/sdk/sdkManager.ts` | 修改 | cmdline-tools / JDK 下载目标版本与哈希改读清单；下载走 staging → 校验 → rename（对齐 `download-binaries.js:625-645`）；落位后写版本 marker；`resolveCmdlineToolsUrls` 不再默认取 latest | ≈60 修改 | 复用 `extractZipSafely`、`net.fetch` pipeline、`runSdkTool`；镜像回落保留 |
| `src/main/features/android/adb/adbLocator.ts` | 修改 | platform-tools 归档名/哈希改读清单；安装结果记录版本 marker；`resolveAndroidBinaries` 输出接入 L2 缓存（缓存由服务层持有，解析函数本身保持纯函数式可测） | ≈50 修改 | 复用 `extractZipSafely`、`findExecutableInEnv`；符号链接/穿越防护不变 |
| `src/main/features/android/AndroidEmulatorService.ts` | 修改 | 持有 `ProbeCacheEntry`，TTL 内复用探测结果；`installPlatformTools`/`installCmdlineTools`/`installSdkPackages`/`createAvd`/`deleteAvd` 完成后 `invalidate()`；补启动前只读探测：adb 端口 5037 可连接性、已注册 emulator 端口占用（只记录状态，不强制清理） | ≈50 修改 | 复用现有三个去重 Promise、`Mutex`、`broadcastDevicesChanged`；清理仍走 `emu kill` |
| `src/main/features/android/storage/diskSpace.ts` | 不改（引用） | 阈值 4/10 GiB 沿用；清单层在安装前引用 `probeAndroidStorage`，不调整分级 | 0 | 现有 6 例单测保持通过 |
| `resources/scrcpy/README.md` | 修改 | 修正 `:20` 设备端路径为 `/data/local/tmp/scrcpy-server.jar`；补一句「哈希由主进程启动前校验」；锁步说明与清单文件名对齐 | ≈5 修改 | 文档；随包 LICENSE/NOTICE 不动 |
| `src/main/features/android/__tests__/toolchainManifest.test.ts` | 新增 | 清单自洽：jar 哈希与文件实测一致、版本字段非空、`@yume-chan` 版本与 `package.json` 对齐 | ≈30 | Vitest main 项目；离线可跑 |
| `src/main/features/android/__tests__/scrcpyJarVerify.test.ts` | 新增 | 哈希匹配放行；损坏 jar 抛 `hash_mismatch`；缺失抛 `missing`；版本与协议类不符时报错 | ≈40 | mock `fs`/`application.getPath`，遵循 `tests/__mocks__/README.md` 统一 mock 体系（CLAUDE.md:88） |
| `src/main/features/android/__tests__/sdkManager.test.ts`、`adbClient.test.ts`（现有） | 修改 | 补：清单版本被消费、staging→校验→rename 落位、缓存失效键触发重探 | ≈40 测试 | 不写行为钉死型测试（CLAUDE.md:86）；断言契约：输入→承诺结果 + 失败分支 |
| 打包核对（无代码） | 新增检查项 | `build:unpack` 后核对 `app.asar.unpacked/resources/scrcpy/` 含 jar + LICENSE + NOTICE；确认 `electron-builder.yml:62` 排除规则不误伤 resources 内合规文件 | 0 代码 | 复用 `pnpm build:unpack`（`package.json:31`）与 `verifyBundledBinaries` |

> 不新增 npm 依赖；不改动 `electron-builder.yml` 的 `asarUnpack`（现状 `:84` 已覆盖 `resources/**`）；不新增 IPC 路由。

---

## 4. 关键代码骨架

### 4.1 随包 jar 锁定与校验（L0 + L1 消费侧）

```ts
// src/main/features/android/sdk/toolchainManifest.ts
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

export const SCRCPY_LOCK = {
  jarFileName: 'scrcpy-server-v3.3.3.jar',
  jarDir: 'scrcpy',
  jarRemotePath: '/data/local/tmp/scrcpy-server.jar',
  jarSha256: '7e70323ba7f259649dd4acce97ac4fefbaa8102b2c6d91e2e7be613fd5354be0',
  jarBytes: 90164,
  protocol: '3.3.3'
} as const

export function resolveBundledJar(resourcesRoot: string): string {
  return path.join(resourcesRoot, SCRCPY_LOCK.jarDir, SCRCPY_LOCK.jarFileName)
}

export function verifyBundledJar(jarPath: string): {
  ok: boolean
  reason?: 'missing' | 'hash_mismatch'
  actualSha256?: string
} {
  if (!existsSync(jarPath)) return { ok: false, reason: 'missing' }
  if (statSync(jarPath).size !== SCRCPY_LOCK.jarBytes) return { ok: false, reason: 'hash_mismatch' }
  const actual = createHash('sha256').update(readFileSync(jarPath)).digest('hex')
  if (actual !== SCRCPY_LOCK.jarSha256) return { ok: false, reason: 'hash_mismatch', actualSha256: actual }
  return { ok: true, actualSha256: actual }
}
```

```ts
// scrcpyVideoSession.ts — start() 开头替换现有 existsSync 分支（:258-261）
const jarPath = resolveBundledJar(application.getPath('app.root.resources'))
const jarCheck = verifyBundledJar(jarPath)
if (!jarCheck.ok) {
  throw new Error(
    jarCheck.reason === 'missing'
      ? `scrcpy server jar not found: ${jarPath}`
      : `scrcpy server jar hash mismatch (expected ${SCRCPY_LOCK.jarSha256}, got ${jarCheck.actualSha256})`
  )
}
```

### 4.2 探测缓存与失效（L2，服务层内部）

```ts
// 挂在 AndroidEmulatorService 内；IPC 输出不变
// prefs = application.get('PreferenceService')，与现有 onInit(:232) 同一来源
const PROBE_TTL_MS = 30_000

private probeCache: ProbeCacheEntry | null = null

private async probeEnvironment(signal?: AbortSignal, force = false): Promise<AndroidEnvironmentStatus> {
  const resolved = await resolveAndroidBinaries(signal)
  const key: ProbeCacheKey = {
    adbPathPreference: this.prefs.get('app.android.adb_path') ?? '',
    sdkPathPreference: this.prefs.get('app.android.sdk_path') ?? '',
    sdkRoot: resolved.sdkRoot
  }
  const hit = this.probeCache
  const fresh = hit && Date.now() - hit.capturedAt < PROBE_TTL_MS && shallowEqual(hit.invalidation, key)
  if (fresh && !force) return this.statusFrom(hit.resolved, hit.adbVersion)

  let adbVersion: string | null = null
  if (resolved.adbPath) {
    try {
      const r = await execBinaryText(resolved.adbPath, ['version'], { timeoutMs: 5_000, signal })
      adbVersion = parseAdbVersion(r.stdout)
    } catch (error) {
      logger.warn('Failed to query adb version', { error })
    }
  }
  this.probeCache = { resolved, adbVersion, capturedAt: Date.now(), invalidation: key }
  return this.statusFrom(resolved, adbVersion)
}

private invalidateProbe(): void {
  this.probeCache = null
}
// 安装/卸载/偏好变更路径（installPlatformTools / installSdkPackages / createAvd / deleteAvd）
// 在现有 broadcastDevicesChanged() 旁调用 this.invalidateProbe()
```

> 骨架为示意；`statusFrom` 即现有 `getEnvironmentStatus`（`:288-301`）的字段组装，抽取复用，不复制逻辑。TTL 30 s 为初始假设值，验收阶段按实测首启/刷新耗时调整。

---

## 5. 复用与依赖

### 5.1 仓库已有可复用能力

| 能力 | 位置 | 复用方式 |
| --- | --- | --- |
| 安全解压（符号链接/穿越/大小上限） | `adbLocator.ts:205-236` `extractZipSafely` | 下载类安装直接复用，不另写解压 |
| 哈希校验与 staging→落位模式 | `scripts/download-binaries.js:472-474` `verifyHash`；`:625-645` `downloadTool` | 主进程下载流程对齐该模式；清单 `sha256` 字段约定沿用 |
| 双镜像回落下载 | `sdkManager.ts:20-23,:263-281`；`adbLocator.ts:19-22,:257-273` | 保留腾讯云 → Google 顺序，URL 来源切到清单 |
| 集中路径注册 | `pathRegistry.ts:363-384`；`androidDataRoot.ts:31-51` | 新制品缓存目录挂现有 `feature.android.*` 命名空间，不自建路径拼接（CLAUDE.md:56） |
| SDK 环境变量注入 | `sdkManager.ts:156-172` `buildSdkEnv` | 安装/列举工具链时继续复用 |
| 磁盘分级探测 | `diskSpace.ts:57-77` | 安装前门禁沿用 4/10 GiB 阈值 |
| 进程互斥与去重 | `AndroidEmulatorService.ts:217` `Mutex`；`:222-226` 去重 Promise | 缓存失效与安装编排挂在现有结构上 |
| 统一日志 | `loggerService.withContext(...)`（`sdkManager.ts:18` 等） | 新分支日志走现有 context，不 `console.log`（CLAUDE.md:55） |
| IPC 契约 | `android.ts:194-219` 路由 schema | 只读复用，不新增/不改输出 |
| 统一 mock 体系 | `tests/__mocks__/README.md`（CLAUDE.md:88） | 新测试按现有 mock 方式，不手搓 `application`/服务桩 |
| 打包制品校验 | `scripts/download-binaries.js:955` `verifyBundledBinaries`；`before-pack.js:244` | 打包阶段既有闸门，jar 合规文件核对挂此流程 |

### 5.2 新增依赖评估

- **npm 运行时依赖：不新增。** 哈希用 Node 内置 `node:crypto`（主进程已有多处先例：`src/main/data/db/restore/hashDbFile.ts:13`、`src/main/core/paths/pathRegistry.ts:225`）；下载用 Electron `net.fetch`；解压复用 `node-stream-zip`（已是 `adbLocator.ts:9` 既有依赖）。
- **现有 `@yume-chan/*` 保持 devDependencies**（`package.json:396-399`）：纯 JS、被主 bundle 打包，符合 CLAUDE.md:97 的 R1–R4 判定，不移动到 `dependencies`。许可证 MIT（research `:85`），版本在 L0 清单登记，升级时四个包 + 传递依赖 `@yume-chan/scrcpy@2.3.0`（`pnpm-lock.yaml:10529`）一起核对。
- **scrcpy-server jar**：Apache-2.0 二进制，90,164 B（实测），随包内置；LICENSE 11,358 B、NOTICE 468 B 必须同包分发（research `:84`）。源码可获取性：README `:3-4` 保留官方 release 来源链接。
- **JDK 17 / system image / platform-tools / cmdline-tools**：均为按需下载的第三方制品；JDK 为 Eclipse Temurin（Adoptium 发行，`sdkManager.ts:50`，其许可证以 Adoptium 发布物料为准，落地打包前核对）；Android SDK 工具链与系统镜像为 Google/Android 分发条款。本方案只锁定版本与哈希，不重新分发这些制品到仓库。
- 体积预估：随包增量仅 jar 90 KB + LICENSE/NOTICE ≈ 12 KB；按需下载制品不进安装包。

---

## 6. 风险与回滚

### 6.1 回归风险（含 16 项真机/AVD E2E）

| 风险 | 触发面 | 影响 | 缓解 | 回滚 |
| --- | --- | --- | --- | --- |
| jar 哈希校验误杀：开发期替换了未重新登记哈希的 jar | `control-e2e.mjs` 16 项断言（research `:192`），尤其「面板真实点击打开设置」「control socket 注入」类用例 | 会话无法起流，回落到 snapshot 截图通道；E2E 报错点在 jar 校验而非控制链路 | 校验失败信息区分 `missing`/`hash_mismatch` 并带实测哈希；清单测试在 CI 拦截「改 jar 未改清单」 | 校验分支可由清单开关关闭；回退到现状 `existsSync` 判断（`scrcpyVideoSession.ts:259-261`） |
| 探测缓存返回陈旧 adb/sdk 路径 | `video-e2e.mjs` 14 项断言（research `:158`）；设备列表与首帧路径 | 改了设置/换了 SDK 根后仍解析旧路径，面板看不到设备 | 失效键覆盖两个偏好 + sdkRoot；安装/卸载/建删 AVD 后主动 `invalidate()`；`force` 旁路 | 移除缓存层，`probeEnvironment` 直调 `resolveAndroidBinaries`（现状行为） |
| 下载制品版本锁定后镜像内无该版本 | 首次 `setupEnvironment`（`AndroidEmulatorService.ts:395-491`） | 安装中断，进度步 `sdk_packages`/`cmdline_tools` 报错 | 双镜像回落保留；清单记录可用版本范围；失败信息带已尝试 URL（现状 `:302,:315-319` 模式） | 清单回落字段保留现状 latest 解析路径；锁版本标记可关 |
| 打包排除规则误伤 LICENSE/NOTICE | 分发包合规性（research `:84`） | 包内缺许可证文本，合规风险 | `build:unpack` 后核对 `app.asar.unpacked/resources/scrcpy/`；必要时在 `extraResources` 显式带出（参照 `electron-builder.yml:109-110` voice NOTICE 先例） | 不改代码，仅打包配置补一条 `extraResources` |
| 端口/残留探测误判占用 | 启动 AVD、`connectRemote`（`:765-797`） | 误报端口占用阻塞启动 | 探测只读、只记状态；不强制 kill 任何进程；清理仍只走现有 `emu kill`（`:760`） | 关闭探测项，恢复现状 |
| 主进程 Node 版本与 engines 不符 | `pnpm install` / 主进程运行 | 未实测是否被 engines 拦截；假设开发机有版本切换机制 | 落地前在干净环境按 `.nvmrc` 24.21.0 验证一次 `pnpm install` | 不涉及代码回滚；环境侧切回指定 Node 版本 |

### 6.2 非目标风险（本方案不处理）

- 厂商 ROM 的 MediaCodec 兼容、`downsize_on_error` 降级（research `:102`）属流链路范畴，不在 W1。
- 中文 IME 下 `injectText` 只进组合串（research `:176,:194`）属输入语义范畴，不在 W1。
- 长时（>10 min）稳定性、WASM 软解 CPU 占用（research `:160`）属性能长测范畴，不在 W1。

### 6.3 回滚总则

- 所有新增/修改限定在 `src/main/features/android/` 与 `resources/scrcpy/` 文档；IPC schema、渲染端、解码链路零改动。
- L0 清单缺失或开关关闭时，行为退回到现状：latest 解析 + `existsSync` 判断 + 每次现算探测。
- 不删除既有测试；被修改的测试只补契约断言（CLAUDE.md:86）。

---

## 7. 验收标准

### 7.1 可执行命令（全部为仓库已有命令/脚本，未新增 CLI）

```powershell
# 1. 安卓相关单元测试（main 项目，按 CLAUDE.md:84 显式文件过滤）
pnpm test:main src/main/features/android/__tests__/sdkManager.test.ts `
  src/main/features/android/__tests__/adbClient.test.ts `
  src/main/features/android/__tests__/AndroidEmulatorService.test.ts `
  src/main/features/android/storage/__tests__/diskSpace.test.ts

# 2. 类型检查（package.json:124）
pnpm typecheck

# 3. 打包制品校验（含 verifyBundledBinaries，package.json:67）
pnpm download:binaries

# 4. 解包构建后人工核对随包合规文件（未实测项，落地时执行）
pnpm build:unpack
# 核对 app.asar.unpacked/resources/scrcpy/ 下 jar + LICENSE + NOTICE 三件齐全

# 5. E2E（cwd = 仓库根；外部脚本，环境变量 CS_DEV_PROFILE_ROOT=D:\CherryStudioDev）
node E:\Develop\Android\temp\e2e\control-e2e.mjs   # 16 项断言
node E:\Develop\Android\temp\e2e\video-e2e.mjs      # 14 项断言
```

运行时健康核对（应用内既有 IPC，`android.ts:194`）：`android.get_environment` 返回 `adbVersion` 非空、`adbSource ∈ setting|env|managed|missing`；`probeAndroidStorage` 级别不低于 `low`（阈值 `diskSpace.ts:19,:22`）。

### 7.2 指标阈值

| 类别 | 指标 | 阈值 | 基线来源 |
| --- | --- | --- | --- |
| 制品完整性 | 随包 jar 字节数 = 90,164 B；sha256 = `7e70…5354be0`；不符时拒绝起流并记录 error | 100% 匹配；损坏样本必被拦截 | 实测文件 + README `:5` |
| 下载完整性 | 所有落位制品先过 sha256 校验再 rename；校验失败不留半成品目录 | 0 个未校验落位制品 | `download-binaries.js:632,:639` 模式 |
| 探测性能 | TTL 内重复 `get_environment` 不再 spawn `adb version`；单次探测较现状不劣化 | 缓存命中 0 次子进程；冷探测耗时未实测，目标 ≤ 现状 5 s 超时上限内返回 | `AndroidEmulatorService.ts:282` |
| 流链路回归 | 渲染帧率、tap 端到端延迟、首帧、残留进程不劣于基线 | 帧率 ≥ 47.6 fps（720p/4 Mbps）；tap p50 ≤ 3 ms；首帧 ≤ 2.6 s；关闭后设备无 scrcpy 残留进程 | research `:150-156,:183` |
| E2E 回归 | 16 项 control 断言 + 14 项 video 断言全过 | 2/2 套件全绿 | research `:158,:192` |
| 依赖分层 | 安卓运行时无新增 npm 依赖；`@yume-chan/*` 仍在 devDependencies | 0 新增运行时包 | CLAUDE.md:97；`package.json:396-399` |
| 磁盘门禁 | 低于 4 GiB 禁止一键安装；4–10 GiB 标 `low` | 阈值不变 | `diskSpace.ts:19,:22` |

---

## 8. 工作量与排期

### 8.1 工作量估算

| 阶段 | 内容 | 估算人日 |
| --- | --- | --- |
| P0 | L0 清单落地；jar 哈希校验 + 分类错误；清单/校验单测；README 文档漂移修正 | 1.5 |
| P1 | 下载制品版本锁定 + sha256 + staging 落位；探测缓存 TTL/失效；服务层接入；补对应单测 | 2.5 |
| P2 | 启动前端口/残留只读探测；打包合规文件核对流程；健康核对路径文档化；E2E 基线复测 | 1.5 |
| **合计** | | **≈ 5.5 人日**（不含流链路与 UI 工作；不含长时间稳定性长测） |

### 8.2 P0 / P1 / P2 排期建议

- **P0（必须先合，供应链安全底线）**
  1. `toolchainManifest.ts` 清单 + jar 校验（4.1 骨架）。
  2. 校验失败分类错误与日志；清单自洽测试。
  3. 修正 `resources/scrcpy/README.md:20` 路径漂移。
  - 验收：`pnpm test:main` 安卓相关文件全绿；损坏/缺失 jar 两类分支测试通过。
- **P1（可复现性主体）**
  1. cmdline-tools / platform-tools / JDK 下载版本与哈希锁定，staging→校验→rename。
  2. 探测缓存与失效键；安装/卸载后主动失效。
  3. 补下载落位与缓存失效单测。
  - 验收：`pnpm typecheck` 通过；冷/热探测行为符合 7.2 阈值；`control-e2e.mjs` 16 断言全过。
- **P2（加固与核对）**
  1. adb 端口 / emulator 端口占用只读探测（不自动清理）。
  2. `build:unpack` 合规文件核对；必要时 `extraResources` 补 LICENSE/NOTICE。
  3. 健康核对路径写入开发文档；`video-e2e.mjs` 14 断言复测；帧率/延迟基线回归记录。
  - 验收：打包产物三件齐全；两套 E2E 全绿；基线指标不劣化。

### 8.3 待确认假设（落地前核实）

1. 开发机 Node 版本管理方式：shell `node v22.23.2` 与 engines `>=24.21.0 <25`（`package.json:644`）的差异由什么机制承载，未实测。
2. 打包产物内 `resources/scrcpy/LICENSE`、`NOTICE` 是否被 `electron-builder.yml:62` 排除规则误删，需一次 `build:unpack` 核实。
3. 探测缓存 TTL 30 s 为初始假设值，需按首启与面板刷新的实测耗时调整。
4. 本机 Java/JDK、adb server 进程与 5037 端口占用状态未实测，列入 P2 探测项的基线采集。
