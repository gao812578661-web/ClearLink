use std::error::Error;
use std::fs;
use std::path::PathBuf;
use chrono::Utc;
use uuid::Uuid;

use crate::core::config::{atomic_write_bytes, profiles_dir};
use crate::models::{ProfileItem, RuleItem, SubscriptionInfo};

fn parse_u64_num(raw: &str) -> Option<u64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if let Ok(v) = s.parse::<u64>() {
        return Some(v);
    }
    s.parse::<f64>()
        .ok()
        .filter(|f| f.is_finite() && *f >= 0.0)
        .map(|f| f as u64)
}

pub fn parse_subscription_userinfo(header_val: &str) -> Option<SubscriptionInfo> {
    let mut upload = 0u64;
    let mut download = 0u64;
    let mut total = 0u64;
    let mut expire: Option<i64> = None;
    let mut has_any = false;

    for part in header_val.split(|c| c == ';' || c == ',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        let key = k.trim().to_ascii_lowercase();
        let Some(num) = parse_u64_num(v) else {
            continue;
        };
        match key.as_str() {
            "upload" => {
                upload = num;
                has_any = true;
            }
            "download" => {
                download = num;
                has_any = true;
            }
            "total" => {
                total = num;
                has_any = true;
            }
            "expire" => {
                if num > 0 {
                    if let Ok(exp) = i64::try_from(num) {
                        expire = Some(exp);
                        has_any = true;
                    }
                }
            }
            _ => {}
        }
    }

    if has_any {
        Some(SubscriptionInfo {
            upload,
            download,
            total,
            expire,
        })
    } else {
        None
    }
}

pub fn is_valid_profile_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn profile_file_path(id: &str) -> PathBuf {
    profiles_dir().join(format!("{id}.yaml"))
}

pub fn validate_clash_yaml(content: &str) -> Result<(usize, usize), String> {
    let val: serde_yaml::Value =
        serde_yaml::from_str(content).map_err(|e| format!("YAML 语法校验失败: {e}"))?;
    let map = val
        .as_mapping()
        .ok_or_else(|| "配置内容根节点必须为 YAML Mapping".to_string())?;

    let has_proxies = map.contains_key(&serde_yaml::Value::String("proxies".into()));
    let has_groups = map.contains_key(&serde_yaml::Value::String("proxy-groups".into()));
    let has_rules = map.contains_key(&serde_yaml::Value::String("rules".into()));

    if !has_proxies && !has_groups && !has_rules {
        return Err("YAML 缺少 Clash 关键字段（proxies / proxy-groups / rules）".to_string());
    }

    let node_count = map
        .get(&serde_yaml::Value::String("proxies".into()))
        .and_then(|v| v.as_sequence())
        .map(|s| s.len())
        .unwrap_or(0);

    let rule_count = map
        .get(&serde_yaml::Value::String("rules".into()))
        .and_then(|v| v.as_sequence())
        .map(|s| s.len())
        .unwrap_or(0);

    Ok((node_count, rule_count))
}

fn format_reqwest_error(err: &reqwest::Error) -> String {
    let mut chain = vec![err.to_string()];
    let mut cur = err.source();
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.is_empty() && !chain.iter().any(|existing| existing.contains(&msg)) {
            chain.push(msg);
        }
        if chain.len() >= 4 {
            break;
        }
        cur = src.source();
    }
    let joined = chain.join(" -> ");
    let low = joined.to_ascii_lowercase();
    let hint = if err.is_timeout() || low.contains("timed out") {
        "连接超时"
    } else if low.contains("dns") || low.contains("failed to lookup") || low.contains("no such host") {
        "DNS 解析失败"
    } else if low.contains("tls")
        || low.contains("ssl")
        || low.contains("handshake")
        || low.contains("unexpected eof")
        || low.contains("close_notify")
        || low.contains("certificate")
    {
        "TLS/SSL 握手失败（服务端异常或连接被重置）"
    } else if low.contains("connection refused") {
        "连接被拒绝"
    } else if low.contains("reset") {
        "连接被重置"
    } else {
        "网络请求异常"
    };
    format!("{hint}: {joined}")
}

async fn fetch_remote_yaml_once(
    url: &str,
    proxy_url: Option<&str>,
) -> Result<(String, Option<SubscriptionInfo>), String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("clash-verge/v2.0");

    builder = match proxy_url {
        Some(p) => builder.proxy(reqwest::Proxy::all(p).map_err(|e| format!("代理配置无效: {e}"))?),
        None => builder.no_proxy(),
    };

    let client = builder.build().map_err(|e| e.to_string())?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format_reqwest_error(&e))?;

    if !resp.status().is_success() {
        return Err(format!("远程订阅返回 HTTP 状态码 {}", resp.status()));
    }

    let sub_info = resp
        .headers()
        .get("subscription-userinfo")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_subscription_userinfo);

    let text = resp
        .text()
        .await
        .map_err(|e| format!("读取订阅响应内容失败: {e}"))?;

    Ok((text, sub_info))
}

fn is_retryable_fetch_error(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    err.contains("TLS/SSL")
        || low.contains("handshake")
        || err.contains("连接超时")
        || err.contains("连接被重置")
        || err.contains("连接被拒绝")
        || err.contains("DNS")
        || err.contains("网络请求异常")
        || err.contains("读取订阅响应内容失败")
        || err.contains("HTTP 状态码 5")
}

async fn fetch_remote_yaml_with_retry(
    url: &str,
    proxy_url: Option<&str>,
    max_attempts: usize,
) -> Result<(String, Option<SubscriptionInfo>), String> {
    let attempts = max_attempts.max(1);
    let mut last_err = String::new();
    for attempt in 1..=attempts {
        match fetch_remote_yaml_once(url, proxy_url).await {
            Ok(res) => return Ok(res),
            Err(err) => {
                last_err = err;
                if attempt < attempts && is_retryable_fetch_error(&last_err) {
                    tokio::time::sleep(std::time::Duration::from_millis(600 * attempt as u64)).await;
                } else {
                    break;
                }
            }
        }
    }
    Err(last_err)
}

pub async fn fetch_remote_yaml(
    url: &str,
    proxy_port: Option<u16>,
) -> Result<(String, Option<SubscriptionInfo>), String> {
    let trimmed = url.trim();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("订阅链接必须以 http:// 或 https:// 开头".to_string());
    }

    match fetch_remote_yaml_with_retry(trimmed, None, 2).await {
        Ok(res) => Ok(res),
        Err(direct_err) => {
            if let Some(port) = proxy_port {
                let proxy_url = format!("http://127.0.0.1:{port}");
                match fetch_remote_yaml_with_retry(trimmed, Some(&proxy_url), 2).await {
                    Ok(res) => Ok(res),
                    Err(proxy_err) => Err(format!(
                        "拉取远程订阅失败（直连: {direct_err}；经本地代理: {proxy_err}）"
                    )),
                }
            } else {
                Err(format!("拉取远程订阅失败（{direct_err}）"))
            }
        }
    }
}

pub fn save_new_profile(
    name: String,
    source_type: &str,
    url: Option<String>,
    yaml_content: &str,
    subscription_info: Option<SubscriptionInfo>,
) -> Result<ProfileItem, String> {
    let (node_count, rule_count) = validate_clash_yaml(yaml_content)?;
    let id = Uuid::new_v4().simple().to_string();
    let path = profile_file_path(&id);
    atomic_write_bytes(&path, yaml_content.as_bytes())?;

    Ok(ProfileItem {
        id,
        name,
        source_type: source_type.to_string(),
        url,
        updated_at: Utc::now().to_rfc3339(),
        node_count,
        rule_count,
        file_size: yaml_content.len() as u64,
        last_error: None,
        update_interval_hours: 0,
        subscription_info,
    })
}

pub fn update_existing_profile_file(
    item: &mut ProfileItem,
    yaml_content: &str,
    subscription_info: Option<Option<SubscriptionInfo>>,
) -> Result<(), String> {
    if !is_valid_profile_id(&item.id) {
        return Err("无效的订阅配置 ID".to_string());
    }
    let (node_count, rule_count) = validate_clash_yaml(yaml_content)?;
    let path = profile_file_path(&item.id);
    atomic_write_bytes(&path, yaml_content.as_bytes())?;
    item.node_count = node_count;
    item.rule_count = rule_count;
    item.file_size = yaml_content.len() as u64;
    item.updated_at = Utc::now().to_rfc3339();
    item.last_error = None;
    if let Some(next_sub_info) = subscription_info {
        item.subscription_info = next_sub_info;
    }
    Ok(())
}

pub fn count_rules_for_profile(id: &str) -> usize {
    read_profile_content(id)
        .ok()
        .map(|content| parse_rules_from_yaml(&content).len())
        .unwrap_or(0)
}

pub fn read_profile_content(id: &str) -> Result<String, String> {
    if !is_valid_profile_id(id) {
        return Err("无效的订阅配置 ID".to_string());
    }
    let path = profile_file_path(id);
    fs::read_to_string(&path).map_err(|e| format!("读取订阅配置文件失败: {e}"))
}

pub fn delete_profile_file(id: &str) {
    if !is_valid_profile_id(id) {
        return;
    }
    let path = profile_file_path(id);
    if path.exists() {
        let _ = fs::remove_file(path);
    }
}

fn split_rule_top_level(line: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    for (idx, ch) in line.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                parts.push(line[start..idx].trim());
                start = idx + 1;
            }
            _ => {}
        }
    }
    parts.push(line[start..].trim());
    parts
}

pub fn parse_rules_from_yaml(yaml_content: &str) -> Vec<RuleItem> {
    let Ok(doc) = serde_yaml::from_str::<serde_yaml::Value>(yaml_content) else {
        return Vec::new();
    };
    let Some(seq) = doc
        .get(&serde_yaml::Value::String("rules".into()))
        .and_then(|v| v.as_sequence())
    else {
        return Vec::new();
    };

    seq.iter()
        .filter_map(|v| v.as_str())
        .filter_map(|line| {
            let parts = split_rule_top_level(line);
            if parts.len() == 2 {
                Some(RuleItem {
                    rule_type: parts[0].to_string(),
                    payload: String::new(),
                    proxy: parts[1].to_string(),
                })
            } else if parts.len() == 3 {
                Some(RuleItem {
                    rule_type: parts[0].to_string(),
                    payload: parts[1].to_string(),
                    proxy: parts[2].to_string(),
                })
            } else if parts.len() >= 4 {
                let last = parts[parts.len() - 1];
                let proxy_idx = if last.eq_ignore_ascii_case("no-resolve") {
                    parts.len() - 2
                } else {
                    parts.len() - 1
                };
                Some(RuleItem {
                    rule_type: parts[0].to_string(),
                    payload: parts[1..proxy_idx].join(","),
                    proxy: parts[proxy_idx].to_string(),
                })
            } else {
                None
            }
        })
        .collect()
}

pub fn sample_direct_yaml() -> &'static str {
    r#"proxies: []
proxy-groups:
  - name: "节点选择"
    type: select
    proxies:
      - DIRECT
  - name: "漏网之鱼"
    type: select
    proxies:
      - DIRECT
rules:
  - GEOIP,LAN,DIRECT
  - MATCH,节点选择
"#
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_valid_profile_id() {
        assert!(is_valid_profile_id("a1b2c3d4_e5-f6"));
        assert!(!is_valid_profile_id(""));
        assert!(!is_valid_profile_id("../runtime"));
        assert!(!is_valid_profile_id("foo/bar"));
        assert!(!is_valid_profile_id("foo\\bar"));
    }

    #[test]
    fn test_parse_subscription_userinfo_expire_only() {
        let info = parse_subscription_userinfo("expire=1893456000").unwrap();
        assert_eq!(info.expire, Some(1893456000));
        assert_eq!(info.total, 0);
    }

    #[test]
    fn test_parse_rules_compound_and() {
        let yaml = "rules:\n  - AND,((DOMAIN,a.com),(NETWORK,tcp)),PROXY,no-resolve\n  - MATCH,DIRECT\n";
        let rules = parse_rules_from_yaml(yaml);
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0].rule_type, "AND");
        assert_eq!(rules[0].payload, "((DOMAIN,a.com),(NETWORK,tcp))");
        assert_eq!(rules[0].proxy, "PROXY");
        assert_eq!(rules[1].rule_type, "MATCH");
        assert_eq!(rules[1].proxy, "DIRECT");
    }
}
