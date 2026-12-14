# 出口守护 ExitGuard

**简体中文** | [English](README_EN.md)

![Version](https://img.shields.io/badge/version-v0.2.3-10b981)
![Platform](https://img.shields.io/badge/platform-macOS%2012%2B%20(Apple%20Silicon)-111827)
![Core](https://img.shields.io/badge/core-sing--box%201.14-059669)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%2B%20React%20%2B%20Rust-3b82f6)
![License](https://img.shields.io/badge/license-GPL--3.0-f59e0b)

面向**固定独享出口 IP** 与**链式代理**场景的一体化 macOS 桌面客户端。只需填入 **「前置中转订阅（机场）」** 与 **「一个或多个独享落地出口 IP」**，无需手写 Clash `dialer-proxy` 或折腾复杂规则，应用自动编排双跳链式路由、多出口独立锁 IP 与热切换、按需分流、指定域名（含国内白名单接口）绑定专属出口，以及 macOS `pf` 系统防火墙级断网保护。

> 免责声明：本项目仅为开源网络代理配置与防泄漏管理客户端，不提供、不内置、不推荐、不售卖任何代理节点或网络接入服务。请严格遵守所在地法律法规及目标服务使用条款。

![ExitGuard 概览与三模式分流](docs/preview-dashboard.svg)

![ExitGuard 一键纯净度与防泄漏体检](docs/preview-diagnostics.svg)

## 下载与安装（macOS Apple Silicon）

前往 [**GitHub Releases**](https://github.com/lesliechan111/ExitGuard/releases/latest) 下载最新版（`v0.2.3`，macOS 12+ · Apple Silicon M1/M2/M3/M4）：

- **DMG 安装镜像**：[`ExitGuard_0.2.3_aarch64.dmg`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.2.3/ExitGuard_0.2.3_aarch64.dmg)
- **App 压缩包**：[`ExitGuard_0.2.3_macos_aarch64_app.zip`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.2.3/ExitGuard_0.2.3_macos_aarch64_app.zip)

1. 双击打开 `.dmg`（或解压 `.zip`），将 **ExitGuard.app** 拖入 `/Applications`（应用程序）。
2. 因安装包暂未附加 Apple Developer ID 公证，从浏览器下载后首次启动若提示「无法验证开发者 / 已损坏」，在终端执行一次：
   ```bash
   sudo xattr -cr /Applications/ExitGuard.app
   ```
   即可正常打开。从 `v0.2.1` / `v0.2.2` 升级只需覆盖 `ExitGuard.app`，无需重新安装系统守护服务。

## 解决什么痛点？

在通用客户端（Clash 系 / Shadowrocket）中手动拼装「中转订阅 + 静态住宅/VPS 独享落地 IP」常见四大痛点：
1. **配置繁琐易错**：需要手写 `dialer-proxy` / 前置代理、DNS 分流、IPv6 与 QUIC 阻断规则，订阅更新后还容易被覆盖。
2. **故障静默回落**：通用策略组在落地 IP 抖动时会悄悄回落到共享中转节点，导致对 IP 一致性敏感的 AI / 海外业务触发风控。
3. **Fake-IP 指纹与泄漏**：默认 Fake-IP（`198.18.0.0/15`）易被部分高风控站点检测出 DNS 黑洞特征；内核崩溃时缺少系统防火墙兜底会直接裸连。
4. **国内白名单接口难兼顾**：微信公众号发布接口（`api.weixin.qq.com`）等要求固定白名单出口 IP，但若粗暴代理整个微信域名又会拖慢微信聊天图片与公众号媒体加载。

| 维度 | 通用 Clash 客户端 | Shadowrocket | 出口守护 ExitGuard |
| :--- | :--- | :--- | :--- |
| **链式配置门槛** | 手写 `dialer-proxy` / YAML 覆写 | 逐个节点手动挂前置代理 | **填中转订阅 + 填落地 IP 即用**，自动生成双跳链路 |
| **多出口管理与切换** | 需手写多套策略组 | 需逐条改前置关系 | **多出口独立锁 IP + 秒级断流热切换**，故障绝不自动乱跳其他出口 |
| **出口一致性担保** | `fallback` 故障会回落共享节点 | 同左 | **Fail-closed 启动 + 零回落锁 IP**：出网 IP 不符或掉线立即阻断受保护流量 |
| **省流与按需分流** | 需手写大量规则集 | 同左 | **三模式一键切**：全部走独享出口 / 按需勾选大流量走机场（其余海外默认仍锁独享）/ 直连机场 |
| **指定域名绑定固定出口** | 需手写高优规则与独立代理组 | 需手动建规则并排优先级 | **支持国内/海外域名永久绑定某条出口 IP**，支持 `=精确域名` / 子域名 / `*通配模糊*` 且实时热生效 |
| **国内与微信加载体验** | 远程/DoH 混用易拖慢国内短 TTL CDN | 视配置而定 | **三层隔离 DNS + 全局拦截 `HTTPS/SVCB`**，微信图片/媒体走国内低延迟同省调度，海外零泄漏 |
| **断网保护（Kill Switch）** | 仅靠 TUN，内核退出即裸连 | `on-demand` 粒度较粗 | **macOS `pf` 系统防火墙锚点**，内核崩溃或重启不裸连，且保护开启时仍可无感更新订阅 |
| **反指纹与一键体检** | 默认多为 Fake-IP，需去外部网站自测 | 同左 | 默认 **真实远端 DoH**（可选 Fake-IP）+ **内置多源纯净度/欺诈分/DNS/IPv6/WebRTC 一键体检** |

## 三种出网模式与路由拓扑

```text
本机全部流量 (utun225 全局接管 + 系统 DNS 接管 + pf 防火墙断网保护)
 ├── 1. 指定域名强制走独享出口（最高优先级，支持国内白名单域名如 =api.weixin.qq.com）
 │       ├── 跟随当前选中的独享出口，或
 │       └── 永久固定走某一条指定出口 IP（即使主出口切换或处于「直连机场」模式也保持固定）
 ├── 2. 局域网 / 自定义强制直连 / 国内域名 (geosite-cn + 微信媒体 CDN 兜底) / 国内 IP (geoip-cn)
 │       └── 本地物理网卡直连（腾讯 DNSPod 119.29.29.29 低延迟国内解析）
 └── 3. 海外流量（概览页一键热切换）：
         ├── 【全部走独享出口】（默认）：100% 海外流量 ──▶ 机场自动测速中转 ──▶ 当前选中的独享出口 IP（严格锁 IP）
         ├── 【按需分流走机场】：仅勾选的大流量服务（YouTube / 流媒体 / GitHub / HuggingFace / Steam / Telegram / 自定义）──▶ 机场直出
         │                     其余所有海外（Claude、ChatGPT、Google 账号/OAuth、未知新站）──▶ 默认仍锁死走独享出口 IP
         └── 【直连机场】：全部海外 ──▶ 机场节点直出（不消耗独享流量，支持 0 独享出口启动，保留防泄漏与断网保护）
```

## 自定义域名精确 / 模糊匹配与智能优先级

在 **「概览 → 指定域名强制走独享出口」** 与 **「设置 → 自定义分流」**（强制直连 / 走机场直出 / 强制走独享出口）中，统一支持以下 4 种直观匹配语法，保存后**自动热重载立即生效**：

| 匹配范围 | 填写示例 | 底层规则 | 匹配效果 |
| :--- | :--- | :--- | :--- |
| **含子域名（默认）** | `qpic.cn` 或 `*.qpic.cn` | `domain_suffix` | 同时匹配 `qpic.cn` 及所有子域名（如 `mmbiz.qpic.cn`、`mmsns.qpic.cn`） |
| **仅精确域名** | `=api.weixin.qq.com` 或 `full:api.weixin.qq.com` | `domain` | **仅**匹配 `api.weixin.qq.com` 本身，绝不影响 `mp.weixin.qq.com` 等其他子域名 |
| **通配符模糊** | `img-*.qpic.cn` 或 `*.wx.*.qq.com` | `domain_regex` | 支持任意位置 `*` 通配匹配 |
| **关键词模糊** | `*wxamedia*` 或 `keyword:wxamedia` | `domain_keyword` | 域名任意位置包含该关键词即匹配 |

- **父子域名特异性自动优先**：无论写在哪个框，系统都会按 **`仅精确域名 (=)` > `更深层级的子域名` > `宽泛父域名` > `通配符 / 关键词模糊`** 自动排序；同等特异性下按 `强制走独享出口 > 强制直连 > 走机场直出` 决胜。
- **典型场景（微信公众号 API 固定白名单 IP + 微信聊天图片秒开）**：
  只需在概览页添加 `api.weixin.qq.com`，下拉选择 **「仅精确域名」** 并绑定到已加入公众号白名单的那条独享出口 IP；其余微信聊天图片、公众号图文与小程序媒体（`qpic.cn`、`qlogo.cn`、`wxamedia.com`、`servicewechat.com` 等）已内置国内媒体直连兜底，全部走本地高速直连。

## 防泄漏、反指纹与安全机制

- **三层隔离 DNS 架构**：
  - **国内直连域名**：经 `119.29.29.29`（腾讯 DNSPod）低延迟解析，适配国内图片/音视频 CDN 超短 TTL 同省边缘调度；
  - **代理节点自身域名**：经 `https://223.5.5.5` 加密 DoH 解析，防止运营商 UDP 53 抢答污染中转或落地服务器连接；
  - **AI / 海外 / 所有未知随机探测域名**：100% 经独享出口隧道内的远程加密 DoH（Cloudflare `1.1.1.1` / Google `8.8.8.8` / Quad9 `9.9.9.9`）查询，默认采用 **真实远端 IP 模式**（消除 `198.18.0.0/15` Fake-IP 黑洞指纹，也可在设置中切换 Fake-IP）。
- **全局首条抑制 `HTTPS / SVCB`（Type 65）**：消除浏览器通过 ECH / QUIC HTTP3 绕过常规分流，同时避免 macOS 与微信 WebView 在国内双栈 CDN 上的双查询等待与 `ipv6hint` 回退卡顿。
- **Fail-closed 出口锁定与零回落**：内核以 `Lockdown` 阻断态启动，由特权守护进程经独立探测通道（`127.0.0.1:17891`）确认实际出口 IP 与锁定 IP 完全一致后才解锁放行；运行期持续巡检，一旦出口掉线或 IP 漂移立即切断受保护流量。
- **防火墙级 Kill Switch 与冲突检测**：基于 macOS 原生 `pf` 锚点（`com.apple/250.ExitGuard`）封死非隧道直连流量，并支持在断网保护开启时由系统服务安全代拉取订阅更新；同时自动检测 Shadowrocket、Clash、Surge 等并行 VPN/TUN 抢路由冲突并给出预警。
- **多信源一键体检**：聚合检测实际海外出口 IP、国内分流 IP、ISP 运营商与 ASN、**住宅 / 机房属性**、**原生 / 广播 IP 属性**、**0–100 欺诈风险评分**，以及多节点随机域名 DNS 泄漏、IPv6 泄漏与本机 WebRTC STUN 泄漏测试。

## 支持的协议与订阅格式

- **节点协议（中转与独享出口通用，共 10 种）**：`Shadowsocks`（SIP002 / 2022 / `obfs-local` / `v2ray-plugin`）、`VMess`、`VLESS`（含 `Reality` / `XTLS-Vision`）、`Trojan`、`Hysteria2`（`hy2`）、`TUIC`、`SOCKS5`、`HTTP(S)`、`AnyTLS`、`WireGuard`，以及静态住宅代理服务商常见的 `ip:port:user:pass` / `user:pass@ip:port` 纯文本格式。
- **订阅格式**：Clash / Mihomo YAML、通用 Base64 节点列表、单行/多行节点分享链接、sing-box JSON（在粘贴框误粘订阅 URL 也会自动识别并拉取）。

## 本地开发与构建

环境要求：macOS 12+、Node.js 20+、Rust stable、`curl`。

```bash
# 1. 安装依赖并准备 sing-box 内核与本地规则集
npm install
npm run prepare:bins

# 2. 运行单元测试（含 sing-box check 语法校验）与三模式双跳实机集成测试
npm test
npm run test:integration

# 3. 开发模式启动
npm run app:dev

# 4. 构建正式版 .app 与 .dmg 安装包
npm run app:build
```

## 卸载系统服务

在应用内 **「设置 → 系统服务 → 卸载」** 点击即可一键停止内核、清理 `pf` 防火墙锚点、恢复系统原始 DNS 并移除 `/Library/LaunchDaemons/com.exitguard.helper.plist`。

## 开源许可证

本项目基于 [sing-box](https://github.com/SagerNet/sing-box) 构建，采用 [GPL-3.0-or-later](LICENSE) 许可证开源。
