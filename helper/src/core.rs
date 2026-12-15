//! sing-box process management and config sanitisation.

use crate::paths::{data, sing_box_bin, DATA_DIR};
use serde_json::Value;
use std::process::Stdio;
use tokio::process::{Child, Command};

/// The config comes from an unprivileged process but sing-box runs as root, so strip anything
/// that would let the caller read or write arbitrary files as root.
pub fn sanitize(mut cfg: Value) -> anyhow::Result<Value> {
    fn walk(v: &mut Value, path: &str) -> anyhow::Result<()> {
        match v {
            Value::Object(map) => {
                for key in map.keys() {
                    if key.ends_with("_path") || key == "external_ui" || key == "external_ui_download_url" {
                        anyhow::bail!("配置中包含不允许的字段: {path}.{key}");
                    }
                }
                for (k, child) in map.iter_mut() {
                    walk(child, &format!("{path}.{k}"))?;
                }
            }
            Value::Array(items) => {
                for (i, child) in items.iter_mut().enumerate() {
                    walk(child, &format!("{path}[{i}]"))?;
                }
            }
            _ => {}
        }
        Ok(())
    }

    // Rule-sets: only local files inside our root-owned rules directory are allowed.
    let rules_dir = format!("{DATA_DIR}/rules/");
    if let Some(sets) = cfg.pointer("/route/rule_set").and_then(|v| v.as_array()) {
        for set in sets {
            if set.get("type").and_then(|t| t.as_str()) != Some("local") {
                anyhow::bail!("仅允许使用内置本地规则集");
            }
            let p = set.get("path").and_then(|p| p.as_str()).unwrap_or_default();
            if !p.starts_with(&rules_dir) || p.contains("..") {
                anyhow::bail!("规则集路径不在允许的目录中: {p}");
            }
        }
    }
    if let Some(obj) = cfg.as_object_mut() {
        obj.remove("services");
        if let Some(exp) = obj.get_mut("experimental").and_then(|e| e.as_object_mut()) {
            exp.remove("v2ray_api");
            if let Some(cache) = exp.get_mut("cache_file").and_then(|c| c.as_object_mut()) {
                cache.remove("path");
            }
        }
        if let Some(log) = obj.get_mut("log").and_then(|l| l.as_object_mut()) {
            log.remove("output");
        }
    }
    walk(&mut cfg, "")?;

    if let Some(cache) = cfg.pointer_mut("/experimental/cache_file").and_then(|c| c.as_object_mut()) {
        cache.insert("path".into(), Value::String(data("cache.db")));
    }
    if let Some(log) = cfg.pointer_mut("/log").and_then(|l| l.as_object_mut()) {
        log.insert("output".into(), Value::String(data("core.log")));
    }
    Ok(cfg)
}

pub async fn check(config_path: &str) -> anyhow::Result<()> {
    let out = Command::new(sing_box_bin())
        .args(["check", "-c", config_path, "-D", DATA_DIR])
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!(
            "sing-box 配置校验失败: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(())
}

const MAX_LOG_BYTES: u64 = 10 * 1024 * 1024; // 10 MiB
const KEEP_TAIL_BYTES: usize = 512 * 1024; // 512 KiB retained in .1 on rotation

/// Rotate a single log file in place when it exceeds `max_bytes`.
/// Because sing-box and helper stderr open logs with `O_APPEND`, copying the tail to `<path>.1`
/// and truncating `<path>` to 0 bytes safely reclaims disk space without restarting the daemon.
pub fn rotate_file_if_needed(path: &str, max_bytes: u64, keep_tail: usize) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    if meta.len() <= max_bytes {
        return false;
    }
    if let Ok(bytes) = std::fs::read(path) {
        let start = if bytes.len() > keep_tail {
            let raw_start = bytes.len() - keep_tail;
            // Align to next newline so we never split a UTF-8 sequence or log line.
            bytes[raw_start..]
                .iter()
                .position(|&b| b == b'\n')
                .map(|off| raw_start + off + 1)
                .unwrap_or(raw_start)
        } else {
            0
        };
        let _ = std::fs::write(format!("{path}.1"), &bytes[start..]);
    }
    if let Ok(f) = std::fs::OpenOptions::new().write(true).truncate(true).open(path) {
        let _ = f.set_len(0);
    }
    true
}

pub fn rotate_logs_if_needed() {
    for name in ["core.log", "core.stderr.log", "helper.log"] {
        rotate_file_if_needed(&data(name), MAX_LOG_BYTES, KEEP_TAIL_BYTES);
    }
}

pub async fn spawn(config_path: &str) -> anyhow::Result<Child> {
    rotate_logs_if_needed();
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data("core.stderr.log"))?;
    let child = Command::new(sing_box_bin())
        .args(["run", "-c", config_path, "-D", DATA_DIR, "--disable-color"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::from(log))
        .kill_on_drop(true)
        .spawn()?;
    Ok(child)
}

/// SIGTERM first so sing-box can tear down routes, then SIGKILL after a grace period.
pub async fn terminate(child: &mut Child) {
    if let Some(pid) = child.id() {
        unsafe {
            libc::kill(pid as i32, libc::SIGTERM);
        }
        if tokio::time::timeout(std::time::Duration::from_secs(5), child.wait())
            .await
            .is_ok()
        {
            return;
        }
    }
    let _ = child.kill().await;
}

pub fn tail_log_at(primary_path: &str, lines: usize) -> String {
    let cur = std::fs::read_to_string(primary_path).unwrap_or_default();
    let cur_lines: Vec<&str> = cur.lines().collect();
    if cur_lines.len() >= lines {
        return cur_lines[cur_lines.len() - lines..].join("\n");
    }
    let backup_path = format!("{primary_path}.1");
    let prev = std::fs::read_to_string(&backup_path).unwrap_or_default();
    if prev.is_empty() {
        return cur_lines.join("\n");
    }
    let need_prev = lines - cur_lines.len();
    let prev_lines: Vec<&str> = prev.lines().collect();
    let prev_start = prev_lines.len().saturating_sub(need_prev);
    let mut combined: Vec<&str> = Vec::with_capacity(lines);
    combined.extend_from_slice(&prev_lines[prev_start..]);
    combined.extend_from_slice(&cur_lines);
    combined.join("\n")
}

pub fn tail_log(lines: usize) -> String {
    tail_log_at(&data("core.log"), lines)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sanitize_accepts_valid_config_with_local_rule_sets_and_ws_path() {
        let cfg = json!({
            "log": { "level": "info", "output": "/tmp/evil.log" },
            "outbounds": [
                {
                    "type": "vless",
                    "tag": "hk",
                    "server": "hk.example.com",
                    "server_port": 443,
                    "transport": { "type": "ws", "path": "/ws" }
                },
                { "type": "direct", "tag": "direct" }
            ],
            "route": {
                "rule_set": [
                    {
                        "type": "local",
                        "tag": "geosite-cn",
                        "format": "binary",
                        "path": format!("{DATA_DIR}/rules/geosite-cn.srs")
                    },
                    {
                        "type": "local",
                        "tag": "geoip-cn",
                        "format": "binary",
                        "path": format!("{DATA_DIR}/rules/geoip-cn.srs")
                    }
                ],
                "final": "hk"
            },
            "experimental": {
                "cache_file": { "enabled": true, "path": "/tmp/evil.db", "store_fakeip": true }
            }
        });
        let out = sanitize(cfg).expect("valid config should pass sanitize");
        assert_eq!(
            out["route"]["rule_set"][0]["path"].as_str(),
            Some(format!("{DATA_DIR}/rules/geosite-cn.srs").as_str())
        );
        assert_eq!(out["outbounds"][0]["transport"]["path"].as_str(), Some("/ws"));
        assert_eq!(out["experimental"]["cache_file"]["path"].as_str(), Some(data("cache.db").as_str()));
        assert_eq!(out["log"]["output"].as_str(), Some(data("core.log").as_str()));
    }

    #[test]
    fn sanitize_rejects_escaped_rule_set_or_arbitrary_file_paths() {
        let traversal = json!({
            "route": {
                "rule_set": [{
                    "type": "local",
                    "tag": "x",
                    "path": format!("{DATA_DIR}/rules/../../etc/passwd")
                }]
            }
        });
        assert!(sanitize(traversal).is_err());

        let cert_path = json!({
            "outbounds": [{
                "type": "trojan",
                "tls": { "enabled": true, "certificate_path": "/etc/ssh/ssh_host_ed25519_key" }
            }]
        });
        assert!(sanitize(cert_path).is_err());
    }

    #[test]
    fn rotates_oversized_log_and_preserves_tail_across_backup() {
        let dir = std::env::temp_dir().join(format!("eg-log-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let log_path = dir.join("core.log");
        let log_str = log_path.to_string_lossy().to_string();

        let mut payload = String::new();
        for i in 0..200 {
            payload.push_str(&format!("line-{i:04}-abcdefghijklmnopqrstuvwxyz\n"));
        }
        std::fs::write(&log_path, &payload).unwrap();
        assert!(rotate_file_if_needed(&log_str, 1024, 512));
        assert_eq!(std::fs::metadata(&log_path).unwrap().len(), 0);
        // Append one fresh line after rotation and confirm `tail_log_at` stitches `.1` + current.
        std::fs::write(&log_path, "line-0200-fresh\n").unwrap();
        let tailed = tail_log_at(&log_str, 5);
        assert!(tailed.contains("line-0199-abcdefghijklmnopqrstuvwxyz"));
        assert!(tailed.ends_with("line-0200-fresh"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
