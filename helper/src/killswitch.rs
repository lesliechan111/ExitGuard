//! Firewall-level kill switch using a pf anchor under `com.apple/*`, which the stock
//! /etc/pf.conf already evaluates. When enabled, only these may leave the machine:
//!   - loopback and the tunnel interface
//!   - sockets owned by root (sing-box itself, DHCP, system daemons)
//!   - LAN / link-local / multicast
//! Everything else (i.e. user apps talking to the internet directly) is dropped, so if the
//! core crashes or is stopped, nothing leaks through the physical interface.

use crate::paths::{data, PF_ANCHOR, TUN_INTERFACE};
use std::process::Command;

pub fn rules() -> String {
    format!(
        "pass quick on lo0 all no state\n\
         pass quick on {TUN_INTERFACE} all no state\n\
         pass out quick proto tcp all user root flags any keep state\n\
         pass out quick proto udp all user root keep state\n\
         pass out quick proto {{ icmp, ipv6-icmp }} all keep state\n\
         pass out quick inet from any to {{ 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16, 224.0.0.0/4, 255.255.255.255/32 }} no state\n\
         pass out quick inet6 from any to {{ fe80::/10, ff00::/8 }} no state\n\
         block drop out quick all\n"
    )
}

fn pfctl(args: &[&str]) -> anyhow::Result<(bool, String)> {
    let out = Command::new("/sbin/pfctl").args(args).output()?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    Ok((out.status.success(), text))
}

/// Make sure the main ruleset contains the `com.apple/*` anchor hook.
fn ensure_main_ruleset() -> anyhow::Result<()> {
    let (_, rules) = pfctl(&["-s", "rules"])?;
    if !rules.contains("com.apple/*") {
        pfctl(&["-f", "/etc/pf.conf"])?;
    }
    Ok(())
}

/// Loads the anchor and takes a pf enable reference. Returns the reference token.
pub fn enable() -> anyhow::Result<String> {
    ensure_main_ruleset()?;
    let path = data("pf.rules");
    std::fs::write(&path, rules())?;
    let (ok, out) = pfctl(&["-a", PF_ANCHOR, "-f", &path])?;
    if !ok {
        anyhow::bail!("加载 pf 规则失败: {out}");
    }
    let (_, out) = pfctl(&["-E"])?;
    let token = out
        .lines()
        .find_map(|l| l.trim().strip_prefix("Token : ").map(|t| t.trim().to_string()))
        .unwrap_or_default();
    Ok(token)
}

pub fn disable(token: Option<&str>) {
    let _ = pfctl(&["-a", PF_ANCHOR, "-F", "rules"]);
    if let Some(t) = token.filter(|t| !t.is_empty()) {
        let _ = pfctl(&["-X", t]);
    }
}

pub fn is_loaded() -> bool {
    pfctl(&["-a", PF_ANCHOR, "-s", "rules"])
        .map(|(_, out)| out.contains("block drop out"))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::Stdio;

    #[test]
    fn pf_rules_parse_and_do_not_enforce_syn_only_on_tun() {
        let mut child = Command::new("/sbin/pfctl")
            .args(["-vnf", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("spawn pfctl");
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(rules().as_bytes())
            .unwrap();
        let out = child.wait_with_output().expect("wait pfctl");
        assert!(
            out.status.success(),
            "pfctl syntax check failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let expanded = String::from_utf8_lossy(&out.stdout);
        assert!(expanded.contains("pass quick on utun225 all no state"));
        assert!(expanded.contains("user = 0 flags any keep state"));
    }
}
