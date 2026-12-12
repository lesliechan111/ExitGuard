//! Paths and constants shared by the helper. The app side mirrors these in `src/core/paths.ts`.

pub const INSTALL_DIR: &str = "/Library/PrivilegedHelperTools/com.exitguard.helper";
pub const DATA_DIR: &str = "/Library/Application Support/ExitGuard";
pub const SOCKET_PATH: &str = "/var/run/com.exitguard.helper.sock";
pub const PF_ANCHOR: &str = "com.apple/250.ExitGuard";
pub const TUN_INTERFACE: &str = "utun225";
/// Any address inside the TUN subnet works: queries to it are hijacked by sing-box.
pub const TUN_DNS: &str = "172.19.0.2";
pub const LOCKDOWN_MODE: &str = "Lockdown";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn data(file: &str) -> String {
    format!("{DATA_DIR}/{file}")
}

pub fn sing_box_bin() -> String {
    // Dev override is only honoured when running from a non-root-owned build (never in production).
    if let Ok(p) = std::env::var("EXITGUARD_SING_BOX") {
        if cfg!(debug_assertions) {
            return p;
        }
    }
    format!("{INSTALL_DIR}/sing-box")
}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
