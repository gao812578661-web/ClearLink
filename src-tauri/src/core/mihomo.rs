use std::collections::VecDeque;
use std::fs;
use std::io::Read;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use uuid::Uuid;

pub type CoreLogBuffer = Arc<Mutex<VecDeque<String>>>;

use crate::core::config::{app_data_dir, atomic_write_bytes, bin_dir, runtime_config_path};
use crate::models::{AppSettings, ProxyMode};

#[cfg(target_os = "windows")]
const CORE_BIN_NAME: &str = "mihomo.exe";
#[cfg(not(target_os = "windows"))]
const CORE_BIN_NAME: &str = "mihomo";

pub fn resolve_core_path(settings: &AppSettings) -> Option<PathBuf> {
    let custom = settings.custom_core_path.trim();
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }

    let managed = bin_dir().join(CORE_BIN_NAME);
    if managed.is_file() {
        return Some(managed);
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join(CORE_BIN_NAME);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }

    None
}

pub fn generate_random_secret() -> String {
    format!(
        "{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

pub fn pick_free_controller_port() -> u16 {
    for port in 19090..=19200 {
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
    19090
}

pub fn pick_free_local_port(exclude: &[u16]) -> u16 {
    for port in 19190..19290 {
        if exclude.contains(&port) {
            continue;
        }
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(19190)
}

fn detect_primary_proxy_group(map: &serde_yaml::Mapping) -> String {
    let Some(groups) = map
        .get(&serde_yaml::Value::String("proxy-groups".to_string()))
        .and_then(|v| v.as_sequence())
    else {
        return "GLOBAL".to_string();
    };

    let mut first_select: Option<String> = None;
    for item in groups {
        let Some(gmap) = item.as_mapping() else {
            continue;
        };
        let gtype = gmap
            .get(&serde_yaml::Value::String("type".to_string()))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if gtype != "select" {
            continue;
        }
        let Some(name) = gmap
            .get(&serde_yaml::Value::String("name".to_string()))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        let low = name.to_ascii_lowercase();
        if name.contains("节点选择")
            || name.contains("代理")
            || name.contains("选择")
            || low.contains("proxy")
        {
            return name;
        }
        if first_select.is_none() {
            first_select = Some(name);
        }
    }

    first_select.unwrap_or_else(|| "GLOBAL".to_string())
}

fn set_yaml_key(map: &mut serde_yaml::Mapping, key: &str, val: serde_yaml::Value) {
    map.insert(serde_yaml::Value::String(key.to_string()), val);
}

fn has_non_empty_yaml_value(map: &serde_yaml::Mapping, key: &str) -> bool {
    match map.get(&serde_yaml::Value::String(key.to_string())) {
        Some(serde_yaml::Value::Null) | None => false,
        Some(serde_yaml::Value::String(s)) => !s.trim().is_empty(),
        Some(serde_yaml::Value::Sequence(seq)) => !seq.is_empty(),
        Some(serde_yaml::Value::Mapping(m)) => !m.is_empty(),
        Some(_) => true,
    }
}

fn yaml_string_seq(items: &[&str]) -> serde_yaml::Value {
    serde_yaml::Value::Sequence(
        items
            .iter()
            .map(|s| serde_yaml::Value::String((*s).to_string()))
            .collect(),
    )
}

pub fn build_runtime_yaml(
    profile_yaml: &str,
    settings: &AppSettings,
    mode: &ProxyMode,
    controller_addr: &str,
    secret: &str,
    tun_active: bool,
    sub_proxy_port: Option<u16>,
) -> Result<String, String> {
    let mut doc: serde_yaml::Value =
        serde_yaml::from_str(profile_yaml).map_err(|e| format!("订阅 YAML 解析失败: {e}"))?;

    let map = doc
        .as_mapping_mut()
        .ok_or_else(|| "订阅根节点必须是 YAML 对象".to_string())?;

    set_yaml_key(
        map,
        "mixed-port",
        serde_yaml::Value::Number(settings.mixed_port.into()),
    );
    set_yaml_key(
        map,
        "allow-lan",
        serde_yaml::Value::Bool(settings.allow_lan),
    );
    if !settings.allow_lan {
        set_yaml_key(
            map,
            "bind-address",
            serde_yaml::Value::String("127.0.0.1".to_string()),
        );
    } else {
        set_yaml_key(
            map,
            "bind-address",
            serde_yaml::Value::String("*".to_string()),
        );
    }
    set_yaml_key(
        map,
        "mode",
        serde_yaml::Value::String(mode.as_str().to_string()),
    );
    set_yaml_key(
        map,
        "external-controller",
        serde_yaml::Value::String(controller_addr.to_string()),
    );
    set_yaml_key(
        map,
        "secret",
        serde_yaml::Value::String(secret.to_string()),
    );
    set_yaml_key(
        map,
        "find-process-mode",
        serde_yaml::Value::String("strict".to_string()),
    );
    set_yaml_key(map, "unified-delay", serde_yaml::Value::Bool(true));
    set_yaml_key(
        map,
        "log-level",
        serde_yaml::Value::String(
            if settings.disable_disk_logs {
                "error"
            } else {
                "info"
            }
            .to_string(),
        ),
    );
    set_yaml_key(map, "ipv6", serde_yaml::Value::Bool(false));

    let profile_val: serde_yaml::Value = serde_yaml::from_str(
        "store-selected: true\nstore-fake-ip: true\n",
    )
    .map_err(|e| e.to_string())?;
    set_yaml_key(map, "profile", profile_val);

    let tun_yaml = if tun_active && settings.bypass_lan {
        r#"
enable: true
stack: gvisor
device: ClearLinkTun
auto-route: true
auto-detect-interface: true
dns-hijack:
  - any:53
mtu: 1500
strict-route: false
route-exclude-address:
  - 10.0.0.0/8
  - 172.16.0.0/12
  - 192.168.0.0/16
  - 169.254.0.0/16
  - 100.64.0.0/10
  - 224.0.0.0/4
  - 255.255.255.255/32
"#
    } else if tun_active {
        r#"
enable: true
stack: gvisor
device: ClearLinkTun
auto-route: true
auto-detect-interface: true
dns-hijack:
  - any:53
mtu: 1500
strict-route: false
"#
    } else {
        "enable: false\n"
    };
    let tun_val: serde_yaml::Value =
        serde_yaml::from_str(tun_yaml).map_err(|e| e.to_string())?;
    set_yaml_key(map, "tun", tun_val);

    if settings.enable_doh_fakeip {
        const DEFAULT_NAMESERVER: &[&str] = &["223.5.5.5", "119.29.29.29"];
        const DEFAULT_DOH_SERVERS: &[&str] = &[
            "https://doh.pub/dns-query",
            "https://dns.alidns.com/dns-query",
        ];
        const DEFAULT_FALLBACK_SERVERS: &[&str] = &[
            "https://1.1.1.1/dns-query",
            "https://dns.google/dns-query",
        ];
        const BASE_FAKE_IP_FILTER: &[&str] = &[
            "*.lan",
            "*.local",
            "*.arpa",
            "time.*.com",
            "ntp.*.com",
            "time.windows.com",
            "+.market.xiaomi.com",
            "localhost.ptlogin2.qq.com",
            "*.msftncsi.com",
            "*.msftconnecttest.com",
        ];

        let mut dns_map = map
            .get(&serde_yaml::Value::String("dns".to_string()))
            .and_then(|v| v.as_mapping())
            .cloned()
            .unwrap_or_default();

        // Check whether the profile already defines its own DNS routing/upstream strategy
        let has_custom_upstream = has_non_empty_yaml_value(&dns_map, "nameserver")
            || has_non_empty_yaml_value(&dns_map, "nameserver-policy")
            || has_non_empty_yaml_value(&dns_map, "fallback");

        let dns_listen = if tun_active { ":53" } else { "127.0.0.1:1053" };
        set_yaml_key(&mut dns_map, "enable", serde_yaml::Value::Bool(true));
        set_yaml_key(
            &mut dns_map,
            "listen",
            serde_yaml::Value::String(dns_listen.to_string()),
        );
        set_yaml_key(
            &mut dns_map,
            "enhanced-mode",
            serde_yaml::Value::String("fake-ip".to_string()),
        );
        set_yaml_key(&mut dns_map, "ipv6", serde_yaml::Value::Bool(false));
        set_yaml_key(
            &mut dns_map,
            "use-hosts",
            serde_yaml::Value::Bool(settings.use_system_hosts),
        );
        set_yaml_key(
            &mut dns_map,
            "use-system-hosts",
            serde_yaml::Value::Bool(settings.use_system_hosts),
        );

        if !has_non_empty_yaml_value(&dns_map, "fake-ip-range") {
            set_yaml_key(
                &mut dns_map,
                "fake-ip-range",
                serde_yaml::Value::String("198.18.0.1/16".to_string()),
            );
        }
        if !has_non_empty_yaml_value(&dns_map, "default-nameserver") {
            set_yaml_key(
                &mut dns_map,
                "default-nameserver",
                yaml_string_seq(DEFAULT_NAMESERVER),
            );
        }
        if !has_non_empty_yaml_value(&dns_map, "proxy-server-nameserver") {
            set_yaml_key(
                &mut dns_map,
                "proxy-server-nameserver",
                yaml_string_seq(DEFAULT_DOH_SERVERS),
            );
        }
        if !has_non_empty_yaml_value(&dns_map, "direct-nameserver") {
            set_yaml_key(
                &mut dns_map,
                "direct-nameserver",
                yaml_string_seq(DEFAULT_DOH_SERVERS),
            );
        }
        if !has_non_empty_yaml_value(&dns_map, "nameserver") {
            set_yaml_key(
                &mut dns_map,
                "nameserver",
                yaml_string_seq(DEFAULT_DOH_SERVERS),
            );
        }

        if !has_custom_upstream {
            if !dns_map.contains_key(&serde_yaml::Value::String("respect-rules".to_string())) {
                set_yaml_key(&mut dns_map, "respect-rules", serde_yaml::Value::Bool(true));
            }
            set_yaml_key(
                &mut dns_map,
                "fallback",
                yaml_string_seq(DEFAULT_FALLBACK_SERVERS),
            );
            if !has_non_empty_yaml_value(&dns_map, "fallback-filter") {
                let mut ff_map = serde_yaml::Mapping::new();
                set_yaml_key(&mut ff_map, "geoip", serde_yaml::Value::Bool(true));
                set_yaml_key(
                    &mut ff_map,
                    "geoip-code",
                    serde_yaml::Value::String("CN".to_string()),
                );
                set_yaml_key(
                    &mut ff_map,
                    "ipcidr",
                    yaml_string_seq(&["240.0.0.0/4", "0.0.0.0/32"]),
                );
                set_yaml_key(
                    &mut dns_map,
                    "fallback-filter",
                    serde_yaml::Value::Mapping(ff_map),
                );
            }
        }

        let is_whitelist = dns_map
            .get(&serde_yaml::Value::String("fake-ip-filter-mode".to_string()))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().eq_ignore_ascii_case("whitelist"))
            .unwrap_or(false);

        if !is_whitelist {
            if !has_non_empty_yaml_value(&dns_map, "fake-ip-filter-mode") {
                set_yaml_key(
                    &mut dns_map,
                    "fake-ip-filter-mode",
                    serde_yaml::Value::String("blacklist".to_string()),
                );
            }
            let existing_filter = dns_map
                .get(&serde_yaml::Value::String("fake-ip-filter".to_string()))
                .and_then(|v| v.as_sequence())
                .cloned()
                .unwrap_or_default();
            let mut merged_filter: Vec<serde_yaml::Value> =
                Vec::with_capacity(existing_filter.len() + BASE_FAKE_IP_FILTER.len());
            let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

            for entry in existing_filter {
                if let Some(s) = entry.as_str() {
                    let key = s.trim().to_ascii_lowercase();
                    if seen.insert(key) {
                        merged_filter.push(entry);
                    }
                } else {
                    merged_filter.push(entry);
                }
            }
            for &item in BASE_FAKE_IP_FILTER {
                let key = item.trim().to_ascii_lowercase();
                if seen.insert(key) {
                    merged_filter.push(serde_yaml::Value::String(item.to_string()));
                }
            }
            set_yaml_key(
                &mut dns_map,
                "fake-ip-filter",
                serde_yaml::Value::Sequence(merged_filter),
            );
        }

        set_yaml_key(map, "dns", serde_yaml::Value::Mapping(dns_map));
    }

    if let Some(sub_port) = sub_proxy_port {
        let target_group = detect_primary_proxy_group(map);
        let mut listeners = map
            .get(&serde_yaml::Value::String("listeners".to_string()))
            .and_then(|v| v.as_sequence())
            .cloned()
            .unwrap_or_default();
        listeners.retain(|entry| {
            entry
                .as_mapping()
                .and_then(|m| m.get(&serde_yaml::Value::String("name".to_string())))
                .and_then(|v| v.as_str())
                != Some("clearlink-sub-proxy")
        });

        let mut listener_map = serde_yaml::Mapping::new();
        listener_map.insert(
            serde_yaml::Value::String("name".to_string()),
            serde_yaml::Value::String("clearlink-sub-proxy".to_string()),
        );
        listener_map.insert(
            serde_yaml::Value::String("type".to_string()),
            serde_yaml::Value::String("mixed".to_string()),
        );
        listener_map.insert(
            serde_yaml::Value::String("port".to_string()),
            serde_yaml::Value::Number(sub_port.into()),
        );
        listener_map.insert(
            serde_yaml::Value::String("listen".to_string()),
            serde_yaml::Value::String("127.0.0.1".to_string()),
        );
        listener_map.insert(
            serde_yaml::Value::String("proxy".to_string()),
            serde_yaml::Value::String(target_group),
        );
        listeners.push(serde_yaml::Value::Mapping(listener_map));
        set_yaml_key(map, "listeners", serde_yaml::Value::Sequence(listeners));
    }

    // Provide fast CDN mirror defaults for GeoIP/GeoSite/MMDB/ASN if the profile omits geox-url
    if !map.contains_key(&serde_yaml::Value::String("geox-url".to_string())) {
        let geox_yaml = r#"
geoip: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat
geosite: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat
mmdb: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.metadb
asn: https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb
"#;
        if let Ok(geox_val) = serde_yaml::from_str::<serde_yaml::Value>(geox_yaml) {
            set_yaml_key(map, "geox-url", geox_val);
        }
    }

    if settings.bypass_lan {
        const LAN_DIRECT_RULES: &[&str] = &[
            "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve",
            "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve",
            "IP-CIDR,172.16.0.0/12,DIRECT,no-resolve",
            "IP-CIDR,192.168.0.0/16,DIRECT,no-resolve",
            "IP-CIDR,169.254.0.0/16,DIRECT,no-resolve",
            "IP-CIDR,100.64.0.0/10,DIRECT,no-resolve",
            "IP-CIDR6,::1/128,DIRECT,no-resolve",
            "IP-CIDR6,fc00::/7,DIRECT,no-resolve",
            "IP-CIDR6,fe80::/10,DIRECT,no-resolve",
        ];

        let existing_rules = map
            .get(&serde_yaml::Value::String("rules".to_string()))
            .and_then(|v| v.as_sequence())
            .cloned()
            .unwrap_or_default();

        let mut merged_rules: Vec<serde_yaml::Value> =
            Vec::with_capacity(LAN_DIRECT_RULES.len() + existing_rules.len());
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();

        for &rule in LAN_DIRECT_RULES {
            let key = rule.to_ascii_uppercase();
            if seen.insert(key) {
                merged_rules.push(serde_yaml::Value::String(rule.to_string()));
            }
        }
        for entry in existing_rules {
            if let Some(s) = entry.as_str() {
                let key = s.trim().to_ascii_uppercase();
                if seen.contains(&key) {
                    continue;
                }
            }
            merged_rules.push(entry);
        }
        set_yaml_key(map, "rules", serde_yaml::Value::Sequence(merged_rules));
    }

    serde_yaml::to_string(&doc).map_err(|e| format!("序列化运行时配置失败: {e}"))
}

const GEODATA_FILES: &[&str] = &[
    "Country.mmdb",
    "geoip.metadb",
    "geoip.dat",
    "geosite.dat",
    "ASN.mmdb",
];

/// Sync bundled GeoIP/GeoSite files from beside the executable into app_data_dir,
/// and remove half-downloaded `geoip.metadb` left behind by earlier interrupted starts.
pub fn sync_bundled_geodata() {
    let data_dir = app_data_dir();
    let _ = fs::create_dir_all(&data_dir);

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for name in GEODATA_FILES {
                let src = exe_dir.join(name);
                let Ok(src_meta) = fs::metadata(&src) else {
                    continue;
                };
                if !src_meta.is_file() || src_meta.len() < 64 * 1024 {
                    continue;
                }
                let dst = data_dir.join(name);
                let need_copy = match fs::metadata(&dst) {
                    Ok(dst_meta) => !dst_meta.is_file() || dst_meta.len() < 64 * 1024,
                    Err(_) => true,
                };
                if need_copy {
                    if let Ok(bytes) = fs::read(&src) {
                        let _ = atomic_write_bytes(&dst, &bytes);
                    }
                }
            }
        }
    }

    // If a valid Country.mmdb exists alongside a truncated geoip.metadb (< 2 MB),
    // remove the broken metadb so mihomo does not fail trying to parse it first.
    let mmdb_ok = fs::metadata(data_dir.join("Country.mmdb"))
        .map(|m| m.is_file() && m.len() >= 1024 * 1024)
        .unwrap_or(false);
    let metadb_path = data_dir.join("geoip.metadb");
    if mmdb_ok {
        if let Ok(meta) = fs::metadata(&metadb_path) {
            if meta.is_file() && meta.len() < 2 * 1024 * 1024 {
                let _ = fs::remove_file(&metadb_path);
            }
        }
    }
}

pub fn has_valid_geosite_in_dir(dir: &Path) -> bool {
    fs::metadata(dir.join("geosite.dat"))
        .map(|m| m.is_file() && m.len() >= 64 * 1024)
        .unwrap_or(false)
}

pub fn has_valid_geosite_file() -> bool {
    has_valid_geosite_in_dir(&app_data_dir())
}

pub fn yaml_uses_geosite(yaml_str: &str) -> bool {
    let Ok(doc) = serde_yaml::from_str::<serde_yaml::Value>(yaml_str) else {
        return false;
    };
    let Some(map) = doc.as_mapping() else {
        return false;
    };

    if let Some(dns) = map
        .get(&serde_yaml::Value::String("dns".to_string()))
        .and_then(|v| v.as_mapping())
    {
        if let Some(ff) = dns
            .get(&serde_yaml::Value::String("fallback-filter".to_string()))
            .and_then(|v| v.as_mapping())
        {
            match ff.get(&serde_yaml::Value::String("geosite".to_string())) {
                Some(serde_yaml::Value::Sequence(seq)) if !seq.is_empty() => return true,
                Some(serde_yaml::Value::String(s)) if !s.trim().is_empty() => return true,
                _ => {}
            }
        }

        if let Some(policy) = dns
            .get(&serde_yaml::Value::String("nameserver-policy".to_string()))
            .and_then(|v| v.as_mapping())
        {
            for k in policy.keys() {
                if let Some(ks) = k.as_str() {
                    if ks.to_ascii_lowercase().contains("geosite:") {
                        return true;
                    }
                }
            }
        }
    }

    if let Some(rules) = map
        .get(&serde_yaml::Value::String("rules".to_string()))
        .and_then(|v| v.as_sequence())
    {
        for entry in rules {
            if let Some(s) = entry.as_str() {
                if s.trim_start().to_ascii_uppercase().starts_with("GEOSITE,") {
                    return true;
                }
            }
        }
    }

    false
}

pub fn strip_missing_geosite_fallback_filter(runtime_yaml: &str) -> Result<(String, bool), String> {
    let mut doc: serde_yaml::Value =
        serde_yaml::from_str(runtime_yaml).map_err(|e| format!("解析运行时配置失败: {e}"))?;
    let Some(map) = doc.as_mapping_mut() else {
        return Ok((runtime_yaml.to_string(), false));
    };

    let mut stripped = false;
    if let Some(dns) = map
        .get_mut(&serde_yaml::Value::String("dns".to_string()))
        .and_then(|v| v.as_mapping_mut())
    {
        let mut remove_empty_ff = false;
        if let Some(ff) = dns
            .get_mut(&serde_yaml::Value::String("fallback-filter".to_string()))
            .and_then(|v| v.as_mapping_mut())
        {
            if ff
                .remove(&serde_yaml::Value::String("geosite".to_string()))
                .is_some()
            {
                stripped = true;
                if ff.is_empty() {
                    remove_empty_ff = true;
                }
            }
        }
        if remove_empty_ff {
            dns.remove(&serde_yaml::Value::String("fallback-filter".to_string()));
        }
    }

    if !stripped {
        return Ok((runtime_yaml.to_string(), false));
    }

    let serialized =
        serde_yaml::to_string(&doc).map_err(|e| format!("序列化降级运行时配置失败: {e}"))?;
    Ok((serialized, true))
}

pub async fn download_geosite_dat(proxy_port: Option<u16>) -> Result<(), String> {
    let direct_client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(12))
        .user_agent(concat!("ClearLink/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;

    let proxied_client = proxy_port.and_then(|port| {
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .ok()
            .and_then(|proxy| {
                reqwest::Client::builder()
                    .proxy(proxy)
                    .connect_timeout(std::time::Duration::from_secs(5))
                    .timeout(std::time::Duration::from_secs(15))
                    .user_agent(concat!("ClearLink/", env!("CARGO_PKG_VERSION")))
                    .build()
                    .ok()
            })
    });

    let mut routes: Vec<(&reqwest::Client, &str)> = Vec::with_capacity(5);
    if let Some(ref pc) = proxied_client {
        routes.push((
            pc,
            "https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat",
        ));
    }
    routes.push((
        &direct_client,
        "https://ghfast.top/https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat",
    ));
    routes.push((
        &direct_client,
        "https://gh-proxy.com/https://github.com/MetaCubeX/meta-rules-dat/releases/latest/download/geosite.dat",
    ));
    routes.push((
        &direct_client,
        "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
    ));
    routes.push((
        &direct_client,
        "https://fastly.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
    ));

    let mut errs = Vec::new();
    for (client, url) in routes {
        match client.get(url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(bytes) => {
                    if bytes.len() < 512 * 1024 {
                        errs.push(format!("{url}: 文件体积过小 ({}B)", bytes.len()));
                        continue;
                    }
                    let prefix_len = bytes.len().min(16);
                    let trimmed_prefix = bytes[..prefix_len]
                        .iter()
                        .copied()
                        .find(|b| !b.is_ascii_whitespace());
                    if trimmed_prefix == Some(b'<') {
                        errs.push(format!("{url}: 返回内容疑似 HTML 错误页"));
                        continue;
                    }
                    let dst = app_data_dir().join("geosite.dat");
                    atomic_write_bytes(&dst, &bytes)?;
                    return Ok(());
                }
                Err(e) => errs.push(format!("{url}: 读取失败 ({e})")),
            },
            Ok(resp) => errs.push(format!("{url}: HTTP {}", resp.status())),
            Err(e) => errs.push(format!("{url}: {e}")),
        }
    }

    Err(format!("下载 geosite.dat 失败：{}", errs.join("; ")))
}

pub async fn prepare_runtime_yaml_geodata(
    runtime_yaml: &str,
    proxy_port: Option<u16>,
) -> (String, bool) {
    sync_bundled_geodata();

    if !yaml_uses_geosite(runtime_yaml) || has_valid_geosite_file() {
        return (runtime_yaml.to_string(), false);
    }

    if download_geosite_dat(proxy_port).await.is_ok() && has_valid_geosite_file() {
        return (runtime_yaml.to_string(), false);
    }

    match strip_missing_geosite_fallback_filter(runtime_yaml) {
        Ok((degraded, true)) => (degraded, true),
        _ => (runtime_yaml.to_string(), false),
    }
}

pub fn purge_corrupted_geodata_for_error(err: &str) {
    let low = err.to_ascii_lowercase();
    let data_dir = app_data_dir();

    let mentions_geosite = low.contains("geosite");
    let mentions_geoip_dat = low.contains("geoip.dat");
    let mentions_metadb = low.contains("metadb");
    let mentions_mmdb = low.contains("mmdb");
    let mentions_geoip = low.contains("geoip");
    let mentions_country_mmdb = low.contains("country.mmdb");

    if mentions_geosite && !mentions_mmdb && !mentions_geoip {
        let _ = fs::remove_file(data_dir.join("geosite.dat"));
    } else if mentions_geoip_dat && !mentions_mmdb && !mentions_geosite {
        let _ = fs::remove_file(data_dir.join("geoip.dat"));
    } else if mentions_metadb {
        let _ = fs::remove_file(data_dir.join("geoip.metadb"));
    } else {
        let _ = fs::remove_file(data_dir.join("geoip.metadb"));
        let has_bundled_country = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|d| d.join("Country.mmdb")))
            .and_then(|p| fs::metadata(p).ok())
            .map(|m| m.is_file() && m.len() >= 64 * 1024)
            .unwrap_or(false);
        if has_bundled_country || mentions_country_mmdb {
            let _ = fs::remove_file(data_dir.join("Country.mmdb"));
        }
    }

    for name in ["geoip.metadb", "Country.mmdb", "geoip.dat", "geosite.dat"] {
        let p = data_dir.join(name);
        if let Ok(meta) = fs::metadata(&p) {
            if meta.is_file() && meta.len() < 64 * 1024 {
                let _ = fs::remove_file(&p);
            }
        }
    }

    sync_bundled_geodata();
}

pub fn is_geodata_download_error(err: &str) -> bool {
    let low = err.to_ascii_lowercase();
    let is_download = low.contains("can't download")
        || low.contains("cannot download")
        || low.contains("download");
    if !is_download {
        return false;
    }
    low.contains("geosite")
        || low.contains("geoip")
        || low.contains("mmdb")
        || low.contains("geodata")
        || low.contains("read tcp")
        || low.contains("dial tcp")
        || low.contains("connectex")
        || low.contains("timeout")
        || low.contains("tls")
}

pub fn is_geodata_error(err: &str) -> bool {
    if is_geodata_download_error(err) {
        return false;
    }
    let low = err.to_ascii_lowercase();
    low.contains("mmdb")
        || low.contains("geoip")
        || low.contains("geosite")
        || low.contains("geodata")
        || low.contains("unexpected eof")
        || low.contains("corrupt")
}

fn spawn_log_drain<R: AsyncRead + Unpin + Send + 'static>(reader: R, logs: CoreLogBuffer) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(reader).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let mut guard = logs.lock().await;
            if guard.len() >= 40 {
                guard.pop_front();
            }
            guard.push_back(trimmed.to_string());
        }
    });
}

async fn extract_last_error_line(logs: &CoreLogBuffer) -> Option<String> {
    let guard = logs.lock().await;
    let picked = guard
        .iter()
        .rev()
        .find(|l| {
            let low = l.to_ascii_lowercase();
            low.contains("level=fatal")
                || low.contains("level=error")
                || low.contains("fatal")
                || low.contains("error")
        })
        .or_else(|| guard.back())
        .cloned()?;
    let trimmed = picked.trim();
    if trimmed.chars().count() > 240 {
        let s: String = trimmed.chars().take(240).collect();
        Some(format!("{s}..."))
    } else {
        Some(trimmed.to_string())
    }
}

pub async fn spawn_mihomo(core_path: &Path, runtime_yaml: &str) -> Result<(Child, CoreLogBuffer), String> {
    sync_bundled_geodata();
    let runtime_path = runtime_config_path();
    atomic_write_bytes(&runtime_path, runtime_yaml.as_bytes())?;

    let mut cmd = Command::new(core_path);
    cmd.arg("-d")
        .arg(app_data_dir())
        .arg("-f")
        .arg(&runtime_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("启动 mihomo 内核进程失败: {e}"))?;

    let logs: CoreLogBuffer = Arc::new(Mutex::new(VecDeque::with_capacity(40)));
    if let Some(stdout) = child.stdout.take() {
        spawn_log_drain(stdout, logs.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_log_drain(stderr, logs.clone());
    }

    Ok((child, logs))
}

pub async fn wait_controller_ready(
    child: &mut Child,
    logs: &CoreLogBuffer,
    controller_addr: &str,
    secret: &str,
) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(800))
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!("http://{controller_addr}/version");
    for attempt in 0..230 {
        if let Ok(Some(status)) = child.try_wait() {
            tokio::time::sleep(std::time::Duration::from_millis(80)).await;
            return match extract_last_error_line(logs).await {
                Some(detail) => Err(format!("mihomo 内核异常退出 ({status})：{detail}")),
                None => Err(format!("mihomo 内核异常退出 ({status})，请检查订阅配置或规则文件")),
            };
        }

        if let Ok(resp) = client
            .get(&url)
            .header("Authorization", format!("Bearer {secret}"))
            .send()
            .await
        {
            if resp.status().is_success() {
                let val = resp.json::<serde_json::Value>().await.ok();
                let ver = val
                    .and_then(|v| v.get("version").and_then(|s| s.as_str()).map(String::from));
                return Ok(ver);
            }
        }
        let delay_ms = if attempt < 10 { 80 } else { 200 };
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
    }

    match extract_last_error_line(logs).await {
        Some(detail) => Err(format!(
            "mihomo 内核启动超时，未能连接到本地控制端口（最后日志：{detail}）"
        )),
        None => Err("mihomo 内核启动超时，未能连接到本地控制端口".to_string()),
    }
}

pub(crate) fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            let off = i * 4;
            w[i] = u32::from_be_bytes([chunk[off], chunk[off + 1], chunk[off + 2], chunk[off + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = String::with_capacity(64);
    for word in state {
        use std::fmt::Write;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

#[derive(serde::Deserialize)]
struct GithubRelease {
    tag_name: String,
    assets: Vec<GithubReleaseAsset>,
}

#[derive(serde::Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

pub(crate) fn floor_char_boundary(s: &str, idx: usize) -> usize {
    let mut i = idx.min(s.len());
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub(crate) fn parse_mihomo_asset_from_expanded_html(
    html: &str,
    tag: &str,
    preferred_names: &[String],
) -> Option<(String, String, String)> {
    let prefix = format!("/MetaCubeX/mihomo/releases/download/{tag}/");
    for asset_name in preferred_names {
        let mut search_from = 0usize;
        while let Some(rel_pos) = html[search_from..].find(&prefix) {
            let link_start = search_from + rel_pos;
            let name_start = link_start + prefix.len();
            let name_end_rel = html[name_start..]
                .find(|c: char| {
                    matches!(c, '"' | '\'' | '?' | '#' | '<' | ' ' | '\n' | '\r' | '\t')
                })
                .unwrap_or(html.len() - name_start);
            let found_name = &html[name_start..name_start + name_end_rel];
            search_from = name_start + name_end_rel;

            if found_name != asset_name.as_str() {
                continue;
            }

            let next_link_end = html[search_from..]
                .find(&prefix)
                .map(|r| search_from + r)
                .unwrap_or(html.len());
            let win_end = floor_char_boundary(html, link_start.saturating_add(1200).min(next_link_end));
            if win_end <= link_start {
                continue;
            }
            let slice = &html[link_start..win_end];
            if let Some(sha_pos) = slice.find("sha256:") {
                let hex_start = sha_pos + 7;
                let hex_end = hex_start + 64;
                if hex_end <= slice.len() && slice.is_char_boundary(hex_end) {
                    let candidate = &slice[hex_start..hex_end];
                    if is_valid_sha256_hex(candidate) {
                        let dl_url = format!(
                            "https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{asset_name}"
                        );
                        return Some((
                            asset_name.clone(),
                            dl_url,
                            candidate.to_ascii_lowercase(),
                        ));
                    }
                }
            }
        }
    }
    None
}
pub(crate) fn is_valid_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(crate) fn parse_digest_sha256(digest: Option<&str>) -> Option<String> {
    let raw = digest?.trim();
    let hex = raw
        .strip_prefix("sha256:")
        .or_else(|| raw.strip_prefix("SHA256:"))
        .unwrap_or(raw)
        .trim();
    if is_valid_sha256_hex(hex) {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

pub(crate) fn parse_checksum_text_for_asset(text: &str, asset_name: &str) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(first) = parts.next() else {
            continue;
        };
        if is_valid_sha256_hex(first) {
            if let Some(rest) = parts.next() {
                let target = rest.trim_start_matches('*');
                if target == asset_name || target.ends_with(&format!("/{asset_name}")) {
                    return Some(first.to_ascii_lowercase());
                }
            } else if text.lines().count() == 1 {
                return Some(first.to_ascii_lowercase());
            }
        }
    }
    None
}

async fn fallback_resolve_via_github_releases(
    official_clients: &[&reqwest::Client],
) -> Result<(String, String, String, String), String> {
    const VERSION_URL: &str =
        "https://github.com/MetaCubeX/mihomo/releases/latest/download/version.txt";

    let mut tag_opt: Option<(String, usize)> = None;
    let mut errs = Vec::new();
    for (idx, client) in official_clients.iter().enumerate() {
        match client.get(VERSION_URL).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(txt) = resp.text().await {
                    let t = txt.trim().to_string();
                    if t.starts_with('v') && t.len() <= 32 && !t.contains('<') {
                        tag_opt = Some((t, idx));
                        break;
                    }
                    errs.push("version.txt 格式异常".to_string());
                }
            }
            Ok(resp) => errs.push(format!("version.txt HTTP {}", resp.status())),
            Err(e) => errs.push(format!("version.txt 请求失败: {e}")),
        }
    }

    let (tag, client_idx) = tag_opt.ok_or_else(|| errs.join("; "))?;
    let preferred_names = [
        format!("mihomo-windows-amd64-compatible-{tag}.zip"),
        format!("mihomo-windows-amd64-v1-{tag}.zip"),
        format!("mihomo-windows-amd64-{tag}.zip"),
    ];

    let ordered_clients: Vec<&reqwest::Client> = std::iter::once(official_clients[client_idx])
        .chain(
            official_clients
                .iter()
                .enumerate()
                .filter(|(i, _)| *i != client_idx)
                .map(|(_, c)| *c),
        )
        .collect();

    // 1) Try official checksum files under releases/download/{tag}/
    let checksum_files = [
        "sha256sum".to_string(),
        "checksums.txt".to_string(),
        "sha256sums.txt".to_string(),
    ];
    for cfile in &checksum_files {
        let url = format!("https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{cfile}");
        for client in &ordered_clients {
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(txt) = resp.text().await {
                        for asset_name in &preferred_names {
                            if let Some(hex) = parse_checksum_text_for_asset(&txt, asset_name) {
                                let dl_url = format!(
                                    "https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{asset_name}"
                                );
                                return Ok((tag, asset_name.clone(), dl_url, hex));
                            }
                        }
                    }
                }
            }
        }
    }

    // 2) Try per-asset .sha256 file or official expanded_assets HTML fragment
    for asset_name in &preferred_names {
        let url = format!(
            "https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{asset_name}.sha256"
        );
        for client in &ordered_clients {
            if let Ok(resp) = client.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(txt) = resp.text().await {
                        if let Some(hex) = parse_checksum_text_for_asset(&txt, asset_name) {
                            let dl_url = format!(
                                "https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{asset_name}"
                            );
                            return Ok((tag, asset_name.clone(), dl_url, hex));
                        }
                    }
                }
            }
        }
    }

    let expanded_url = format!("https://github.com/MetaCubeX/mihomo/releases/expanded_assets/{tag}");
    for client in &ordered_clients {
        if let Ok(resp) = client.get(&expanded_url).send().await {
            if resp.status().is_success() {
                if let Ok(html) = resp.text().await {
                    if let Some((asset_name, dl_url, sha)) =
                        parse_mihomo_asset_from_expanded_html(&html, &tag, &preferred_names)
                    {
                        return Ok((tag, asset_name, dl_url, sha));
                    }
                }
            }
        }
    }

    Err(format!(
        "官方 Release {tag} 页面未提供可解析的 SHA-256 摘要"
    ))
}

async fn resolve_official_release_and_digest(
    official_clients: &[&reqwest::Client],
) -> Result<(String, String, String, String), String> {
    const RELEASE_API: &str = "https://api.github.com/repos/MetaCubeX/mihomo/releases/latest";

    let mut api_errors = Vec::new();
    let mut release_opt: Option<(GithubRelease, usize)> = None;

    for (idx, client) in official_clients.iter().enumerate() {
        match client
            .get(RELEASE_API)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.json::<GithubRelease>().await {
                Ok(rel) => {
                    release_opt = Some((rel, idx));
                    break;
                }
                Err(e) => api_errors.push(format!("解析官方 Release 元数据失败: {e}")),
            },
            Ok(resp) => api_errors.push(format!("官方 Release API HTTP {}", resp.status())),
            Err(e) => api_errors.push(format!("官方 Release API 请求失败: {e}")),
        }
    }

    let Some((release, client_idx)) = release_opt else {
        if let Ok(resolved) = fallback_resolve_via_github_releases(official_clients).await {
            return Ok(resolved);
        }
        return Err(format!(
            "获取官方 mihomo Release 校验信息失败（可在「安全设置」手动指定本地 mihomo.exe）：{}",
            api_errors.join("; ")
        ));
    };

    let tag = release.tag_name.trim().to_string();
    if !tag.starts_with('v') || tag.len() > 32 || tag.contains('<') {
        return Err(format!("官方 Release 版本号格式异常: {tag}"));
    }

    let preferred_names = [
        format!("mihomo-windows-amd64-compatible-{tag}.zip"),
        format!("mihomo-windows-amd64-v1-{tag}.zip"),
        format!("mihomo-windows-amd64-{tag}.zip"),
    ];

    let asset = preferred_names
        .iter()
        .find_map(|name| release.assets.iter().find(|a| a.name == *name))
        .ok_or_else(|| format!("官方 Release {tag} 中未找到适用的 Windows amd64 ZIP 资产"))?;

    if let Some(hex) = parse_digest_sha256(asset.digest.as_deref()) {
        return Ok((
            tag,
            asset.name.clone(),
            asset.browser_download_url.clone(),
            hex,
        ));
    }

    // Fallback: try official checksum asset from the same release via official clients only
    let checksum_candidates: Vec<&GithubReleaseAsset> = release
        .assets
        .iter()
        .filter(|a| {
            let low = a.name.to_ascii_lowercase();
            a.name == format!("{}.sha256", asset.name)
                || low.contains("sha256")
                || low.contains("checksum")
        })
        .collect();

    for c_asset in checksum_candidates {
        for client in std::iter::once(&official_clients[client_idx])
            .chain(official_clients.iter().enumerate().filter(|(i, _)| *i != client_idx).map(|(_, c)| c))
        {
            if let Ok(resp) = client.get(&c_asset.browser_download_url).send().await {
                if resp.status().is_success() {
                    if let Ok(txt) = resp.text().await {
                        if let Some(hex) = parse_checksum_text_for_asset(&txt, &asset.name) {
                            return Ok((
                                tag,
                                asset.name.clone(),
                                asset.browser_download_url.clone(),
                                hex,
                            ));
                        }
                    }
                }
            }
        }
    }

    Err(format!(
        "官方 Release {tag} 资产 {} 缺少 SHA-256 摘要，已拒绝安装未校验内核",
        asset.name
    ))
}

fn extract_mihomo_exe_from_zip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() < 1024 * 512 {
        return Err(format!("响应体积过小 ({}B)", bytes.len()));
    }
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("ZIP 解压失败 ({e})"))?;
    for i in 0..archive.len() {
        if let Ok(mut file) = archive.by_index(i) {
            if file.name().ends_with(".exe") {
                let mut buf = Vec::new();
                if file.read_to_end(&mut buf).is_ok() && buf.len() >= 1024 * 512 {
                    return Ok(buf);
                }
            }
        }
    }
    Err("ZIP 内未找到有效的 .exe".to_string())
}

pub async fn fetch_official_core_bytes(proxy_port: Option<u16>) -> Result<(String, Vec<u8>), String> {
    let direct_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(120))
        .user_agent(concat!("ClearLink/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;

    let proxied_client = proxy_port.and_then(|port| {
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .ok()
            .and_then(|proxy| {
                reqwest::Client::builder()
                    .proxy(proxy)
                    .timeout(std::time::Duration::from_secs(90))
                    .user_agent(concat!("ClearLink/", env!("CARGO_PKG_VERSION")))
                    .build()
                    .ok()
            })
    });

    let mut official_clients: Vec<&reqwest::Client> = Vec::with_capacity(2);
    if let Some(ref pc) = proxied_client {
        official_clients.push(pc);
    }
    official_clients.push(&direct_client);

    let (tag, _asset_name, official_url, expected_sha256) =
        resolve_official_release_and_digest(&official_clients).await?;

    let mut routes: Vec<(&reqwest::Client, &str)> = Vec::with_capacity(4);
    if let Some(ref pc) = proxied_client {
        routes.push((pc, ""));
    }
    routes.push((&direct_client, "https://ghfast.top/"));
    routes.push((&direct_client, "https://gh-proxy.com/"));
    routes.push((&direct_client, ""));

    let mut dl_errors = Vec::new();
    for (client, prefix) in &routes {
        let url = format!("{prefix}{official_url}");
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(bytes) => {
                    let actual_sha256 = sha256_hex(&bytes);
                    if !actual_sha256.eq_ignore_ascii_case(&expected_sha256) {
                        dl_errors.push(format!(
                            "{url}: SHA-256 校验失败 (预期 {expected_sha256}，实际 {actual_sha256})"
                        ));
                        continue;
                    }
                    match extract_mihomo_exe_from_zip(&bytes) {
                        Ok(exe_bytes) => return Ok((tag, exe_bytes)),
                        Err(e) => dl_errors.push(format!("{url}: {e}")),
                    }
                }
                Err(e) => dl_errors.push(format!("{url}: 读取响应失败 ({e})")),
            },
            Ok(resp) => {
                dl_errors.push(format!("{url}: HTTP {}", resp.status()));
            }
            Err(e) => {
                dl_errors.push(format!("{url}: {e}"));
            }
        }
    }

    Err(format!(
        "下载或校验 mihomo 内核失败（可在「安全设置」指定已有的 mihomo.exe）：{}",
        dl_errors.join("; ")
    ))
}

pub fn managed_core_path() -> PathBuf {
    bin_dir().join(CORE_BIN_NAME)
}

pub fn core_backup_path() -> PathBuf {
    bin_dir().join(format!("{CORE_BIN_NAME}.bak"))
}

pub fn has_core_backup() -> bool {
    core_backup_path().is_file()
}

pub fn backup_installed_core() -> Result<bool, String> {
    let bak = core_backup_path();
    if bak.is_file() {
        // Keep the existing unverified backup (last known good binary) across consecutive offline updates
        return Ok(true);
    }
    let target_path = managed_core_path();
    if !target_path.is_file() {
        return Ok(false);
    }
    let bytes = fs::read(&target_path).map_err(|e| format!("读取现有内核备份失败: {e}"))?;
    if bytes.len() < 1024 * 512 {
        return Ok(false);
    }
    atomic_write_bytes(&bak, &bytes)?;
    Ok(true)
}

pub fn restore_core_backup() -> Result<(), String> {
    let bak = core_backup_path();
    if !bak.is_file() {
        return Err("未找到可回退的旧内核备份".to_string());
    }
    let bytes = fs::read(&bak).map_err(|e| format!("读取旧内核备份失败: {e}"))?;
    let target_path = bin_dir().join(CORE_BIN_NAME);
    atomic_write_bytes(&target_path, &bytes)?;
    let _ = fs::remove_file(&bak);
    Ok(())
}

pub fn cleanup_core_backup() {
    let bak = core_backup_path();
    if bak.exists() {
        let _ = fs::remove_file(bak);
    }
}

pub async fn install_core_bytes(exe_bytes: &[u8]) -> Result<(), String> {
    if exe_bytes.len() < 1024 * 512 {
        return Err("下载的内核文件异常过小，已中止".to_string());
    }

    let target_path = bin_dir().join(CORE_BIN_NAME);
    let mut last_err = String::new();

    for attempt in 0..8 {
        match atomic_write_bytes(&target_path, exe_bytes) {
            Ok(()) => {
                if fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0) < 1024 * 512 {
                    return Err("写入的内核文件异常过小，已中止".to_string());
                }
                return Ok(());
            }
            Err(e) => {
                last_err = e;
                if attempt < 7 {
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                }
            }
        }
    }

    Err(format!(
        "更新写入 mihomo.exe 失败（可能仍被系统或安全软件占用）：{last_err}"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sha256_hex_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_parse_digest_and_checksum() {
        let sample = "sha256:BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD";
        assert_eq!(
            parse_digest_sha256(Some(sample)).as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        let text = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad *mihomo-windows-amd64-v1.19.0.zip\n";
        assert_eq!(
            parse_checksum_text_for_asset(text, "mihomo-windows-amd64-v1.19.0.zip").as_deref(),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
    }

    #[test]
    fn test_build_runtime_yaml_tun_bypass_lan() {
        let base_yaml = "proxies:\n  - name: demo\n    type: ss\n    server: 1.1.1.1\n    port: 443\n";
        let mut settings = AppSettings::default();
        settings.bypass_lan = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            true,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let expected_hijack = serde_yaml::to_value(["any:53"]).unwrap();
        assert_eq!(doc["tun"]["stack"].as_str(), Some("gvisor"));
        assert_eq!(doc["tun"]["dns-hijack"], expected_hijack);
        let excludes = doc["tun"]["route-exclude-address"].as_sequence().unwrap();
        let cidrs: Vec<&str> = excludes.iter().filter_map(|v| v.as_str()).collect();
        assert!(cidrs.contains(&"192.168.0.0/16"));
        assert!(cidrs.contains(&"10.0.0.0/8"));

        settings.bypass_lan = false;
        let out_no_bypass = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            true,
            None,
        )
        .unwrap();
        let doc_no: serde_yaml::Value = serde_yaml::from_str(&out_no_bypass).unwrap();
        assert_eq!(doc_no["tun"]["stack"].as_str(), Some("gvisor"));
        assert_eq!(doc_no["tun"]["dns-hijack"], expected_hijack);
        assert!(doc_no["tun"]["route-exclude-address"].is_null());
    }

    #[test]
    fn test_build_runtime_yaml_bypass_lan_direct_rules() {
        let base_yaml = "proxies:\n  - name: demo\n    type: ss\n    server: 1.1.1.1\n    port: 443\nrules:\n  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve\n  - DOMAIN-SUFFIX,google.com,PROXY\n  - MATCH,PROXY\n";
        let mut settings = AppSettings::default();
        settings.bypass_lan = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let rules: Vec<&str> = doc["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(rules.contains(&"IP-CIDR,10.0.0.0/8,DIRECT,no-resolve"));
        assert!(rules.contains(&"IP-CIDR,192.168.0.0/16,DIRECT,no-resolve"));
        assert!(rules.contains(&"IP-CIDR,172.16.0.0/12,DIRECT,no-resolve"));
        assert_eq!(
            rules
                .iter()
                .filter(|&&r| r == "IP-CIDR,10.0.0.0/8,DIRECT,no-resolve")
                .count(),
            1
        );
        assert_eq!(rules[rules.len() - 2], "DOMAIN-SUFFIX,google.com,PROXY");
        assert_eq!(rules[rules.len() - 1], "MATCH,PROXY");

        settings.bypass_lan = false;
        let out_no = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc_no: serde_yaml::Value = serde_yaml::from_str(&out_no).unwrap();
        let rules_no: Vec<&str> = doc_no["rules"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(!rules_no.contains(&"IP-CIDR,192.168.0.0/16,DIRECT,no-resolve"));
    }

    #[test]
    fn test_build_runtime_yaml_use_system_hosts() {
        let base_yaml = "proxies:\n  - name: demo\n    type: ss\n    server: 1.1.1.1\n    port: 443\n";
        let mut settings = AppSettings::default();
        settings.use_system_hosts = false;
        let out_false = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc_false: serde_yaml::Value = serde_yaml::from_str(&out_false).unwrap();
        assert_eq!(doc_false["dns"]["use-system-hosts"].as_bool(), Some(false));
        assert_eq!(doc_false["dns"]["use-hosts"].as_bool(), Some(false));

        settings.use_system_hosts = true;
        let out_true = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc_true: serde_yaml::Value = serde_yaml::from_str(&out_true).unwrap();
        assert_eq!(doc_true["dns"]["use-system-hosts"].as_bool(), Some(true));
        assert_eq!(doc_true["dns"]["use-hosts"].as_bool(), Some(true));
    }

    #[test]
    fn test_build_runtime_yaml_merges_profile_dns_and_preserves_policies() {
        let base_yaml = r#"
dns:
  cache-algorithm: arc
  enable: true
  ipv6: true
  respect-rules: true
  direct-nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query
  nameserver:
    - https://dns.cloudflare.com/dns-query#节点选择
    - https://dns.google/dns-query#节点选择
  nameserver-policy:
    rule-set:cn,microsoft@cn:
      - https://doh.pub/dns-query
      - https://dns.alidns.com/dns-query
  fake-ip-filter:
    - '*.lan'
    - '*.custom.local'
proxies:
  - name: demo
    type: ss
    server: 1.1.1.1
    port: 443
"#;
        let mut settings = AppSettings::default();
        settings.enable_doh_fakeip = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            true,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let dns = &doc["dns"];
        assert_eq!(dns["listen"].as_str(), Some(":53"));
        assert_eq!(dns["ipv6"].as_bool(), Some(false));
        assert_eq!(dns["enhanced-mode"].as_str(), Some("fake-ip"));
        assert_eq!(dns["cache-algorithm"].as_str(), Some("arc"));
        assert_eq!(dns["respect-rules"].as_bool(), Some(true));
        assert!(dns["fallback"].is_null());

        let direct: Vec<&str> = dns["direct-nameserver"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            direct,
            vec!["https://doh.pub/dns-query", "https://dns.alidns.com/dns-query"]
        );

        let policy_vals: Vec<&str> = dns["nameserver-policy"]["rule-set:cn,microsoft@cn"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            policy_vals,
            vec!["https://doh.pub/dns-query", "https://dns.alidns.com/dns-query"]
        );

        let ns: Vec<&str> = dns["nameserver"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(
            ns,
            vec![
                "https://dns.cloudflare.com/dns-query#节点选择",
                "https://dns.google/dns-query#节点选择"
            ]
        );

        let filters: Vec<&str> = dns["fake-ip-filter"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(filters.contains(&"*.custom.local"));
        assert!(filters.contains(&"time.windows.com"));
        assert!(filters.contains(&"*.msftncsi.com"));
        assert_eq!(filters.iter().filter(|&&x| x == "*.lan").count(), 1);
    }

    #[test]
    fn test_build_runtime_yaml_fills_missing_dns_defaults_safely() {
        let base_yaml = "proxies:\n  - name: demo\n    type: ss\n    server: 1.1.1.1\n    port: 443\n";
        let mut settings = AppSettings::default();
        settings.enable_doh_fakeip = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let dns = &doc["dns"];
        assert_eq!(dns["listen"].as_str(), Some("127.0.0.1:1053"));
        assert_eq!(dns["respect-rules"].as_bool(), Some(true));
        let default_ns: Vec<&str> = dns["default-nameserver"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(default_ns.contains(&"223.5.5.5"));
        assert!(!default_ns.contains(&"8.8.8.8"));
        assert!(!dns["direct-nameserver"].as_sequence().unwrap().is_empty());
        assert!(!dns["proxy-server-nameserver"].as_sequence().unwrap().is_empty());
        assert!(!dns["nameserver"].as_sequence().unwrap().is_empty());
        assert!(!dns["fallback"].as_sequence().unwrap().is_empty());
        assert_eq!(dns["fallback-filter"]["geoip"].as_bool(), Some(true));
        assert_eq!(dns["fallback-filter"]["geoip-code"].as_str(), Some("CN"));
        assert!(!dns["fake-ip-filter"].as_sequence().unwrap().is_empty());
    }

    #[test]
    fn test_build_runtime_yaml_preserves_whitelist_fake_ip_filter() {
        let base_yaml = r#"
dns:
  fake-ip-filter-mode: whitelist
  fake-ip-filter:
    - '+.example.com'
proxies:
  - name: demo
    type: ss
    server: 1.1.1.1
    port: 443
"#;
        let mut settings = AppSettings::default();
        settings.enable_doh_fakeip = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let dns = &doc["dns"];
        assert_eq!(dns["fake-ip-filter-mode"].as_str(), Some("whitelist"));
        let filters: Vec<&str> = dns["fake-ip-filter"]
            .as_sequence()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert_eq!(filters, vec!["+.example.com"]);
    }

    #[test]
    fn test_build_runtime_yaml_allow_lan_overrides_bind_address() {
        let base_yaml = "bind-address: 127.0.0.1\nproxies:\n  - name: demo\n    type: ss\n    server: 1.1.1.1\n    port: 443\n";
        let mut settings = AppSettings::default();
        settings.allow_lan = true;
        let out = build_runtime_yaml(
            base_yaml,
            &settings,
            &ProxyMode::Rule,
            "127.0.0.1:9090",
            "secret",
            false,
            None,
        )
        .unwrap();
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        assert_eq!(doc["bind-address"].as_str(), Some("*"));
    }

    #[test]
    fn test_parse_mihomo_asset_from_expanded_html_boundary() {
        let preferred = vec!["mihomo-windows-amd64-compatible-v1.19.0.zip".to_string()];
        let multibyte = "中文".repeat(600);
        let html = format!(
            r#"<a href="/MetaCubeX/mihomo/releases/download/v1.19.0/mihomo-windows-amd64-compatible-v1.19.0.zip.sha256"></a>
               <a href="/MetaCubeX/mihomo/releases/download/v1.19.0/mihomo-windows-amd64-compatible-v1.19.0.zip"></a>{multibyte}
               <a href="/MetaCubeX/mihomo/releases/download/v1.19.0/other.zip"></a>
               <span>sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</span>"#
        );
        assert!(parse_mihomo_asset_from_expanded_html(&html, "v1.19.0", &preferred).is_none());

        let ok_html = r#"
            <a href="/MetaCubeX/mihomo/releases/download/v1.19.0/mihomo-windows-amd64-compatible-v1.19.0.zip"></a>
            <span>sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</span>
        "#;
        let (name, _, sha) =
            parse_mihomo_asset_from_expanded_html(ok_html, "v1.19.0", &preferred).unwrap();
        assert_eq!(name, "mihomo-windows-amd64-compatible-v1.19.0.zip");
        assert_eq!(sha, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    }

    #[test]
    fn test_yaml_uses_geosite_detection() {
        let with_fallback = r#"
dns:
  fallback-filter:
    geoip: true
    geosite:
      - gfw
"#;
        assert!(yaml_uses_geosite(with_fallback));

        let with_policy = r#"
dns:
  nameserver-policy:
    "geosite:cn,private":
      - 223.5.5.5
"#;
        assert!(yaml_uses_geosite(with_policy));

        let with_rule = r#"
rules:
  - GEOSITE,cn,DIRECT
  - MATCH,PROXY
"#;
        assert!(yaml_uses_geosite(with_rule));

        let without_geosite = r#"
dns:
  fallback-filter:
    geoip: true
    geoip-code: CN
rules:
  - GEOIP,CN,DIRECT
  - MATCH,PROXY
"#;
        assert!(!yaml_uses_geosite(without_geosite));
    }

    #[test]
    fn test_strip_missing_geosite_fallback_filter_preserves_other_dns_fields() {
        let yaml = r#"
dns:
  enable: true
  direct-nameserver:
    - https://doh.pub/dns-query
  nameserver-policy:
    rule-set:cn,microsoft@cn:
      - https://dns.alidns.com/dns-query
  fallback-filter:
    geoip: true
    geoip-code: CN
    geosite:
      - gfw
    ipcidr:
      - 240.0.0.0/4
    domain:
      - +.google.com
proxies:
  - name: demo
    type: ss
    server: 1.1.1.1
    port: 443
"#;
        let (out, stripped) = strip_missing_geosite_fallback_filter(yaml).unwrap();
        assert!(stripped);
        let doc: serde_yaml::Value = serde_yaml::from_str(&out).unwrap();
        let dns = &doc["dns"];
        assert!(dns["fallback-filter"]["geosite"].is_null());
        assert_eq!(dns["fallback-filter"]["geoip"].as_bool(), Some(true));
        assert_eq!(dns["fallback-filter"]["geoip-code"].as_str(), Some("CN"));
        assert_eq!(
            dns["fallback-filter"]["ipcidr"][0].as_str(),
            Some("240.0.0.0/4")
        );
        assert_eq!(
            dns["fallback-filter"]["domain"][0].as_str(),
            Some("+.google.com")
        );
        assert_eq!(
            dns["direct-nameserver"][0].as_str(),
            Some("https://doh.pub/dns-query")
        );
        assert_eq!(
            dns["nameserver-policy"]["rule-set:cn,microsoft@cn"][0].as_str(),
            Some("https://dns.alidns.com/dns-query")
        );

        let (out2, stripped2) = strip_missing_geosite_fallback_filter(&out).unwrap();
        assert!(!stripped2);
        assert_eq!(out2, out);
    }

    #[test]
    fn test_is_geodata_error_distinguishes_download_failure_from_corruption() {
        let dl_err = r#"mihomo 内核异常退出 (exit code: 1): level=fatal msg="Parse config error: DNS FallbackGeosite[0] format error: can't download GeoSite.dat: Get \"https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat\": read tcp 192.168.1.2:55555->1.2.3.4:443: wsarecv""#;
        assert!(is_geodata_download_error(dl_err));
        assert!(!is_geodata_error(dl_err));

        let corrupt_err = "failed to open mmdb: unexpected EOF";
        assert!(!is_geodata_download_error(corrupt_err));
        assert!(is_geodata_error(corrupt_err));

        let corrupt_geosite = "invalid geosite.dat format: corrupt header";
        assert!(!is_geodata_download_error(corrupt_geosite));
        assert!(is_geodata_error(corrupt_geosite));
    }
}
