use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use serde::Deserialize;

use crate::core::config::{app_data_dir, atomic_write_bytes};
use crate::core::mihomo::{
    is_valid_sha256_hex, parse_checksum_text_for_asset, parse_digest_sha256, sha256_hex,
};
use crate::models::AppUpdateInfo;

pub const REPO_OWNER: &str = "gao812578661-web";
pub const REPO_NAME: &str = "ClearLink";
pub const RELEASES_PAGE: &str = "https://github.com/gao812578661-web/ClearLink/releases";

#[derive(Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GithubReleaseAsset>,
}

pub fn parse_stable_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw
        .trim()
        .trim_start_matches('v')
        .trim_start_matches('V');
    if trimmed.is_empty() || trimmed.contains('-') || trimmed.contains('+') {
        return None;
    }
    let mut parts = trimmed.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_stable_version(current: &str, candidate: &str) -> bool {
    match (parse_stable_semver(current), parse_stable_semver(candidate)) {
        (Some(cur), Some(cand)) => cand > cur,
        _ => false,
    }
}

fn normalize_version_display(raw: &str) -> String {
    match parse_stable_semver(raw) {
        Some((maj, min, pat)) => format!("{maj}.{min}.{pat}"),
        None => raw.trim().trim_start_matches(['v', 'V']).to_string(),
    }
}

fn pick_portable_asset(assets: &[GithubReleaseAsset]) -> Option<(&str, &str)> {
    pick_zip_portable_asset(assets)
        .map(|a| (a.name.as_str(), a.browser_download_url.as_str()))
}

pub fn is_allowed_official_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '\'' || c == '\\')
    {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    if trimmed.contains("..") || low.contains("%2e") {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(trimmed) else {
        return false;
    };
    if parsed.scheme() != "https" || parsed.host_str() != Some("github.com") {
        return false;
    }
    let base_path = format!("/{REPO_OWNER}/{REPO_NAME}/releases");
    let path = parsed.path();
    path == base_path || path.starts_with(&format!("{base_path}/"))
}

fn build_update_info_from_release(current: &str, rel: &GithubRelease) -> AppUpdateInfo {
    let latest_clean = normalize_version_display(&rel.tag_name);
    let has_update = is_newer_stable_version(current, &rel.tag_name);
    let (asset_name, download_url) = match pick_portable_asset(&rel.assets) {
        Some((name, url)) => (Some(name.to_string()), Some(url.to_string())),
        None => (None, None),
    };
    let release_url = rel
        .html_url
        .clone()
        .filter(|u| is_allowed_official_url(u))
        .unwrap_or_else(|| format!("{RELEASES_PAGE}/tag/{}", rel.tag_name.trim()));

    let message = if has_update {
        format!("发现新稳定版 v{latest_clean}")
    } else {
        format!("当前已是最新稳定版 v{current}")
    };

    AppUpdateInfo {
        current_version: current.to_string(),
        latest_version: Some(latest_clean),
        has_update,
        published_at: rel.published_at.clone(),
        notes: rel.body.clone().unwrap_or_default().trim().to_string(),
        release_url,
        portable_download_url: download_url,
        portable_asset_name: asset_name,
        message,
    }
}

pub fn parse_portable_asset_from_expanded_html(
    html: &str,
    tag: &str,
) -> Option<(String, String, String)> {
    let prefix = format!("/{REPO_OWNER}/{REPO_NAME}/releases/download/{tag}/");
    let mut best_fallback: Option<(String, String, String)> = None;
    let mut search_from = 0usize;

    while let Some(rel_pos) = html[search_from..].find(&prefix) {
        let link_start = search_from + rel_pos;
        let name_start = link_start + prefix.len();
        let name_end_rel = html[name_start..]
            .find(|c: char| matches!(c, '"' | '\'' | '?' | '#' | '<' | ' ' | '\n' | '\r' | '\t'))
            .unwrap_or(html.len() - name_start);
        let asset_name = &html[name_start..name_start + name_end_rel];
        search_from = name_start + name_end_rel;

        if asset_name.is_empty() || !asset_name.to_ascii_lowercase().ends_with(".zip") {
            continue;
        }

        let next_link_end = html[search_from..]
            .find(&prefix)
            .map(|rel| search_from + rel)
            .unwrap_or(html.len());
        let raw_win_end = link_start.saturating_add(1800).min(next_link_end);
        let win_end = crate::core::mihomo::floor_char_boundary(html, raw_win_end);
        if win_end <= link_start {
            continue;
        }
        let slice = &html[link_start..win_end];
        let Some(sha_pos) = slice.find("sha256:") else {
            continue;
        };
        let hex_start = sha_pos + 7;
        let hex_end = hex_start + 64;
        if hex_end > slice.len() || !slice.is_char_boundary(hex_end) {
            continue;
        }
        let candidate_hex = &slice[hex_start..hex_end];
        if !is_valid_sha256_hex(candidate_hex) {
            continue;
        }

        let dl_url = format!("{RELEASES_PAGE}/download/{tag}/{asset_name}");
        let tuple = (
            asset_name.to_string(),
            dl_url,
            candidate_hex.to_ascii_lowercase(),
        );
        if asset_name.to_ascii_lowercase().contains("portable") {
            return Some(tuple);
        }
        if best_fallback.is_none() {
            best_fallback = Some(tuple);
        }
    }

    best_fallback
}

async fn fallback_check_via_latest_redirect(
    clients: &[&reqwest::Client],
    current: &str,
) -> Result<AppUpdateInfo, String> {
    let latest_url = format!("{RELEASES_PAGE}/latest");
    let mut errs = Vec::new();

    for client in clients {
        match client.get(&latest_url).send().await {
            Ok(resp) => {
                let status = resp.status();
                let final_url = resp.url().to_string();
                if status == reqwest::StatusCode::NOT_FOUND {
                    return Ok(AppUpdateInfo {
                        current_version: current.to_string(),
                        latest_version: None,
                        has_update: false,
                        published_at: None,
                        notes: String::new(),
                        release_url: RELEASES_PAGE.to_string(),
                        portable_download_url: None,
                        portable_asset_name: None,
                        message: "当前尚未发布公开稳定版本".to_string(),
                    });
                }
                if !status.is_success() {
                    errs.push(format!("GitHub 发布页 HTTP {status}"));
                    continue;
                }
                if let Some((_, tag_part)) = final_url.split_once("/releases/tag/") {
                    let tag = tag_part
                        .split(['?', '#', '/'])
                        .next()
                        .unwrap_or("")
                        .trim();
                    if let Some((maj, min, pat)) = parse_stable_semver(tag) {
                        let latest_clean = format!("{maj}.{min}.{pat}");
                        let has_update = is_newer_stable_version(current, tag);
                        let (portable_asset_name, portable_download_url) = if has_update {
                            let exp_url = format!("{RELEASES_PAGE}/expanded_assets/{tag}");
                            if let Ok(exp_resp) = client.get(&exp_url).send().await {
                                if exp_resp.status().is_success() {
                                    if let Ok(html) = exp_resp.text().await {
                                        match parse_portable_asset_from_expanded_html(&html, tag) {
                                            Some((name, url, _)) => (Some(name), Some(url)),
                                            None => (None, None),
                                        }
                                    } else {
                                        (None, None)
                                    }
                                } else {
                                    (None, None)
                                }
                            } else {
                                (None, None)
                            }
                        } else {
                            (None, None)
                        };
                        return Ok(AppUpdateInfo {
                            current_version: current.to_string(),
                            latest_version: Some(latest_clean.clone()),
                            has_update,
                            published_at: None,
                            notes: if has_update {
                                "（GitHub API 触发匿名限流，已通过官方发布页检测到新版本，支持直接一键升级或打开发布页）".to_string()
                            } else {
                                String::new()
                            },
                            release_url: final_url,
                            portable_download_url,
                            portable_asset_name,
                            message: if has_update {
                                format!("发现新稳定版 v{latest_clean}")
                            } else {
                                format!("当前已是最新稳定版 v{current}")
                            },
                        });
                    }
                    return Ok(AppUpdateInfo {
                        current_version: current.to_string(),
                        latest_version: None,
                        has_update: false,
                        published_at: None,
                        notes: String::new(),
                        release_url: RELEASES_PAGE.to_string(),
                        portable_download_url: None,
                        portable_asset_name: None,
                        message: "当前尚未发布公开稳定版本".to_string(),
                    });
                }
                return Ok(AppUpdateInfo {
                    current_version: current.to_string(),
                    latest_version: None,
                    has_update: false,
                    published_at: None,
                    notes: String::new(),
                    release_url: RELEASES_PAGE.to_string(),
                    portable_download_url: None,
                    portable_asset_name: None,
                    message: "当前尚未发布公开稳定版本".to_string(),
                });
            }
            Err(e) => errs.push(format!("请求官方发布页失败: {e}")),
        }
    }

    Err(errs.join("; "))
}

pub async fn check_app_update(proxy_port: Option<u16>) -> Result<AppUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION");

    let direct_client = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(15))
        .user_agent(format!("ClearLink/{current}"))
        .build()
        .map_err(|e| e.to_string())?;

    let proxied_client = proxy_port.and_then(|port| {
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .ok()
            .and_then(|proxy| {
                reqwest::Client::builder()
                    .proxy(proxy)
                    .timeout(std::time::Duration::from_secs(15))
                    .user_agent(format!("ClearLink/{current}"))
                    .build()
                    .ok()
            })
    });

    let mut clients: Vec<&reqwest::Client> = Vec::with_capacity(2);
    if let Some(ref pc) = proxied_client {
        clients.push(pc);
    }
    clients.push(&direct_client);

    let latest_api_url =
        format!("https://api.github.com/repos/{REPO_OWNER}/{REPO_NAME}/releases/latest");
    let list_api_url =
        format!("https://api.github.com/repos/{REPO_OWNER}/{REPO_NAME}/releases?per_page=30");
    let mut api_errors = Vec::new();

    for client in &clients {
        match client
            .get(&latest_api_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.json::<GithubRelease>().await {
                Ok(rel)
                    if !rel.draft
                        && !rel.prerelease
                        && parse_stable_semver(&rel.tag_name).is_some() =>
                {
                    return Ok(build_update_info_from_release(current, &rel));
                }
                Ok(_) => {}
                Err(e) => api_errors.push(format!("解析最新 Release 元数据失败: {e}")),
            },
            Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => {}
            Ok(resp) => api_errors.push(format!("GitHub Latest API HTTP {}", resp.status())),
            Err(e) => api_errors.push(format!("GitHub Latest API 请求失败: {e}")),
        }

        match client
            .get(&list_api_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => match resp.json::<Vec<GithubRelease>>().await
            {
                Ok(releases) => {
                    let best_stable = releases
                        .iter()
                        .filter(|r| {
                            !r.draft && !r.prerelease && parse_stable_semver(&r.tag_name).is_some()
                        })
                        .max_by_key(|r| parse_stable_semver(&r.tag_name).unwrap_or((0, 0, 0)));

                    return match best_stable {
                        Some(rel) => Ok(build_update_info_from_release(current, rel)),
                        None => Ok(AppUpdateInfo {
                            current_version: current.to_string(),
                            latest_version: None,
                            has_update: false,
                            published_at: None,
                            notes: String::new(),
                            release_url: RELEASES_PAGE.to_string(),
                            portable_download_url: None,
                            portable_asset_name: None,
                            message: "当前尚未发布公开稳定版本".to_string(),
                        }),
                    };
                }
                Err(e) => api_errors.push(format!("解析更新元数据失败: {e}")),
            },
            Ok(resp) if resp.status() == reqwest::StatusCode::NOT_FOUND => {
                return Ok(AppUpdateInfo {
                    current_version: current.to_string(),
                    latest_version: None,
                    has_update: false,
                    published_at: None,
                    notes: String::new(),
                    release_url: RELEASES_PAGE.to_string(),
                    portable_download_url: None,
                    portable_asset_name: None,
                    message: "当前尚未发布公开稳定版本".to_string(),
                });
            }
            Ok(resp) => api_errors.push(format!("GitHub API HTTP {}", resp.status())),
            Err(e) => api_errors.push(format!("GitHub API 请求失败: {e}")),
        }
    }

    if let Ok(info) = fallback_check_via_latest_redirect(&clients, current).await {
        return Ok(info);
    }

    Err(format!("检查更新失败：{}", api_errors.join("; ")))
}

pub fn open_official_url(url: &str) -> Result<(), String> {
    let trimmed = url.trim();
    if !is_allowed_official_url(trimmed) {
        return Err("仅允许打开 ClearLink 官方 GitHub 发布链接".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use std::ptr::{null, null_mut};

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut core::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(trimmed).encode_wide().chain(Some(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                null(),
                null(),
                1,
            )
        };
        if res <= 32 {
            return Err("无法调用默认浏览器打开页面".to_string());
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = trimmed;
    }

    Ok(())
}

pub struct PreparedPortableUpdate {
    pub version: String,
    pub target_exe: PathBuf,
    pub staged_exe: PathBuf,
    pub backup_exe: PathBuf,
}

fn build_official_clients(
    current: &str,
    proxy_port: Option<u16>,
) -> Result<Vec<reqwest::Client>, String> {
    let direct_client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(180))
        .user_agent(format!("ClearLink/{current}"))
        .build()
        .map_err(|e| e.to_string())?;

    let proxied_client = proxy_port.and_then(|port| {
        reqwest::Proxy::all(format!("http://127.0.0.1:{port}"))
            .ok()
            .and_then(|proxy| {
                reqwest::Client::builder()
                    .proxy(proxy)
                    .connect_timeout(std::time::Duration::from_secs(15))
                    .timeout(std::time::Duration::from_secs(180))
                    .user_agent(format!("ClearLink/{current}"))
                    .build()
                    .ok()
            })
    });

    let mut clients = Vec::with_capacity(2);
    if let Some(pc) = proxied_client {
        clients.push(pc);
    }
    clients.push(direct_client);
    Ok(clients)
}

fn ensure_dir_writable(dir: &Path) -> Result<(), String> {
    let probe = dir.join(format!(
        ".clearlink_write_probe_{}_{}.tmp",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let res = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .map(|_| ())
        .map_err(|e| format!("程序目录无写入权限（请将便携版放在可写目录或以管理员身份运行）: {e}"));
    let _ = fs::remove_file(&probe);
    res
}

fn extract_app_exe_from_zip(bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.len() < 1024 {
        return Err(format!("更新压缩包体积异常过小 ({}B)", bytes.len()));
    }
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("便携包 ZIP 解压失败 ({e})"))?;

    let mut fallback_exe: Option<Vec<u8>> = None;
    for i in 0..archive.len() {
        let Ok(mut file) = archive.by_index(i) else {
            continue;
        };
        if file.is_dir() {
            continue;
        }
        let name_low = file.name().to_ascii_lowercase();
        if !name_low.ends_with(".exe") {
            continue;
        }
        let file_name = Path::new(&name_low)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("");
        if file_name == "mihomo.exe" {
            continue;
        }

        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() || buf.len() < 1024 * 1024 || !buf.starts_with(b"MZ")
        {
            continue;
        }

        if file_name == "shadowrocket.exe" || file_name == "clearlink.exe" {
            return Ok(buf);
        }
        if fallback_exe.is_none() {
            fallback_exe = Some(buf);
        }
    }

    fallback_exe.ok_or_else(|| "便携包中未找到有效的 Shadowrocket.exe 主程序".to_string())
}

fn pick_zip_portable_asset(assets: &[GithubReleaseAsset]) -> Option<&GithubReleaseAsset> {
    assets
        .iter()
        .find(|a| {
            let low = a.name.to_ascii_lowercase();
            low.contains("portable") && low.ends_with(".zip")
        })
        .or_else(|| {
            assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with(".zip"))
        })
}

async fn resolve_sha256_from_release_assets(
    clients: &[reqwest::Client],
    rel: &GithubRelease,
    asset: &GithubReleaseAsset,
) -> Option<String> {
    if let Some(hex) = parse_digest_sha256(asset.digest.as_deref()) {
        return Some(hex);
    }

    let checksum_assets: Vec<&GithubReleaseAsset> = rel
        .assets
        .iter()
        .filter(|a| {
            let low = a.name.to_ascii_lowercase();
            a.name == format!("{}.sha256", asset.name)
                || low.contains("sha256")
                || low.contains("checksum")
        })
        .collect();

    for c_asset in checksum_assets {
        for client in clients {
            if let Ok(resp) = client.get(&c_asset.browser_download_url).send().await {
                if resp.status().is_success() {
                    if let Ok(txt) = resp.text().await {
                        if let Some(hex) = parse_checksum_text_for_asset(&txt, &asset.name) {
                            return Some(hex);
                        }
                    }
                }
            }
        }
    }

    // Also parse sha256 from release notes if provided as `<64-hex>` near asset name
    if let Some(ref body) = rel.body {
        for line in body.lines() {
            if line.contains(&asset.name) {
                for tok in line.split(|c: char| !c.is_ascii_hexdigit()) {
                    if is_valid_sha256_hex(tok) {
                        return Some(tok.to_ascii_lowercase());
                    }
                }
            }
        }
    }

    None
}

async fn resolve_portable_via_expanded_assets(
    clients: &[reqwest::Client],
    current: &str,
) -> Result<(String, String, String), String> {
    let latest_url = format!("{RELEASES_PAGE}/latest");
    let mut errs = Vec::new();

    for client in clients {
        match client.get(&latest_url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let final_url = resp.url().to_string();
                let Some((_, tag_part)) = final_url.split_once("/releases/tag/") else {
                    return Err("当前尚未发布公开稳定版本".to_string());
                };
                let tag = tag_part
                    .split(['?', '#', '/'])
                    .next()
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let Some((maj, min, pat)) = parse_stable_semver(&tag) else {
                    return Err("当前尚未发布公开稳定版本".to_string());
                };
                if !is_newer_stable_version(current, &tag) {
                    return Err(format!("当前已是最新稳定版 v{current}"));
                }

                let expanded_url = format!("{RELEASES_PAGE}/expanded_assets/{tag}");
                if let Ok(exp_resp) = client.get(&expanded_url).send().await {
                    if exp_resp.status().is_success() {
                        if let Ok(html) = exp_resp.text().await {
                            if let Some((_name, dl_url, hex)) =
                                parse_portable_asset_from_expanded_html(&html, &tag)
                            {
                                return Ok((format!("{maj}.{min}.{pat}"), dl_url, hex));
                            }
                        }
                    }
                }
                errs.push(format!("官方 Release {tag} 页面缺少便携包或 SHA-256 摘要"));
            }
            Ok(resp) => errs.push(format!("GitHub 发布页 HTTP {}", resp.status())),
            Err(e) => errs.push(format!("请求官方发布页失败: {e}")),
        }
    }

    Err(errs.join("; "))
}

async fn resolve_latest_portable_release(
    clients: &[reqwest::Client],
    current: &str,
) -> Result<(String, String, String), String> {
    let latest_api_url =
        format!("https://api.github.com/repos/{REPO_OWNER}/{REPO_NAME}/releases/latest");
    let list_api_url =
        format!("https://api.github.com/repos/{REPO_OWNER}/{REPO_NAME}/releases?per_page=30");

    for client in clients {
        if let Ok(resp) = client
            .get(&latest_api_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(rel) = resp.json::<GithubRelease>().await {
                    if !rel.draft && !rel.prerelease && parse_stable_semver(&rel.tag_name).is_some()
                    {
                        if !is_newer_stable_version(current, &rel.tag_name) {
                            return Err(format!("当前已是最新稳定版 v{current}"));
                        }
                        if let Some(asset) = pick_zip_portable_asset(&rel.assets) {
                            if let Some(sha) =
                                resolve_sha256_from_release_assets(clients, &rel, asset).await
                            {
                                return Ok((
                                    normalize_version_display(&rel.tag_name),
                                    asset.browser_download_url.clone(),
                                    sha,
                                ));
                            }
                            if let Ok(resolved) =
                                resolve_portable_via_expanded_assets(clients, current).await
                            {
                                return Ok(resolved);
                            }
                            return Err(format!(
                                "官方 Release {} 资产 {} 缺少 SHA-256 摘要，已拒绝自动升级",
                                rel.tag_name, asset.name
                            ));
                        }
                        return Err(format!(
                            "官方 Release {} 中未找到便携版 ZIP 附件",
                            rel.tag_name
                        ));
                    }
                }
            }
        }

        if let Ok(resp) = client
            .get(&list_api_url)
            .header("Accept", "application/vnd.github+json")
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(releases) = resp.json::<Vec<GithubRelease>>().await {
                    let best = releases
                        .iter()
                        .filter(|r| {
                            !r.draft && !r.prerelease && parse_stable_semver(&r.tag_name).is_some()
                        })
                        .max_by_key(|r| parse_stable_semver(&r.tag_name).unwrap_or((0, 0, 0)));
                    let Some(rel) = best else {
                        return Err("当前尚未发布公开稳定版本".to_string());
                    };
                    if !is_newer_stable_version(current, &rel.tag_name) {
                        return Err(format!("当前已是最新稳定版 v{current}"));
                    }
                    let Some(asset) = pick_zip_portable_asset(&rel.assets) else {
                        return Err(format!(
                            "官方 Release {} 中未找到便携版 ZIP 附件",
                            rel.tag_name
                        ));
                    };
                    let Some(sha) =
                        resolve_sha256_from_release_assets(clients, rel, asset).await
                    else {
                        if let Ok(resolved) =
                            resolve_portable_via_expanded_assets(clients, current).await
                        {
                            return Ok(resolved);
                        }
                        return Err(format!(
                            "官方 Release {} 资产 {} 缺少 SHA-256 摘要，已拒绝自动升级",
                            rel.tag_name, asset.name
                        ));
                    };
                    return Ok((
                        normalize_version_display(&rel.tag_name),
                        asset.browser_download_url.clone(),
                        sha,
                    ));
                }
            }
        }
    }

    resolve_portable_via_expanded_assets(clients, current).await
}

const BUNDLED_GEODATA_NAMES: &[&str] = &[
    "Country.mmdb",
    "geosite.dat",
    "geoip.dat",
    "geoip.metadb",
    "ASN.mmdb",
];

fn extract_geodata_from_zip(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let cursor = std::io::Cursor::new(bytes);
    let Ok(mut archive) = zip::ZipArchive::new(cursor) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for i in 0..archive.len() {
        let Ok(mut file) = archive.by_index(i) else {
            continue;
        };
        if file.is_dir() {
            continue;
        }
        let Some(entry_name) = Path::new(file.name()).file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(&canonical) = BUNDLED_GEODATA_NAMES
            .iter()
            .find(|n| n.eq_ignore_ascii_case(entry_name))
        else {
            continue;
        };

        let mut buf = Vec::new();
        if file.read_to_end(&mut buf).is_err() || buf.len() < 64 * 1024 {
            continue;
        }
        let prefix_len = buf.len().min(16);
        if buf[..prefix_len]
            .iter()
            .copied()
            .find(|b| !b.is_ascii_whitespace())
            == Some(b'<')
        {
            continue;
        }
        out.push((canonical.to_string(), buf));
    }
    out
}

fn sync_extracted_geodata(entries: &[(String, Vec<u8>)], exe_dir: &Path) {
    let data_dir = app_data_dir();
    let _ = fs::create_dir_all(&data_dir);

    for (name, data) in entries {
        for dir in [data_dir.as_path(), exe_dir] {
            let dst = dir.join(name);
            let need_write = match fs::metadata(&dst) {
                Ok(meta) => !meta.is_file() || meta.len() < 64 * 1024,
                Err(_) => true,
            };
            if need_write {
                let _ = atomic_write_bytes(&dst, data);
            }
        }
    }
}

pub async fn prepare_portable_update(
    proxy_port: Option<u16>,
) -> Result<PreparedPortableUpdate, String> {
    let current = env!("CARGO_PKG_VERSION");
    let target_exe =
        std::env::current_exe().map_err(|e| format!("无法定位当前程序路径: {e}"))?;
    let exe_dir = target_exe
        .parent()
        .ok_or_else(|| "无法获取当前程序所在目录".to_string())?;
    ensure_dir_writable(exe_dir)?;

    let clients = build_official_clients(current, proxy_port)?;
    let (version, dl_url, expected_sha256) =
        resolve_latest_portable_release(&clients, current).await?;

    if !is_allowed_official_url(&dl_url) {
        return Err("更新下载地址不属于 ClearLink 官方 Release，已中止升级".to_string());
    }

    let mut routes: Vec<(&reqwest::Client, &str)> = Vec::with_capacity(4);
    if proxy_port.is_some() && clients.len() >= 2 {
        routes.push((&clients[0], ""));
        routes.push((&clients[1], "https://ghfast.top/"));
        routes.push((&clients[1], "https://gh-proxy.com/"));
        routes.push((&clients[1], ""));
    } else if let Some(direct) = clients.last() {
        routes.push((direct, "https://ghfast.top/"));
        routes.push((direct, "https://gh-proxy.com/"));
        routes.push((direct, ""));
    }

    let mut dl_errors = Vec::new();
    let mut verified_exe: Option<Vec<u8>> = None;
    let mut geodata_entries: Vec<(String, Vec<u8>)> = Vec::new();

    for (client, prefix) in routes {
        let req_url = format!("{prefix}{dl_url}");
        match client.get(&req_url).send().await {
            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                Ok(bytes) => {
                    let actual_sha = sha256_hex(&bytes);
                    if !actual_sha.eq_ignore_ascii_case(&expected_sha256) {
                        dl_errors.push(format!(
                            "{req_url}: SHA-256 校验失败（预期 {expected_sha256}，实际 {actual_sha}）"
                        ));
                        continue;
                    }
                    match extract_app_exe_from_zip(&bytes) {
                        Ok(exe_bytes) => {
                            geodata_entries = extract_geodata_from_zip(&bytes);
                            verified_exe = Some(exe_bytes);
                            break;
                        }
                        Err(e) => dl_errors.push(format!("{req_url}: {e}")),
                    }
                }
                Err(e) => dl_errors.push(format!("{req_url}: 读取下载内容失败: {e}")),
            },
            Ok(resp) => dl_errors.push(format!("{req_url}: 下载失败 HTTP {}", resp.status())),
            Err(e) => dl_errors.push(format!("{req_url}: 下载请求异常: {e}")),
        }
    }

    let exe_bytes = verified_exe
        .ok_or_else(|| format!("下载或校验便携更新包失败：{}", dl_errors.join("; ")))?;

    let file_name = target_exe
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Shadowrocket.exe");
    let staged_exe = exe_dir.join(format!("{file_name}.new"));
    let backup_exe = exe_dir.join(format!("{file_name}.bak"));

    atomic_write_bytes(&staged_exe, &exe_bytes)?;
    if !geodata_entries.is_empty() {
        sync_extracted_geodata(&geodata_entries, exe_dir);
    }

    Ok(PreparedPortableUpdate {
        version,
        target_exe,
        staged_exe,
        backup_exe,
    })
}

pub fn cleanup_staged_update(prepared: &PreparedPortableUpdate) {
    if prepared.staged_exe.exists() {
        let _ = fs::remove_file(&prepared.staged_exe);
    }
}

pub fn update_ok_marker_path() -> PathBuf {
    app_data_dir().join(".update_ok")
}

pub fn mark_startup_healthy_and_cleanup() {
    let marker = update_ok_marker_path();
    let _ = atomic_write_bytes(&marker, b"ok");
    if let Ok(exe) = std::env::current_exe() {
        if let (Some(dir), Some(name)) = (exe.parent(), exe.file_name().and_then(|n| n.to_str())) {
            let bak = dir.join(format!("{name}.bak"));
            if let Ok(meta) = fs::metadata(&bak) {
                if let Ok(modified) = meta.modified() {
                    if modified.elapsed().unwrap_or_default() > std::time::Duration::from_secs(120)
                    {
                        let _ = fs::remove_file(&bak);
                    }
                }
            }
            let staged = dir.join(format!("{name}.new"));
            if let Ok(meta) = fs::metadata(&staged) {
                if let Ok(modified) = meta.modified() {
                    if modified.elapsed().unwrap_or_default() > std::time::Duration::from_secs(120)
                    {
                        let _ = fs::remove_file(&staged);
                    }
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn powershell_bin() -> PathBuf {
    if let Ok(root) = std::env::var("SystemRoot") {
        let p = PathBuf::from(root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if p.is_file() {
            return p;
        }
    }
    PathBuf::from("powershell.exe")
}

pub fn spawn_portable_updater_helper(prepared: &PreparedPortableUpdate) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let script_path = std::env::temp_dir().join(format!(
            "clearlink_updater_{}_{}.ps1",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));

        let script_body = r#"$ErrorActionPreference = 'Stop'
$oldPid = [int]$env:CL_OLD_PID
$target = $env:CL_TARGET_EXE
$staged = $env:CL_STAGED_EXE
$backup = $env:CL_BACKUP_EXE
$marker = $env:CL_OK_MARKER
$workDir = Split-Path -Parent $target

try {
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline) {
        if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 200
    }
    if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {
        Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
        Start-Sleep -Milliseconds 300
    }

    if (Test-Path -LiteralPath $marker) {
        Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
    }

    $backedUp = $false
    for ($b = 0; $b -lt 15; $b++) {
        try {
            Copy-Item -LiteralPath $target -Destination $backup -Force
            $backedUp = $true
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if (-not $backedUp) {
        if (Test-Path -LiteralPath $staged) {
            Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
        }
        Start-Process -FilePath $target -WorkingDirectory $workDir | Out-Null
        exit 1
    }

    $replaced = $false
    for ($i = 0; $i -lt 15; $i++) {
        try {
            Move-Item -LiteralPath $staged -Destination $target -Force
            $replaced = $true
            break
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if (-not $replaced) {
        if (Test-Path -LiteralPath $backup) {
            Copy-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue
        }
        Start-Process -FilePath $target -WorkingDirectory $workDir | Out-Null
        exit 1
    }

    $proc = $null
    $healthy = $false
    try {
        $proc = Start-Process -FilePath $target -WorkingDirectory $workDir -PassThru
        $startDeadline = (Get-Date).AddSeconds(12)
        while ((Get-Date) -lt $startDeadline) {
            if (Test-Path -LiteralPath $marker) {
                if ($proc -and -not $proc.HasExited) {
                    $healthy = $true
                    break
                }
            }
            if ($proc -and $proc.HasExited) { break }
            Start-Sleep -Milliseconds 250
        }
    } catch {
        $healthy = $false
    }

    if ($healthy) {
        if (Test-Path -LiteralPath $backup) {
            Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $staged) {
            Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $marker) {
            Remove-Item -LiteralPath $marker -Force -ErrorAction SilentlyContinue
        }
    } else {
        if ($proc -and -not $proc.HasExited) {
            Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
            $killDeadline = (Get-Date).AddSeconds(5)
            while ((Get-Date) -lt $killDeadline) {
                if ($proc.HasExited -or -not (Get-Process -Id $proc.Id -ErrorAction SilentlyContinue)) { break }
                Start-Sleep -Milliseconds 150
            }
        }
        if (Test-Path -LiteralPath $backup) {
            $restored = $false
            for ($j = 0; $j -lt 15; $j++) {
                try {
                    Copy-Item -LiteralPath $backup -Destination $target -Force
                    $restored = $true
                    break
                } catch {
                    Start-Sleep -Milliseconds 250
                }
            }
            if ($restored) {
                Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
                Start-Process -FilePath $target -WorkingDirectory $workDir | Out-Null
            }
        }
        exit 1
    }
} finally {
    Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
"#;

        fs::write(&script_path, script_body.as_bytes())
            .map_err(|e| format!("创建更新辅助脚本失败: {e}"))?;

        let mut cmd = Command::new(powershell_bin());
        cmd.args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .env("CL_OLD_PID", std::process::id().to_string())
        .env("CL_TARGET_EXE", &prepared.target_exe)
        .env("CL_STAGED_EXE", &prepared.staged_exe)
        .env("CL_BACKUP_EXE", &prepared.backup_exe)
        .env("CL_OK_MARKER", update_ok_marker_path())
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

        if let Err(e) = cmd.spawn() {
            let _ = fs::remove_file(&script_path);
            return Err(format!("启动更新辅助进程失败: {e}"));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = prepared;
        return Err("当前平台暂不支持便携版自动替换".to_string());
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_stable_semver() {
        assert_eq!(parse_stable_semver("v0.1.0"), Some((0, 1, 0)));
        assert_eq!(parse_stable_semver("0.2.15"), Some((0, 2, 15)));
        assert_eq!(parse_stable_semver("V1.0.0"), Some((1, 0, 0)));
        assert_eq!(parse_stable_semver("v0.2.0-beta.1"), None);
        assert_eq!(parse_stable_semver("0.2.0-rc.1"), None);
        assert_eq!(parse_stable_semver("0.2.0+build1"), None);
        assert_eq!(parse_stable_semver("0.2"), None);
        assert_eq!(parse_stable_semver("invalid"), None);
    }

    #[test]
    fn test_is_newer_stable_version() {
        assert!(is_newer_stable_version("0.1.0", "v0.1.1"));
        assert!(is_newer_stable_version("0.1.0", "v0.2.0"));
        assert!(!is_newer_stable_version("0.1.0", "v0.1.0"));
        assert!(!is_newer_stable_version("0.1.0", "v0.0.9"));
        assert!(!is_newer_stable_version("0.1.0", "v1.0.0-alpha.1"));
    }

    #[test]
    fn test_is_allowed_official_url() {
        assert!(is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases"
        ));
        assert!(is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases/tag/v1.0.0"
        ));
        assert!(is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases/download/v1.0.0/Shadowrocket.zip"
        ));
        assert!(!is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink-fake/releases"
        ));
        assert!(!is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink"
        ));
        assert!(!is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases/tag/v1.0.0\"evil"
        ));
        assert!(!is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases/../../../other/repo"
        ));
        assert!(!is_allowed_official_url(
            "https://github.com/gao812578661-web/ClearLink/releases/%2e%2e/other"
        ));
    }

    #[test]
    fn test_extract_app_exe_from_zip() {
        use std::io::Write;

        let mut buf = Vec::new();
        {
            let cursor = std::io::Cursor::new(&mut buf);
            let mut zip_writer = zip::ZipWriter::new(cursor);
            let opts = zip::write::SimpleFileOptions::default();

            zip_writer.start_file("Shadowrocket/mihomo.exe", opts).unwrap();
            let mut mihomo_dummy = vec![0u8; 1024 * 1024 + 16];
            mihomo_dummy[0..2].copy_from_slice(b"MZ");
            zip_writer.write_all(&mihomo_dummy).unwrap();

            zip_writer.start_file("Shadowrocket/Shadowrocket.exe", opts).unwrap();
            let mut app_dummy = vec![1u8; 1024 * 1024 + 32];
            app_dummy[0..2].copy_from_slice(b"MZ");
            zip_writer.write_all(&app_dummy).unwrap();
            zip_writer.finish().unwrap();
        }

        let extracted = extract_app_exe_from_zip(&buf).unwrap();
        assert_eq!(extracted.len(), 1024 * 1024 + 32);
        assert!(extracted.starts_with(b"MZ"));
        assert!(extract_app_exe_from_zip(b"too small").is_err());
    }

    #[test]
    fn test_extract_geodata_from_zip() {
        use std::io::Write;

        let mut buf = Vec::new();
        {
            let cursor = std::io::Cursor::new(&mut buf);
            let mut zip_writer = zip::ZipWriter::new(cursor);
            let opts = zip::write::SimpleFileOptions::default();

            let mut geosite = vec![0x42u8; 70 * 1024];
            geosite[0..4].copy_from_slice(b"GEOS");
            zip_writer.start_file("geosite.dat", opts).unwrap();
            zip_writer.write_all(&geosite).unwrap();

            zip_writer.start_file("nested/Country.mmdb", opts).unwrap();
            let country = vec![0x55u8; 80 * 1024];
            zip_writer.write_all(&country).unwrap();

            // Too small should be ignored
            zip_writer.start_file("geoip.dat", opts).unwrap();
            zip_writer.write_all(b"tiny").unwrap();

            // HTML error page should be ignored
            let mut html = b"<html>error</html>".to_vec();
            html.resize(70 * 1024, b' ');
            zip_writer.start_file("ASN.mmdb", opts).unwrap();
            zip_writer.write_all(&html).unwrap();

            // Unrelated file should be ignored
            zip_writer.start_file("README.txt", opts).unwrap();
            zip_writer.write_all(&vec![b'a'; 70 * 1024]).unwrap();

            zip_writer.finish().unwrap();
        }

        let entries = extract_geodata_from_zip(&buf);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].0, "geosite.dat");
        assert_eq!(entries[0].1.len(), 70 * 1024);
        assert_eq!(entries[1].0, "Country.mmdb");
        assert_eq!(entries[1].1.len(), 80 * 1024);
    }

    #[test]
    fn test_parse_portable_asset_from_expanded_html() {
        let html = r#"
          <a href="/gao812578661-web/ClearLink/releases/download/v1.0.0/ClearLink-v1.0.0-windows-x64-portable.zip" rel="nofollow">
          <span>ClearLink-v1.0.0-windows-x64-portable.zip</span></a>
          <span class="Truncate-text">sha256:a57e4acaf52c22851b2af4fbee7d7f9b0a675f5423e8aa46b30c06c510013493</span>
        "#;
        let (name, url, hex) = parse_portable_asset_from_expanded_html(html, "v1.0.0").unwrap();
        assert_eq!(name, "ClearLink-v1.0.0-windows-x64-portable.zip");
        assert_eq!(
            url,
            "https://github.com/gao812578661-web/ClearLink/releases/download/v1.0.0/ClearLink-v1.0.0-windows-x64-portable.zip"
        );
        assert_eq!(
            hex,
            "a57e4acaf52c22851b2af4fbee7d7f9b0a675f5423e8aa46b30c06c510013493"
        );

        let multibyte = "中文".repeat(600);
        let html_no_cross = format!(
            r#"<a href="/gao812578661-web/ClearLink/releases/download/v1.0.0/first.zip"></a>{multibyte}
               <a href="/gao812578661-web/ClearLink/releases/download/v1.0.0/ClearLink-v1.0.0-windows-x64-portable.zip"></a>
               <span>sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb</span>"#
        );
        let (n2, _, h2) = parse_portable_asset_from_expanded_html(&html_no_cross, "v1.0.0").unwrap();
        assert_eq!(n2, "ClearLink-v1.0.0-windows-x64-portable.zip");
        assert_eq!(
            h2,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        );
    }

    #[test]
    #[ignore]
    fn test_live_v1_0_0_release_download_and_extract() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let clients = build_official_clients("0.9.9", None).unwrap();
            let (ver, dl_url, expected_sha) =
                resolve_portable_via_expanded_assets(&clients, "0.9.9")
                    .await
                    .expect("resolve live v1.0.0 release");
            assert_eq!(ver, "1.0.0");
            assert!(is_allowed_official_url(&dl_url));

            let bytes = clients[0]
                .get(&dl_url)
                .send()
                .await
                .unwrap()
                .bytes()
                .await
                .unwrap();
            let actual_sha = sha256_hex(&bytes);
            assert_eq!(actual_sha.to_ascii_lowercase(), expected_sha);

            let exe_bytes = extract_app_exe_from_zip(&bytes).unwrap();
            assert!(exe_bytes.len() > 1024 * 1024);
            assert!(exe_bytes.starts_with(b"MZ"));
            println!(
                "LIVE_E2E_OK version={} zip_bytes={} exe_bytes={} sha256={}",
                ver,
                bytes.len(),
                exe_bytes.len(),
                actual_sha
            );
        });
    }
}
