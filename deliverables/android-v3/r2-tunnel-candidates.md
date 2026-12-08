# R2 内网穿透方案候选调研（Android 面板）

> 范围：只做调研与文档，**不修改仓库任何既有代码**。
> 场景：宿主为 Electron 桌面端（Windows 为主，AGPL-3.0），安卓面板经 adb 管理本机 AVD 与真机；需要把某个**本机本地 HTTP 服务**（或受控前提下的 adb 端口）临时暴露给外部设备。
> 取证日期：**2026-12-08（Asia/Shanghai）**。GitHub 数据经未认证 GitHub API 取得；每条数字后标注来源 URL。拿不到的数据一律写"未核实"，不做估算填充。
> 仓库现状（已核实）：`package.json` 依赖与 devDependencies 中无 frp / cloudflared / bore / rathole / tailscale / ngrok / tunnel 相关条目；`src/` 下命中 "tunnel" 的位置仅为 Chrome 代理错误码 `ERR_TUNNEL_CONNECTION_FAILED`（`src/main/services/network/types.ts:38`、`src/main/services/proxy/ProxyService.ts:39`），不是隧道组件。打包侧 `resources/**/*` 已纳入 files 并在 `asarUnpack: resources/**` 中解包（`electron-builder.yml`），具备放置随包二进制的通道。

---

## 0. 结论与推荐

### 0.1 一句话结论

**推荐模式 C（混合）：内置 cloudflared 走零配置临时托管隧道，frp / rathole 等自建服务端路线只做引导、不随包。** 第一版只暴露本机 `127.0.0.1` 上登记过的 HTTP/HTTPS 本地服务，**默认关闭、一次性会话、默认 TTL 30 分钟、一键切断**；adb 5555 第一版不暴露。

### 0.2 按评审三问回答

| 评审问题 | 结论 |
| --- | --- |
| **谁来提供公网入口** | 默认走 **Cloudflare 托管边缘**（Quick Tunnel，免账号、随机子域名）；自建路线由**用户自备有公网 IP 的 VPS** 跑 frps/rathole server，成本与运维由用户承担，应用不提供也不托管服务端。ngrok v3 为纯商业托管，不作为候选。 |
| **零配置到什么程度** | 托管侧（cloudflared Quick Tunnel）：免账号、免域名、免证书，一条命令出公网 URL。自建侧（frp/rathole）：**不可能零配置**，必须填写服务端地址 + 共享 token，且用户要先拥有一台公网服务器。 |
| **默认安全能不能守住** | 安全不依赖远端平台善意，由本地策略硬守住：上游只绑回环、默认关闭、独立随机凭证、TTL 自动切断、日志脱敏与审计；adb 这类无鉴权端口默认禁止出网。 |

### 0.3 主方案 / 备选 / 否决

- **主方案：cloudflared Quick Tunnel（内置，混合模式 C 的托管侧）**
  - 理由：唯一同时满足"免账号 + 免自建服务端 + 边缘 TLS + 开源客户端 + 单文件 Windows exe"的候选；与"临时分享本地 HTTP 服务"的场景最贴合。
  - 代价：Windows amd64 单文件 exe **53.01 MiB**（见 §3.2）；流量经 Cloudflare 网络；Quick Tunnel 官方定位为测试/开发用途，有并发与功能限制。
  - 退化路径：若包体积评审不通过，cloudflared 改为**首次使用按需下载 + 哈希校验后缓存**（不随包分发，仍属引导+本地缓存），不影响交互形态。
- **备选 1：frp 自建（引导模式 B）**
  - 适用：已有 VPS、要求数据不经过第三方托管边缘、需要 TCP/UDP 等完整协议控制的用户。应用只检测本机是否已安装、给命令与配置模板，不内置二进制。
- **备选 2：Tailscale（受信设备组网，非开放公网分享）**
  - 适用：外部访问方是可被邀请加入同一 tailnet 的受信设备；不适合"给任意外部设备发一个临时链接"。Funnel 公网暴露前置条件多（账号、MagicDNS、HTTPS 证书、ACL 属性、双重确认）。
- **否决**
  - **bore**：公共实例 bore.pub 为第三方运营，README 未声明传输加密，默认安全面弱；仅作记录，不进入第一版。
  - **rathole**：能力接近 frp，但最新 release 停留在 2023-10-01，供应链与二进制更新风险高；自建路线优先 frp。
  - **ngrok v3**：agent 闭源、强制账号与 authtoken、TCP 端点免费档需绑支付方式，违背"基于开源项目"的决策；仅作商业反例记录。

### 0.4 第一版最小能力（详见 §6）

- 只暴露：本机 `127.0.0.1` 上由应用登记的 HTTP/HTTPS 本地服务（白名单端口）。
- 默认时长：一次性会话，默认 TTL 30 分钟（可选 5 / 15 / 30 / 60 分钟），到期自动切断；应用退出兜底清理。
- 一键切断：主界面显著"断开"按钮 → 终止子进程 → 清理临时配置/凭证 → 写审计记录。
- 明确不做：不暴露 adb 5555、不暴露任意裸 TCP、不做长期常驻隧道、不内置自建路线二进制。

---

## 1. 判定维度与方法

### 1.1 判定维度

1. **仓库与许可**：GitHub 完整 URL、LICENSE 文件载明的许可证全名、stars、最近 release 版本与发布日期。
2. **Windows 分发形态**：release 资产中 x64 二进制/安装包体积（API `asset.size`，字节；括号内为 MiB，1 MiB = 1,048,576 字节）；区分单文件 exe、压缩包、安装包。
3. **服务端形态**：必须自建（需公网 IP 机器）／官方托管／两者可选。
4. **账号与鉴权**：是否需账号登录；内置 TLS 情况；鉴权方式（token / 预共享密钥 PSK / ACL / 无）。
5. **场景适配**：典型用途；对"临时暴露 AVD adb 端口 / 本地 HTTP 服务"的适配度与风险。

### 1.2 取证方法

- 仓库元数据：GitHub REST API `https://api.github.com/repos/{owner}/{repo}`（stars、`license.spdx_id`、`pushed_at`、`archived`）。
- Release 与资产：`https://api.github.com/repos/{owner}/{repo}/releases/latest`（`tag_name`、`published_at`、`assets[].size` / `browser_download_url`）。
- 许可证全名：以仓库 `LICENSE` 文件正文标题为准（raw.githubusercontent.com 或 contents API 解码），API `spdx_id` 仅作交叉核对。
- 协议细节：各仓库 README 与官方文档站点（Cloudflare Developers、Tailscale Docs、ngrok Docs）。
- 体积复核：bore Windows zip 下载至临时目录后读取压缩包内 `bore.exe` 实际解压体积；其余压缩包内 exe 体积因下载未完成记为未核实。
- 所有查询时间：2026-12-08（UTC+8）。API 为未认证访问，stars/日期为当日快照，后续会变化。

### 1.3 候选清单

| # | 候选 | 角色 |
| --- | --- | --- |
| 1 | frp | 开源自建反向代理（主备选） |
| 2 | cloudflared | Cloudflare Tunnel 客户端（主方案） |
| 3 | bore | 极简 Rust TCP 隧道（记录/否决） |
| 4 | rathole | Rust 反向代理，frp 替代（记录/否决） |
| 5 | tailscale | WireGuard mesh VPN + Funnel（受信组网备选） |
| 6 | ngrok v3 / legacy ngrok | 商业托管反例 + 已归档开源历史版 |

---

## 2. 候选对比表

> 体积列："资产"为 GitHub API 公布的 release asset 大小；压缩包内单文件 exe 体积单独标注。日期为 release `published_at`（UTC）。查询日期 2026-12-08。

| 候选 | 仓库 | 许可证（LICENSE 为准） | Stars | 最近 release（日期 UTC） | Windows x64 资产体积 | 服务端形态 | 需账号 | 内置 TLS | 鉴权方式 | 本场景适配度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **frp** | https://github.com/fatedier/frp | Apache License 2.0 | 111,071 | v0.72.0 / 2026-11-04 | `frp_0.72.0_windows_amd64.zip` 14,472,216 B（13.80 MiB）；包内 frpc.exe/frps.exe 解压体积未核实 | **必须自建**（frps 部署于公网 IP 机器）；无官方托管 | 否 | 是（v0.50.0 起 `transport.tls.enable` 默认 true，可 `force` 仅 TLS） | token（默认）／可选 OIDC；Web 服务可选 HTTP Basic Auth | 本地 HTTP 暴露适配好；TCP 可转发 adb 但高风险；需自备 VPS，非零配置 |
| **cloudflared** | https://github.com/cloudflare/cloudflared | Apache License 2.0（安装使用另受 Cloudflare Terms/Privacy 约束） | 16,975 | 2026.12.0 / 2026-12-03 | `cloudflared-windows-amd64.exe` 55,584,112 B（53.01 MiB，单文件）；另有 `.msi` 19,870,208 B（18.95 MiB） | **官方托管** Cloudflare 边缘；Quick Tunnel 免账号，Named Tunnel 需账号+域名接入 | Quick Tunnel 否；Named Tunnel 是 | 边缘终止 HTTPS；agent↔边缘走加密通道 | Quick Tunnel 无令牌（随机子域名即入口）；Named Tunnel 用 tunnel token/凭证；可接 Cloudflare Access 策略 | 临时分享本地 HTTP 最省事；Quick Tunnel 限测试开发、200 在飞请求、不支持 SSE；原生 TCP 未在 Quick Tunnel 文档核实；流量经 Cloudflare |
| **bore** | https://github.com/ekzhang/bore | MIT License（Copyright 2022 Eric Zhang） | 11,652 | v0.6.0 / 2025-06-09 | `bore-v0.6.0-x86_64-pc-windows-msvc.zip` 673,531 B（0.64 MiB）；包内 `bore.exe` 1,782,784 B（1.70 MiB，临时下载实测） | **可选**：官方公共实例 bore.pub；也可 `bore server` 自建 | 否 | README 未声明 TLS/加密（是否存在加密层未核实） | 可选预共享密钥 `--secret`（环境变量 `BORE_SECRET`） | 体积小、命令简单；公共实例第三方运营，可用性/滥用策略未核实；明文风险下不适合敏感端口 |
| **rathole** | https://github.com/rathole-org/rathole（原 rapiz1/rathole 重定向至此） | Apache License 2.0 | 14,534 | v0.5.0 / 2023-10-01 | `rathole-x86_64-pc-windows-msvc.zip` 1,644,348 B（1.57 MiB）；包内 exe 体积未核实 | **必须自建**（公网 IP 机器跑 server）；无官方托管 | 否 | 可选 Noise Protocol 加密；亦支持 TLS | 每个服务**强制** token（client/server 双侧一致）；可选 `default_token` | 自建路线可用；release 停滞近三年，供应链/二进制更新风险需评估 |
| **tailscale** | https://github.com/tailscale/tailscale | BSD 3-Clause "New" or "Revised" License | 40,474 | v1.106.4 / 2026-12-04 | GitHub release **无附带资产**（assets=0）；Windows 官方分发为安装包 `tailscale-setup-1.106.4-amd64.msi` / `.exe`（pkgs.tailscale.com），安装包体积未核实；非便携单文件，安装为系统服务 | **官方托管**协调服务器（免费档）；开源自建协调面需第三方 Headscale（本仓库之外，现状未核实） | 是（tailnet 注册/SSO 登录） | WireGuard 加密组网；Funnel 自动签发 TLS 证书 | tailnet 设备身份 + ACL 策略文件；API token；Funnel 需 `funnel` nodeAttr | 适合受信设备加入同一 tailnet 后互访；不适合给任意外部设备一次性链接；Funnel 前置条件多、仅 TLS、端口限 443/8443/10000 |
| **ngrok v3**（商业反例） | agent 闭源，无公开仓库；GitHub 组织 https://github.com/ngrok 仅托管 SDK/库（如 ngrok-go） | 闭源（不适用开源 LICENSE） | — | — | Windows zip：`https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip`，体积未核实 | **官方托管**，agent 不可对接自有机房 | **必须**；authtoken 写入配置 | 边缘 TLS | authtoken + Traffic Policy（OAuth/OIDC/Basic Auth/IP CIDR，部分付费） | 体验成熟但厂商锁定、强制账号、数据经 ngrok；违背开源决策，仅作反例 |
| **legacy ngrok**（历史开源版） | https://github.com/inconshreveable/ngrok | LICENSE 文件头写 Apache License 2.0；GitHub API 识别 `NOASSERTION`（不一致原因未核实） | 24,366 | 无 GitHub release；最后 tag `1.7.1`（日期未核实） | 无 release 资产 | 已归档，停止维护 | — | — | — | 不可作为现代方案依据 |

---

## 3. 逐候选证据

### 3.1 frp

- **仓库**：https://github.com/fatedier/frp
- **许可证**：Apache License 2.0（`LICENSE` 文件首行 "Apache License / Version 2.0, January 2004"；API `license.spdx_id = Apache-2.0`）。来源：https://api.github.com/repos/fatedier/frp ；https://raw.githubusercontent.com/fatedier/frp/dev/LICENSE （2026-12-08）
- **Stars**：111,071。来源：https://api.github.com/repos/fatedier/frp （2026-12-08）
- **最近 release**：`v0.72.0`，`published_at` 2026-11-04 17:19:02 UTC。来源：https://api.github.com/repos/fatedier/frp/releases/latest （2026-12-08）
- **Windows x64 资产**：`frp_0.72.0_windows_amd64.zip`，14,472,216 B（13.80 MiB）；下载地址 https://github.com/fatedier/frp/releases/download/v0.72.0/frp_0.72.0_windows_amd64.zip 。包内 `frpc.exe` / `frps.exe` 解压后单文件体积**未核实**（压缩包未下载完成）。来源：同 releases/latest 接口（2026-12-08）
- **服务端形态**：必须自建。README 快速开始要求把 `frps` 二进制与服务端配置放在"Server A，一台有公网 IP 地址的机器"，`frpc` 放在 NAT 内的 Server B。无官方托管免费服务。来源：https://raw.githubusercontent.com/fatedier/frp/dev/README.md （2026-12-08）
- **账号**：不需要。
- **TLS**：内置。README "TLS" 节：自 v0.50.0 起 `transport.tls.enable` 默认 true；`transport.tls.force = true` 可在 frps 侧强制仅接受 TLS；支持自定义证书/CA。来源：同上 README（2026-12-08）
- **鉴权**：客户端与服务端认证两种方式，`auth.method` 默认 token；可切 OIDC；token 需双侧配置一致；Web 代理可加 HTTP Basic Auth。来源：同上 README "Authenticating the Client / Token Authentication / OIDC Authentication"（2026-12-08）
- **典型用途**：反向代理暴露 NAT/防火墙后的 TCP、UDP、HTTP、HTTPS 服务，另有 P2P 连接模式；带 Dashboard/Admin UI/Prometheus 监控。
- **场景适配**：
  - 本地 HTTP 服务暴露：适配好，协议支持完整。
  - adb 端口转发：技术上可做 TCP 代理，但 **adb 协议本身无鉴权**，一旦出网风险等同远程设备控制权（见 §5.2），第一版不开放。
  - 成本前提：用户需自备一台公网 VPS 并自行运维 frps；应用侧只能给配置模板与启停引导。

### 3.2 cloudflared

- **仓库**：https://github.com/cloudflare/cloudflared
- **许可证**：Apache License 2.0（`LICENSE` 文件首行 "Apache License / Version 2.0, January 2004"；API `license.spdx_id = Apache-2.0`）。注意：Quick Tunnel 文档 Legal 段注明安装 cloudflared 即视为接受 Cloudflare License、Terms 与 Privacy Policy。来源：https://api.github.com/repos/cloudflare/cloudflared ；https://raw.githubusercontent.com/cloudflare/cloudflared/master/LICENSE ；https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/ （2026-12-08）
- **Stars**：16,975。来源：https://api.github.com/repos/cloudflare/cloudflared （2026-12-08）
- **最近 release**：`2026.12.0`，`published_at` 2026-12-03 15:00:24 UTC。来源：https://api.github.com/repos/cloudflare/cloudflared/releases/latest （2026-12-08）
- **Windows x64 资产**：
  - `cloudflared-windows-amd64.exe`：55,584,112 B（53.01 MiB），单文件 exe；https://github.com/cloudflare/cloudflared/releases/download/2026.12.0/cloudflared-windows-amd64.exe
  - `cloudflared-windows-amd64.msi`：19,870,208 B（18.95 MiB）。
  - 来源：同 releases/latest 接口（2026-12-08）
- **服务端形态**：官方托管 Cloudflare 边缘。
  - **Quick Tunnel**（TryCloudflare）：无需把站点加入 Cloudflare DNS，`cloudflared tunnel --url http://localhost:8080` 即生成 `*.trycloudflare.com` 随机子域名；官方明确"intended for testing and development only"，不保证 SLA/可用性；当前限制 200 在飞请求（超限 429）、不支持 SSE。来源：https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/ （2026-12-08）
  - **Named Tunnel**：需先注册 Cloudflare 账号、把域名 NS 切到 Cloudflare，`cloudflared` 认证进账号后创建隧道。来源：https://raw.githubusercontent.com/cloudflare/cloudflared/master/README.md （2026-12-08）
- **账号**：Quick Tunnel 不需要；Named Tunnel 需要。
- **TLS**：边缘为访问者终止 HTTPS；agent 与 Cloudflare 网络之间走加密通道（QUIC/HTTPS）。本地上游可为 HTTP 回环服务。
- **鉴权**：Quick Tunnel 无令牌，随机子域名即访问入口（持有 URL 即可访问，因此上游服务自身必须有保护或仅作临时分享）；Named Tunnel 使用 tunnel token / `credentials.json`；可叠加 Cloudflare Access 访问策略。
- **典型用途**：把本机 Web 服务器经 Cloudflare 网络代理到公网；私有网络场景可做私网连接（Private Networks）。
- **场景适配**：
  - 本地 HTTP 临时分享：六个候选中零配置程度最高，是主方案基础。
  - 原生 TCP：Quick Tunnel 文档示例与定位均为本地 Web 服务；Quick Tunnel 是否支持原生 TCP 转发**未核实**。裸 TCP/adb 不列入第一版。
  - 数据路径：出网流量经过 Cloudflare 边缘；隐私与合规上需在 UI 文案中向用户明示。

### 3.3 bore

- **仓库**：https://github.com/ekzhang/bore
- **许可证**：MIT License（`LICENSE` 首行 "MIT License"，Copyright (c) 2022 Eric Zhang；API `spdx_id = MIT`）。来源：https://api.github.com/repos/ekzhang/bore ；https://raw.githubusercontent.com/ekzhang/bore/main/LICENSE （2026-12-08）
- **Stars**：11,652。来源：https://api.github.com/repos/ekzhang/bore （2026-12-08）
- **最近 release**：`v0.6.0`，`published_at` 2025-06-09 20:13:37 UTC；仓库 `pushed_at` 2026-02-04。来源：https://api.github.com/repos/ekzhang/bore/releases/latest （2026-12-08）
- **Windows x64 资产**：`bore-v0.6.0-x86_64-pc-windows-msvc.zip`，673,531 B（0.64 MiB）；包内 `bore.exe` 实测 1,782,784 B（1.70 MiB，压缩包下载至临时目录后读取条目大小）。来源：https://github.com/ekzhang/bore/releases/download/v0.6.0/bore-v0.6.0-x86_64-pc-windows-msvc.zip （2026-12-08）
- **服务端形态**：可选。官方公共实例 `bore.pub`；也可在自有机器跑 `bore server` 自建。来源：https://raw.githubusercontent.com/ekzhang/bore/main/README.md （2026-12-08）
- **账号**：不需要。
- **TLS / 加密**：README 未声明 TLS 或传输加密；协议为裸 TCP 隧道。是否存在其他加密层**未核实**。
- **鉴权**：可选预共享密钥，客户端 `--secret` / 环境变量 `BORE_SECRET`，服务端同参；不配置则公共实例无额外鉴权。
- **典型用途**：README 自述"modern, simple TCP tunnel in Rust that exposes local ports to a remote server"，仅做 TCP 转发，远程端口随机分配；约 400 行 Rust，单二进制同时承担 client/server。
- **场景适配**：体积最小、命令最简单；但公共实例由第三方运营（可用性、日志留存、滥用策略未核实），且加密面未核实，不适合承载敏感本地端口；自建同样需要公网服务器。第一版不采用。

### 3.4 rathole

- **仓库**：https://github.com/rathole-org/rathole （旧路径 `rapiz1/rathole` 重定向至此；API `full_name` 返回 `rathole-org/rathole`）
- **许可证**：Apache License 2.0（`LICENSE` 首行 "Apache License / Version 2.0, January 2004"；API `spdx_id = Apache-2.0`）。来源：https://api.github.com/repos/rathole-org/rathole ；https://api.github.com/repos/rathole-org/rathole/contents/LICENSE （2026-12-08）
- **Stars**：14,534。来源：同上 API（2026-12-08）
- **最近 release**：`v0.5.0`，`published_at` 2023-10-01 10:14:10 UTC；分支 `pushed_at` 2026-08-23（有提交活动，但此后未发布新 release）。来源：https://api.github.com/repos/rathole-org/rathole/releases/latest （2026-12-08）
- **Windows x64 资产**：`rathole-x86_64-pc-windows-msvc.zip`，1,644,348 B（1.57 MiB）；包内 exe 单文件体积**未核实**（压缩包下载被网络确认超时阻断）。来源：同 releases/latest 接口（2026-12-08）
- **服务端形态**：必须自建。README："To use rathole, you need a server with a public IP"；无官方托管。来源：https://raw.githubusercontent.com/rathole-org/rathole/main/README.md （2026-12-08）
- **账号**：不需要。
- **TLS / 加密**：README "Security" 节：可选 Noise Protocol 加密，无需自签证书；同时支持 TLS；详见 `docs/transport.md`。
- **鉴权**：每个服务的 token **强制**配置，client/server 双侧必须一致；可在 client 侧配 `default_token` 作为缺省。
- **典型用途**：frp/ngrok 类 NAT 穿透，Rust 编写，定位轻量高性能；配置分服务端/客户端两侧。
- **场景适配**：自建路线能力完备；但最新 release 距今约三年，无新二进制分发渠道，漏洞修复与供应链可信度需打问号。自建路线优先选 frp，rathole 仅作备选记录。

### 3.5 tailscale

- **仓库**：https://github.com/tailscale/tailscale
- **许可证**：BSD 3-Clause "New" or "Revised" License（`LICENSE` 首行 "BSD 3-Clause License"，Copyright (c) 2020 Tailscale Inc & contributors；API `spdx_id = BSD-3-Clause`）。来源：https://api.github.com/repos/tailscale/tailscale ；https://raw.githubusercontent.com/tailscale/tailscale/main/LICENSE （2026-12-08）
- **Stars**：40,474。来源：同上 API（2026-12-08）
- **最近 release**：`v1.106.4`，`published_at` 2026-12-04 05:58:52 UTC；该 GitHub release **assets = 0**（不在 GitHub 附带二进制）。来源：https://api.github.com/repos/tailscale/tailscale/releases/latest （2026-12-08）
- **Windows x64 分发**：官方下载站提供 `tailscale-setup-1.106.4-amd64.msi` 与 `tailscale-setup-1.106.4.exe`（自解压全量安装器，内嵌各架构 MSI）；页面注明 "These files are Windows installers"，要求 Windows 10 / Server 2016 及以上。安装包体积**未核实**（下载站页面未列大小，HEAD 请求未执行成功）。来源：https://pkgs.tailscale.com/stable/ ；https://tailscale.com/download/windows （2026-12-08）
- **服务端形态**：官方托管协调服务器（control plane，免费档可用）；开源仓库本身是客户端/节点实现。完全自建协调面需第三方 Headscale（独立项目，不在本仓库取证范围内，现状未核实）。
- **账号**：需要。下载页 "Install the app and sign in to get started"；设备加入 tailnet 需注册/SSO 登录。来源：https://tailscale.com/download/windows （2026-12-08）
- **TLS / 加密**：组网底层 WireGuard 加密；Funnel 由节点自动签发 HTTPS 证书。
- **鉴权**：tailnet 设备身份 + 访问控制策略文件（ACL）；API 用 access token（控制台生成，1–90 天可过期、可撤销）；Funnel 要求策略文件含 `funnel` nodeAttr 限定哪些成员可用。来源：https://tailscale.com/kb/1101/acl-start ；https://tailscale.com/kb/1223/funnel （2026-12-08）
- **典型用途**：
  - Mesh VPN：同一 tailnet 内设备按 Tailscale IP/MagicDNS 互访；对端设备必须先加入 tailnet。
  - **Funnel**：把 tailnet 内服务经 Tailscale 中继暴露到公网。默认关闭、双重确认（CLI 弹 Web 同意页）；仅 TLS；监听端口限 443 / 8443 / 10000；前置条件：Tailscale v1.38.3+、MagicDNS 开启、tailnet HTTPS 证书、策略文件 `funnel` 属性；中继服务器不可解密端到端流量。来源：https://tailscale.com/kb/1223/funnel ；https://tailscale.com/kb/1223/tailscale-funnel/ （2026-12-08）
- **场景适配**：
  - 受信设备互访（例如自己的手机/笔记本加入同一 tailnet 后访问本机调试服务）：安全模型最稳。
  - 给任意外部设备一次性公开链接：不是 Tailscale 的默认模型；Funnel 前置条件多、端口受限、域名固定为 tailnet 子域，不适合"临时外链分享"。
  - 随包集成：Windows 侧是系统服务安装器，不是便携单文件，与 Electron 应用随包解包二进制的模式不匹配；更适合引导用户自行安装。

### 3.6 ngrok v3（商业反例）与 legacy 开源版

**ngrok v3 agent**

- **源码**：闭源。ngrok FAQ 明确："There are no open source versions of the ngrok Agent and the source code is not available." GitHub 组织 https://github.com/ngrok 下仅托管 SDK/库（如 `ngrok/ngrok-go`），无 agent 仓库。来源：https://ngrok.com/docs/faq/faq （2026-12-08）
- **下载**：Windows 64-bit zip，`https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip`（Equinox 为 ngrok 全资分发渠道）；zip 体积**未核实**。来源：https://ngrok.com/docs/gateway/device-gateway/windows ；https://ngrok.com/download/windows （2026-12-08）
- **服务端形态**：官方托管，agent 对接 ngrok 云，不可自建服务端。
- **账号**：必须。安装后 `ngrok config add-authtoken <token>`，authtoken 取自 ngrok dashboard。
- **TLS**：边缘终止 TLS。
- **鉴权**：authtoken + Traffic Policy（OAuth / OIDC / Basic Auth / IP CIDR 限制，部分能力付费）。TCP 端点在免费档也需先绑定有效支付方式。来源：https://ngrok.com/docs/faq/faq ；https://ngrok.com/use-cases/share-localhost （2026-12-08）
- **反例价值**：交互体验（一条命令出 URL、免费 dev 域名、策略编排）是行业参照；但强制账号、厂商锁定、数据经 ngrok、agent 闭源，与"基于开源项目、可随包审计"的决策冲突，不进入候选实现。

**legacy 开源版 inconshreveable/ngrok**

- **仓库**：https://github.com/inconshreveable/ngrok
- **许可证**：API `license.spdx_id = NOASSERTION`；`LICENSE` 文件头写 "Copyright 2013 Alan Shreve / Licensed under the Apache License, Version 2.0"；二者不一致的原因**未核实**。来源：https://api.github.com/repos/inconshreveable/ngrok ；https://api.github.com/repos/inconshreveable/ngrok/contents/LICENSE （2026-12-08）
- **Stars**：24,366；仓库 `archived = true`。来源：同上 API（2026-12-08）
- **版本**：无 GitHub release（releases/latest 返回 404）；最后 tag `1.7.1`（发布日期未核实）。FAQ 注明原始开源 ngrok agent 1.x 已不再开发、支持或维护。来源：https://api.github.com/repos/inconshreveable/ngrok/tags ；https://ngrok.com/docs/faq/faq （2026-12-08）
- **结论**：停止维护的历史代码，不能作为现代方案依据。

---

## 4. 三种集成模式对比

### 4.1 模式定义

- **A) 内置二进制 + 配置模板 + 一键启停**：隧道客户端二进制随安装包进入 `resources/`（现有 `asarUnpack: resources/**` 通道），应用生成配置模板、拉起/停止子进程，UI 展示状态与公网入口。
- **B) 只做引导**：不随包分发二进制；应用检测本机 PATH/常见目录是否已安装，给出安装命令、配置样例与手动启停说明；不负责子进程生命周期。
- **C) 混合**：零配置托管路线（cloudflared）内置；自建服务端路线（frp/rathole）只做引导。

### 4.2 对比表

| 维度 | A 内置二进制 | B 只做引导 | C 混合 |
| --- | --- | --- | --- |
| 随包体积 | 直接增加：cloudflared exe 53.01 MiB；frp zip 13.80 MiB（包内 exe 体积未核实）；bore 解压 1.70 MiB；rathole zip 1.57 MiB | 0 增加 | 仅内置托管侧二进制（53.01 MiB，或按需下载缓存）；自建侧 0 增加 |
| 许可证随包义务 | 随包分发需在应用许可/致谢页保留各 LICENSE 与 NOTICE（Apache-2.0 / MIT / BSD-3-Clause 均允许再分发）；独立子进程方式与宿主 AGPL-3.0 的交互边界建议合规复核 | 无随包分发义务；用户自行获取二进制 | 仅托管侧二进制承担随包义务 |
| 更新方式 | 版本钉死在应用发布节奏；需随应用版本升级二进制，供应链上要做哈希/签名校验 | 用户自行更新；应用不控制版本，可能遇到旧版/新版命令差异 | 托管侧随应用或按需更新；自建侧用户自管 |
| 防火墙 / 杀软弹窗 | 随包第三方 exe 首次拉起可能触发 Windows SmartScreen / Defender 提示；签名状态需逐候选核实 | 不新增应用自身的弹窗面；用户手动安装时自行处理 | 同 A（仅托管侧） |
| 零配置程度 | 最高：UI 一键出 URL | 最低：依赖用户 shell、PATH、安装步骤 | 托管侧最高，自建侧最低 |
| 供应链可控性 | 二进制来源、哈希、构建流程可在打包期固定；但包内夹带风险集中在应用自身 | 二进制来源由用户判断，应用无法校验完整性 | 托管侧打包期固定；自建侧引导用户从官方 release 获取并可校验校验和 |
| 运维与崩溃清理 | 应用可统一管理进程生命周期、退出兜底清理、审计留痕 | 进程脱离应用管控，崩溃/残留需用户自理 | 托管侧应用管控；自建侧用户自理 |
| 适用候选 | cloudflared（托管零配置）；不建议内置 rathole/bore | frp、rathole、tailscale、bore（自建/安装器类） | cloudflared 内置 + frp 引导（推荐） |

### 4.3 模式结论

- **不推荐纯 A**：把自建路线二进制也随包，会同时背上体积、许可证义务、杀软误报与更新负担，而自建路线本就要求用户自备服务器，内置收益低。
- **不推荐纯 B**：主场景"临时把本地 HTTP 服务分享出去"的核心价值是零配置；纯引导把安装命令、PATH、版本差异都甩给用户，体验不达标。
- **推荐 C**：按"谁提供公网入口"拆分——托管入口对应的客户端内置以拿到一键体验；自建入口对应的客户端只做引导，把服务器成本与运维边界留在用户侧。

---

## 5. 默认安全策略（硬性）

> 以下为方案默认策略，**不是可选项**；任何隧道实现都必须满足，评审时逐条可验证。

### 5.1 上游只绑本地回环

- 隧道代理的本地目标地址必须是 `127.0.0.1`（或 `::1`）；配置生成与启动校验**拒绝**把 `0.0.0.0`、局域网网卡地址、公网地址作为被代理上游。
- UI 与审计记录中明确展示本次隧道的上游绑定地址；不允许界面出现"监听所有网卡"的开关。
- 依据：本场景要暴露的是应用本机起的临时本地服务；回环绑定可避免在出网前先在局域网侧扩大暴露面。

### 5.2 adb 5555 默认不暴露（高风险端口专项）

- **风险说明（必须写进 UI 与文档）**：adb 协议本身没有鉴权，任何能连到该端口的人都可向设备下发 shell 命令、推送/拉取文件、安装 APK，等同获得设备的远程控制能力；把 adb 暴露到公网等于把 AVD/真机交给拿到地址的人。
- **第一版**：隧道能力不提供 adb 5555 入口，配置模板与端口白名单中排除 adb 相关端口。
- **后续如评估开放**，必须同时满足：
  1. 显式二次确认弹窗，文案写明"无鉴权 adb 出网 = 远程设备控制权"的风险；
  2. 该隧道实例使用独立随机令牌/访问策略，不复用其他凭证；
  3. 仅走 TLS 通道，不接受明文隧道；
  4. 默认关闭，单次显式开启；断开后凭证作废；
  5. 审计记录单独标记"adb 暴露"事件。

### 5.3 每实例独立随机凭证 / 子域名，可随时撤销

- 每次开启隧道生成独立的随机子域名或临时 token；不沿用历史会话凭证，不在多个隧道间复用。
- 自建路线：每个隧道实例独立 token，不与其他服务共用；应用侧不固化全局共享密钥。
- 断开会话即作废本次凭证；提供"立即撤销/重置"入口，不依赖远端平台保留有效期。

### 5.4 日志脱敏与启停审计

- 日志与状态记录**不得打印** token / PSK / authtoken / 凭证文件内容；除公网入口标识（子域名/端口）外，不记录经过隧道的设备数据（屏幕内容、文件、shell 输出、请求体）。
- 每次启停留痕：时间戳、目标上游（回环地址+端口）、公网入口标识、隧道类型、启动/断开结果；记录本地保存，可供审计查看。
- 子进程 stdout/stderr 进入应用日志前经过脱敏过滤。

### 5.5 默认关闭、一次性会话与 TTL

- 隧道功能默认关闭；不随应用启动自动连接，必须用户在面板显式开启。
- 提供"一次性会话"模式：会话结束（断开、TTL 到期、应用退出、崩溃兜底）即终止子进程并清理临时配置与凭证。
- 提供 TTL 选项（第一版默认 30 分钟，可选 5 / 15 / 30 / 60 分钟）；到期自动切断并在 UI 提示；不做长期常驻隧道。

---

## 6. 最小可用版本的范围

### 6.1 v1 只做什么

| 项 | v1 范围 |
| --- | --- |
| 暴露对象 | 仅本机 `127.0.0.1` 上由应用登记的 HTTP/HTTPS 本地服务（白名单端口/路径）；上游地址经 §5.1 校验 |
| 隧道路线 | 内置 cloudflared Quick Tunnel（混合模式 C 托管侧）；frp 仅提供引导文案与配置模板，不内置二进制 |
| 会话模型 | 一次性会话；默认 TTL 30 分钟（5/15/30/60 可选）；到期自动断；应用退出/崩溃兜底清理子进程与临时凭证 |
| 切断能力 | 主界面显著"断开"按钮：终止子进程 → 清理临时配置/凭证 → 写审计记录；状态实时可见 |
| 安全控制 | 落地 §5.1、§5.3、§5.4、§5.5；adb 端口列入排除清单（§5.2） |
| 明示文案 | UI/文档说明：流量经 Cloudflare 边缘、Quick Tunnel 仅供测试开发、URL 持有即可访问、本地上游服务需自行设保护 |

### 6.2 v1 明确不做

- 不暴露 adb 5555 / 真机 adb / 任意裸 TCP 端口。
- 不内置 frp / rathole / bore / tailscale 二进制；不提供自建服务端的托管或代运维。
- 不做 Named Tunnel 账号接入、自定义域名、长期常驻隧道、开机自启隧道。
- 不实现 TCP/UDP 转发、P2P、端口复用等高级能力。

### 6.3 v1 之后的候选评估门槛

- 自建路线引导（frp）：用户填入自有 VPS 地址 + token，应用生成 frpc 配置模板并可检测本机 frpc；不随包。
- adb 受控暴露：按 §5.2 的五项前置条件单独立项评审。
- Tailscale 受信组网：仅在"外部访问方可加入 tailnet"的明确需求下评估，走引导安装，不做随包。

---

## 7. 未核实项

| # | 未核实内容 | 原因 / 后续取证建议 |
| --- | --- | --- |
| 1 | frp Windows zip 内 `frpc.exe` / `frps.exe` 解压后单文件体积 | 压缩包未下载完成；后续下载 v0.72.0 zip 后读取条目大小即可 |
| 2 | rathole Windows zip 内 exe 单文件体积 | 下载被网络确认超时阻断；API 仅提供压缩包大小 1,644,348 B |
| 3 | Tailscale Windows MSI/EXE 安装包体积 | GitHub release 无资产；pkgs 下载站页面未列大小，HEAD 请求未执行成功 |
| 4 | ngrok v3 Windows zip 体积 | 未下载 equinox 分发包；不影响其闭源/强制账号的反例结论 |
| 5 | bore 传输是否存在加密层 | README 未声明 TLS/加密；需查 bore 源码协议实现或 issues 确认 |
| 6 | cloudflared Quick Tunnel 是否支持原生 TCP 转发 | Quick Tunnel 官方文档仅示例 HTTP/HTTPS 本地 Web 服务；TCP 路由能力需查 Cloudflare 对应付费/命名隧道文档 |
| 7 | legacy ngrok LICENSE 的 API `NOASSERTION` 与文件头 Apache-2.0 不一致原因 | 需比对 LICENSE 全文与附加条款；该仓库已归档，不影响主结论 |
| 8 | rathole 后续 release 计划 | 分支有提交（`pushed_at` 2026-08-23）但最新 release 仍为 v0.5.0（2023-10-01）；发布节奏需关注仓库 releases 页 |
| 9 | Headscale（第三方 Tailscale 协调服务器）当前维护状态与兼容性 | 不在本次取证范围；如评估完全自建 Tailscale 控制面需另立项调研 |
| 10 | 各候选 Windows 二进制的代码签名状态 | 本次未逐一核验签名证书；若进入内置打包，需在打包期做签名/哈希校验记录 |

---

### 附：主要来源清单（查询日期均为 2026-12-08）

- GitHub API 仓库元数据：`https://api.github.com/repos/fatedier/frp`、`https://api.github.com/repos/cloudflare/cloudflared`、`https://api.github.com/repos/ekzhang/bore`、`https://api.github.com/repos/rathole-org/rathole`、`https://api.github.com/repos/tailscale/tailscale`、`https://api.github.com/repos/inconshreveable/ngrok`
- GitHub API releases：上述各仓库 `/releases/latest`、`/releases/latest` assets 列表与 `browser_download_url`
- 许可证正文：各仓库 `LICENSE`（raw.githubusercontent.com / contents API 解码）
- frp README：https://raw.githubusercontent.com/fatedier/frp/dev/README.md
- cloudflared README：https://raw.githubusercontent.com/cloudflare/cloudflared/master/README.md
- Cloudflare Quick Tunnels 文档：https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/
- bore README：https://raw.githubusercontent.com/ekzhang/bore/main/README.md
- rathole README：https://raw.githubusercontent.com/rathole-org/rathole/main/README.md
- Tailscale 下载：https://tailscale.com/download/windows ；https://pkgs.tailscale.com/stable/
- Tailscale ACL / Funnel：https://tailscale.com/kb/1101/acl-start ；https://tailscale.com/kb/1223/funnel ；https://tailscale.com/kb/1223/tailscale-funnel/
- ngrok 文档：https://ngrok.com/docs/faq/faq ；https://ngrok.com/download/windows ；https://ngrok.com/docs/gateway/device-gateway/windows ；https://ngrok.com/use-cases/share-localhost
- 仓库内打包配置：`electron-builder.yml`（`resources/**/*` files + `asarUnpack: resources/**`）
