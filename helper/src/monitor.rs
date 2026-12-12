//! Exit lock: continuously verifies, through a probe inbound that always uses the exit,
//! that the egress IP is the one the user pinned. On mismatch or repeated failure all
//! overseas traffic is switched to the Clash-mode "Lockdown" (reject) and live connections
//! are dropped. Domestic direct traffic is unaffected.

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

fn clash_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .expect("client")
}

pub async fn set_mode(clash_port: u16, secret: &str, mode: &str) -> anyhow::Result<()> {
    let c = clash_client();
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

/// Runs until the session generation changes (core stopped / restarted).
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
                        s.exit.message = Some("直连机场模式（出口 IP 不锁定）".into());
                    }
                    Err(e) => {
                        failures += 1;
                        if failures >= 2 {
                            s.exit.state = ExitState::Unreachable;
                            s.exit.message = Some(format!("当前机场节点不可达: {e}"));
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
                        match expected {
                            None => {
                                s.exit.expected = Some(ip.clone());
                                s.exit.state = ExitState::Ok;
                                s.exit.message = Some(format!("已自动锁定出口 IP {ip}"));
                                want_lock = Some(false);
                            }
                            Some(exp) if exp == ip => {
                                s.exit.state = ExitState::Ok;
                                s.exit.message = None;
                                want_lock = Some(false);
                            }
                            Some(exp) => {
                                s.exit.state = ExitState::Mismatch;
                                s.exit.message = Some(format!("出口 IP 变为 {ip}，期望 {exp}，已阻断受保护流量"));
                                want_lock = Some(true);
                            }
                        }
                    }
                    Err(e) => {
                        failures += 1;
                        if failures >= 2 {
                            s.exit.state = ExitState::Unreachable;
                            s.exit.message = Some(format!("独享出口不可达，已阻断受保护流量: {e}"));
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

        // Re-check faster while unhealthy or retrying first failure.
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
