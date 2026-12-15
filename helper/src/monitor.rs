//! Exit lock, hop-by-hop fault isolation, and sleep/wake + Wi-Fi self-healing watcher.
//!
//! Continuously verifies, through a probe inbound that always uses the monitored egress target,
//! that the egress IP matches the pinned IP. On mismatch or repeated failure all protected
//! overseas traffic is switched to Clash-mode `Lockdown` (reject) and live connections are
//! dropped. Domestic direct traffic is unaffected.

use crate::paths::{now, LOCKDOWN_MODE};
use crate::state::{ExitState, Shared};
use std::time::Duration;

const ECHO_ENDPOINTS: &[&str] = &[
    "https://api.ipify.org",
    "https://ipv4.icanhazip.com",
    "https://ifconfig.me/ip",
    "https://checkip.amazonaws.com",
];

pub async fn probe_ip(probe_port: u16) -> anyhow::Result<String> {
    let proxy = reqwest::Proxy::all(format!("socks5h://127.0.0.1:{probe_port}"))?;
    let client = reqwest::Client::builder()
        .proxy(proxy)
        .timeout(Duration::from_secs(10))
        .build()?;
    let mut last_err = anyhow::anyhow!("无可用的 IP 回显服务");
    for url in ECHO_ENDPOINTS {
        match client.get(*url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let text = resp.text().await.unwrap_or_default();
                let ip = text.trim().to_string();
                if ip.parse::<std::net::IpAddr>().is_ok() {
                    return Ok(ip);
                }
            }
            Ok(resp) => last_err = anyhow::anyhow!("{url} 返回 {}", resp.status()),
            Err(e) => last_err = anyhow::anyhow!("{url}: {e}"),
        }
    }
    Err(last_err)
}

fn clash_client(timeout_ms: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .expect("client")
}

pub async fn drop_connections(clash_port: u16, secret: &str) {
    let c = clash_client(2500);
    let _ = c
        .delete(format!("http://127.0.0.1:{clash_port}/connections"))
        .bearer_auth(secret)
        .send()
        .await;
}

pub async fn set_mode(clash_port: u16, secret: &str, mode: &str) -> anyhow::Result<()> {
    let c = clash_client(3000);
    let base = format!("http://127.0.0.1:{clash_port}");
    c.patch(format!("{base}/configs"))
        .bearer_auth(secret)
        .json(&serde_json::json!({ "mode": mode }))
        .send()
        .await?
        .error_for_status()?;
    // Drop live connections so nothing keeps flowing over a bad exit.
    let _ = c.delete(format!("{base}/connections")).bearer_auth(secret).send().await;
    Ok(())
}

async fn local_network_reachable() -> bool {
    for target in ["223.5.5.5:443", "1.12.12.12:443"] {
        if let Ok(Ok(_)) =
            tokio::time::timeout(Duration::from_millis(1500), tokio::net::TcpStream::connect(target)).await
        {
            return true;
        }
    }
    false
}

/// Pinpoints whether an egress probe failure is caused by:
///  1. `local_offline`: Mac Wi-Fi / ISP link is completely offline
///  2. `relay_unreachable`: Hop 1 (airport transit node) timed out / died
///  3. `exit_auth` / `exit_unreachable`: Hop 1 airport is healthy, Hop 2 dedicated exit failed
async fn diagnose_failure(
    clash_port: u16,
    secret: &str,
    enforce_lock: bool,
    err: &anyhow::Error,
) -> (String, String, Option<u64>) {
    let c = clash_client(4500);
    let base = format!("http://127.0.0.1:{clash_port}");

    let has_relay = c
        .get(format!("{base}/proxies/relay"))
        .bearer_auth(secret)
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    if !enforce_lock {
        if !local_network_reachable().await {
            return (
                "local_offline".into(),
                "本机网络未连通（Wi-Fi / 宽带已断开），请检查本机网络连接".into(),
                None,
            );
        }
        return (
            "relay_unreachable".into(),
            format!("国内网络正常，但当前机场节点不可达，请在下方切换其他机场节点或更新订阅（{err}）"),
            None,
        );
    }

    if has_relay {
        let delay_url = format!(
            "{base}/proxies/relay/delay?url=https%3A%2F%2Fcp.cloudflare.com%2Fgenerate_204&timeout=3500"
        );
        let relay_delay = match c.get(delay_url).bearer_auth(secret).send().await {
            Ok(r) if r.status().is_success() => r
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|v| v.get("delay").and_then(|d| d.as_u64())),
            _ => None,
        };

        if let Some(ms) = relay_delay {
            let recent_log = crate::core::tail_log(40).to_lowercase();
            if recent_log.contains("code=2")
                || recent_log.contains("authentication")
                || recent_log.contains("username/password")
                || recent_log.contains("407")
            {
                return (
                    "exit_auth".into(),
                    format!(
                        "机场中转正常（{ms}ms），但独享出口拒绝请求或认证失败（请检查出口账号密码、IP 白名单或配额）"
                    ),
                    Some(ms),
                );
            }
            if recent_log.contains("connection refused") {
                return (
                    "exit_unreachable".into(),
                    format!("机场中转正常（{ms}ms），但独享出口端口拒绝连接（已阻断海外流量防回落）"),
                    Some(ms),
                );
            }
            return (
                "exit_unreachable".into(),
                format!("机场中转正常（{ms}ms），但独享出口节点超时不可达（已阻断受保护流量，绝不回落机场 IP）"),
                Some(ms),
            );
        }

        if !local_network_reachable().await {
            return (
                "local_offline".into(),
                "本机网络未连通（Wi-Fi / 宽带离线），断网保护与阻断生效中".into(),
                None,
            );
        }
        return (
            "relay_unreachable".into(),
            "国内网络正常，但前置「机场中转节点」超时不可达！请在概览页切换其他机场节点或更新订阅".into(),
            None,
        );
    }

    if !local_network_reachable().await {
        return (
            "local_offline".into(),
            "本机网络未连通（Wi-Fi / 宽带离线），断网保护与阻断生效中".into(),
            None,
        );
    }
    (
        "exit_unreachable".into(),
        format!("国内网络正常，但直连独享出口不可达（可能端口受阻，建议改用「经机场中转」）: {err}"),
        None,
    )
}

/// Continuously monitors egress IP and enforces fail-closed `Lockdown` until the session ends.
pub async fn run(shared: Shared, generation: u64) {
    let notify = shared.lock().await.notify.clone();
    let mut failures = 0u32;
    let mut mode_synced = false;
    loop {
        let (probe_port, clash_port, secret, expected, interval, enforce_lock, gen_now) = {
            let s = shared.lock().await;
            let Some(sess) = s.session.as_ref() else { return };
            (
                sess.probe_port,
                sess.clash_port,
                sess.clash_secret.clone(),
                s.exit.expected.clone(),
                sess.check_interval,
                sess.enforce_lock,
                s.generation,
            )
        };
        if gen_now != generation {
            return;
        }

        let result = probe_ip(probe_port).await;
        let diagnosed = match &result {
            Err(e) if failures + 1 >= 2 => {
                Some(diagnose_failure(clash_port, &secret, enforce_lock, e).await)
            }
            _ => None,
        };

        let mut want_lock: Option<bool> = None;
        {
            let mut s = shared.lock().await;
            if s.generation != generation {
                return;
            }
            s.exit.last_check = Some(now());
            if !enforce_lock {
                match result {
                    Ok(ip) => {
                        failures = 0;
                        s.exit.observed = Some(ip);
                        s.exit.expected = None;
                        s.exit.state = ExitState::Ok;
                        s.exit.fault = None;
                        s.exit.relay_delay_ms = None;
                        s.exit.message = Some("直连机场模式（出口 IP 不锁定）".into());
                    }
                    Err(e) => {
                        failures += 1;
                        if let Some((fault, msg, delay)) = diagnosed {
                            s.exit.state = ExitState::Unreachable;
                            s.exit.fault = Some(fault);
                            s.exit.relay_delay_ms = delay;
                            s.exit.message = Some(msg);
                        } else {
                            s.exit.message = Some(format!("正在检测机场出网连通性: {e}"));
                        }
                    }
                }
                want_lock = Some(false);
            } else {
                match result {
                    Ok(ip) => {
                        failures = 0;
                        s.exit.observed = Some(ip.clone());
                        s.exit.relay_delay_ms = None;
                        match expected {
                            None => {
                                s.exit.expected = Some(ip.clone());
                                s.exit.state = ExitState::Ok;
                                s.exit.fault = None;
                                s.exit.message = Some(format!("已自动锁定出口 IP {ip}"));
                                want_lock = Some(false);
                            }
                            Some(exp) if exp == ip => {
                                s.exit.state = ExitState::Ok;
                                s.exit.fault = None;
                                s.exit.message = None;
                                want_lock = Some(false);
                            }
                            Some(exp) => {
                                s.exit.state = ExitState::Mismatch;
                                s.exit.fault = Some("ip_mismatch".into());
                                s.exit.message =
                                    Some(format!("出口 IP 变为 {ip}，期望 {exp}，已阻断受保护流量"));
                                want_lock = Some(true);
                            }
                        }
                    }
                    Err(e) => {
                        failures += 1;
                        if let Some((fault, msg, delay)) = diagnosed {
                            s.exit.state = ExitState::Unreachable;
                            s.exit.fault = Some(fault);
                            s.exit.relay_delay_ms = delay;
                            s.exit.message = Some(msg);
                            want_lock = Some(true);
                        } else {
                            s.exit.message = Some(format!("出口检测失败，正在重试: {e}"));
                        }
                    }
                }
            }
        }

        if let Some(lock) = want_lock {
            let currently = shared.lock().await.exit.lockdown;
            if lock != currently || !mode_synced {
                let mode = if lock { LOCKDOWN_MODE } else { "Rule" };
                match set_mode(clash_port, &secret, mode).await {
                    Ok(()) => {
                        shared.lock().await.exit.lockdown = lock;
                        mode_synced = true;
                    }
                    Err(e) => {
                        shared.lock().await.exit.message = Some(format!("切换阻断模式失败: {e}"));
                    }
                }
            }
        }

        let state_now = shared.lock().await.exit.state;
        let wait = match state_now {
            ExitState::Ok if failures == 0 => interval,
            ExitState::Checking => 1,
            _ => 5,
        };
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(wait)) => {}
            _ = notify.notified() => {
                failures = 0;
                mode_synced = false;
            }
        }
    }
}

/// Background self-healing watcher for active sessions:
///  - Detects Mac lid-close sleep/wake jumps and Wi-Fi / hotspot / Ethernet changes
///  - Re-applies `172.19.0.2` DNS override if DHCP/network changes reset system DNS
///  - Drops stale proxy sockets after wake/network switch and triggers instant exit re-check
///  - Periodically rotates `core.log` / `core.stderr.log` / `helper.log` above 10 MiB
pub async fn watch_network(shared: Shared, generation: u64) {
    let mut last_wall = now();
    let mut last_sig = tokio::task::spawn_blocking(crate::dns::network_signature)
        .await
        .unwrap_or_default();
    let mut ticks = 0u64;

    loop {
        tokio::time::sleep(Duration::from_secs(4)).await;
        ticks += 1;

        let (clash_port, secret, backup_snapshot) = {
            let s = shared.lock().await;
            if s.generation != generation {
                return;
            }
            let Some(sess) = s.session.as_ref() else {
                return;
            };
            (sess.clash_port, sess.clash_secret.clone(), s.persisted.dns_backup.clone())
        };

        let cur_wall = now();
        // A >14s wall-clock jump across a 4s monotonic sleep indicates macOS woke from sleep.
        let woke_from_sleep = cur_wall.saturating_sub(last_wall) > 14;
        last_wall = cur_wall;

        let cur_sig = tokio::task::spawn_blocking(crate::dns::network_signature)
            .await
            .unwrap_or_default();
        let net_changed = !last_sig.is_empty() && !cur_sig.is_empty() && cur_sig != last_sig;
        if !cur_sig.is_empty() {
            last_sig = cur_sig;
        }

        let mut healed_dns = false;
        if woke_from_sleep || net_changed || ticks % 2 == 0 {
            if let Some(mut bmap) = backup_snapshot {
                if let Ok(((h, backup_mutated), updated_map)) =
                    tokio::task::spawn_blocking(move || {
                        let res = crate::dns::heal_dns(&mut bmap);
                        (res, bmap)
                    })
                    .await
                {
                    healed_dns = h;
                    if backup_mutated {
                        let mut s = shared.lock().await;
                        if s.generation == generation {
                            if let Some(existing) = s.persisted.dns_backup.as_mut() {
                                for (k, v) in updated_map {
                                    existing.entry(k).or_insert(v);
                                }
                                s.persisted.save();
                            }
                        }
                    }
                }
            }
        }

        if woke_from_sleep || net_changed {
            drop_connections(clash_port, &secret).await;
            let s = shared.lock().await;
            if s.generation == generation {
                s.notify.notify_one();
            }
        } else if healed_dns {
            let s = shared.lock().await;
            if s.generation == generation {
                s.notify.notify_one();
            }
        }

        if ticks % 15 == 0 {
            let _ = tokio::task::spawn_blocking(crate::core::rotate_logs_if_needed).await;
        }
    }
}
