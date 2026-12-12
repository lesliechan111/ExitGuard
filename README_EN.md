# ExitGuard

[简体中文](README.md) | **English**

![Platform](https://img.shields.io/badge/platform-macOS%2012%2B%20(Apple%20Silicon)-111827)
![Core](https://img.shields.io/badge/core-sing--box%201.14-10b981)
![Stack](https://img.shields.io/badge/stack-Tauri%202%20%2B%20React%20%2B%20Rust-3b82f6)
![License](https://img.shields.io/badge/license-GPL--3.0-f59e0b)

**ExitGuard** is a macOS chain-proxy and egress-IP lock client built with **Tauri 2** and **sing-box**. Paste a transit subscription plus one or more dedicated landing proxies (such as static residential SOCKS5/HTTP or VLESS/Trojan endpoints) — ExitGuard automatically builds the two-hop chain, locks your egress IP with **zero silent fallback**, enforces a macOS `pf` firewall Kill Switch, and prevents DNS, IPv6, QUIC, and WebRTC leaks.

> **Disclaimer:** ExitGuard is strictly a client-side proxy configuration and leak-prevention tool. It does not provide, bundle, endorse, or sell any proxy servers or network services.

![ExitGuard Dashboard](docs/preview-dashboard.svg)

![ExitGuard Diagnostics](docs/preview-diagnostics.svg)

## Download (macOS Apple Silicon)

Download the latest installer from [**GitHub Releases**](https://github.com/lesliechan111/ExitGuard/releases/latest):

- **DMG Installer**: [`ExitGuard_0.2.2_aarch64.dmg`](https://github.com/lesliechan111/ExitGuard/releases/download/v0.2.2/ExitGuard_0.2.2_aarch64.dmg) (macOS 12+ · Apple Silicon M1/M2/M3/M4)

Because the binary is not notarized with an Apple Developer ID yet, clear the macOS quarantine attribute once after dragging `ExitGuard.app` into `/Applications`:

```bash
sudo xattr -cr /Applications/ExitGuard.app
```

## Key Features

- **Zero-YAML Two-Hop Chaining**: Automatically chains `Transit Pool (auto latency-tested) -> Dedicated Exit IP` without hand-writing Clash `dialer-proxy` rules.
- **Fail-Closed Exit IP Lock (Zero Fallback)**: Starts in `Lockdown` mode and continuously verifies your actual egress IP through an isolated probe inbound. If the exit IP drifts or goes offline, protected overseas traffic is immediately blocked and live connections are dropped — it **never** silently falls back to shared transit IPs.
- **Multi-Exit Management & Sub-Second Hot Switching**: Save multiple dedicated exits, each pinned to its own expected egress IP. Switch manually in one click without tearing down TUN; ExitGuard never auto-hops between exits on failure.
- **Three Overseas Routing Modes**:
  1. **All via Dedicated Exit**: Every non-CN request exits through your selected dedicated IP.
  2. **Selective Transit Offload**: Defaults all overseas traffic (including OAuth, `accounts.google.com`, and unknown sites) to your locked dedicated exit, while offloading only the high-bandwidth presets/domains you explicitly check (e.g., YouTube video streams, Netflix/Twitch, GitHub/Docker/npm, HuggingFace weights, Steam/Epic).
  3. **Direct Transit**: Routes all overseas traffic directly through your transit subscription without consuming metered residential bandwidth, while preserving DNS/IPv6 leak protection and the `pf` Kill Switch.
- **Anti-Detect Real Remote DoH & Leak Prevention**: Defaults to encrypted remote DoH resolution through the exit (avoiding `198.18.0.0/15` Fake-IP blackhole fingerprints, with optional Fake-IP mode), overrides macOS system DNS, suppresses `HTTPS/SVCB` records, blocks public IPv6 & overseas QUIC, and arms a persistent macOS `pf` anchor (`com.apple/250.ExitGuard`).
- **One-Click Diagnostics**: Built-in end-to-end checks for egress IP, multi-source ASN/ISP, Residential vs. Hosting & Native vs. Broadcast classification, 0–100 fraud score, domestic split routing, DNS leaks, IPv6 leaks, and WebRTC STUN leaks.
- **10 Protocols Supported**: Shadowsocks (SIP002 / 2022 / plugins), VMess, VLESS (Reality / XTLS-Vision), Trojan, Hysteria2, TUIC, SOCKS5, HTTP(S), AnyTLS, WireGuard, plus vendor `host:port:user:pass` strings and Clash YAML / Base64 / sing-box JSON subscriptions.

## Build from Source

Prerequisites: macOS 12+, Node.js 20+, Rust stable, `curl`.

```bash
npm install
npm run prepare:bins
npm test
npm run test:integration
npm run app:build
```

## License

Licensed under [GPL-3.0-or-later](LICENSE).
