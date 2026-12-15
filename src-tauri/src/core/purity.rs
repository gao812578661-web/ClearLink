use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::time::Instant;
use chrono::Utc;
use uuid::Uuid;

use crate::models::{
    AppSettings, GoogleGeminiAssessment, ProxyMode, PurityFlags, PurityReport, PuritySourceResult,
    QuickIpInfo, ScoreDeduction,
};

fn make_empty_source(
    provider: String,
    status: &str,
    latency_ms: u64,
    ip: Option<String>,
    note: &str,
) -> PuritySourceResult {
    PuritySourceResult {
        provider,
        status: status.into(),
        latency_ms,
        ip,
        country: None,
        country_code: None,
        asn: None,
        isp: None,
        ip_type: None,
        is_vpn: None,
        is_proxy: None,
        is_tor: None,
        is_hosting: None,
        is_abuser: None,
        fraud_score: None,
        note: Some(note.into()),
    }
}

pub async fn probe_current_ip(
    settings: &AppSettings,
    core_running: bool,
) -> Result<QuickIpInfo, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("Shadowrocket-IpProbe/1.0");

    if core_running {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{}", settings.mixed_port))
            .map_err(|e| format!("构造本地代理通道失败: {e}"))?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }

    let client = builder.build().map_err(|e| e.to_string())?;
    let t0 = Instant::now();

    // 1. ipinfo.io
    if let Ok(resp) = client.get("https://ipinfo.io/json").send().await {
        if let Ok(v) = resp.json::<serde_json::Value>().await {
            if let Some(ip) = v.get("ip").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                let org = v.get("org").and_then(|x| x.as_str()).unwrap_or("");
                let mut parts = org.splitn(2, ' ');
                let asn = parts.next().filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                let isp = parts.next().filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                let country = v.get("country").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("未知").to_string();
                let city = v.get("city").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                return Ok(QuickIpInfo {
                    ip: ip.to_string(),
                    country,
                    city,
                    asn,
                    isp,
                    latency_ms: t0.elapsed().as_millis() as u64,
                    checked_at: Utc::now().to_rfc3339(),
                    via_proxy: core_running,
                });
            }
        }
    }

    // 2. Fallback: ip-api.com
    let t1 = Instant::now();
    if let Ok(resp) = client
        .get("http://ip-api.com/json/?fields=status,country,city,isp,as,query")
        .send()
        .await
    {
        if let Ok(v) = resp.json::<serde_json::Value>().await {
            if let Some(ip) = v.get("query").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                let as_raw = v.get("as").and_then(|x| x.as_str()).unwrap_or("");
                let asn = as_raw.split_whitespace().next().filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                let isp = v.get("isp").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                let country = v.get("country").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("未知").to_string();
                let city = v.get("city").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).unwrap_or("-").to_string();
                return Ok(QuickIpInfo {
                    ip: ip.to_string(),
                    country,
                    city,
                    asn,
                    isp,
                    latency_ms: t1.elapsed().as_millis() as u64,
                    checked_at: Utc::now().to_rfc3339(),
                    via_proxy: core_running,
                });
            }
        }
    }

    // 3. Fallback: api.ipapi.is
    let t2 = Instant::now();
    if let Ok(resp) = client.get("https://api.ipapi.is/").send().await {
        if let Ok(v) = resp.json::<serde_json::Value>().await {
            if let Some(ip) = v.get("ip").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                let country = v
                    .get("location")
                    .and_then(|l| l.get("country"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("未知")
                    .to_string();
                let city = v
                    .get("location")
                    .and_then(|l| l.get("city"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("-")
                    .to_string();
                let asn = v
                    .get("asn")
                    .and_then(|a| a.get("asn"))
                    .and_then(|x| x.as_u64())
                    .map(|n| format!("AS{n}"))
                    .unwrap_or_else(|| "-".to_string());
                let isp = v
                    .get("asn")
                    .and_then(|a| a.get("org"))
                    .and_then(|x| x.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("-")
                    .to_string();
                return Ok(QuickIpInfo {
                    ip: ip.to_string(),
                    country,
                    city,
                    asn,
                    isp,
                    latency_ms: t2.elapsed().as_millis() as u64,
                    checked_at: Utc::now().to_rfc3339(),
                    via_proxy: core_running,
                });
            }
        }
    }

    Err("未能获取当前出口 IP，请检查网络或代理节点".to_string())
}

fn build_proxy_client(core_running: bool, mixed_port: u16) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(9))
        .user_agent("ClearLink-PurityChecker/0.1");

    if core_running {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{mixed_port}"))
            .map_err(|e| format!("构造本地代理通道失败: {e}"))?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|e| e.to_string())
}

fn build_direct_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("ClearLink-DirectProbe/0.1")
        .build()
        .map_err(|e| e.to_string())
}

async fn query_ipapi_is(client: &reqwest::Client) -> PuritySourceResult {
    let t0 = Instant::now();
    let provider = "ipapi.is".to_string();
    let resp = client.get("https://api.ipapi.is/").send().await;
    let latency_ms = t0.elapsed().as_millis() as u64;

    let Ok(r) = resp else {
        return make_empty_source(provider, "error", latency_ms, None, "网络请求超时或失败");
    };
    let status_code = r.status();
    if !status_code.is_success() {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            None,
            &format!("HTTP {status_code}"),
        );
    }

    let Ok(v) = r.json::<serde_json::Value>().await else {
        return make_empty_source(provider, "error", latency_ms, None, "JSON 解析失败");
    };
    let ip_val = v
        .get("ip")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if v.get("error").is_some() || ip_val.is_none() {
        let msg = v
            .get("error")
            .and_then(|x| x.as_str())
            .unwrap_or("返回无效数据或触发限流");
        return make_empty_source(provider, "error", latency_ms, None, msg);
    }

    let ip = ip_val.map(String::from);
    let country = v
        .get("location")
        .and_then(|l| l.get("country"))
        .and_then(|x| x.as_str())
        .map(String::from);
    let country_code = v
        .get("location")
        .and_then(|l| l.get("country_code"))
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());
    let city = v
        .get("location")
        .and_then(|l| l.get("city"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    let asn_num = v
        .get("asn")
        .and_then(|a| a.get("asn"))
        .and_then(|x| x.as_u64())
        .map(|n| format!("AS{n}"));
    let isp = v
        .get("asn")
        .and_then(|a| a.get("org"))
        .and_then(|x| x.as_str())
        .or_else(|| {
            v.get("company")
                .and_then(|c| c.get("name"))
                .and_then(|x| x.as_str())
        })
        .map(String::from);
    let ip_type = v
        .get("company")
        .and_then(|c| c.get("type"))
        .and_then(|x| x.as_str())
        .or_else(|| {
            v.get("asn")
                .and_then(|a| a.get("type"))
                .and_then(|x| x.as_str())
        })
        .map(String::from);

    let is_vpn = v.get("is_vpn").and_then(|x| x.as_bool());
    let is_proxy = v.get("is_proxy").and_then(|x| x.as_bool());
    let is_tor = v.get("is_tor").and_then(|x| x.as_bool());
    let is_hosting = v.get("is_datacenter").and_then(|x| x.as_bool());
    let is_abuser = v.get("is_abuser").and_then(|x| x.as_bool());

    PuritySourceResult {
        provider,
        status: if ip.is_some() { "ok" } else { "error" }.into(),
        latency_ms,
        ip,
        country,
        country_code,
        asn: asn_num,
        isp,
        ip_type,
        is_vpn,
        is_proxy,
        is_tor,
        is_hosting,
        is_abuser,
        fraud_score: None,
        note: if city.is_empty() {
            None
        } else {
            Some(format!("城市: {city}"))
        },
    }
}

async fn query_ipinfo(client: &reqwest::Client) -> PuritySourceResult {
    let t0 = Instant::now();
    let provider = "ipinfo.io".to_string();
    let resp = client.get("https://ipinfo.io/json").send().await;
    let latency_ms = t0.elapsed().as_millis() as u64;

    let Ok(r) = resp else {
        return make_empty_source(provider, "error", latency_ms, None, "请求失败或超时");
    };
    let status_code = r.status();
    if !status_code.is_success() {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            None,
            &format!("HTTP {status_code}"),
        );
    }

    let Ok(v) = r.json::<serde_json::Value>().await else {
        return make_empty_source(provider, "error", latency_ms, None, "JSON 解析失败");
    };
    let ip_val = v
        .get("ip")
        .and_then(|x| x.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if v.get("error").is_some() || ip_val.is_none() {
        let msg = v
            .get("error")
            .and_then(|e| e.get("message").or(Some(e)))
            .and_then(|x| x.as_str())
            .unwrap_or("返回无效数据或触发限流");
        return make_empty_source(provider, "error", latency_ms, None, msg);
    }

    let org = v.get("org").and_then(|x| x.as_str()).unwrap_or("");
    let mut parts = org.splitn(2, ' ');
    let asn = parts.next().filter(|s| !s.is_empty()).map(String::from);
    let isp = parts.next().filter(|s| !s.is_empty()).map(String::from);
    let city = v.get("city").and_then(|x| x.as_str()).unwrap_or("");
    let country = v.get("country").and_then(|x| x.as_str()).map(String::from);
    let country_code = country
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());

    PuritySourceResult {
        provider,
        status: "ok".into(),
        latency_ms,
        ip: v.get("ip").and_then(|x| x.as_str()).map(String::from),
        country,
        country_code,
        asn,
        isp,
        ip_type: None,
        is_vpn: None,
        is_proxy: None,
        is_tor: None,
        is_hosting: None,
        is_abuser: None,
        fraud_score: None,
        note: if city.is_empty() {
            None
        } else {
            Some(format!("城市: {city}"))
        },
    }
}

async fn query_ip_api_com(client: &reqwest::Client) -> PuritySourceResult {
    let t0 = Instant::now();
    let provider = "ip-api.com".to_string();
    let resp = client
        .get("http://ip-api.com/json/?fields=status,country,countryCode,city,isp,org,as,mobile,proxy,hosting,query")
        .send()
        .await;
    let latency_ms = t0.elapsed().as_millis() as u64;

    let Ok(r) = resp else {
        return make_empty_source(provider, "error", latency_ms, None, "请求失败或限流");
    };
    let status_code = r.status();
    if !status_code.is_success() {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            None,
            &format!("HTTP {status_code}"),
        );
    }

    let Ok(v) = r.json::<serde_json::Value>().await else {
        return make_empty_source(provider, "error", latency_ms, None, "JSON 解析失败");
    };
    if v.get("status").and_then(|x| x.as_str()) != Some("success") {
        let msg = v
            .get("message")
            .and_then(|x| x.as_str())
            .unwrap_or("接口返回失败");
        return make_empty_source(provider, "error", latency_ms, None, msg);
    }

    let mobile = v.get("mobile").and_then(|x| x.as_bool()).unwrap_or(false);
    let proxy = v.get("proxy").and_then(|x| x.as_bool());
    let hosting = v.get("hosting").and_then(|x| x.as_bool());
    let ip_type = if hosting == Some(true) {
        Some("hosting".to_string())
    } else if mobile {
        Some("mobile".to_string())
    } else {
        Some("isp".to_string())
    };

    let as_raw = v.get("as").and_then(|x| x.as_str()).unwrap_or("");
    let asn = as_raw.split_whitespace().next().map(String::from);
    let country_code = v
        .get("countryCode")
        .and_then(|x| x.as_str())
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());

    PuritySourceResult {
        provider,
        status: "ok".into(),
        latency_ms,
        ip: v.get("query").and_then(|x| x.as_str()).map(String::from),
        country: v.get("country").and_then(|x| x.as_str()).map(String::from),
        country_code,
        asn,
        isp: v.get("isp").and_then(|x| x.as_str()).map(String::from),
        ip_type,
        is_vpn: None,
        is_proxy: proxy,
        is_tor: None,
        is_hosting: hosting,
        is_abuser: None,
        fraud_score: None,
        note: v
            .get("city")
            .and_then(|x| x.as_str())
            .filter(|s| !s.is_empty())
            .map(|c| format!("城市: {c}")),
    }
}

async fn query_ipqs(client: &reqwest::Client, key: &str, ip: &str) -> PuritySourceResult {
    let provider = "IPQualityScore".to_string();
    if key.trim().is_empty() || ip.is_empty() {
        return make_empty_source(provider, "skipped", 0, None, "未配置 IPQS Key");
    }

    let t0 = Instant::now();
    let encoded_key = crate::core::clash_api::urlencoding_component(key.trim());
    let encoded_ip = crate::core::clash_api::urlencoding_component(ip.trim());
    let url = format!(
        "https://ipqualityscore.com/api/json/ip/{encoded_key}/{encoded_ip}?strictness=1&allow_public_access_points=true"
    );
    let resp = client.get(&url).send().await;
    let latency_ms = t0.elapsed().as_millis() as u64;

    let Ok(r) = resp else {
        return make_empty_source(provider, "error", latency_ms, Some(ip.into()), "IPQS 请求失败");
    };
    let status_code = r.status();
    if !status_code.is_success() {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            Some(ip.into()),
            &format!("IPQS HTTP {status_code}"),
        );
    }

    let Ok(v) = r.json::<serde_json::Value>().await else {
        return make_empty_source(provider, "error", latency_ms, Some(ip.into()), "IPQS 解析失败");
    };
    if v.get("success").and_then(|x| x.as_bool()) == Some(false) {
        let msg = v
            .get("message")
            .and_then(|x| x.as_str())
            .unwrap_or("IPQS Key 无效或额度耗尽");
        return make_empty_source(provider, "error", latency_ms, Some(ip.into()), msg);
    }

    let fraud_score = v
        .get("fraud_score")
        .and_then(|x| x.as_u64())
        .map(|n| n as u32);
    let is_vpn = v.get("vpn").and_then(|x| x.as_bool());
    let is_proxy = v.get("proxy").and_then(|x| x.as_bool());
    let is_tor = v.get("tor").and_then(|x| x.as_bool());
    let is_abuser = v.get("recent_abuse").and_then(|x| x.as_bool());
    let is_bot = v.get("bot_status").and_then(|x| x.as_bool()).unwrap_or(false);
    let country = v.get("country_code").and_then(|x| x.as_str()).map(String::from);
    let country_code = country
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());

    PuritySourceResult {
        provider,
        status: "ok".into(),
        latency_ms,
        ip: Some(ip.into()),
        country,
        country_code,
        asn: v.get("ASN").and_then(|x| x.as_u64()).map(|n| format!("AS{n}")),
        isp: v.get("ISP").and_then(|x| x.as_str()).map(String::from),
        ip_type: if v.get("mobile").and_then(|x| x.as_bool()).unwrap_or(false) {
            Some("mobile".into())
        } else {
            None
        },
        is_vpn,
        is_proxy,
        is_tor,
        is_hosting: None,
        is_abuser,
        fraud_score,
        note: if is_bot {
            Some("检测到 Bot 特征".into())
        } else {
            v.get("message").and_then(|x| x.as_str()).map(String::from)
        },
    }
}

async fn query_abuseipdb(client: &reqwest::Client, key: &str, ip: &str) -> PuritySourceResult {
    let provider = "AbuseIPDB".to_string();
    if key.trim().is_empty() || ip.is_empty() {
        return make_empty_source(provider, "skipped", 0, None, "未配置 AbuseIPDB Key");
    }

    let t0 = Instant::now();
    let encoded_ip = crate::core::clash_api::urlencoding_component(ip.trim());
    let resp = client
        .get(format!(
            "https://api.abuseipdb.com/api/v2/check?ipAddress={encoded_ip}&maxAgeInDays=90"
        ))
        .header("Key", key.trim())
        .header("Accept", "application/json")
        .send()
        .await;
    let latency_ms = t0.elapsed().as_millis() as u64;

    let Ok(r) = resp else {
        return make_empty_source(provider, "error", latency_ms, Some(ip.into()), "AbuseIPDB 请求失败");
    };
    let status_code = r.status();

    let Ok(v) = r.json::<serde_json::Value>().await else {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            Some(ip.into()),
            &format!("AbuseIPDB HTTP {status_code}"),
        );
    };
    let Some(data_obj) = v.get("data").filter(|d| d.is_object()) else {
        let detail = v
            .get("errors")
            .and_then(|e| e.as_array())
            .and_then(|a| a.first())
            .and_then(|x| x.get("detail"))
            .and_then(|d| d.as_str())
            .map(String::from)
            .unwrap_or_else(|| format!("AbuseIPDB HTTP {status_code}"));
        return make_empty_source(provider, "error", latency_ms, Some(ip.into()), &detail);
    };
    if !status_code.is_success() {
        return make_empty_source(
            provider,
            "error",
            latency_ms,
            Some(ip.into()),
            &format!("AbuseIPDB HTTP {status_code}"),
        );
    }

    let data = Some(data_obj);
    let abuse_score = data
        .and_then(|d| d.get("abuseConfidenceScore"))
        .and_then(|x| x.as_u64())
        .map(|n| n as u32);
    let reports = data
        .and_then(|d| d.get("totalReports"))
        .and_then(|x| x.as_u64())
        .unwrap_or(0);
    let is_tor = data.and_then(|d| d.get("isTor")).and_then(|x| x.as_bool());
    let country = data
        .and_then(|d| d.get("countryCode"))
        .and_then(|x| x.as_str())
        .map(String::from);
    let country_code = country
        .as_deref()
        .map(|s| s.trim().to_uppercase())
        .filter(|s| !s.is_empty());

    PuritySourceResult {
        provider,
        status: "ok".into(),
        latency_ms,
        ip: Some(ip.into()),
        country,
        country_code,
        asn: None,
        isp: data
            .and_then(|d| d.get("isp"))
            .and_then(|x| x.as_str())
            .map(String::from),
        ip_type: data
            .and_then(|d| d.get("usageType"))
            .and_then(|x| x.as_str())
            .map(String::from),
        is_vpn: None,
        is_proxy: None,
        is_tor,
        is_hosting: None,
        is_abuser: abuse_score.map(|s| s >= 25),
        fraud_score: abuse_score,
        note: Some(format!("近90天举报 {reports} 次")),
    }
}

fn extract_ipv4_from_text(text: &str) -> Option<String> {
    for token in text.split(|c: char| !c.is_ascii_digit() && c != '.') {
        if let Ok(ip) = token.parse::<Ipv4Addr>() {
            if !ip.is_private() && !ip.is_loopback() && !ip.is_unspecified() {
                return Some(ip.to_string());
            }
        }
    }
    None
}

async fn probe_direct_ip() -> Option<String> {
    let client = build_direct_client().ok()?;

    // 1. ipip.net (domestic JSON endpoint, routes DIRECT under rule mode even with TUN)
    if let Ok(resp) = client.get("https://myip.ipip.net/ip").send().await {
        if let Ok(v) = resp.json::<serde_json::Value>().await {
            if let Some(ip) = v.get("ip").and_then(|x| x.as_str()) {
                if ip.trim().parse::<Ipv4Addr>().is_ok() {
                    return Some(ip.trim().to_string());
                }
            }
        }
    }

    // 2. Oray DDNS checkip (domestic HTTPS fallback)
    if let Ok(resp) = client.get("https://ddns.oray.com/checkip").send().await {
        if let Ok(txt) = resp.text().await {
            if let Some(ip) = extract_ipv4_from_text(&txt) {
                return Some(ip);
            }
        }
    }

    // 3. 3322.net checkip (domestic HTTP fallback)
    if let Ok(resp) = client.get("http://ip.3322.net").send().await {
        if let Ok(txt) = resp.text().await {
            if let Some(ip) = extract_ipv4_from_text(&txt) {
                return Some(ip);
            }
        }
    }

    None
}

fn is_china_country(country: &str) -> bool {
    let up = country.trim().to_uppercase();
    up == "CN" || up == "CHINA" || country.contains("中国")
}

fn translate_ip_type(raw: &str) -> String {
    match raw.to_lowercase().as_str() {
        "isp" => "家庭 / ISP 宽带".into(),
        "residential" => "原生住宅 IP".into(),
        "hosting" | "datacenter" => "商业机房 / IDC".into(),
        "business" => "商业宽带".into(),
        "mobile" => "蜂窝移动网络".into(),
        other if !other.is_empty() => other.to_string(),
        _ => "普通网络".into(),
    }
}

fn score_to_grade(score: u8) -> String {
    if score >= 85 {
        "clean"
    } else if score >= 65 {
        "low"
    } else if score >= 40 {
        "medium"
    } else {
        "high"
    }
    .to_string()
}

fn apply_deduction(score: &mut i32, list: &mut Vec<ScoreDeduction>, points: i32, reason: String) {
    *score -= points;
    list.push(ScoreDeduction { reason, points });
}

fn is_gemini_unsupported_region(cc: &str) -> bool {
    matches!(
        cc.trim().to_ascii_uppercase().as_str(),
        "CN" | "HK" | "MO" | "RU" | "BY" | "IR" | "KP" | "SY" | "CU"
    )
}

fn is_major_cloud_provider(asn: &str, isp: &str) -> bool {
    let asn_up = asn.trim().to_ascii_uppercase();
    if matches!(
        asn_up.as_str(),
        "AS16509"
            | "AS14618"
            | "AS15169"
            | "AS396982"
            | "AS8075"
            | "AS14061"
            | "AS20473"
            | "AS63949"
            | "AS31898"
            | "AS24940"
            | "AS16276"
            | "AS45102"
            | "AS37963"
            | "AS132203"
            | "AS45090"
            | "AS9009"
            | "AS12876"
            | "AS212238"
            | "AS60068"
    ) {
        return true;
    }

    let isp_low = isp.to_ascii_lowercase();
    [
        "amazon",
        "aws",
        "google cloud",
        "digitalocean",
        "vultr",
        "linode",
        "oracle",
        "hetzner",
        "ovh",
        "microsoft azure",
        "alibaba",
        "tencent",
        "m247",
        "datacamp",
    ]
    .iter()
    .any(|kw| isp_low.contains(kw))
}

fn build_probe_no_redirect_client(core_running: bool, mixed_port: u16) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(6))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36");

    if core_running {
        let proxy = reqwest::Proxy::all(format!("http://127.0.0.1:{mixed_port}"))
            .map_err(|e| format!("构造本地探测代理失败: {e}"))?;
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
    }
    builder.build().map_err(|e| e.to_string())
}

async fn probe_google_status(client: &reqwest::Client) -> String {
    let Ok(resp) = client.get("https://www.google.com/generate_204").send().await else {
        return "unreachable".into();
    };
    let status = resp.status();
    if status.as_u16() == 204 || status.as_u16() == 200 {
        return "ok".into();
    }
    if status.as_u16() == 429 || status.as_u16() == 403 {
        return "blocked".into();
    }
    if status.is_redirection() {
        let loc = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if loc.contains("sorry") {
            return "blocked".into();
        }
        return "ok".into();
    }
    "unreachable".into()
}

async fn probe_gemini_status(client: &reqwest::Client, region_unsupported: bool) -> String {
    if region_unsupported {
        return "unsupported_region".into();
    }
    let Ok(resp) = client.get("https://gemini.google.com/").send().await else {
        return "unreachable".into();
    };
    let status = resp.status();
    if status.as_u16() == 200 || status.as_u16() == 204 {
        return "supported".into();
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        return "blocked".into();
    }
    if status.is_redirection() {
        let loc = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if loc.contains("sorry")
            || loc.contains("unavailable")
            || loc.contains("unsupported")
            || loc.contains("faq")
            || loc.contains("region")
        {
            return "blocked".into();
        }
        if loc.starts_with("/app")
            || loc.contains("gemini.google.com/app")
            || loc.contains("accounts.google.com")
        {
            return "supported".into();
        }
        return "blocked".into();
    }
    "unreachable".into()
}

pub async fn run_purity_check(
    settings: &AppSettings,
    core_running: bool,
    tun_active: bool,
    mode: &ProxyMode,
    compare_direct: bool,
    node_name: Option<String>,
) -> Result<PurityReport, String> {
    let proxy_client = build_proxy_client(core_running, settings.mixed_port)?;
    let probe_client = build_probe_no_redirect_client(core_running, settings.mixed_port);

    let (r_ipapi, r_ipinfo, r_ip_api, direct_ip) = tokio::join!(
        query_ipapi_is(&proxy_client),
        query_ipinfo(&proxy_client),
        query_ip_api_com(&proxy_client),
        async {
            if compare_direct {
                probe_direct_ip().await
            } else {
                None
            }
        }
    );

    let exit_ip = r_ipapi
        .ip
        .clone()
        .or_else(|| r_ipinfo.ip.clone())
        .or_else(|| r_ip_api.ip.clone())
        .ok_or_else(|| "未能通过当前出口获取到公网 IP，请检查代理节点是否通畅".to_string())?;

    let mut base_codes: HashSet<String> = HashSet::new();
    for src in [&r_ipapi, &r_ipinfo, &r_ip_api] {
        if let Some(ref cc) = src.country_code {
            if !cc.is_empty() {
                base_codes.insert(cc.clone());
            }
        }
    }
    let country_mismatch = base_codes.len() > 1;
    let primary_cc = [&r_ipapi, &r_ipinfo, &r_ip_api]
        .iter()
        .find_map(|s| s.country_code.clone().filter(|c| !c.is_empty()))
        .unwrap_or_default();
    let restricted_hits = [&r_ipapi, &r_ipinfo, &r_ip_api]
        .iter()
        .filter_map(|s| s.country_code.as_deref())
        .filter(|cc| is_gemini_unsupported_region(cc))
        .count();
    let region_unsupported = (!primary_cc.is_empty() && is_gemini_unsupported_region(&primary_cc))
        || restricted_hits >= 2;

    let (r_ipqs, r_abuse, google_status, gemini_status) = tokio::join!(
        query_ipqs(&proxy_client, &settings.ipqs_api_key, &exit_ip),
        query_abuseipdb(&proxy_client, &settings.abuse_ipdb_api_key, &exit_ip),
        async {
            match &probe_client {
                Ok(pc) => probe_google_status(pc).await,
                Err(_) => "unreachable".to_string(),
            }
        },
        async {
            match &probe_client {
                Ok(pc) => probe_gemini_status(pc, region_unsupported).await,
                Err(_) => {
                    if region_unsupported {
                        "unsupported_region".to_string()
                    } else {
                        "unreachable".to_string()
                    }
                }
            }
        }
    );

    let sources = vec![r_ipapi, r_ipinfo, r_ip_api, r_ipqs, r_abuse];

    let vpn = sources.iter().any(|s| s.is_vpn == Some(true));
    let proxy = sources.iter().any(|s| s.is_proxy == Some(true));
    let tor = sources.iter().any(|s| s.is_tor == Some(true));
    let hosting = sources.iter().any(|s| s.is_hosting == Some(true));
    let abuser = sources.iter().any(|s| s.is_abuser == Some(true));

    let max_fraud = sources
        .iter()
        .filter_map(|s| s.fraud_score)
        .max()
        .unwrap_or(0);

    let country = sources
        .iter()
        .find_map(|s| s.country.clone())
        .unwrap_or_else(|| "未知".into());

    let same_as_direct = core_running
        && direct_ip
            .as_ref()
            .map(|d| d == &exit_ip)
            .unwrap_or(false);

    let all_traffic_proxied = same_as_direct
        && (tun_active || *mode == ProxyMode::Global)
        && !is_china_country(&country);

    let ip_match_warning = same_as_direct && !all_traffic_proxied;

    let city = sources
        .iter()
        .find_map(|s| s.note.as_ref().and_then(|n| n.strip_prefix("城市: ").map(String::from)))
        .unwrap_or_else(|| "-".into());
    let asn = sources
        .iter()
        .find_map(|s| s.asn.clone())
        .unwrap_or_else(|| "-".into());
    let isp = sources
        .iter()
        .find_map(|s| s.isp.clone())
        .unwrap_or_else(|| "-".into());
    let raw_type = sources
        .iter()
        .find_map(|s| s.ip_type.clone())
        .unwrap_or_default();

    // 1. Original General IP Purity Score
    let mut score: i32 = 100;
    let mut general_deductions = Vec::new();
    if tor {
        apply_deduction(&mut score, &mut general_deductions, 45, "Tor 出口节点".into());
    }
    if abuser {
        apply_deduction(&mut score, &mut general_deductions, 25, "滥用 / 黑名单记录".into());
    }
    if proxy {
        apply_deduction(&mut score, &mut general_deductions, 18, "公开代理特征 (Proxy)".into());
    }
    if vpn {
        apply_deduction(&mut score, &mut general_deductions, 12, "VPN 出口特征".into());
    }
    if hosting {
        apply_deduction(&mut score, &mut general_deductions, 18, "商业机房 / IDC (Hosting)".into());
    }
    if max_fraud >= 75 {
        apply_deduction(&mut score, &mut general_deductions, 20, format!("高欺诈风控分 ({max_fraud})"));
    } else if max_fraud >= 40 {
        apply_deduction(&mut score, &mut general_deductions, 10, format!("中等欺诈风控分 ({max_fraud})"));
    }
    if ip_match_warning {
        apply_deduction(&mut score, &mut general_deductions, 25, "代理出口与直连 IP 一致警告".into());
    }

    let final_score = score.clamp(0, 100) as u8;
    let grade = score_to_grade(final_score);

    // 2. Google Account & Gemini Specific Risk Score
    let is_cloud_asn = is_major_cloud_provider(&asn, &isp);
    let mut gg_score: i32 = 100;
    let mut gg_deductions = Vec::new();

    if region_unsupported {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            40,
            format!("Gemini 受限/不支持地区 ({primary_cc})"),
        );
    }
    match google_status.as_str() {
        "blocked" => apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            30,
            "Google 实测触发异常流量拦截 (/sorry 或 429)".into(),
        ),
        "unreachable" => apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            15,
            "Google 连通性探测超时或不可达".into(),
        ),
        _ => {}
    }
    if !region_unsupported {
        match gemini_status.as_str() {
            "blocked" => apply_deduction(
                &mut gg_score,
                &mut gg_deductions,
                20,
                "Gemini 实测访问被拒绝或受限".into(),
            ),
            "unreachable" => apply_deduction(
                &mut gg_score,
                &mut gg_deductions,
                15,
                "Gemini 入口连通探测失败".into(),
            ),
            _ => {}
        }
    }
    if tor {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            50,
            "Tor 出口（Google 强拦截）".into(),
        );
    }
    if abuser {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            30,
            "滥用 / 黑名单历史（易触发账号锁或短信验证）".into(),
        );
    }
    if proxy {
        apply_deduction(&mut gg_score, &mut gg_deductions, 22, "公开代理池特征 (Proxy)".into());
    }
    if vpn {
        apply_deduction(&mut gg_score, &mut gg_deductions, 15, "商业 VPN 共享出口".into());
    }
    if max_fraud >= 75 {
        apply_deduction(&mut gg_score, &mut gg_deductions, 25, format!("高欺诈风险分 ({max_fraud})"));
    } else if max_fraud >= 40 {
        apply_deduction(&mut gg_score, &mut gg_deductions, 12, format!("中等欺诈风险分 ({max_fraud})"));
    } else if max_fraud >= 15 {
        apply_deduction(&mut gg_score, &mut gg_deductions, 5, format!("轻度欺诈风险分 ({max_fraud})"));
    }
    if hosting {
        apply_deduction(&mut gg_score, &mut gg_deductions, 20, "商业机房 / IDC 出口".into());
        if is_cloud_asn {
            apply_deduction(
                &mut gg_score,
                &mut gg_deductions,
                8,
                format!("高频共享公有云段 ({asn})"),
            );
        }
    } else if raw_type.eq_ignore_ascii_case("business") {
        apply_deduction(&mut gg_score, &mut gg_deductions, 6, "商业宽带段".into());
    }
    if country_mismatch {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            12,
            "多 IP 库归属国家不一致（广播/送中漂移）".into(),
        );
    }
    if ip_match_warning {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            25,
            "代理未接管（出口与直连 IP 一致）".into(),
        );
    }
    if core_running && !settings.enable_doh_fakeip {
        apply_deduction(
            &mut gg_score,
            &mut gg_deductions,
            8,
            "未启用 DoH + Fake-IP（存在本地 DNS 地区泄露风险）".into(),
        );
    }

    if region_unsupported {
        gg_score = gg_score.min(35);
    }
    let gg_final = gg_score.clamp(0, 100) as u8;
    let gg_grade = score_to_grade(gg_final);

    let gemini_note = match gemini_status.as_str() {
        "unsupported_region" => format!("当前出口地区 ({primary_cc}) 不在 Gemini 支持范围内"),
        "blocked" => "Gemini 入口实测被拦截（403/429 或受限跳转）".into(),
        "unreachable" => "Gemini 入口探测超时或网络不可达".into(),
        _ => {
            if primary_cc.is_empty() {
                "Gemini 入口连通正常".into()
            } else {
                format!("支持地区 ({primary_cc}) · 入口连通正常")
            }
        }
    };

    let account_advice = if region_unsupported {
        "受限地区 IP：Gemini 不可用，请勿用于敏感 Google 账号登录或注册".into()
    } else if gg_final >= 85 {
        "纯净高信誉 IP：适合 Google 主力账号稳定登录与高频使用 Gemini".into()
    } else if gg_final >= 65 {
        "低风险（含机房/轻微特征）：日常可稳妥使用 Google 与 Gemini，批量注册新号需谨慎".into()
    } else if gg_final >= 40 {
        "中等风险 IP：易触发异常验证（手机/CAPTCHA），不建议绑定核心账号".into()
    } else {
        "高风控 IP：Google 极易拦截或限流，建议立即更换纯净节点".into()
    };

    let google_gemini = Some(GoogleGeminiAssessment {
        score: gg_final,
        grade: gg_grade,
        country_code: primary_cc,
        country_mismatch,
        is_cloud_asn,
        google_status,
        gemini_status,
        account_advice,
        gemini_note,
        deductions: gg_deductions,
    });

    let (dns_leak_risk, dns_leak_note) = if !core_running {
        (
            "medium".to_string(),
            "内核未启动，当前检测走本地网络直接出口。".to_string(),
        )
    } else if ip_match_warning {
        (
            "high".to_string(),
            "代理出口 IP 与直连一致！可能当前处于直连模式或节点未接管外部流量。".to_string(),
        )
    } else if all_traffic_proxied && settings.enable_doh_fakeip {
        (
            "low".to_string(),
            "全机流量均由当前境外节点接管（未回落本地直连），已启用加密 DNS 防泄露。".to_string(),
        )
    } else if all_traffic_proxied {
        (
            "medium".to_string(),
            "全机流量均由当前境外节点接管，但未启用内置 DoH + Fake-IP，建议在「安全设置」开启防 DNS 泄露。".to_string(),
        )
    } else if settings.enable_doh_fakeip {
        (
            "low".to_string(),
            "已启用 DoH + Fake-IP 加密解析，域名查询不会直接泄露给本地 ISP DNS。".to_string(),
        )
    } else {
        (
            "medium".to_string(),
            "未启用内置 DoH + Fake-IP 防护，建议在「安全设置」开启防 DNS 泄露。".to_string(),
        )
    };

    Ok(PurityReport {
        id: Uuid::new_v4().simple().to_string(),
        checked_at: Utc::now().to_rfc3339(),
        exit_ip,
        direct_ip,
        ip_match_warning,
        dns_leak_risk,
        dns_leak_note,
        score: final_score,
        grade,
        country,
        city,
        asn,
        isp,
        ip_type: translate_ip_type(&raw_type),
        flags: PurityFlags {
            vpn,
            proxy,
            tor,
            hosting,
            abuser,
        },
        sources,
        node_name,
        general_deductions,
        google_gemini,
    })
}
