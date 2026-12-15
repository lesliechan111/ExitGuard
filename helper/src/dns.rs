//! System-wide DNS override via `networksetup`, so the OS resolver (mDNSResponder) sends
//! every query into the tunnel instead of to the router / ISP resolver.

use crate::paths::TUN_DNS;
use std::collections::BTreeMap;
use std::process::Command;

fn run(args: &[&str]) -> anyhow::Result<String> {
    let out = Command::new("/usr/sbin/networksetup").args(args).output()?;
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn services() -> anyhow::Result<Vec<String>> {
    let out = run(&["-listallnetworkservices"])?;
    Ok(out
        .lines()
        .skip(1) // "An asterisk (*) denotes that a network service is disabled."
        .filter(|l| !l.trim().is_empty() && !l.starts_with('*'))
        .map(|l| l.to_string())
        .collect())
}

fn current(service: &str) -> anyhow::Result<Vec<String>> {
    let out = run(&["-getdnsservers", service])?;
    if out.contains("There aren't any DNS Servers") {
        return Ok(vec![]);
    }
    Ok(out.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
}

/// Points every enabled network service at the tunnel DNS. Returns the previous settings.
pub fn override_dns() -> anyhow::Result<BTreeMap<String, Vec<String>>> {
    let mut backup = BTreeMap::new();
    for svc in services()? {
        let prev = current(&svc).unwrap_or_default();
        if prev == vec![TUN_DNS.to_string()] {
            backup.insert(svc.clone(), vec![]);
        } else {
            backup.insert(svc.clone(), prev);
        }
        let _ = run(&["-setdnsservers", &svc, TUN_DNS]);
    }
    flush_cache();
    Ok(backup)
}

pub fn restore_dns(backup: &BTreeMap<String, Vec<String>>) {
    for (svc, servers) in backup {
        let mut args: Vec<&str> = vec!["-setdnsservers", svc];
        if servers.is_empty() {
            args.push("Empty");
        } else {
            args.extend(servers.iter().map(|s| s.as_str()));
        }
        let _ = run(&args);
    }
    flush_cache();
}

pub fn flush_cache() {
    let _ = Command::new("/usr/bin/dscacheutil").arg("-flushcache").status();
    let _ = Command::new("/usr/bin/killall").args(["-HUP", "mDNSResponder"]).status();
}

/// Checks every enabled macOS network service and re-applies `TUN_DNS` if Wi-Fi switching,
/// DHCP renewal, or a newly attached adapter reset system DNS.
/// Returns `(healed_any_service, backup_map_mutated)`.
pub fn heal_dns(backup: &mut BTreeMap<String, Vec<String>>) -> (bool, bool) {
    let Ok(svcs) = services() else {
        return (false, false);
    };
    let mut healed = false;
    let mut mutated = false;
    for svc in svcs {
        let cur = current(&svc).unwrap_or_default();
        if cur != vec![TUN_DNS.to_string()] {
            if !backup.contains_key(&svc) {
                backup.insert(svc.clone(), cur);
                mutated = true;
            }
            let _ = run(&["-setdnsservers", &svc, TUN_DNS]);
            healed = true;
        }
    }
    if healed {
        flush_cache();
    }
    (healed, mutated)
}

/// Fingerprint of active physical network state via `scutil --nwi` (excluding `utun225`)
/// so switching Wi-Fi SSIDs, hotspots, or Ethernet docks triggers immediate re-verification.
pub fn network_signature() -> String {
    let Ok(out) = Command::new("/usr/sbin/scutil").arg("--nwi").output() else {
        return String::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| {
            !l.is_empty()
                && !l.contains("utun225")
                && !l.starts_with("reach ")
                && (l.contains("address")
                    || l.contains("Network interfaces:")
                    || l.starts_with("en")
                    || l.starts_with("bridge")
                    || l.starts_with("pdp_ip"))
        })
        .collect::<Vec<_>>()
        .join("|")
}
