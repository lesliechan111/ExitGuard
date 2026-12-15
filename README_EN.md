# ExitGuard

[简体中文](README.md) | **English**

![Version](https://img.shields.io/badge/version-v0.4.1-10b981)
![Platform](https://img.shields.io/badge/platform-macOS%2012%2B%20(Apple%20Silicon)-111827)
![Core](https://img.shields.io/badge/core-sing--box%201.14-059669)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%2B%20React%2019%20%2B%20Rust-3b82f6)
![License](https://img.shields.io/badge/license-GPL--3.0-f59e0b)

**ExitGuard** is a macOS chain-proxy and egress-IP lock desktop client built with **Tauri 2**, **React 19**, **Rust**, and **sing-box 1.14**. Paste a transit subscription plus one or more dedicated landing proxies (such as static residential SOCKS5/HTTP or VLESS/Trojan endpoints) — ExitGuard automatically builds the two-hop chain, locks your egress IP with **zero silent fallback**, pins specific domains (including IP-whitelisted domestic APIs) to dedicated exits, enforces a macOS `pf` firewall Kill Switch, and prevents DNS, IPv6, QUIC, and WebRTC leaks.

> **Disclaimer:** ExitGuard is strictly a client-side proxy configuration and leak-prevention tool. It does not provide, bundle, endorse, or sell any proxy servers or network services.

![ExitGuard v0.4.0 Dashboard & Live Topology Beam](docs/preview-dashboard.svg)

![ExitGuard Diagnostics](docs/preview-diagnostics.svg)

## Download (macOS Apple Silicon)

Download the latest release (`v0.4.1`, macOS 12+ · Apple Silicon M1/M2/M3/M4) from [**GitHub Releases**](https://github.com/lesliechan111/ExitGuard/releases/latest):

- **DMG Installer**: [`ExitGuard_0.4.1_aarch64.dmg`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.4.1/ExitGuard_0.4.1_aarch64.dmg)
- **App Archive**: [`ExitGuard_0.4.1_macos_aarch64_app.zip`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.4.1/ExitGuard_0.4.1_macos_aarch64_app.zip)

Because the binary is not notarized with an Apple Developer ID yet, clear the macOS quarantine attribute once after dragging `ExitGuard.app` into `/Applications`:

```bash
sudo xattr -cr /Applications/ExitGuard.app
```

- After upgrading to `v0.4.1`, click **Settings → System Service → Reinstall** once to upgrade the LaunchDaemon helper to `v0.3.1` (session-scoped Kill Switch that never locks out macOS Setup Assistant / OS upgrades / captive Wi-Fi, plus retryable boot DNS self-healing).

## What's New in v0.4.0 (macOS Desktop UI 2.0 + Reliability)

- **Native Desktop Workspace (`shadcn-admin` + `TweakCN`)**:
  - Collapsible sidebar (`⌘B`) with quick Exit Switcher, keyboard page navigation (`⌘1–5`, `⌘,`), and a **`⌘K` global Command Palette** for instant exit/mode switching, Kill Switch toggling, theme switching, and terminal proxy export copying.
  - **3 Built-in Theme Presets × Dark / Light / System**: Zinc Emerald, Linear Indigo, and Claude Warm Stone.
  - **Menu-Bar-Only Mode**: Optionally hide the macOS Dock icon while keeping a live in-place macOS menu bar status tray.
- **Interactive SVG Animated Multi-Branch Network Topology**:
  - Dot-matrix SVG canvas displaying live animated directional streams and sequential per-hop comet pulses across Domestic Direct, Pinned Whitelist Exception, Two-Hop Encrypted Main Chain, and Selective Transit Offload branches, plus hop-specific red circuit-breaker cut-off indicators (`✕`) and click-to-configure nodes.
  - Real-time upload/download throughput (`1.5s` polling) and a live 4-metric Exit Telemetry strip (locked IP, observed egress, relay latency, last verification timestamp).
- **Live Connections DataTable & Inspector Sheet**: Search (`⌘F`), filter by rule/outbound/process, close individual or all connections, and inspect metadata in a slide-over right-hand sheet.
- **Self-Healing Daemon, Hop-by-Hop Diagnosis & Encrypted Backup**:
  - macOS sleep/wake and Wi-Fi change network/DNS self-healing, 10 MiB log rotation, periodic silent subscription auto-updates, macOS system notifications on block/recovery, and **PBKDF2 + AES-256-GCM** encrypted profile backup & restore.

## Key Features

- **Zero-YAML Two-Hop Chaining**: Automatically chains `Transit Pool (auto latency-tested) -> Dedicated Exit IP` without hand-writing Clash `dialer-proxy` rules.
- **Fail-Closed Exit IP Lock (Zero Fallback)**: Starts in `Lockdown` mode and continuously verifies your actual egress IP through an isolated probe inbound (`127.0.0.1:17891`). If the exit IP drifts or goes offline, protected overseas traffic is immediately blocked, live connections are dropped, and the daemon diagnoses whether Hop 1 (transit) or Hop 2 (dedicated exit) failed — it **never** silently falls back to shared transit IPs.
- **Multi-Exit Management & Sub-Second Hot Switching**: Save multiple dedicated exits, each pinned to its own expected egress IP and transit mode. Switch manually in one click without tearing down TUN; ExitGuard never auto-hops between exits on failure.
- **Three Overseas Routing Modes**:
  1. **All via Dedicated Exit** *(default)*: Every non-CN request exits through your selected dedicated IP.
  2. **Selective Transit Offload**: Keeps all overseas traffic (including Claude, ChatGPT, Google OAuth, and unknown sites) locked to your dedicated exit by default, offloading **only** the high-bandwidth presets or custom domains you explicitly select (YouTube, Streaming, GitHub/Dev, HuggingFace/Models, Gaming, Telegram).
  3. **Direct Transit**: Routes all overseas traffic directly through your transit subscription without consuming metered residential bandwidth (works even with 0 dedicated exits configured), while preserving leak protection and the `pf` Kill Switch.
- **Per-Domain Pinned Exit Rules & Exact / Wildcard Matching**:
  - Force any specific domain (including domestic IP-whitelisted endpoints like `api.weixin.qq.com`) to either **follow the active exit** or stay **permanently pinned to a specific dedicated exit IP**, with instant live reload on save.
  - Unified pattern syntax across Dashboard and Settings with **specificity-first ordering** (`exact` > deeper subdomain `suffix` > parent `suffix` > `wildcard` / `keyword`):
    - `qpic.cn` or `*.qpic.cn` *(default)*: matches domain and all subdomains (`domain_suffix`)
    - `=api.weixin.qq.com` or `full:api.weixin.qq.com`: exact hostname match only (`domain`)
    - `img-*.qpic.cn` or `*.wx.*.qq.com`: wildcard pattern match (`domain_regex`)
    - `*wxamedia*` or `keyword:wxamedia`: substring fuzzy match (`domain_keyword`)
- **Three-Tier Split DNS & Anti-Detect Leak Prevention**:
  - **Domestic Direct Domains**: Resolved via low-latency Tencent DNSPod (`119.29.29.29`) with built-in media CDN coverage (e.g. `qpic.cn`, `wxamedia.com`, `servicewechat.com`) for instant domestic image/video loading.
  - **Proxy Server Hostnames**: Resolved via encrypted DoH (`https://223.5.5.5`) to prevent ISP UDP-53 hijacking.
  - **Overseas & Protected Domains**: 100% resolved via encrypted remote DoH (Cloudflare / Google / Quad9) **inside the dedicated exit tunnel** using **Real-IP mode** by default (eliminating `198.18.0.0/15` Fake-IP blackhole fingerprints, with optional Fake-IP toggle).
  - Global rule-0 `HTTPS/SVCB` suppression, macOS system DNS takeover, public IPv6 & overseas QUIC blocking, persistent macOS `pf` firewall Kill Switch (`com.apple/250.ExitGuard`, with seamless privileged subscription refresh even while armed), and competing VPN/TUN conflict detection.
- **Multi-Source One-Click Diagnostics**: Built-in end-to-end checks for overseas & domestic split IPs, multi-source ISP/ASN, **Residential vs. Hosting** & **Native vs. Broadcast** classification, **0–100 fraud risk score**, multi-node DNS leak test, IPv6 leak test, and local WebRTC STUN leak test.
- **10 Protocols Supported**: Shadowsocks (SIP002 / 2022 / `obfs-local` / `v2ray-plugin`), VMess, VLESS (Reality / XTLS-Vision), Trojan, Hysteria2, TUIC, SOCKS5, HTTP(S), AnyTLS, WireGuard, plus vendor `host:port:user:pass` strings, Shadowrocket Base64 URIs, and Clash YAML / Base64 / URI / sing-box JSON subscriptions.

## Build from Source

Prerequisites: macOS 12+, Node.js 20+, Rust stable, `curl`.

```bash
npm install
npm run prepare:bins
npm test
npm run test:integration
cargo test -p exitguard-helper
npm run app:build
```

## Uninstall System Service

Open **Settings → System Service → Uninstall** inside ExitGuard to stop the core, flush the `pf` firewall anchor, restore original macOS DNS settings, and remove `/Library/LaunchDaemons/com.exitguard.helper.plist` in one click.

## License

Built on [sing-box](https://github.com/SagerNet/sing-box) and licensed under [GPL-3.0-or-later](LICENSE).
