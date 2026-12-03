use serde::Deserialize;

use crate::models::AppUpdateInfo;

pub const REPO_OWNER: &str = "gao812578661-web";
pub const REPO_NAME: &str = "ClearLink";
pub const RELEASES_PAGE: &str = "https://github.com/gao812578661-web/ClearLink/releases";

#[derive(Deserialize)]
struct GithubReleaseAsset {
    name: String,
    browser_download_url: String,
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
        .or_else(|| {
            assets
                .iter()
                .find(|a| a.name.to_ascii_lowercase().ends_with(".exe"))
        })
        .map(|a| (a.name.as_str(), a.browser_download_url.as_str()))
}

pub fn is_allowed_official_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace() || c == '"' || c == '\'') {
        return false;
    }
    trimmed == RELEASES_PAGE || trimmed.starts_with(&format!("{RELEASES_PAGE}/"))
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
                        return Ok(AppUpdateInfo {
                            current_version: current.to_string(),
                            latest_version: Some(latest_clean.clone()),
                            has_update,
                            published_at: None,
                            notes: if has_update {
                                "（GitHub API 触发匿名限流，已通过官方发布页检测到新版本，请打开发布页查看更新日志与下载）".to_string()
                            } else {
                                String::new()
                            },
                            release_url: final_url,
                            portable_download_url: None,
                            portable_asset_name: None,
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
    }
}
