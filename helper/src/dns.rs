//! System-wide DNS override via `networksetup`, so the OS resolver (mDNSResponder) sends
//! every query into the tunnel instead of to the router / ISP resolver.

use crate::paths::TUN_DNS;
use std::collections::BTreeMap;
use std::process::Command;

fn run(args: &[&str]) -> anyhow::Result<String> {
    let out = Command::new("/usr/sbin/networksetup").args(args).output()?;
    if !out.status.success() {
        anyhow::bail!(
            "networksetup {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

fn services() -> anyhow::Result<Vec<String>> {
    let out = run(&["-listallnetworkservices"])?;
    let list: Vec<String> = out
        .lines()
        .skip(1) // "An asterisk (*) denotes that a network service is disabled."
        .filter(|l| !l.trim().is_empty() && !l.starts_with('*'))
        .map(|l| l.to_string())
        .collect();
    if list.is_empty() {
        anyhow::bail!("no enabled network services reported by configd yet");
    }
    Ok(list)
}

/// Returns every network service (including disabled ones) so orphan TUN_DNS cleanup
/// covers interfaces that were temporarily toggled during an OS update or sleep.
fn all_services() -> anyhow::Result<Vec<String>> {
    let out = run(&["-listallnetworkservices"])?;
    let list: Vec<String> = out
        .lines()
        .skip(1)
        .map(|l| l.trim().trim_start_matches('*').trim().to_string())
        .filter(|l| !l.is_empty())
        .collect();
    if list.is_empty() {
        anyhow::bail!("no network services reported by configd yet");
    }
    Ok(list)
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

/// Restores backed-up DNS servers AND sweeps any remaining network service that still points
/// to `TUN_DNS` (`172.19.0.2`). Returns `true` only when `configd` accepted the changes and no
/// service on the machine remains pointed at `TUN_DNS`.
pub fn restore_dns(backup: &BTreeMap<String, Vec<String>>) -> bool {
    let Ok(known) = all_services() else {
        return false;
    };
    let mut all_ok = true;
    for (svc, servers) in backup {
        if !known.iter().any(|k| k == svc) {
            // Service was renamed or removed (e.g. during a macOS upgrade); orphan sweep below handles new services.
            continue;
        }
        let filtered: Vec<&str> = servers
            .iter()
            .map(|s| s.as_str())
            .filter(|s| *s != TUN_DNS)
            .collect();
        let mut args: Vec<&str> = vec!["-setdnsservers", svc];
        if filtered.is_empty() {
            args.push("Empty");
        } else {
            args.extend(filtered);
        }
        if run(&args).is_err() {
            all_ok = false;
        }
    }
    let sweep_ok = cleanup_orphan_tun_dns();
    flush_cache();
    all_ok && sweep_ok
}

/// Scans all macOS network services when the core is NOT running and removes any leftover
/// `TUN_DNS` (`172.19.0.2`) blackhole entry (e.g. after a hard power-off or OS upgrade migration).
/// Returns `true` when `configd` responded and zero services point to `TUN_DNS`.
pub fn cleanup_orphan_tun_dns() -> bool {
    let Ok(svcs) = all_services() else {
        return false;
    };
    let mut cleaned_any = false;
    let mut all_clean = true;
    for svc in svcs {
        let Ok(cur) = current(&svc) else {
            all_clean = false;
            continue;
        };
        if cur.iter().any(|ip| ip == TUN_DNS) {
            let kept: Vec<&str> = cur
                .iter()
                .map(|s| s.as_str())
                .filter(|ip| *ip != TUN_DNS)
                .collect();
            let mut args: Vec<&str> = vec!["-setdnsservers", &svc];
            if kept.is_empty() {
                args.push("Empty");
            } else {
                args.extend(kept);
            }
            if run(&args).is_ok() {
                cleaned_any = true;
            } else {
                all_clean = false;
            }
        }
    }
    if cleaned_any {
        flush_cache();
    }
    all_clean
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
