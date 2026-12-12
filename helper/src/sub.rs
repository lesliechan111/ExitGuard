//! Subscription fetcher running inside the privileged helper (`uid == 0`).
//!
//! Running here solves two problems:
//! 1. When the `pf` Kill Switch is enabled while disconnected, non-root processes (including the
//!    GUI app) are blocked by `block drop out quick all`, whereas `user root` is permitted.
//! 2. When connected in `Lockdown` mode (or when the exit/relay is dead, which is often *why* the
//!    user is refreshing their subscription), Fake-IP + TUN would reject non-CN domains. We fall
//!    back to resolving the real IP via `223.5.5.5` JSON DoH and binding directly to the primary
//!    physical interface (`if!<enX>`).

use serde_json::{json, Value};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;
use tokio::process::Command;

const SUB_UA: &str = "clash.meta/v1.19.0 mihomo/1.19.0";

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            let is_fakeip = o[0] == 198 && (o[1] & 0xfe) == 18;
            v4.is_loopback() || v4.is_unspecified() || v4.is_link_local() || v4.is_private() || is_fakeip
        }
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified(),
    }
}

fn validate_url(url: &str) -> anyhow::Result<(reqwest::Url, String, u16)> {
    let parsed = reqwest::Url::parse(url).map_err(|e| anyhow::anyhow!("无效的订阅链接: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        anyhow::bail!("仅支持 http 或 https 订阅链接");
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| anyhow::anyhow!("订阅链接缺少域名或地址"))?
        .trim_matches(|c| c == '[' || c == ']')
        .to_string();
    if host.is_empty() || host.eq_ignore_ascii_case("localhost") {
        anyhow::bail!("不允许访问本地地址");
    }
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            anyhow::bail!("不允许访问内网或本地地址");
        }
    }
    let port = parsed.port_or_known_default().unwrap_or(443);
    Ok((parsed, host, port))
}

async fn fetch_reqwest(url: &str, resolve_override: Option<(&str, SocketAddr)>) -> anyhow::Result<Value> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(20))
        .user_agent(SUB_UA);
    if let Some((host, addr)) = resolve_override {
        builder = builder.resolve(host, addr);
    }
    let client = builder.build()?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| anyhow::anyhow!("下载订阅失败: {e}"))?;
    if !resp.status().is_success() {
        anyhow::bail!("订阅服务器返回 {}", resp.status());
    }
    let userinfo = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let body = resp.text().await?;
    Ok(json!({ "body": body, "userinfo": userinfo }))
}

async fn resolve_via_alidns(host: &str) -> Option<Ipv4Addr> {
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return (!is_disallowed_ip(IpAddr::V4(v4))).then_some(v4);
    }
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let v: Value = client
        .get("https://223.5.5.5/resolve")
        .query(&[("name", host), ("type", "1")])
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    for ans in v.get("Answer")?.as_array()? {
        if ans.get("type").and_then(|t| t.as_u64()) == Some(1) {
            if let Some(ip_str) = ans.get("data").and_then(|d| d.as_str()) {
                if let Ok(v4) = ip_str.parse::<Ipv4Addr>() {
                    if !is_disallowed_ip(IpAddr::V4(v4)) {
                        return Some(v4);
                    }
                }
            }
        }
    }
    None
}

fn primary_physical_iface() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/scutil")
        .arg("--nwi")
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if let Some(rest) = line.trim().strip_prefix("Network interfaces:") {
            for iface in rest.split_whitespace() {
                let skip = ["utun", "lo", "gif", "stf", "awdl", "llw", "bridge"];
                if !skip.iter().any(|p| iface.starts_with(p))
                    && iface.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    return Some(iface.to_string());
                }
            }
        }
    }
    None
}

async fn fetch_via_physical_iface(url: &str, host: &str, port: u16, ip: Ipv4Addr, iface: &str) -> anyhow::Result<Value> {
    let out = Command::new("/usr/bin/curl")
        .args([
            "-4",
            "-fsSL",
            "-m",
            "18",
            "--proto",
            "=http,https",
            "-A",
            SUB_UA,
            "-D",
            "/dev/stderr",
            "--interface",
            &format!("if!{iface}"),
            "--resolve",
            &format!("{host}:{port}:{ip}"),
            url,
        ])
        .output()
        .await?;
    if !out.status.success() {
        anyhow::bail!("直连网卡拉取订阅失败 ({})", out.status);
    }
    let headers = String::from_utf8_lossy(&out.stderr);
    let userinfo = headers.lines().rev().find_map(|line| {
        let (k, v) = line.split_once(':')?;
        k.trim()
            .eq_ignore_ascii_case("subscription-userinfo")
            .then(|| v.trim().to_string())
    });
    let body = String::from_utf8_lossy(&out.stdout).to_string();
    Ok(json!({ "body": body, "userinfo": userinfo }))
}

pub async fn fetch(url: &str, core_running: bool) -> anyhow::Result<Value> {
    let (_parsed, host, port) = validate_url(url)?;
    let first_err = match fetch_reqwest(url, None).await {
        Ok(v) => return Ok(v),
        Err(e) => e,
    };
    if !core_running {
        return Err(first_err);
    }
    // Core is running (possibly in Lockdown or with an unreachable exit): resolve real IP via
    // 223.5.5.5 (geoip-cn -> direct) to bypass Fake-IP, then try direct / physical interface.
    if let Some(ip) = resolve_via_alidns(&host).await {
        let addr = SocketAddr::new(IpAddr::V4(ip), port);
        if let Ok(v) = fetch_reqwest(url, Some((&host, addr))).await {
            return Ok(v);
        }
        if let Some(iface) = primary_physical_iface() {
            if let Ok(v) = fetch_via_physical_iface(url, &host, port, ip, &iface).await {
                return Ok(v);
            }
        }
    }
    Err(first_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_subscription_urls() {
        assert!(validate_url("https://sub.example.com/api/v1/client/subscribe?token=abc").is_ok());
        assert!(validate_url("file:///etc/passwd").is_err());
        assert!(validate_url("http://127.0.0.1:8080/sub").is_err());
        assert!(validate_url("http://localhost/sub").is_err());
        assert!(validate_url("http://192.168.1.1/sub").is_err());
    }
}
