# 出口守护 ExitGuard

**简体中文** | [English](README_EN.md)

![Platform](https://img.shields.io/badge/platform-macOS%2012%2B%20(Apple%20Silicon)-111827)
![Core](https://img.shields.io/badge/core-sing--box%201.14-10b981)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%2B%20React%20%2B%20Rust-3b82f6)
![License](https://img.shields.io/badge/license-GPL--3.0-f59e0b)

面向固定出口 IP 与链式代理场景的 macOS 客户端。只需填入 **「前置中转订阅」** 与 **「独享落地出口 IP」**，无需手写 Clash `dialer-proxy` 或复杂 YAML 规则，应用自动编排双跳链式路由、多出口热切换、按需分流、出口 IP 锁定与系统防火墙级断网保护。

> 免责声明：本项目仅为开源网络代理配置与防泄漏管理客户端，不提供、不内置、不推荐、不售卖任何代理节点或网络接入服务。请严格遵守所在地法律法规及目标服务使用条款。

![ExitGuard 概览与三模式分流](docs/preview-dashboard.svg)

![ExitGuard 一键纯净度与防泄漏体检](docs/preview-diagnostics.svg)

## 下载与安装（macOS Apple Silicon）

前往 [**GitHub Releases**](https://github.com/lesliechan111/ExitGuard/releases/latest) 下载最新版安装包：

- **DMG 安装镜像**：[`ExitGuard_0.2.3_aarch64.dmg`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.2.3/ExitGuard_0.2.3_aarch64.dmg)（macOS 12+ · Apple Silicon M1/M2/M3/M4）

1. 双击打开 `.dmg`，将 **ExitGuard.app** 拖入 `/Applications`（应用程序）。
2. 因安装包暂未附加 Apple Developer ID 公证，从浏览器下载后首次启动若提示「无法验证开发者 / 已损坏」，在终端执行一次：
   ```bash
   sudo xattr -cr /Applications/ExitGuard.app
   ```
   即可正常打开。

## 解决什么痛点？

在通用客户端（Clash 系 / Shadowrocket）中手动配置「中转订阅 + 静态住宅落地 IP」通常有三个隐患：
1. **配置繁琐易错**：需要手动维护 `dialer-proxy` / 前置代理、DNS 分流、IPv6 与 QUIC 规则。
2. **故障静默回落**：`url-test` / `fallback` 策略在落地 IP 抖动时会悄悄回落到共享节点，导致对 IP 一致性敏感的业务触发风控。
3. **Fake-IP 指纹与泄漏**：默认 Fake-IP（`198.18.0.0/15`）易被部分高风控站点识别异常；内核异常退出时缺少系统防火墙兜底会直接裸连。

| 维度 | 通用 Clash 客户端 | Shadowrocket | 出口守护 ExitGuard |
| :--- | :--- | :--- | :--- |
| 链式配置门槛 | 手写 `dialer-proxy` / YAML 覆写 | 逐个节点指定前置代理 | **填中转订阅 + 填落地 IP 即用**，自动生成双跳链路 |
| 多出口与切换 | 需手写多套策略组 | 需逐条修改前置关系 | **多出口独立锁 IP + 秒级热切换**，掉线绝不自动乱跳其他出口 |
| 出口一致性担保 | `fallback` 故障会回落共享节点 | 同左 | **零回落 + 出口锁定**：落地 IP 不符或不可达立即阻断受保护流量 |
| 省流分流方式 | 需手写长串规则集 | 同左 | **三模式一键切**：全部走独享出口 / 按需勾选大流量走中转直出（其余海外默认仍走独享）/ 全部直连中转 |
| 启动期保护 | 启动瞬间可能放行未校验流量 | 同左 | **Fail-closed 启动**：探测通道确认落地 IP 无误前，受保护流量保持阻断 |
| 断网保护 | 仅依赖 TUN，内核崩溃即裸连 | 系统 `on-demand` 粒度较粗 | **macOS `pf` 系统防火墙锚点**，内核崩溃或重启电脑均不裸连 |
| 防泄漏与反指纹 | 默认多为 Fake-IP | 同左 | 默认 **真实远端 DoH 解析**（可选 Fake-IP）+ 系统 DNS 接管 + `HTTPS/SVCB` 抑制 + 公网 IPv6 阻断 |
| 体检与纯净度 | 需手动打开多个检测站 | 同左 | **内置一键体检**：出口 IP、多信源原生/住宅属性、0–100 欺诈风险分、分流、DNS、IPv6、WebRTC |

## 三种出网模式

```text
本机全部流量 (utun225 + 系统 DNS 接管)
 ├── 指定域名锁定（支持 =精确域名 / 子域名后缀 / *模糊通配*，含国内接口白名单）──▶ 跟随当前出口或固定走指定出口 IP
 ├── 局域网 / 国内域名 (geosite-cn + 媒体 CDN) / 国内 IP (geoip-cn) ──▶ 直连 (DNSPod 低延迟国内解析)
 └── 海外流量（概览页一键切换）：
      ├── 1. 全部走独享出口：所有海外 ──▶ 中转组 ──▶ 当前选中的独享出口 IP（严格锁 IP）
      ├── 2. 按需分流走中转：仅已勾选高带宽服务（如 YouTube / 流媒体 / GitHub / HuggingFace / 自定义域名）──▶ 中转直出
      │                      其余所有海外（含 Google 账号登录、OAuth、未知新站）──▶ 默认仍锁死走独享出口 IP
      └── 3. 直连中转（机场）：全部海外 ──▶ 中转节点直出（暂停固定 IP 锁定，保留防 DNS/IPv6 泄漏与断网保护）
```

## 支持的协议与订阅格式

- **节点协议（中转与落地出口通用）**：`Shadowsocks`（SIP002 / 2022 / `obfs-local` / `v2ray-plugin`）、`VMess`、`VLESS`（含 `Reality` / `XTLS-Vision`）、`Trojan`、`Hysteria2`（`hy2`）、`TUIC`、`SOCKS5`、`HTTP(S)`、`AnyTLS`、`WireGuard`，以及静态住宅代理常见的 `ip:port:user:pass` / `user:pass@ip:port` 纯文本格式。
- **订阅格式**：Clash / Mihomo YAML、通用 Base64 节点列表、单行/多行节点 URI、sing-box JSON。

## 本地开发与构建

环境要求：macOS 12+、Node.js 20+、Rust stable、`curl`。

```bash
# 1. 安装依赖并下载 sing-box 内核与规则集
npm install
npm run prepare:bins

# 2. 运行单元测试与三模式双跳集成测试
npm test
npm run test:integration

# 3. 开发模式启动
npm run app:dev

# 4. 构建正式版 .app 与 .dmg 安装包
npm run app:build
```

## 卸载系统服务

在应用内 **设置 → 系统服务 → 卸载** 点击即可一键停止内核、清理 `pf` 防火墙锚点、恢复系统 DNS 并移除 `/Library/LaunchDaemons/com.exitguard.helper.plist`。

## 开源许可证

本项目基于 [sing-box](https://github.com/SagerNet/sing-box) 构建，采用 [GPL-3.0-or-later](LICENSE) 许可证开源。
