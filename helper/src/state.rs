use crate::paths::data;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;
use tokio::process::Child;
use tokio::sync::Mutex;

pub type Shared = Arc<Mutex<State>>;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExitState {
    #[default]
    Idle,
    Checking,
    Ok,
    Mismatch,
    Unreachable,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct ExitStatus {
    pub state: ExitState,
    pub expected: Option<String>,
    pub observed: Option<String>,
    pub last_check: Option<u64>,
    pub lockdown: bool,
    pub message: Option<String>,
    /// Structured fault isolation code when blocked: `local_offline` | `relay_unreachable` | `exit_auth` | `exit_unreachable` | `ip_mismatch`.
    pub fault: Option<String>,
    /// Measured Hop-1 (airport relay) latency in ms during fault isolation, when available.
    pub relay_delay_ms: Option<u64>,
}

pub struct Session {
    pub probe_port: u16,
    pub clash_port: u16,
    pub clash_secret: String,
    pub check_interval: u64,
    pub enforce_lock: bool,
    pub started_at: u64,
}

/// Persisted across helper restarts / reboots.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Persisted {
    pub kill_switch: bool,
    pub pf_token: Option<String>,
    pub dns_backup: Option<BTreeMap<String, Vec<String>>>,
}

impl Persisted {
    pub fn load() -> Self {
        std::fs::read_to_string(data("state.json"))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }
    pub fn save(&self) {
        if let Ok(s) = serde_json::to_string_pretty(self) {
            let _ = std::fs::write(data("state.json"), s);
        }
    }
}

#[derive(Default)]
pub struct State {
    pub child: Option<Child>,
    pub session: Option<Session>,
    pub exit: ExitStatus,
    pub persisted: Persisted,
    /// Bumped on every start/stop so stale monitor / watcher tasks exit.
    pub generation: u64,
    pub notify: Arc<tokio::sync::Notify>,
    pub last_error: Option<String>,
    pub restarts: u32,
}

impl State {
    pub fn status_json(&self) -> serde_json::Value {
        serde_json::json!({
            "version": crate::paths::VERSION,
            "running": self.child.is_some(),
            "pid": self.child.as_ref().and_then(|c| c.id()),
            "started_at": self.session.as_ref().map(|s| s.started_at),
            "clash_port": self.session.as_ref().map(|s| s.clash_port),
            "enforce_lock": self.session.as_ref().map(|s| s.enforce_lock).unwrap_or(true),
            "exit": self.exit,
            "kill_switch": self.persisted.kill_switch,
            "kill_switch_active": self.persisted.kill_switch && crate::killswitch::is_loaded(),
            "dns_override": self.persisted.dns_backup.is_some(),
            "last_error": self.last_error,
            "restarts": self.restarts,
        })
    }
}
