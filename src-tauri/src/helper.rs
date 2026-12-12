//! Client for the privileged helper's Unix socket, plus install / uninstall via an
//! administrator prompt.

use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;

pub const SOCKET_PATH: &str = "/var/run/com.exitguard.helper.sock";
pub const PLIST_PATH: &str = "/Library/LaunchDaemons/com.exitguard.helper.plist";
pub const DATA_DIR: &str = "/Library/Application Support/ExitGuard";

pub async fn call(req: &Value) -> Result<Value, String> {
    let fut = async {
        let mut stream = UnixStream::connect(SOCKET_PATH)
            .await
            .map_err(|e| format!("无法连接系统服务（{e}），请先在设置中安装系统服务"))?;
        let mut line = serde_json::to_vec(req).map_err(|e| e.to_string())?;
        line.push(b'\n');
        stream.write_all(&line).await.map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(stream);
        let mut resp = String::new();
        reader.read_line(&mut resp).await.map_err(|e| e.to_string())?;
        let v: Value = serde_json::from_str(&resp).map_err(|e| format!("服务响应无效: {e}"))?;
        if v.get("ok").and_then(|o| o.as_bool()) == Some(true) {
            Ok(v.get("data").cloned().unwrap_or(Value::Null))
        } else {
            Err(v
                .get("error")
                .and_then(|e| e.as_str())
                .unwrap_or("未知错误")
                .to_string())
        }
    };
    tokio::time::timeout(Duration::from_secs(45), fut)
        .await
        .map_err(|_| "系统服务响应超时".to_string())?
}

fn as_applescript_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
}

/// Runs `/bin/bash <script> <args...>` as root through the standard macOS admin prompt.
pub fn run_as_admin(script: &Path, args: &[String], prompt: &str) -> Result<String, String> {
    let mut parts = vec![format!(
        "\"/bin/bash \" & quoted form of {}",
        as_applescript_string(&script.to_string_lossy())
    )];
    for a in args {
        parts.push(format!("\" \" & quoted form of {}", as_applescript_string(a)));
    }
    let apple = format!(
        "do shell script {} with administrator privileges with prompt {}",
        parts.join(" & "),
        as_applescript_string(prompt)
    );
    let out = std::process::Command::new("/usr/bin/osascript")
        .args(["-e", &apple])
        .output()
        .map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        if err.contains("-128") {
            Err("已取消授权".into())
        } else {
            Err(err)
        }
    }
}

/// Directory holding the bundled `sing-box` and `exitguard-helper` (Contents/MacOS in a bundle,
/// target/<profile> during development).
pub fn bin_dir() -> Result<PathBuf, String> {
    std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .map(|p| p.to_path_buf())
        .ok_or_else(|| "无法定位程序目录".into())
}

pub fn current_uid() -> u32 {
    // SAFETY: getuid has no preconditions.
    unsafe { libc_getuid() }
}

extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}
