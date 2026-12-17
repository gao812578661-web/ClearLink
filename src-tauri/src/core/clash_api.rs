use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use tokio::sync::Semaphore;

use crate::models::{GoogleNodeProbe, ProxiesPayload, ProxyGroup, ProxyMode, ProxyNode, RuleItem};

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())
}

fn is_group_type(t: &str) -> bool {
    matches!(
        t,
        "Selector" | "URLTest" | "Fallback" | "LoadBalance" | "Relay"
    )
}

pub async fn get_proxies(addr: &str, secret: &str) -> Result<ProxiesPayload, String> {
    let client = build_client()?;
    let resp: serde_json::Value = client
        .get(format!("http://{addr}/proxies"))
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| format!("查询内核代理列表失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析代理列表响应失败: {e}"))?;

    let proxies_map = resp
        .get("proxies")
        .and_then(|v| v.as_object())
        .ok_or_else(|| "内核返回的 proxies 字段格式无效".to_string())?;

    let mut global_order: HashMap<String, usize> = HashMap::new();
    if let Some(arr) = proxies_map
        .get("GLOBAL")
        .and_then(|g| g.get("all"))
        .and_then(|v| v.as_array())
    {
        for (idx, item) in arr.iter().enumerate() {
            if let Some(name) = item.as_str() {
                global_order.insert(name.to_string(), idx);
            }
        }
    }

    let mut groups = Vec::new();
    let mut nodes = HashMap::new();

    for (name, val) in proxies_map {
        let ptype = val.get("type").and_then(|v| v.as_str()).unwrap_or("Unknown");
        let alive = val.get("alive").and_then(|v| v.as_bool()).unwrap_or(true);

        let delay = val
            .get("history")
            .and_then(|h| h.as_array())
            .and_then(|arr| arr.last())
            .and_then(|entry| entry.get("delay"))
            .and_then(|d| d.as_u64());

        nodes.insert(
            name.clone(),
            ProxyNode {
                name: name.clone(),
                node_type: ptype.to_string(),
                delay,
                alive,
            },
        );

        if is_group_type(ptype) && name != "GLOBAL" {
            let all: Vec<String> = val
                .get("all")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default();

            let now = val
                .get("now")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            groups.push(ProxyGroup {
                name: name.clone(),
                group_type: ptype.to_string(),
                now,
                all,
            });
        }
    }

    groups.sort_by(|a, b| {
        let a_sel = a.group_type == "Selector";
        let b_sel = b.group_type == "Selector";
        b_sel
            .cmp(&a_sel)
            .then_with(|| {
                let ia = global_order.get(&a.name).copied().unwrap_or(usize::MAX);
                let ib = global_order.get(&b.name).copied().unwrap_or(usize::MAX);
                ia.cmp(&ib)
            })
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(ProxiesPayload { groups, nodes })
}

pub async fn select_proxy(
    addr: &str,
    secret: &str,
    group: &str,
    node: &str,
) -> Result<(), String> {
    let client = build_client()?;
    let encoded_group = urlencoding_component(group);
    let resp = client
        .put(format!("http://{addr}/proxies/{encoded_group}"))
        .header("Authorization", format!("Bearer {secret}"))
        .json(&serde_json::json!({ "name": node }))
        .send()
        .await
        .map_err(|e| format!("切换节点请求失败: {e}"))?;

    if !resp.status().is_success() {
        let txt = resp.text().await.unwrap_or_default();
        return Err(format!("切换节点失败: {txt}"));
    }
    Ok(())
}

async fn test_proxy_delay_with_client(
    client: &reqwest::Client,
    addr: &str,
    secret: &str,
    node: &str,
    timeout_ms: u64,
) -> Result<u64, String> {
    let encoded = urlencoding_component(node);
    let url = format!(
        "http://{addr}/proxies/{encoded}/delay?timeout={timeout_ms}&url=http%3A%2F%2Fwww.gstatic.com%2Fgenerate_204"
    );

    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "测速请求超时".to_string()
            } else {
                format!("测速请求失败: {e}")
            }
        })?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(format!("内核控制接口鉴权失败 (HTTP {})", resp.status()));
    }
    if !resp.status().is_success() {
        return Ok(0);
    }

    let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    Ok(val.get("delay").and_then(|d| d.as_u64()).unwrap_or(0))
}

pub async fn test_proxy_delay(
    addr: &str,
    secret: &str,
    node: &str,
    timeout_ms: u64,
) -> Result<u64, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(timeout_ms.saturating_add(1500)))
        .build()
        .map_err(|e| e.to_string())?;
    test_proxy_delay_with_client(&client, addr, secret, node, timeout_ms).await
}

pub async fn test_group_delays(
    addr: &str,
    secret: &str,
    group: &str,
    timeout_ms: u64,
) -> Result<HashMap<String, u64>, String> {
    let payload = get_proxies(addr, secret).await?;
    let target_group = payload
        .groups
        .into_iter()
        .find(|g| g.name == group)
        .ok_or_else(|| format!("未找到策略组: {group}"))?;

    let shared_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(timeout_ms.saturating_add(1500)))
        .build()
        .map_err(|e| e.to_string())?;

    let sem = Arc::new(Semaphore::new(8));
    let mut handles = Vec::new();

    for node_name in target_group.all {
        if node_name == "DIRECT" || node_name == "REJECT" {
            continue;
        }
        let permit = sem.clone();
        let c = shared_client.clone();
        let addr_s = addr.to_string();
        let sec_s = secret.to_string();
        handles.push(tokio::spawn(async move {
            let _guard = permit.acquire_owned().await.ok();
            let d = test_proxy_delay_with_client(&c, &addr_s, &sec_s, &node_name, timeout_ms)
                .await
                .unwrap_or(0);
            (node_name, d)
        }));
    }

    let mut out = HashMap::new();
    for h in handles {
        if let Ok((name, d)) = h.await {
            out.insert(name, d);
        }
    }
    Ok(out)
}

pub async fn set_mode(addr: &str, secret: &str, mode: &ProxyMode) -> Result<(), String> {
    let client = build_client()?;
    let resp = client
        .patch(format!("http://{addr}/configs"))
        .header("Authorization", format!("Bearer {secret}"))
        .json(&serde_json::json!({ "mode": mode.as_str() }))
        .send()
        .await
        .map_err(|e| format!("切换代理模式失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("内核返回错误状态 {}", resp.status()));
    }
    Ok(())
}

async fn close_connection_with_client(
    client: &reqwest::Client,
    addr: &str,
    secret: &str,
    id: &str,
) -> Result<(), String> {
    let encoded = urlencoding_component(id);
    let resp = client
        .delete(format!("http://{addr}/connections/{encoded}"))
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| format!("关闭连接失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("关闭连接失败: HTTP {}", resp.status()));
    }
    Ok(())
}

pub async fn close_connection(addr: &str, secret: &str, id: &str) -> Result<(), String> {
    let client = build_client()?;
    close_connection_with_client(&client, addr, secret, id).await
}

pub async fn close_all_connections(addr: &str, secret: &str) -> Result<(), String> {
    let client = build_client()?;
    let resp = client
        .delete(format!("http://{addr}/connections"))
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| format!("清空连接失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("清空连接失败: HTTP {}", resp.status()));
    }
    Ok(())
}

pub async fn close_process_connections(
    addr: &str,
    secret: &str,
    process_name: &str,
) -> Result<usize, String> {
    let client = build_client()?;
    let http_resp = client
        .get(format!("http://{addr}/connections"))
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| format!("读取活跃连接失败: {e}"))?;
    if !http_resp.status().is_success() {
        return Err(format!("读取活跃连接失败: HTTP {}", http_resp.status()));
    }
    let resp: serde_json::Value = http_resp
        .json()
        .await
        .map_err(|e| format!("解析连接响应失败: {e}"))?;

    let conns = resp
        .get("connections")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut closed = 0usize;
    for c in conns {
        let proc_val = c
            .get("metadata")
            .and_then(|m| m.get("process"))
            .and_then(|p| p.as_str())
            .unwrap_or("");
        let normalized = if proc_val.trim().is_empty() {
            "系统 / 未知进程"
        } else {
            proc_val.trim()
        };
        if normalized == process_name {
            if let Some(id) = c.get("id").and_then(|i| i.as_str()) {
                if close_connection_with_client(&client, addr, secret, id)
                    .await
                    .is_ok()
                {
                    closed += 1;
                }
            }
        }
    }
    Ok(closed)
}

pub async fn get_rules(addr: &str, secret: &str) -> Result<Vec<RuleItem>, String> {
    let client = build_client()?;
    let resp: serde_json::Value = client
        .get(format!("http://{addr}/rules"))
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .map_err(|e| format!("查询内核分流规则失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析分流规则响应失败: {e}"))?;

    let arr = resp
        .get("rules")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "内核返回的 rules 字段格式无效".to_string())?;

    let rules = arr
        .iter()
        .filter_map(|item| {
            let rule_type = item.get("type")?.as_str()?.to_string();
            let payload = item
                .get("payload")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let proxy = item
                .get("proxy")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            Some(RuleItem {
                rule_type,
                payload,
                proxy,
            })
        })
        .collect();

    Ok(rules)
}

pub async fn reload_config(
    addr: &str,
    secret: &str,
    runtime_config_path: &str,
) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .put(format!("http://{addr}/configs?force=true"))
        .header("Authorization", format!("Bearer {secret}"))
        .json(&serde_json::json!({ "path": runtime_config_path }))
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "热重载内核配置超时（超过 60 秒，目标订阅可能正在首次拉取远程规则集或 GeoData，请检查网络后重试）".to_string()
            } else if e.is_connect() {
                "无法连接到本地内核控制端口（内核可能已退出或重启）".to_string()
            } else {
                use std::error::Error;
                let mut detail = e.to_string();
                let mut cur = e.source();
                while let Some(src) = cur {
                    detail.push_str(&format!(": {src}"));
                    cur = src.source();
                }
                format!("热重载内核配置请求失败: {detail}")
            }
        })?;

    if !resp.status().is_success() {
        let txt = resp.text().await.unwrap_or_default();
        return Err(format!("热重载内核配置失败: {txt}"));
    }
    Ok(())
}

pub(crate) async fn test_proxy_url_delay(
    client: &reqwest::Client,
    addr: &str,
    secret: &str,
    node: &str,
    target_url: &str,
    expected: &str,
    timeout_ms: u64,
) -> Option<u64> {
    let encoded_node = urlencoding_component(node);
    let encoded_url = urlencoding_component(target_url);
    let encoded_expected = urlencoding_component(expected);
    let url = format!(
        "http://{addr}/proxies/{encoded_node}/delay?timeout={timeout_ms}&url={encoded_url}&expected={encoded_expected}"
    );

    let resp = client
        .get(&url)
        .header("Authorization", format!("Bearer {secret}"))
        .send()
        .await
        .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let val: serde_json::Value = resp.json().await.ok()?;
    let delay = val.get("delay").and_then(|d| d.as_u64()).unwrap_or(0);
    if delay > 0 {
        Some(delay)
    } else {
        None
    }
}

async fn test_proxy_url_delay_with_retry(
    client: &reqwest::Client,
    addr: &str,
    secret: &str,
    node: &str,
    target_url: &str,
    expected: &str,
    timeout_ms: u64,
) -> Option<u64> {
    if let Some(d) = test_proxy_url_delay(client, addr, secret, node, target_url, expected, timeout_ms).await {
        return Some(d);
    }
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    test_proxy_url_delay(client, addr, secret, node, target_url, expected, timeout_ms).await
}

pub(crate) fn is_probe_stable(avg_delay_ms: u64, jitter_ms: u64) -> bool {
    let threshold = 250u64.max(avg_delay_ms.saturating_mul(35) / 100);
    jitter_ms <= threshold
}

pub async fn probe_google_nodes(
    addr: &str,
    secret: &str,
    nodes: Vec<String>,
    timeout_ms: u64,
) -> Result<Vec<GoogleNodeProbe>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(timeout_ms.saturating_add(1500)))
        .build()
        .map_err(|e| e.to_string())?;

    let mut seen = HashSet::new();
    let mut unique_nodes = Vec::new();
    for n in nodes {
        let trimmed = n.trim();
        if trimmed.is_empty()
            || trimmed.eq_ignore_ascii_case("DIRECT")
            || trimmed.eq_ignore_ascii_case("REJECT")
        {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            unique_nodes.push(trimmed.to_string());
        }
    }

    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();

    for node_name in unique_nodes {
        let permit = sem.clone();
        let c = client.clone();
        let addr_s = addr.to_string();
        let sec_s = secret.to_string();
        handles.push(tokio::spawn(async move {
            let _guard = permit.acquire_owned().await.ok();
            let g_warm = test_proxy_url_delay_with_retry(
                &c,
                &addr_s,
                &sec_s,
                &node_name,
                "https://www.google.com/generate_204",
                "204",
                timeout_ms,
            )
            .await;
            let google_ok = g_warm.is_some();

            let (gemini_delay_ms, genai_delay_ms, cloudcode_delay_ms, s1, s2) = if google_ok {
                let (genai_res, cloudcode_res) = tokio::join!(
                    test_proxy_url_delay_with_retry(
                        &c,
                        &addr_s,
                        &sec_s,
                        &node_name,
                        "https://generativelanguage.googleapis.com/",
                        "200/404",
                        timeout_ms,
                    ),
                    test_proxy_url_delay_with_retry(
                        &c,
                        &addr_s,
                        &sec_s,
                        &node_name,
                        "https://cloudcode-pa.googleapis.com/",
                        "200/404",
                        timeout_ms,
                    )
                );
                let gemini_res = test_proxy_url_delay_with_retry(
                    &c,
                    &addr_s,
                    &sec_s,
                    &node_name,
                    "https://gemini.google.com/",
                    "200/301/302",
                    timeout_ms,
                )
                .await;
                // Sample two warm 204 requests last so mihomo's trailing history delay stays valid when Google works.
                let s1_res = test_proxy_url_delay(
                    &c,
                    &addr_s,
                    &sec_s,
                    &node_name,
                    "https://www.google.com/generate_204",
                    "204",
                    timeout_ms,
                )
                .await;
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                let s2_res = test_proxy_url_delay(
                    &c,
                    &addr_s,
                    &sec_s,
                    &node_name,
                    "https://www.google.com/generate_204",
                    "204",
                    timeout_ms,
                )
                .await;
                (gemini_res, genai_res, cloudcode_res, s1_res, s2_res)
            } else {
                (None, None, None, None, None)
            };

            let gemini_ok = gemini_delay_ms.is_some();
            let api_ok = genai_delay_ms.is_some() && cloudcode_delay_ms.is_some();
            let api_delay_ms = match (cloudcode_delay_ms, genai_delay_ms) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) => Some(a),
                (None, Some(b)) => Some(b),
                _ => None,
            };
            let google_delay_ms = match (s1, s2) {
                (Some(a), Some(b)) => Some((a + b) / 2),
                _ => s2.or(s1).or(g_warm),
            };
            let jitter_ms = match (s1, s2) {
                (Some(a), Some(b)) => Some(a.abs_diff(b)),
                _ => None,
            };
            let stable = match (s1, s2) {
                (Some(a), Some(b)) => is_probe_stable((a + b) / 2, a.abs_diff(b)),
                _ => false,
            };

            GoogleNodeProbe {
                node_name,
                google_ok,
                google_delay_ms,
                gemini_ok,
                gemini_delay_ms,
                api_ok,
                api_delay_ms,
                stable,
                jitter_ms,
            }
        }));
    }

    let mut results = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            results.push(item);
        }
    }
    Ok(results)
}

pub fn urlencoding_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                out.push('%');
                out.push_str(&format!("{:02X}", b));
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::is_probe_stable;

    #[test]
    fn adaptive_stability_threshold_handles_low_and_high_latency() {
        // Low latency (200ms): floor threshold is 250ms
        assert!(is_probe_stable(200, 250));
        assert!(!is_probe_stable(200, 251));

        // High latency (1200ms): 35% of 1200 = 420ms
        assert!(is_probe_stable(1200, 420));
        assert!(!is_probe_stable(1200, 421));
    }
}
