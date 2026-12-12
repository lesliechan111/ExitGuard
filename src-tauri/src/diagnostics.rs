//! End-to-end leak tests. They run from the app process, whose traffic is captured by the
//! tunnel exactly like any other app, so they reflect what Claude / a browser would see.

use futures::future::join_all;
use serde_json::{json, Value};
use std::time::Duration;

fn client(timeout: u64) -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(timeout))
        .user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15")
        .build()
        .expect("client")
}

fn parse_trace(text: &str) -> Value {
    let mut map = serde_json::Map::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            map.insert(k.to_string(), Value::String(v.to_string()));
        }
    }
    Value::Object(map)
}

fn str_field(v: &Value, ptrs: &[&str]) -> Option<String> {
    for p in ptrs {
        if let Some(s) = v.pointer(p).and_then(|x| x.as_str()) {
            let t = s.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }
    None
}

/// Normalise ASN strings like `"6079"`, `"AS6079"`, or `"AS6079 RCN"` into `("AS6079", Some("RCN"))`.
fn parse_asn_and_isp(v: &Value) -> (Option<String>, Option<String>) {
    if let Some(n) = v.as_u64() {
        return (Some(format!("AS{n}")), None);
    }
    if let Some(s) = v.as_str() {
        let t = s.trim();
        if t.is_empty() {
            return (None, None);
        }
        let mut parts = t.splitn(2, char::is_whitespace);
        let first = parts.next().unwrap_or("");
        let rest = parts.next().map(|r| r.trim().to_string()).filter(|r| !r.is_empty());
        let asn = if first.to_ascii_uppercase().starts_with("AS") {
            first.to_ascii_uppercase()
        } else if first.chars().all(|c| c.is_ascii_digit()) {
            format!("AS{first}")
        } else {
            return (None, Some(t.to_string()));
        };
        return (Some(asn), rest);
    }
    (None, None)
}

async fn fetch_json(url: &str, timeout: u64) -> Option<Value> {
    let resp = client(timeout).get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<Value>().await.ok()
}

async fn exit_info() -> Value {
    // Query IPPure (residential / native / fraudScore), ipapi.is, and ipwho.is in parallel,
    // because unauthenticated ipapi.is free-tier responses omit nested ASN/purity booleans.
    let (ippure, ipapi, ipwho) = tokio::join!(
        fetch_json("https://my.ippure.com/v1/info", 10),
        fetch_json("https://api.ipapi.is/", 10),
        fetch_json("https://ipwho.is/", 10),
    );
    let pure_v = ippure.unwrap_or(Value::Null);
    let api_v = ipapi.unwrap_or(Value::Null);
    let who_v = ipwho.unwrap_or(Value::Null);

    let ip = str_field(&pure_v, &["/ip"])
        .or_else(|| str_field(&api_v, &["/ip"]))
        .or_else(|| str_field(&who_v, &["/ip"]));
    let Some(ip_str) = ip else {
        return json!({ "ok": false, "error": "无法获取出口 IP 详情" });
    };

    // Optional second-opinion proxy/VPN/type lookup from proxycheck.io (keyless free tier).
    let pc_all = fetch_json(&format!("https://proxycheck.io/v2/{ip_str}?vpn=1&asn=1&risk=1"), 6)
        .await
        .unwrap_or(Value::Null);
    let pc_v = pc_all.get(&ip_str).cloned().unwrap_or(Value::Null);

    // ASN & ISP extraction across nested and flat formats.
    let (asn1, isp1) = parse_asn_and_isp(&pure_v["asn"]);
    let (asn2, isp2) = if api_v["asn"].is_object() {
        parse_asn_and_isp(&api_v["asn"]["asn"])
    } else {
        parse_asn_and_isp(&api_v["asn"])
    };
    let (asn3, _) = parse_asn_and_isp(&who_v["connection"]["asn"]);
    let (asn4, _) = parse_asn_and_isp(&pc_v["asn"]);
    let asn = asn1.or(asn2).or(asn3).or(asn4);

    let isp = str_field(&who_v, &["/connection/isp"])
        .or_else(|| str_field(&pc_v, &["/provider"]))
        .or(isp2)
        .or(isp1);
    let org = str_field(&pure_v, &["/asOrganization"])
        .or_else(|| str_field(&api_v, &["/asn/org", "/company/name", "/company"]))
        .or_else(|| str_field(&pc_v, &["/organisation"]))
        .or_else(|| str_field(&who_v, &["/connection/org"]));

    let operator = match (isp.as_deref(), org.as_deref()) {
        (Some(i), Some(o)) if !o.to_ascii_lowercase().contains(&i.to_ascii_lowercase())
            && !i.to_ascii_lowercase().contains(&o.to_ascii_lowercase()) =>
        {
            Some(format!("{i} · {o}"))
        }
        (None, Some(o)) => Some(o.to_string()),
        (Some(i), _) => Some(i.to_string()),
        (None, None) => None,
    };

    let country = str_field(&api_v, &["/location/country", "/country"])
        .or_else(|| str_field(&who_v, &["/country"]))
        .or_else(|| str_field(&pure_v, &["/country"]))
        .or_else(|| str_field(&pc_v, &["/country"]));
    let country_code = str_field(&api_v, &["/location/country_code", "/country_code"])
        .or_else(|| str_field(&who_v, &["/country_code"]))
        .or_else(|| str_field(&pure_v, &["/countryCode"]))
        .or_else(|| str_field(&pc_v, &["/isocode"]));
    let city = str_field(&api_v, &["/location/city", "/city"])
        .or_else(|| str_field(&who_v, &["/city"]))
        .or_else(|| str_field(&pure_v, &["/city"]))
        .or_else(|| str_field(&pc_v, &["/city"]));
    let timezone = str_field(&api_v, &["/location/timezone", "/timezone"])
        .or_else(|| str_field(&who_v, &["/timezone/id"]))
        .or_else(|| str_field(&pure_v, &["/timezone"]))
        .or_else(|| str_field(&pc_v, &["/timezone"]));

    let pc_type = str_field(&pc_v, &["/type"]);
    let api_type = str_field(&api_v, &["/asn/type", "/company/type"]);
    let is_residential = pure_v["isResidential"]
        .as_bool()
        .or_else(|| pc_type.as_deref().map(|t| t.eq_ignore_ascii_case("Residential")))
        .or_else(|| api_type.as_deref().map(|t| t.eq_ignore_ascii_case("isp")));
    let is_broadcast = pure_v["isBroadcast"].as_bool();
    let fraud_score = pure_v["fraudScore"]
        .as_u64()
        .or_else(|| pc_v["risk"].as_u64());

    let is_datacenter = api_v["is_datacenter"]
        .as_bool()
        .or_else(|| pc_type.as_deref().map(|t| t.eq_ignore_ascii_case("Hosting")))
        .or_else(|| is_residential.map(|r| !r));
    let is_vpn = api_v["is_vpn"]
        .as_bool()
        .or_else(|| pc_type.as_deref().map(|t| t.eq_ignore_ascii_case("VPN")));
    let is_tor = api_v["is_tor"]
        .as_bool()
        .or_else(|| pc_type.as_deref().map(|t| t.eq_ignore_ascii_case("TOR")));
    let is_proxy = api_v["is_proxy"].as_bool().or_else(|| {
        str_field(&pc_v, &["/proxy"]).map(|p| p.eq_ignore_ascii_case("yes"))
    });
    let is_abuser = api_v["is_abuser"]
        .as_bool()
        .or_else(|| fraud_score.map(|s| s >= 70));

    let ip_type = if is_residential == Some(true) {
        Some("住宅家宽".to_string())
    } else if is_datacenter == Some(true) {
        Some("机房 / Hosting".to_string())
    } else {
        pc_type.or(api_type)
    };

    json!({
        "ok": true,
        "ip": ip_str,
        "country": country,
        "country_code": country_code,
        "city": city,
        "timezone": timezone,
        "asn": asn,
        "org": operator,
        "type": ip_type,
        "is_residential": is_residential,
        "is_broadcast": is_broadcast,
        "fraud_score": fraud_score,
        "is_datacenter": is_datacenter,
        "is_proxy": is_proxy,
        "is_vpn": is_vpn,
        "is_tor": is_tor,
        "is_abuser": is_abuser,
        "abuser_score": str_field(&api_v, &["/company/abuser_score"]),
    })
}

async fn cf_trace(url: &str) -> Value {
    match client(8).get(url).send().await {
        Ok(r) => {
            let t = parse_trace(&r.text().await.unwrap_or_default());
            json!({ "ok": true, "ip": t["ip"], "loc": t["loc"], "colo": t["colo"] })
        }
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

async fn domestic_ip() -> Value {
    // Domestic sites should see your real ISP IP: proves split routing works.
    match client(8).get("https://myip.ipip.net/json").send().await {
        Ok(r) => match r.json::<Value>().await {
            Ok(v) => json!({ "ok": true, "ip": v["data"]["ip"], "location": v["data"]["location"] }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        },
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

async fn dns_leak() -> Value {
    let c = client(15);
    let id = match c.get("https://bash.ws/id").send().await {
        Ok(r) => r.text().await.unwrap_or_default().trim().to_string(),
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    if id.is_empty() || id.len() > 64 || !id.chars().all(|ch| ch.is_ascii_alphanumeric()) {
        return json!({ "ok": false, "error": "无法获取测试 ID" });
    }
    let probes = (1..=8).map(|i| {
        let c = client(5);
        let url = format!("https://{i}.{id}.bash.ws");
        async move {
            let _ = c.get(url).send().await;
        }
    });
    join_all(probes).await;
    match c.get(format!("https://bash.ws/dnsleak/test/{id}?json")).send().await {
        Ok(r) => match r.json::<Value>().await {
            Ok(Value::Array(items)) => {
                let servers: Vec<Value> = items
                    .iter()
                    .filter(|x| x["type"] == "dns")
                    .map(|x| json!({ "ip": x["ip"], "country": x["country_name"], "country_code": x["country"], "asn": x["asn"] }))
                    .collect();
                let leak = servers.iter().any(|s| s["country_code"].as_str().map(|c| c.eq_ignore_ascii_case("cn")).unwrap_or(false));
                json!({ "ok": true, "servers": servers, "leak": leak })
            }
            Ok(_) => json!({ "ok": false, "error": "响应格式异常" }),
            Err(e) => json!({ "ok": false, "error": e.to_string() }),
        },
        Err(e) => json!({ "ok": false, "error": e.to_string() }),
    }
}

pub async fn run_all() -> Value {
    let (exit, cf, cn, v6, dns) = tokio::join!(
        exit_info(),
        cf_trace("https://www.cloudflare.com/cdn-cgi/trace"),
        domestic_ip(),
        cf_trace("https://[2606:4700:4700::1111]/cdn-cgi/trace"),
        dns_leak(),
    );
    json!({ "exit": exit, "cloudflare": cf, "domestic": cn, "ipv6": v6, "dns": dns, "time": std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) })
}
