mod diagnostics;
mod helper;

use serde::Deserialize;
use serde_json::{json, Value};
use std::os::unix::fs::PermissionsExt;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, WindowEvent, Wry};

#[tauri::command]
async fn helper_call(req: Value) -> Result<Value, String> {
    helper::call(&req).await
}

#[tauri::command]
async fn helper_info() -> Value {
    let installed = std::path::Path::new(helper::PLIST_PATH).exists();
    let ping = helper::call(&json!({ "cmd": "ping" })).await;
    json!({
        "installed": installed,
        "reachable": ping.is_ok(),
        "version": ping.ok().and_then(|v| v.get("version").cloned()),
        // Matches the bundled exitguard-helper protocol version so UI-only upgrades don't demand helper reinstall.
        "bundled_version": "0.3.1",
        "app_version": env!("CARGO_PKG_VERSION"),
        "data_dir": helper::DATA_DIR,
    })
}

fn resource(app: &AppHandle, rel: &str) -> Result<std::path::PathBuf, String> {
    let p = app.path().resource_dir().map_err(|e| e.to_string())?.join(rel);
    if p.exists() {
        Ok(p)
    } else {
        Err(format!("缺少资源文件: {}", p.display()))
    }
}

#[tauri::command]
async fn install_helper(app: AppHandle) -> Result<String, String> {
    let bins = helper::bin_dir()?;
    let helper_bin = bins.join("exitguard-helper");
    let sing_box = bins.join("sing-box");
    for p in [&helper_bin, &sing_box] {
        if !p.exists() {
            return Err(format!("缺少程序文件: {}", p.display()));
        }
    }
    let script = resource(&app, "resources/scripts/install.sh")?;
    let rules = resource(&app, "resources/rules")?;
    let args = vec![
        helper_bin.to_string_lossy().to_string(),
        sing_box.to_string_lossy().to_string(),
        rules.to_string_lossy().to_string(),
        helper::current_uid().to_string(),
    ];
    let out = tokio::task::spawn_blocking(move || {
        helper::run_as_admin(&script, &args, "出口守护需要安装系统服务，用于接管网络（TUN）、防 DNS 泄漏和断网保护。")
    })
    .await
    .map_err(|e| e.to_string())??;
    // Wait for launchd to bring the helper up.
    for _ in 0..20 {
        if helper::call(&json!({ "cmd": "ping" })).await.is_ok() {
            return Ok(out);
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    Err("系统服务已安装，但未能连接，请查看 /Library/Application Support/ExitGuard/helper.log".into())
}

#[tauri::command]
async fn uninstall_helper(app: AppHandle) -> Result<String, String> {
    let script = resource(&app, "resources/scripts/uninstall.sh")?;
    tokio::task::spawn_blocking(move || {
        helper::run_as_admin(&script, &[], "出口守护将卸载系统服务，并恢复 DNS 与防火墙设置。")
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn fetch_subscription(url: String) -> Result<Value, String> {
    // Route through the root helper whenever available so subscription updates keep working
    // when the pf Kill Switch is enabled (which drops non-root traffic while TUN is down)
    // or when the core is in Lockdown mode.
    match helper::call(&json!({ "cmd": "fetch_subscription", "url": url })).await {
        Ok(v) => return Ok(v),
        Err(e) => {
            let fallback_allowed = e.contains("无法连接系统服务") || e.contains("unknown variant");
            if !fallback_allowed {
                return Err(e);
            }
        }
    }

    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(20))
        // Mihomo-format YAML carries the widest protocol coverage across airports.
        .user_agent("clash.meta/v1.19.0 mihomo/1.19.0")
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client.get(&url).send().await.map_err(|e| {
        format!("下载订阅失败: {e}（若已开启断网保护，请先在「设置」中重新安装系统服务）")
    })?;
    if !resp.status().is_success() {
        return Err(format!("订阅服务器返回 {}", resp.status()));
    }
    let userinfo = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let body = resp.text().await.map_err(|e| e.to_string())?;
    Ok(json!({ "body": body, "userinfo": userinfo }))
}

#[tauri::command]
async fn clash_request(port: u16, secret: String, method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{port}{path}");
    let m = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut req = client.request(m, url).bearer_auth(secret);
    if let Some(b) = body {
        req = req.json(&b);
    }
    let resp = req.send().await.map_err(|e| e.to_string())?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    let v = serde_json::from_str::<Value>(&text).unwrap_or(Value::String(text));
    if status.is_success() {
        Ok(v)
    } else {
        Err(format!("{status}: {v}"))
    }
}

#[tauri::command]
async fn run_diagnostics() -> Value {
    diagnostics::run_all().await
}

/// Other VPN / proxy clients running a TUN at the same time fight over routes and fake-IP
/// ranges, which causes leaks or a dead network. Detect the common ones.
#[tauri::command]
fn detect_conflicts() -> Vec<String> {
    const KNOWN: &[(&str, &str)] = &[
        ("Shadowrocket", "Shadowrocket"),
        ("ClashX", "ClashX"),
        ("clash-verge", "Clash Verge"),
        ("Clash Verge", "Clash Verge"),
        ("verge-mihomo", "Clash Verge (mihomo)"),
        ("mihomo", "mihomo"),
        ("FlClash", "FlClash"),
        ("Surge", "Surge"),
        ("Stash", "Stash"),
        ("Quantumult", "Quantumult X"),
        ("V2rayU", "V2rayU"),
        ("V2RayXS", "V2RayXS"),
        ("SFM", "sing-box (SFM)"),
        ("Loon", "Loon"),
    ];
    let out = std::process::Command::new("/bin/ps")
        .args(["-axo", "comm="])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let mut found: Vec<String> = Vec::new();
    for line in out.lines() {
        if line.contains("PrivilegedHelperTools/com.exitguard.helper") {
            continue;
        }
        let base = line.rsplit('/').next().unwrap_or(line);
        for (needle, label) in KNOWN {
            if base.contains(needle) && !found.iter().any(|f| f == label) {
                found.push(label.to_string());
            }
        }
    }
    found
}

fn profile_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("profile.json"))
}

#[tauri::command]
fn load_profile(app: AppHandle) -> Result<Option<String>, String> {
    let p = profile_path(&app)?;
    if !p.exists() {
        return Ok(None);
    }
    std::fs::read_to_string(p).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_profile(app: AppHandle, content: String) -> Result<(), String> {
    let p = profile_path(&app)?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, content).map_err(|e| e.to_string())?;
    // Credentials live in here: keep it private to the user.
    std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &p).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_backup_file(app: AppHandle, filename: String, content: String) -> Result<String, String> {
    let safe_name = filename
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty() && !s.starts_with('.'))
        .unwrap_or("ExitGuard-backup.exitguard.json");
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(safe_name);
    std::fs::write(&dest, content).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o600));
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
async fn notify_system(subtitle: String, body: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv\ndisplay notification (item 2 of argv) with title \"出口守护 ExitGuard\" subtitle (item 1 of argv)\nend run",
                "--",
                &subtitle,
                &body,
            ])
            .status();
    })
    .await
    .map_err(|e| e.to_string())
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
struct TrayExitItem {
    id: String,
    label: String,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
struct TrayStatePayload {
    running: bool,
    headline: String,
    subline: String,
    mode: String,
    selected_exit_id: String,
    exits: Vec<TrayExitItem>,
}

struct LiveTrayMenu {
    last_state: TrayStatePayload,
    exit_ids: Vec<String>,
    head: MenuItem<Wry>,
    sub: MenuItem<Wry>,
    toggle: MenuItem<Wry>,
    m_exit: CheckMenuItem<Wry>,
    m_split: CheckMenuItem<Wry>,
    m_airport: CheckMenuItem<Wry>,
    exit_items: Vec<(String, CheckMenuItem<Wry>)>,
}

#[derive(Default)]
struct TrayMenuHolder(Mutex<Option<LiveTrayMenu>>);

#[tauri::command]
fn sync_tray(
    app: AppHandle,
    holder: tauri::State<'_, TrayMenuHolder>,
    state: TrayStatePayload,
) -> Result<(), String> {
    let Some(tray) = app.tray_by_id("main") else {
        return Ok(());
    };

    let mut guard = holder.0.lock().map_err(|e| e.to_string())?;
    let new_exit_ids: Vec<String> = state.exits.iter().map(|e| e.id.clone()).collect();

    if let Some(live) = guard.as_mut() {
        if live.last_state == state {
            return Ok(());
        }
        // When exit IDs haven't changed, mutate existing NSMenuItem handles in place so an open
        // macOS menu bar dropdown is NEVER dismissed while the user is looking at it.
        if live.exit_ids == new_exit_ids {
            if live.last_state.headline != state.headline {
                let _ = live.head.set_text(&state.headline);
                let _ = tray.set_tooltip(Some(&format!("出口守护 · {}", state.headline)));
            }
            if live.last_state.subline != state.subline {
                let _ = live.sub.set_text(&state.subline);
            }
            if live.last_state.running != state.running {
                let _ = live.toggle.set_text(if state.running { "断开连接" } else { "一键连接" });
            }
            let _ = live.m_exit.set_checked(state.mode == "exit");
            let _ = live.m_split.set_checked(state.mode == "ai_split");
            let _ = live.m_airport.set_checked(state.mode == "airport");
            for (ex, (_, item)) in state.exits.iter().zip(live.exit_items.iter()) {
                let _ = item.set_text(format!("出口：{}", ex.label));
                let _ = item.set_checked(state.mode != "airport" && state.selected_exit_id == ex.id);
            }
            live.last_state = state;
            return Ok(());
        }
    }

    let head = MenuItem::with_id(&app, "status_head", &state.headline, false, None::<&str>).map_err(|e| e.to_string())?;
    let sub = MenuItem::with_id(&app, "status_sub", &state.subline, false, None::<&str>).map_err(|e| e.to_string())?;
    let sep1 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let toggle = MenuItem::with_id(
        &app,
        "toggle_connect",
        if state.running { "断开连接" } else { "一键连接" },
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let sep2 = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;

    let m_exit = CheckMenuItem::with_id(
        &app,
        "mode:exit",
        "模式：全部走独享出口",
        true,
        state.mode == "exit",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let m_split = CheckMenuItem::with_id(
        &app,
        "mode:ai_split",
        "模式：按需分流走机场",
        true,
        state.mode == "ai_split",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let m_airport = CheckMenuItem::with_id(
        &app,
        "mode:airport",
        "模式：直连机场",
        true,
        state.mode == "airport",
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;

    let menu = Menu::new(&app).map_err(|e| e.to_string())?;
    for item in [&head as &dyn tauri::menu::IsMenuItem<_>, &sub, &sep1, &toggle, &sep2, &m_exit, &m_split, &m_airport] {
        menu.append(item).map_err(|e| e.to_string())?;
    }

    let mut exit_items: Vec<(String, CheckMenuItem<Wry>)> = Vec::with_capacity(state.exits.len());
    if !state.exits.is_empty() {
        let sep_ex = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
        menu.append(&sep_ex).map_err(|e| e.to_string())?;
        for ex in &state.exits {
            let checked = state.mode != "airport" && state.selected_exit_id == ex.id;
            let item = CheckMenuItem::with_id(
                &app,
                format!("exit:{}", ex.id),
                format!("出口：{}", ex.label),
                true,
                checked,
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
            menu.append(&item).map_err(|e| e.to_string())?;
            exit_items.push((ex.id.clone(), item));
        }
    }

    let sep_end = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let show = MenuItem::with_id(&app, "show", "显示主窗口", true, None::<&str>).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(&app, "quit", "退出界面（后台保护继续运行）", true, None::<&str>).map_err(|e| e.to_string())?;
    for item in [&sep_end as &dyn tauri::menu::IsMenuItem<_>, &show, &quit] {
        menu.append(item).map_err(|e| e.to_string())?;
    }

    let _ = tray.set_menu(Some(menu));
    let _ = tray.set_tooltip(Some(&format!("出口守护 · {}", state.headline)));
    *guard = Some(LiveTrayMenu {
        last_state: state,
        exit_ids: new_exit_ids,
        head,
        sub,
        toggle,
        m_exit,
        m_split,
        m_airport,
        exit_items,
    });
    Ok(())
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn set_dock_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let policy = if visible {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        app.set_activation_policy(policy).map_err(|e| e.to_string())?;
        if visible {
            show_main(&app);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, visible);
    }
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .manage(TrayMenuHolder::default())
        .setup(|app| {
            let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出界面（保护继续运行）", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &quit])?;
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            TrayIconBuilder::with_id("main")
                .icon_templated(tray_icon)
                .menu(&menu)
                .tooltip("出口守护")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main(app),
                    "quit" => app.exit(0),
                    other => {
                        let _ = app.emit("tray-action", other.to_string());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps the app in the menu bar.
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            helper_call,
            helper_info,
            install_helper,
            uninstall_helper,
            fetch_subscription,
            clash_request,
            run_diagnostics,
            detect_conflicts,
            load_profile,
            save_profile,
            save_backup_file,
            notify_system,
            sync_tray,
            set_dock_visible
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
