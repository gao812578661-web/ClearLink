use std::fs;
use std::io::Read;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::process::{Child, Command};
use uuid::Uuid;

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
                "silent"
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

    let tun_yaml = if tun_active {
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
        let dns_listen = if tun_active { ":53" } else { "127.0.0.1:1053" };
        let dns_yaml = format!(
            r#"
enable: true
listen: {dns_listen}
enhanced-mode: fake-ip
fake-ip-range: 198.18.0.1/16
fake-ip-filter-mode: blacklist
fake-ip-filter:
  - '*.lan'
  - '*.local'
  - '*.arpa'
  - time.*.com
  - ntp.*.com
  - +.market.xiaomi.com
  - localhost.ptlogin2.qq.com
  - '*.msftncsi.com'
  - www.msftconnecttest.com
use-hosts: false
use-system-hosts: false
default-nameserver:
  - 223.6.6.6
  - 8.8.8.8
nameserver:
  - https://doh.pub/dns-query
  - https://dns.alidns.com/dns-query
proxy-server-nameserver:
  - https://doh.pub/dns-query
  - https://dns.alidns.com/dns-query
  - tls://223.5.5.5
fallback:
  - https://1.1.1.1/dns-query
  - https://dns.google/dns-query
fallback-filter:
  geoip: true
  geoip-code: CN
  ipcidr:
    - 240.0.0.0/4
    - 0.0.0.0/32
"#
        );
        let dns_val: serde_yaml::Value =
            serde_yaml::from_str(&dns_yaml).map_err(|e| e.to_string())?;
        set_yaml_key(map, "dns", dns_val);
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

    serde_yaml::to_string(&doc).map_err(|e| format!("序列化运行时配置失败: {e}"))
}

pub async fn spawn_mihomo(core_path: &Path, runtime_yaml: &str) -> Result<Child, String> {
    let runtime_path = runtime_config_path();
    atomic_write_bytes(&runtime_path, runtime_yaml.as_bytes())?;

    let mut cmd = Command::new(core_path);
    cmd.arg("-d")
        .arg(app_data_dir())
        .arg("-f")
        .arg(&runtime_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn()
        .map_err(|e| format!("启动 mihomo 内核进程失败: {e}"))
}

pub async fn wait_controller_ready(controller_addr: &str, secret: &str) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(800))
        .build()
        .map_err(|e| e.to_string())?;

    let url = format!("http://{controller_addr}/version");
    for attempt in 0..50 {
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
        let delay_ms = if attempt < 10 { 50 } else { 150 };
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
    }

    Err("mihomo 内核启动超时，未能连接到本地控制端口".to_string())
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
        .user_agent("ClearLink/0.1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let proxied_client = proxy_port.and_then(|port| {
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .ok()
            .and_then(|proxy| {
                reqwest::Client::builder()
                    .proxy(proxy)
                    .timeout(std::time::Duration::from_secs(90))
                    .user_agent("ClearLink/0.1.0")
                    .build()
                    .ok()
            })
    });

    let mut routes: Vec<(&reqwest::Client, &str)> = Vec::with_capacity(4);
    if let Some(ref pc) = proxied_client {
        routes.push((pc, ""));
    }
    routes.push((&direct_client, "https://ghfast.top/"));
    routes.push((&direct_client, "https://gh-proxy.com/"));
    routes.push((&direct_client, ""));

    const VERSION_TARGET: &str =
        "https://github.com/MetaCubeX/mihomo/releases/latest/download/version.txt";

    let mut tag: Option<String> = None;
    let mut ver_errors = Vec::new();
    for (client, prefix) in &routes {
        let url = format!("{prefix}{VERSION_TARGET}");
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(txt) = resp.text().await {
                    let trimmed = txt.trim().to_string();
                    if trimmed.starts_with('v') && trimmed.len() <= 32 && !trimmed.contains('<') {
                        tag = Some(trimmed);
                        break;
                    }
                    ver_errors.push(format!("{url}: 版本格式异常"));
                }
            }
            Ok(resp) => ver_errors.push(format!("{url}: HTTP {}", resp.status())),
            Err(e) => ver_errors.push(format!("{url}: {e}")),
        }
    }

    let tag = tag.ok_or_else(|| {
        format!(
            "获取最新 mihomo 版本号失败（可在设置手动指定本地 mihomo.exe）：{}",
            ver_errors.join("; ")
        )
    })?;

    let asset_names = [
        format!("mihomo-windows-amd64-compatible-{tag}.zip"),
        format!("mihomo-windows-amd64-v1-{tag}.zip"),
        format!("mihomo-windows-amd64-{tag}.zip"),
    ];

    let mut dl_errors = Vec::new();
    for (client, prefix) in &routes {
        for asset_name in &asset_names {
            let url = format!(
                "{prefix}https://github.com/MetaCubeX/mihomo/releases/download/{tag}/{asset_name}"
            );
            match client.get(&url).send().await {
                Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                    Ok(bytes) => match extract_mihomo_exe_from_zip(&bytes) {
                        Ok(exe_bytes) => return Ok((tag, exe_bytes)),
                        Err(e) => dl_errors.push(format!("{url}: {e}")),
                    },
                    Err(e) => dl_errors.push(format!("{url}: 读取响应失败 ({e})")),
                },
                Ok(resp) => {
                    let status = resp.status();
                    dl_errors.push(format!("{url}: HTTP {status}"));
                    if status != reqwest::StatusCode::NOT_FOUND {
                        break;
                    }
                }
                Err(e) => {
                    dl_errors.push(format!("{url}: {e}"));
                    break;
                }
            }
        }
    }

    Err(format!(
        "下载 mihomo 内核失败（可在「安全设置」指定已有的 mihomo.exe）：{}",
        dl_errors.join("; ")
    ))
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

    let _ = fs::remove_file(target_path.with_extension("tmp"));
    Err(format!(
        "更新写入 mihomo.exe 失败（可能仍被系统或安全软件占用）：{last_err}"
    ))
}
