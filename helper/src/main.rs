//! ExitGuard privileged helper. Installed as a LaunchDaemon, it owns everything that needs
//! root: the sing-box TUN core, the pf kill switch, system DNS override and the exit lock.
//! The unprivileged app talks to it over a Unix socket restricted to the installing user.

mod core;
mod dns;
mod killswitch;
mod monitor;
mod paths;
mod state;
mod sub;

use paths::{data, now, DATA_DIR, SOCKET_PATH};
use serde::Deserialize;
use serde_json::{json, Value};
use state::{ExitState, ExitStatus, Persisted, Session, Shared, State};
use std::os::unix::fs::PermissionsExt;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::Mutex;

fn default_true() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
enum Request {
    Ping,
    Status,
    Start {
        config: Value,
        expected_exit_ip: Option<String>,
        probe_port: u16,
        clash_port: u16,
        clash_secret: String,
        check_interval_secs: Option<u64>,
        #[serde(default = "default_true")]
        enforce_lock: bool,
    },
    Stop,
    SetKillSwitch {
        enabled: bool,
    },
    PinExit {
        ip: Option<String>,
    },
    SwitchExit {
        expected_exit_ip: Option<String>,
        #[serde(default = "default_true")]
        enforce_lock: bool,
    },
    CheckExit,
    FetchSubscription {
        url: String,
    },
    Logs {
        lines: Option<usize>,
    },
}

const MAX_AUTO_RESTARTS: u32 = 3;

async fn wait_ready(clash_port: u16, secret: &str) -> bool {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_millis(800))
        .build()
        .unwrap();
    for _ in 0..25 {
        let ok = client
            .get(format!("http://127.0.0.1:{clash_port}/version"))
            .bearer_auth(secret)
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
        if ok {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    false
}

async fn stop_core_inner(shared: &Shared, restore_dns: bool, disarm_kill_switch: bool) {
    let child = {
        let mut s = shared.lock().await;
        s.generation += 1;
        s.session = None;
        s.exit = ExitStatus::default();
        if disarm_kill_switch {
            s.last_error = None;
        }
        s.child.take()
    };
    if let Some(mut c) = child {
        core::terminate(&mut c).await;
    }
    if restore_dns {
        let mut s = shared.lock().await;
        let ok = if let Some(ref backup) = s.persisted.dns_backup {
            dns::restore_dns(backup)
        } else {
            dns::cleanup_orphan_tun_dns()
        };
        if ok && s.persisted.dns_backup.take().is_some() {
            s.persisted.save();
        }
    }
    if disarm_kill_switch {
        let mut s = shared.lock().await;
        let tok = s.persisted.pf_token.take();
        killswitch::disable(tok.as_deref());
        s.persisted.save();
    }
}

async fn stop_core(shared: &Shared) {
    stop_core_inner(shared, true, true).await;
}

async fn start_core(shared: &Shared, req: Request) -> anyhow::Result<Value> {
    let Request::Start { config, expected_exit_ip, probe_port, clash_port, clash_secret, check_interval_secs, enforce_lock } = req else {
        unreachable!()
    };
    let cfg = core::sanitize(config)?;
    // Keep system DNS override and pf Kill Switch in place across live mode reloads so switching modes never leaks.
    stop_core_inner(shared, false, false).await;

    let path = data("config.json");
    if let Err(e) = (async {
        std::fs::write(&path, serde_json::to_vec_pretty(&cfg)?)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        core::check(&path).await
    })
    .await
    {
        stop_core(shared).await;
        return Err(e);
    }

    // Arm the session-scoped pf Kill Switch (if enabled by user preference) right as the tunnel starts.
    {
        let mut s = shared.lock().await;
        if s.persisted.kill_switch && !killswitch::is_loaded() {
            match killswitch::enable() {
                Ok(token) => {
                    s.persisted.pf_token = Some(token);
                    s.persisted.save();
                }
                Err(e) => {
                    drop(s);
                    stop_core(shared).await;
                    anyhow::bail!("加载 pf 断网保护失败: {e}");
                }
            }
        }
    }

    let child = match core::spawn(&path).await {
        Ok(c) => c,
        Err(e) => {
            stop_core(shared).await;
            return Err(e);
        }
    };
    let generation = {
        let mut s = shared.lock().await;
        s.generation += 1;
        s.child = Some(child);
        s.last_error = None;
        s.restarts = 0;
        s.session = Some(Session {
            probe_port,
            clash_port,
            clash_secret: clash_secret.clone(),
            check_interval: check_interval_secs.unwrap_or(30).clamp(10, 600),
            enforce_lock,
            started_at: now(),
        });
        s.exit = ExitStatus {
            state: ExitState::Checking,
            expected: if enforce_lock {
                expected_exit_ip.filter(|ip| !ip.trim().is_empty())
            } else {
                None
            },
            lockdown: enforce_lock,
            ..Default::default()
        };
        s.generation
    };

    if !wait_ready(clash_port, &clash_secret).await {
        let log = core::tail_log(20);
        stop_core(shared).await;
        anyhow::bail!("内核启动超时。最近日志:\n{log}");
    }

    // Point the OS resolver into the tunnel so no query leaves via the router / ISP.
    {
        let mut s = shared.lock().await;
        if s.persisted.dns_backup.is_none() {
            match dns::override_dns() {
                Ok(backup) => {
                    s.persisted.dns_backup = Some(backup);
                    s.persisted.save();
                }
                Err(e) => s.last_error = Some(format!("设置系统 DNS 失败: {e}")),
            }
        } else {
            dns::flush_cache();
        }
    }

    tokio::spawn(monitor::run(shared.clone(), generation));
    tokio::spawn(monitor::watch_network(shared.clone(), generation));
    tokio::spawn(watch_core(shared.clone(), generation, path));
    Ok(shared.lock().await.status_json())
}

/// Detects unexpected core exits and restarts a few times. DNS override and kill switch stay
/// in place while the core is down, so nothing leaks in the meantime.
async fn watch_core(shared: Shared, generation: u64, config_path: String) {
    loop {
        tokio::time::sleep(Duration::from_secs(1)).await;
        let exited = {
            let mut s = shared.lock().await;
            if s.generation != generation {
                return;
            }
            match s.child.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(status))) => Some(status),
                Some(Ok(None)) => None,
                Some(Err(_)) | None => return,
            }
        };
        let Some(status) = exited else { continue };

        let mut s = shared.lock().await;
        let tail = core::tail_log(15);
        s.last_error = Some(format!("内核异常退出 ({status})\n{tail}"));
        s.child = None;
        if s.restarts < MAX_AUTO_RESTARTS {
            s.restarts += 1;
            drop(s);
            tokio::time::sleep(Duration::from_secs(2)).await;
            match core::spawn(&config_path).await {
                Ok(child) => {
                    let mut s = shared.lock().await;
                    if s.generation != generation {
                        return;
                    }
                    let enforce = s.session.as_ref().map(|x| x.enforce_lock).unwrap_or(true);
                    s.child = Some(child);
                    s.exit.state = ExitState::Checking;
                    s.exit.lockdown = enforce;
                    s.notify.notify_one();
                }
                Err(e) => {
                    shared.lock().await.last_error = Some(format!("内核重启失败: {e}"));
                    return;
                }
            }
        } else {
            s.exit.state = ExitState::Unreachable;
            s.exit.message = Some("内核多次崩溃，已停止。连接期断网保护保持生效，点击「断开」或「恢复直连」即可解除阻断。".into());
            return;
        }
    }
}

async fn handle(shared: &Shared, line: &str) -> Value {
    let req: Request = match serde_json::from_str(line) {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "error": format!("无效请求: {e}") }),
    };
    let result: anyhow::Result<Value> = async {
        match req {
            Request::Ping => Ok(json!({ "version": paths::VERSION })),
            Request::Status => Ok(shared.lock().await.status_json()),
            r @ Request::Start { .. } => start_core(shared, r).await,
            Request::Stop => {
                stop_core(shared).await;
                Ok(shared.lock().await.status_json())
            }
            Request::SetKillSwitch { enabled } => {
                let mut s = shared.lock().await;
                let session_active = s.child.is_some() || s.session.is_some();
                s.persisted.kill_switch = enabled;
                if enabled && session_active {
                    let token = killswitch::enable()?;
                    s.persisted.pf_token = Some(token);
                } else {
                    let tok = s.persisted.pf_token.take();
                    killswitch::disable(tok.as_deref());
                }
                s.persisted.save();
                Ok(s.status_json())
            }
            Request::PinExit { ip } => {
                let mut s = shared.lock().await;
                s.exit.expected = ip.or_else(|| s.exit.observed.clone());
                s.exit.state = ExitState::Checking;
                s.notify.notify_one();
                Ok(s.status_json())
            }
            Request::SwitchExit { expected_exit_ip, enforce_lock } => {
                let clash_info = {
                    let mut s = shared.lock().await;
                    let info = s.session.as_mut().map(|sess| {
                        sess.enforce_lock = enforce_lock;
                        (sess.clash_port, sess.clash_secret.clone())
                    });
                    s.exit.expected = if enforce_lock {
                        expected_exit_ip.filter(|ip| !ip.trim().is_empty())
                    } else {
                        None
                    };
                    s.exit.observed = None;
                    s.exit.state = ExitState::Checking;
                    s.exit.message = None;
                    info
                };
                if let Some((clash_port, secret)) = clash_info {
                    let mode = if enforce_lock { paths::LOCKDOWN_MODE } else { "Rule" };
                    if monitor::set_mode(clash_port, &secret, mode).await.is_ok() {
                        shared.lock().await.exit.lockdown = enforce_lock;
                    }
                    shared.lock().await.notify.notify_one();
                }
                Ok(shared.lock().await.status_json())
            }
            Request::CheckExit => {
                let port = shared.lock().await.session.as_ref().map(|s| s.probe_port);
                let port = port.ok_or_else(|| anyhow::anyhow!("内核未运行"))?;
                let ip = monitor::probe_ip(port).await?;
                Ok(json!({ "ip": ip }))
            }
            Request::FetchSubscription { url } => {
                let running = shared.lock().await.child.is_some();
                sub::fetch(&url, running).await
            }
            Request::Logs { lines } => Ok(json!({ "log": core::tail_log(lines.unwrap_or(200).min(2000)) })),
        }
    }
    .await;
    match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

fn owner_uid() -> Option<u32> {
    std::fs::read_to_string(data("owner")).ok()?.trim().parse().ok()
}

async fn serve_conn(shared: Shared, stream: UnixStream) {
    let allowed = match stream.peer_cred() {
        Ok(cred) => cred.uid() == 0 || Some(cred.uid()) == owner_uid(),
        Err(_) => false,
    };
    let (r, mut w) = stream.into_split();
    if !allowed {
        let _ = w.write_all(b"{\"ok\":false,\"error\":\"permission denied\"}\n").await;
        return;
    }
    let mut lines = BufReader::new(r).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let resp = handle(&shared, &line).await;
        let mut out = serde_json::to_vec(&resp).unwrap_or_default();
        out.push(b'\n');
        if w.write_all(&out).await.is_err() {
            break;
        }
    }
}

/// Retries DNS restoration & orphan `172.19.0.2` cleanup during early boot (e.g. after a macOS
/// system upgrade when `configd` / `SystemConfiguration` may not be ready at `RunAtLoad` time).
async fn boot_recover_network(shared: Shared) {
    for _ in 0..30 {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let mut s = shared.lock().await;
        if s.child.is_some() || s.session.is_some() {
            // User already initiated an active VPN session; leave tunnel DNS & pf alone.
            return;
        }
        if killswitch::is_loaded() {
            let tok = s.persisted.pf_token.take();
            killswitch::disable(tok.as_deref());
        }
        let ok = if let Some(ref backup) = s.persisted.dns_backup {
            dns::restore_dns(backup)
        } else {
            dns::cleanup_orphan_tun_dns()
        };
        if ok {
            if s.persisted.dns_backup.take().is_some() {
                s.persisted.save();
            }
            return;
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    if unsafe { libc::geteuid() } != 0 {
        eprintln!("exitguard-helper must run as root");
    }
    std::fs::create_dir_all(DATA_DIR)?;

    let mut persisted = Persisted::load();
    // Cold boot / OS upgrade safety: NEVER arm `pf` while `sing-box` is not running, otherwise
    // macOS Setup Assistant (Wi-Fi selection / Apple activation) or captive-portal Wi-Fi is locked out.
    // User's `persisted.kill_switch` preference stays saved and will auto-arm on next `Start`.
    let stale_token = persisted.pf_token.take();
    killswitch::disable(stale_token.as_deref());

    // Restore system DNS (and sweep any orphan `172.19.0.2` entry). Only clear `dns_backup`
    // once `configd` actually accepts the change; otherwise retry in the background.
    let dns_clean = if let Some(ref backup) = persisted.dns_backup {
        dns::restore_dns(backup)
    } else {
        dns::cleanup_orphan_tun_dns()
    };
    if dns_clean {
        persisted.dns_backup = None;
    }
    persisted.save();

    let shared: Shared = Arc::new(Mutex::new(State { persisted, ..Default::default() }));
    if !dns_clean {
        tokio::spawn(boot_recover_network(shared.clone()));
    }

    let _ = std::fs::remove_file(SOCKET_PATH);
    let listener = UnixListener::bind(SOCKET_PATH)?;
    std::fs::set_permissions(SOCKET_PATH, std::fs::Permissions::from_mode(0o666))?;

    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    let mut int = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())?;
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                if let Ok((stream, _)) = accepted {
                    tokio::spawn(serve_conn(shared.clone(), stream));
                }
            }
            _ = term.recv() => break,
            _ = int.recv() => break,
        }
    }
    // Graceful shutdown / OS reboot: stop core, restore DNS, and disarm pf cleanly.
    stop_core(&shared).await;
    let _ = std::fs::remove_file(SOCKET_PATH);
    Ok(())
}
