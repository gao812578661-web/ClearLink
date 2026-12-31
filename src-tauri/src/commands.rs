use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::core::{
    clash_api,
    config::{
        app_data_dir, atomic_write_bytes, clear_purity_history, load_sysproxy_backup,
        runtime_config_path, save_meta, save_purity_history, save_settings as persist_settings,
    },
    mihomo, profile, purity, sysproxy, system, updater,
};
use crate::models::{
    AppSettings, AppUpdateInfo, CoreStatus, GoogleNodeProbe, ProfileItem, ProxiesPayload,
    ProxyMode, PurityReport, QuickIpInfo, RuleItem,
};
use crate::state::AppState;

fn refresh_child_alive(inner: &mut crate::state::RuntimeInner) {
    if let Some(ref mut child) = inner.child {
        match child.try_wait() {
            Ok(Some(status)) => {
                inner.child = None;
                inner.controller_addr = None;
                inner.controller_secret = None;
                inner.sub_proxy_port = None;
                inner.core_version = None;
                inner.last_error = Some(format!("mihomo 内核意外退出 ({status})"));
                let _ = sysproxy::restore_system_proxy_if_owned(inner.settings.mixed_port);
            }
            Ok(None) => {}
            Err(e) => {
                inner.last_error = Some(format!("检测内核状态失败: {e}"));
            }
        }
    }
}

pub async fn check_core_exit_and_restore(state: &AppState) -> bool {
    let mut guard = state.inner.lock().await;
    let had_child = guard.child.is_some();
    refresh_child_alive(&mut guard);
    had_child && guard.child.is_none()
}

async fn probe_local_port_ready(port: u16) -> bool {
    let addr = format!("127.0.0.1:{port}");
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_millis(800),
            tokio::net::TcpStream::connect(&addr)
        )
        .await,
        Ok(Ok(_))
    )
}

pub fn build_status_from_inner(inner: &mut crate::state::RuntimeInner) -> CoreStatus {
    refresh_child_alive(inner);
    let core_installed = mihomo::resolve_core_path(&inner.settings).is_some();
    let running = inner.child.is_some();
    let active_profile_name = inner
        .meta
        .active_profile_id
        .as_ref()
        .and_then(|id| inner.meta.profiles.iter().find(|p| &p.id == id))
        .map(|p| p.name.clone());

    let sys_proxy_enabled = sysproxy::is_system_proxy_enabled(inner.settings.mixed_port);
    let backup = load_sysproxy_backup();
    let is_admin = system::is_elevated();
    let tun_enabled = running && inner.settings.enable_tun && is_admin;

    CoreStatus {
        running,
        core_installed,
        core_version: inner.core_version.clone(),
        controller_addr: inner.controller_addr.clone(),
        controller_secret: inner.controller_secret.clone(),
        mixed_port: inner.settings.mixed_port,
        sys_proxy_enabled,
        sys_proxy_backup_active: backup.active,
        tun_enabled,
        is_admin,
        auto_launch_mode: inner.auto_launch_mode.clone(),
        mode: inner.meta.mode.clone(),
        active_profile_id: inner.meta.active_profile_id.clone(),
        active_profile_name,
        doh_enabled: inner.settings.enable_doh_fakeip,
        last_error: inner.last_error.clone(),
    }
}

async fn stop_core_only_locked(state: &AppState) -> (CoreStatus, u16) {
    let (child_to_kill, mixed_port) = {
        let mut guard = state.inner.lock().await;
        guard.controller_addr = None;
        guard.controller_secret = None;
        guard.sub_proxy_port = None;
        guard.core_version = None;
        (guard.child.take(), guard.settings.mixed_port)
    };

    if let Some(mut child) = child_to_kill {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }

    let mut guard = state.inner.lock().await;
    (build_status_from_inner(&mut guard), mixed_port)
}

pub async fn stop_core_internal(state: &AppState) -> CoreStatus {
    let _core_guard = state.core_op_lock.lock().await;
    stop_core_internal_locked(state).await
}

async fn stop_core_internal_locked(state: &AppState) -> CoreStatus {
    let (_, mixed_port) = stop_core_only_locked(state).await;
    let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
    let mut guard = state.inner.lock().await;
    build_status_from_inner(&mut guard)
}

async fn start_core_once_locked(state: &AppState) -> Result<CoreStatus, String> {
    // Ensure old process is stopped first without clearing caller's system proxy intent prematurely
    let prev_suppress = state.suppress_exit_watcher.swap(true, Ordering::SeqCst);
    let _ = stop_core_only_locked(state).await;
    state.suppress_exit_watcher.store(prev_suppress, Ordering::SeqCst);

    let (settings, mode, active_id) = {
        let mut guard = state.inner.lock().await;
        guard.last_error = None;
        (
            guard.settings.clone(),
            guard.meta.mode.clone(),
            guard.meta.active_profile_id.clone(),
        )
    };

    let core_path = match mihomo::resolve_core_path(&settings) {
        Some(p) => p,
        None => {
            let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
            return Err("未检测到 mihomo 内核，请先点击「一键安装内核」或在设置中指定路径".to_string());
        }
    };

    let profile_id = match active_id {
        Some(id) => id,
        None => {
            let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
            return Err("尚未激活任何订阅配置，请先在「订阅配置」导入或激活配置".to_string());
        }
    };
    let profile_yaml = match profile::read_profile_content(&profile_id) {
        Ok(y) => y,
        Err(e) => {
            let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
            return Err(e);
        }
    };

    let port = mihomo::pick_free_controller_port();
    let sub_port = mihomo::pick_free_local_port(&[port, settings.mixed_port]);
    let addr = format!("127.0.0.1:{port}");
    let secret = mihomo::generate_random_secret();
    let is_admin = system::is_elevated();
    let tun_active = settings.enable_tun && is_admin;
    let runtime_yaml = match mihomo::build_runtime_yaml(
        &profile_yaml,
        &settings,
        &mode,
        &addr,
        &secret,
        tun_active,
        Some(sub_port),
    ) {
        Ok(y) => y,
        Err(e) => {
            let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
            return Err(e);
        }
    };

    let (mut runtime_yaml, geosite_degraded) =
        mihomo::prepare_runtime_yaml_geodata(&runtime_yaml, None).await;

    let mut last_err = String::new();
    for attempt in 0..2 {
        let (mut child, logs) = match mihomo::spawn_mihomo(&core_path, &runtime_yaml).await {
            Ok(v) => v,
            Err(e) => {
                let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
                return Err(e);
            }
        };
        if let Some(pid) = child.id() {
            system::attach_child_to_kill_on_close_job(pid);
        }

        match mihomo::wait_controller_ready(&mut child, &logs, &addr, &secret).await {
            Ok(ver) => {
                if core_path == mihomo::managed_core_path() {
                    mihomo::cleanup_core_backup();
                }
                if geosite_degraded {
                    tokio::spawn(async move {
                        let _ = mihomo::download_geosite_dat(Some(sub_port)).await;
                    });
                }
                let status = {
                    let mut guard = state.inner.lock().await;
                    guard.child = Some(child);
                    guard.controller_addr = Some(addr);
                    guard.controller_secret = Some(secret);
                    guard.sub_proxy_port = Some(sub_port);
                    guard.core_version = ver;
                    guard.last_error = if settings.enable_tun && !is_admin {
                        Some("已以普通权限启动；TUN 虚拟网卡需要管理员权限，请点击「以管理员重启」".to_string())
                    } else {
                        None
                    };
                    build_status_from_inner(&mut guard)
                };
                state.core_started_notify.notify_one();
                return Ok(status);
            }
            Err(err) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                last_err = err;
                if attempt == 0 && mihomo::is_geodata_error(&last_err) {
                    mihomo::purge_corrupted_geodata_for_error(&last_err);
                    continue;
                }
                if attempt == 0 && mihomo::is_geodata_download_error(&last_err) {
                    if let Ok((degraded, true)) =
                        mihomo::strip_missing_geosite_fallback_filter(&runtime_yaml)
                    {
                        runtime_yaml = degraded;
                        continue;
                    }
                }
                break;
            }
        }
    }

    let _ = sysproxy::restore_system_proxy_if_owned(settings.mixed_port);
    let mut guard = state.inner.lock().await;
    guard.last_error = Some(last_err.clone());
    Err(last_err)
}

async fn start_core_internal_locked(state: &AppState) -> Result<CoreStatus, String> {
    let (mixed_port_init, sysproxy_was_on) = {
        let guard = state.inner.lock().await;
        let port = guard.settings.mixed_port;
        (port, sysproxy::is_system_proxy_enabled(port))
    };
    match start_core_once_locked(state).await {
        Ok(status) => Ok(status),
        Err(err) => {
            let (use_managed, mixed_port) = {
                let guard = state.inner.lock().await;
                (
                    mihomo::resolve_core_path(&guard.settings).as_deref()
                        == Some(mihomo::managed_core_path().as_path()),
                    guard.settings.mixed_port,
                )
            };
            if use_managed && mihomo::has_core_backup() {
                let rollback_note = match mihomo::restore_core_backup() {
                    Ok(()) => match start_core_once_locked(state).await {
                        Ok(_) => {
                            if sysproxy_was_on
                                && mixed_port == mixed_port_init
                                && probe_local_port_ready(mixed_port).await
                            {
                                let _ = sysproxy::enable_system_proxy(mixed_port);
                            }
                            "已自动回退到旧版本内核并恢复运行".to_string()
                        }
                        Err(e2) => {
                            let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                            format!("已回退旧内核文件，但旧内核启动失败: {e2}")
                        }
                    },
                    Err(be) => {
                        let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                        format!("回退旧内核失败: {be}")
                    }
                };
                return Err(format!("内核启动失败（{err}）；{rollback_note}"));
            }
            Err(err)
        }
    }
}

pub async fn start_core_internal(state: &AppState) -> Result<CoreStatus, String> {
    let _core_guard = state.core_op_lock.lock().await;
    start_core_internal_locked(state).await
}

async fn get_controller_creds(state: &AppState) -> Result<(String, String), String> {
    let mut guard = state.inner.lock().await;
    refresh_child_alive(&mut guard);
    match (&guard.controller_addr, &guard.controller_secret) {
        (Some(a), Some(s)) if guard.child.is_some() => Ok((a.clone(), s.clone())),
        _ => Err("代理内核未在运行".to_string()),
    }
}

pub async fn validate_and_reload_candidate_yaml(
    state: &AppState,
    candidate_yaml: &str,
) -> Result<CoreStatus, String> {
    let (settings, mode, creds, existing_sub_port) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let c = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if guard.child.is_some() => Some((a.clone(), s.clone())),
            _ => None,
        };
        (
            guard.settings.clone(),
            guard.meta.mode.clone(),
            c,
            guard.sub_proxy_port,
        )
    };

    let Some((addr, secret)) = creds else {
        let mut guard = state.inner.lock().await;
        return Ok(build_status_from_inner(&mut guard));
    };

    let ctrl_port = addr
        .rsplit_once(':')
        .and_then(|(_, p)| p.parse::<u16>().ok())
        .unwrap_or(19090);
    let sub_port = existing_sub_port
        .unwrap_or_else(|| mihomo::pick_free_local_port(&[ctrl_port, settings.mixed_port]));

    let is_admin = system::is_elevated();
    let tun_active = settings.enable_tun && is_admin;
    let runtime_yaml = mihomo::build_runtime_yaml(
        candidate_yaml,
        &settings,
        &mode,
        &addr,
        &secret,
        tun_active,
        Some(sub_port),
    )?;

    let (runtime_yaml, _) = mihomo::prepare_runtime_yaml_geodata(
        &runtime_yaml,
        existing_sub_port.or(Some(settings.mixed_port)),
    )
    .await;

    let candidate_path = app_data_dir().join(format!(
        "runtime.candidate.{}.yaml",
        uuid::Uuid::new_v4().simple()
    ));
    atomic_write_bytes(&candidate_path, runtime_yaml.as_bytes())?;

    let reload_res =
        clash_api::reload_config(&addr, &secret, &candidate_path.to_string_lossy()).await;
    if let Err(err) = reload_res {
        let _ = std::fs::remove_file(&candidate_path);
        return Err(err);
    }

    let _ = std::fs::remove_file(&candidate_path);

    let (same_running_instance, should_close_conns) = {
        let _core_guard = state.core_op_lock.lock().await;
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let same = guard.child.is_some()
            && guard.controller_addr.as_deref() == Some(addr.as_str())
            && guard.controller_secret.as_deref() == Some(secret.as_str());
        if !same {
            return Ok(build_status_from_inner(&mut guard));
        }
        let runtime_path = runtime_config_path();
        let _ = atomic_write_bytes(&runtime_path, runtime_yaml.as_bytes());
        guard.sub_proxy_port = Some(sub_port);
        guard.last_error = if settings.enable_tun && !is_admin {
            Some("已以普通权限启动；TUN 虚拟网卡需要管理员权限，请点击「以管理员重启」".to_string())
        } else {
            None
        };
        (true, settings.auto_close_connection)
    };

    if same_running_instance && should_close_conns {
        let _ = clash_api::close_all_connections(&addr, &secret).await;
    }

    let mut guard = state.inner.lock().await;
    Ok(build_status_from_inner(&mut guard))
}

async fn reload_core_config_locked(state: &AppState) -> Result<CoreStatus, String> {
    let active_id = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_none() || guard.controller_addr.is_none() || guard.controller_secret.is_none() {
            return Ok(build_status_from_inner(&mut guard));
        }
        guard.meta.active_profile_id.clone()
    };

    let profile_id = active_id
        .ok_or_else(|| "尚未激活任何订阅配置，请先在「订阅配置」导入或激活配置".to_string())?;
    let profile_yaml = profile::read_profile_content(&profile_id)?;
    validate_and_reload_candidate_yaml(state, &profile_yaml).await
}

#[tauri::command]
pub async fn get_core_status(state: State<'_, AppState>) -> Result<CoreStatus, String> {
    let mut guard = state.inner.lock().await;
    Ok(build_status_from_inner(&mut guard))
}

#[tauri::command]
pub async fn start_core(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CoreStatus, String> {
    let res = start_core_internal(&state).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(res)
}

#[tauri::command]
pub async fn stop_core(app: AppHandle, state: State<'_, AppState>) -> Result<CoreStatus, String> {
    let res = stop_core_internal(&state).await;
    crate::sync_tray_menu(&app, &state).await;
    Ok(res)
}

#[tauri::command]
pub async fn restart_core(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CoreStatus, String> {
    let res = start_core_internal(&state).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(res)
}

#[tauri::command]
pub async fn download_core(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let Ok(_dl_guard) = state.core_download_lock.try_lock() else {
        return Err("内核下载正在进行中，请勿重复点击".to_string());
    };

    let proxy_port = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        }
    };

    let (tag, exe_bytes) = mihomo::fetch_official_core_bytes(proxy_port).await?;

    let _core_guard = state.core_op_lock.lock().await;
    let (was_running, sysproxy_was_on, mixed_port) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let port = guard.settings.mixed_port;
        (
            guard.child.is_some(),
            sysproxy::is_system_proxy_enabled(port),
            port,
        )
    };

    if was_running {
        state.suppress_exit_watcher.store(true, Ordering::SeqCst);
        let _ = stop_core_only_locked(&state).await;
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }

    let has_backup = match mihomo::backup_installed_core() {
        Ok(v) => v,
        Err(be) => {
            if was_running {
                if start_core_once_locked(&state).await.is_ok() {
                    if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                        let _ = sysproxy::enable_system_proxy(mixed_port);
                    }
                } else {
                    let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                }
                state.suppress_exit_watcher.store(false, Ordering::SeqCst);
                crate::sync_tray_menu(&app, &state).await;
            }
            return Err(format!("备份现有内核失败，已中止升级: {be}"));
        }
    };

    if let Err(err) = mihomo::install_core_bytes(&exe_bytes).await {
        if has_backup {
            let _ = mihomo::restore_core_backup();
        }
        if was_running {
            if start_core_once_locked(&state).await.is_ok() {
                if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                    let _ = sysproxy::enable_system_proxy(mixed_port);
                }
            } else {
                let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
            }
            state.suppress_exit_watcher.store(false, Ordering::SeqCst);
            crate::sync_tray_menu(&app, &state).await;
        }
        return Err(err);
    }

    if was_running {
        let start_res = start_core_once_locked(&state).await;
        state.suppress_exit_watcher.store(false, Ordering::SeqCst);
        if let Err(err) = start_res {
            let started_managed = {
                let guard = state.inner.lock().await;
                mihomo::resolve_core_path(&guard.settings).as_deref()
                    == Some(mihomo::managed_core_path().as_path())
            };
            if has_backup && started_managed {
                let rollback_msg = match mihomo::restore_core_backup() {
                    Ok(()) => match start_core_once_locked(&state).await {
                        Ok(_) => {
                            if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                                let _ = sysproxy::enable_system_proxy(mixed_port);
                            }
                            "已自动回退并恢复旧内核运行".to_string()
                        }
                        Err(e2) => {
                            let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                            format!("已回退旧内核文件，但旧内核启动失败: {e2}")
                        }
                    },
                    Err(be) => {
                        let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                        format!("回退旧内核失败: {be}")
                    }
                };
                crate::sync_tray_menu(&app, &state).await;
                return Err(format!("新内核 {tag} 启动失败（{err}）；{rollback_msg}"));
            }
            let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
            crate::sync_tray_menu(&app, &state).await;
            return Err(format!("内核已更新至 {tag}，但重新启动失败: {err}"));
        }
    } else {
        // Keep mihomo.exe.bak until first successful start_core_internal
        let mut guard = state.inner.lock().await;
        guard.last_error = None;
    }

    crate::sync_tray_menu(&app, &state).await;
    Ok(tag)
}

pub async fn toggle_system_proxy_internal(
    state: &AppState,
    enable: bool,
) -> Result<CoreStatus, String> {
    let (mixed_port, core_running) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        (guard.settings.mixed_port, guard.child.is_some())
    };

    if enable {
        if !core_running {
            return Err("请先启动代理内核后再开启系统代理".to_string());
        }
        if !probe_local_port_ready(mixed_port).await {
            return Err(format!(
                "本地代理端口 127.0.0.1:{mixed_port} 未就绪，已阻止接管系统代理以避免断网"
            ));
        }
        sysproxy::enable_system_proxy(mixed_port)?;
    } else {
        let _ = sysproxy::restore_system_proxy_if_owned(mixed_port)?;
    }

    let mut guard = state.inner.lock().await;
    Ok(build_status_from_inner(&mut guard))
}

#[tauri::command]
pub async fn toggle_system_proxy(
    app: AppHandle,
    state: State<'_, AppState>,
    enable: bool,
) -> Result<CoreStatus, String> {
    let status = toggle_system_proxy_internal(&state, enable).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(status)
}

pub async fn set_proxy_mode_internal(
    state: &AppState,
    mode: ProxyMode,
) -> Result<CoreStatus, String> {
    let (prev_mode, creds) = {
        let mut guard = state.inner.lock().await;
        let old_mode = guard.meta.mode.clone();
        guard.meta.mode = mode.clone();
        if let Err(err) = save_meta(&guard.meta) {
            guard.meta.mode = old_mode;
            return Err(err);
        }
        refresh_child_alive(&mut guard);
        let c = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if guard.child.is_some() => Some((a.clone(), s.clone())),
            _ => None,
        };
        (old_mode, c)
    };

    if let Some((addr, secret)) = creds {
        if let Err(err) = clash_api::set_mode(&addr, &secret, &mode).await {
            let mut guard = state.inner.lock().await;
            if guard.meta.mode == mode {
                guard.meta.mode = prev_mode;
                let _ = save_meta(&guard.meta);
            }
            return Err(err);
        }
    }

    let mut guard = state.inner.lock().await;
    Ok(build_status_from_inner(&mut guard))
}

#[tauri::command]
pub async fn set_proxy_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    mode: ProxyMode,
) -> Result<CoreStatus, String> {
    let status = set_proxy_mode_internal(&state, mode).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(status)
}

#[tauri::command]
pub async fn get_proxies(state: State<'_, AppState>) -> Result<ProxiesPayload, String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::get_proxies(&addr, &secret).await
}

pub async fn toggle_tun_mode_internal(state: &AppState, enable: bool) -> Result<CoreStatus, String> {
    if enable && !system::is_elevated() {
        return Err("开启 TUN 虚拟网卡需要管理员权限，请点击「以管理员重启」".to_string());
    }
    let _profile_guard = state.profile_op_lock.lock().await;
    let _core_guard = state.core_op_lock.lock().await;

    let (old_enable_tun, was_running, auto_launch_on, silent_start, sysproxy_was_on, mixed_port) = {
        let mut guard = state.inner.lock().await;
        let old_tun = guard.settings.enable_tun;
        guard.settings.enable_tun = enable;
        if let Err(e) = persist_settings(&guard.settings) {
            guard.settings.enable_tun = old_tun;
            return Err(e);
        }
        refresh_child_alive(&mut guard);
        let port = guard.settings.mixed_port;
        (
            old_tun,
            guard.child.is_some(),
            guard.settings.auto_launch,
            guard.settings.silent_start,
            sysproxy::is_system_proxy_enabled(port),
            port,
        )
    };

    if auto_launch_on {
        if let Ok(mode) = system::set_auto_launch(true, silent_start, enable) {
            let mut guard = state.inner.lock().await;
            guard.auto_launch_mode = mode;
        }
    }

    if was_running {
        match start_core_internal_locked(state).await {
            Ok(status) => Ok(status),
            Err(err) => {
                {
                    let mut guard = state.inner.lock().await;
                    guard.settings.enable_tun = old_enable_tun;
                    let _ = persist_settings(&guard.settings);
                }
                if auto_launch_on {
                    if let Ok(restored_mode) =
                        system::set_auto_launch(true, silent_start, old_enable_tun)
                    {
                        let mut guard = state.inner.lock().await;
                        guard.auto_launch_mode = restored_mode;
                    }
                }
                let mut rollback_note = String::new();
                if start_core_internal_locked(state).await.is_ok() {
                    if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                        let _ = sysproxy::enable_system_proxy(mixed_port);
                    }
                    rollback_note = "；已回退原 TUN 设置并恢复内核".to_string();
                } else {
                    let _ = sysproxy::restore_system_proxy_if_owned(mixed_port);
                }
                Err(format!("{err}{rollback_note}"))
            }
        }
    } else {
        let mut guard = state.inner.lock().await;
        Ok(build_status_from_inner(&mut guard))
    }
}

#[tauri::command]
pub async fn toggle_tun_mode(
    app: AppHandle,
    state: State<'_, AppState>,
    enable: bool,
) -> Result<CoreStatus, String> {
    let status = toggle_tun_mode_internal(&state, enable).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(status)
}

#[tauri::command]
pub async fn relaunch_as_admin(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let _core_guard = state.core_op_lock.lock().await;
    let (was_running, sysproxy_was_on, mixed_port) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let port = guard.settings.mixed_port;
        (
            guard.child.is_some(),
            sysproxy::is_system_proxy_enabled(port),
            port,
        )
    };
    state.suppress_exit_watcher.store(true, Ordering::SeqCst);
    let _ = stop_core_internal_locked(&state).await;
    {
        let guard = state.inner.lock().await;
        if guard.settings.auto_restore_sysproxy {
            let _ = sysproxy::restore_system_proxy_if_owned(guard.settings.mixed_port);
        }
    }
    system::release_single_instance();
    if let Err(err) = system::relaunch_as_admin() {
        if !system::acquire_single_instance() {
            state.exiting.store(true, Ordering::SeqCst);
            state.schedule_notify.notify_one();
            app.exit(0);
            return Err("检测到已有新实例在运行，当前实例已退出".to_string());
        }
        state.suppress_exit_watcher.store(false, Ordering::SeqCst);
        let restarted_ok = if was_running {
            start_core_internal_locked(&state).await.is_ok()
        } else {
            false
        };
        if restarted_ok && sysproxy_was_on && probe_local_port_ready(mixed_port).await {
            let _ = sysproxy::enable_system_proxy(mixed_port);
        }
        crate::sync_tray_menu(&app, &state).await;
        return Err(err);
    }
    state.exiting.store(true, Ordering::SeqCst);
    state.schedule_notify.notify_one();
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub async fn select_proxy(
    state: State<'_, AppState>,
    group: String,
    node: String,
) -> Result<(), String> {
    let ((addr, secret), auto_close) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let creds = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if guard.child.is_some() => (a.clone(), s.clone()),
            _ => return Err("代理内核未在运行".to_string()),
        };
        (creds, guard.settings.auto_close_connection)
    };
    clash_api::select_proxy(&addr, &secret, &group, &node).await?;
    if auto_close {
        let _ = clash_api::close_all_connections(&addr, &secret).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn test_proxy_delay(
    state: State<'_, AppState>,
    node: String,
    timeout_ms: Option<u64>,
) -> Result<u64, String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::test_proxy_delay(&addr, &secret, &node, timeout_ms.unwrap_or(4500)).await
}

#[tauri::command]
pub async fn test_group_delays(
    state: State<'_, AppState>,
    group: String,
    timeout_ms: Option<u64>,
) -> Result<HashMap<String, u64>, String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::test_group_delays(&addr, &secret, &group, timeout_ms.unwrap_or(4500)).await
}

#[tauri::command]
pub async fn probe_google_friendly_nodes(
    state: State<'_, AppState>,
    nodes: Vec<String>,
    timeout_ms: Option<u64>,
) -> Result<Vec<GoogleNodeProbe>, String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::probe_google_nodes(&addr, &secret, nodes, timeout_ms.unwrap_or(6500)).await
}

#[tauri::command]
pub async fn close_connection(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::close_connection(&addr, &secret, &id).await
}

#[tauri::command]
pub async fn close_process_connections(
    state: State<'_, AppState>,
    process_name: String,
) -> Result<usize, String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::close_process_connections(&addr, &secret, &process_name).await
}

#[tauri::command]
pub async fn close_all_connections(state: State<'_, AppState>) -> Result<(), String> {
    let (addr, secret) = get_controller_creds(&state).await?;
    clash_api::close_all_connections(&addr, &secret).await
}

#[tauri::command]
pub async fn get_profiles(state: State<'_, AppState>) -> Result<Vec<ProfileItem>, String> {
    let guard = state.inner.lock().await;
    Ok(guard.meta.profiles.clone())
}

#[tauri::command]
pub async fn import_remote_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    url: String,
    update_interval_hours: Option<u32>,
) -> Result<ProfileItem, String> {
    let proxy_port = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        }
    };
    let (yaml_content, sub_info) = profile::fetch_remote_yaml(&url, proxy_port).await?;
    let mut item = profile::save_new_profile(name, "remote", Some(url), &yaml_content, sub_info)?;
    item.update_interval_hours = update_interval_hours.unwrap_or(0);

    let mut guard = state.inner.lock().await;
    guard.meta.profiles.insert(0, item.clone());
    if guard.meta.active_profile_id.is_none() {
        guard.meta.active_profile_id = Some(item.id.clone());
    }
    save_meta(&guard.meta)?;
    drop(guard);
    state.schedule_notify.notify_one();
    crate::sync_tray_menu(&app, &state).await;
    Ok(item)
}

#[tauri::command]
pub async fn import_local_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    yaml_content: String,
) -> Result<ProfileItem, String> {
    let item = profile::save_new_profile(name, "local", None, &yaml_content, None)?;
    let mut guard = state.inner.lock().await;
    guard.meta.profiles.insert(0, item.clone());
    if guard.meta.active_profile_id.is_none() {
        guard.meta.active_profile_id = Some(item.id.clone());
    }
    save_meta(&guard.meta)?;
    drop(guard);
    state.schedule_notify.notify_one();
    crate::sync_tray_menu(&app, &state).await;
    Ok(item)
}

#[tauri::command]
pub async fn create_sample_profile(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ProfileItem, String> {
    let item = profile::save_new_profile(
        "安全直连示例".to_string(),
        "local",
        None,
        profile::sample_direct_yaml(),
        None,
    )?;
    let mut guard = state.inner.lock().await;
    guard.meta.profiles.insert(0, item.clone());
    if guard.meta.active_profile_id.is_none() {
        guard.meta.active_profile_id = Some(item.id.clone());
    }
    save_meta(&guard.meta)?;
    drop(guard);
    state.schedule_notify.notify_one();
    crate::sync_tray_menu(&app, &state).await;
    Ok(item)
}

pub async fn refresh_profile_internal(state: &AppState, id: &str) -> Result<ProfileItem, String> {
    let (url, proxy_port) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let port = if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        };
        let url = guard
            .meta
            .profiles
            .iter()
            .find(|p| p.id == id)
            .and_then(|p| p.url.clone())
            .ok_or_else(|| "未找到该远程订阅链接".to_string())?;
        (url, port)
    };

    let (content, sub_info) = match profile::fetch_remote_yaml(&url, proxy_port).await {
        Ok(res) => res,
        Err(e) => {
            let mut guard = state.inner.lock().await;
            if let Some(item) = guard.meta.profiles.iter_mut().find(|p| p.id == id) {
                if item.url.as_deref() == Some(url.as_str()) {
                    item.last_error = Some(e.clone());
                    let _ = save_meta(&guard.meta);
                }
            }
            return Err(e);
        }
    };

    let _op_guard = state.profile_op_lock.lock().await;

    {
        let guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置已被删除".to_string())?;
        if item.url.as_deref() != Some(url.as_str()) {
            return Err("订阅链接已变更，已放弃过期刷新结果".to_string());
        }
    }

    if let Err(e) = profile::validate_clash_yaml(&content) {
        let mut guard = state.inner.lock().await;
        if let Some(item) = guard.meta.profiles.iter_mut().find(|p| p.id == id) {
            if item.url.as_deref() == Some(url.as_str()) {
                item.last_error = Some(e.clone());
                let _ = save_meta(&guard.meta);
            }
        }
        return Err(e);
    }

    let should_reload = {
        let mut guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置已被删除".to_string())?;
        if item.url.as_deref() != Some(url.as_str()) {
            return Err("订阅链接已变更，已放弃过期刷新结果".to_string());
        }
        refresh_child_alive(&mut guard);
        guard.meta.active_profile_id.as_deref() == Some(id) && guard.child.is_some()
    };

    if should_reload {
        if let Err(e) = validate_and_reload_candidate_yaml(state, &content).await {
            let mut guard = state.inner.lock().await;
            if let Some(item) = guard.meta.profiles.iter_mut().find(|p| p.id == id) {
                if item.url.as_deref() == Some(url.as_str()) {
                    item.last_error = Some(format!("内核重载校验失败，已保留原订阅: {e}"));
                    let _ = save_meta(&guard.meta);
                }
            }
            return Err(format!("内核拒绝新订阅配置，已保留原配置: {e}"));
        }
    }

    let mut guard = state.inner.lock().await;
    let item = guard
        .meta
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "配置已被删除".to_string())?;
    if item.url.as_deref() != Some(url.as_str()) {
        return Err("订阅链接已变更，已放弃过期刷新结果".to_string());
    }
    if let Err(e) = profile::update_existing_profile_file(item, &content, sub_info.map(Some)) {
        item.last_error = Some(e.clone());
        let _ = save_meta(&guard.meta);
        return Err(e);
    }
    let cloned = item.clone();
    save_meta(&guard.meta)?;
    Ok(cloned)
}

#[tauri::command]
pub async fn refresh_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<ProfileItem, String> {
    let res = refresh_profile_internal(&state, &id).await?;
    crate::sync_tray_menu(&app, &state).await;
    Ok(res)
}

#[tauri::command]
pub async fn set_profile_update_interval(
    state: State<'_, AppState>,
    id: String,
    interval_hours: u32,
) -> Result<ProfileItem, String> {
    let mut guard = state.inner.lock().await;
    let item = guard
        .meta
        .profiles
        .iter_mut()
        .find(|p| p.id == id)
        .ok_or_else(|| "配置不存在".to_string())?;
    item.update_interval_hours = interval_hours;
    let cloned = item.clone();
    save_meta(&guard.meta)?;
    drop(guard);
    state.schedule_notify.notify_one();
    Ok(cloned)
}

#[tauri::command]
pub async fn activate_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<CoreStatus, String> {
    let _op_guard = state.profile_op_lock.lock().await;
    let should_reload = {
        let mut guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
        refresh_child_alive(&mut guard);
        guard.child.is_some()
    };

    if should_reload {
        let candidate_yaml = profile::read_profile_content(&id)?;
        validate_and_reload_candidate_yaml(&state, &candidate_yaml)
            .await
            .map_err(|e| format!("内核拒绝目标订阅配置，已保持当前激活配置不变: {e}"))?;
    }

    let status = {
        let mut guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
        guard.meta.active_profile_id = Some(id);
        save_meta(&guard.meta)?;
        build_status_from_inner(&mut guard)
    };
    crate::sync_tray_menu(&app, &state).await;
    Ok(status)
}

#[tauri::command]
pub async fn delete_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let _op_guard = state.profile_op_lock.lock().await;

    let (was_active, was_running, fallback_id) = {
        let mut guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
        let is_active = guard.meta.active_profile_id.as_deref() == Some(id.as_str());
        refresh_child_alive(&mut guard);
        let running = guard.child.is_some();
        let next_id = if is_active {
            guard
                .meta
                .profiles
                .iter()
                .find(|p| p.id != id)
                .map(|p| p.id.clone())
        } else {
            None
        };
        (is_active, running, next_id)
    };

    if was_active && was_running {
        if let Some(ref next_id) = fallback_id {
            let fallback_yaml = profile::read_profile_content(next_id)?;
            validate_and_reload_candidate_yaml(&state, &fallback_yaml)
                .await
                .map_err(|e| format!("替代订阅配置无法被内核加载，已取消删除当前配置: {e}"))?;
        }
    }

    let need_stop_after_delete = {
        let mut guard = state.inner.lock().await;
        guard.meta.profiles.retain(|p| p.id != id);
        if was_active {
            let next_active = fallback_id
                .as_ref()
                .filter(|fid| guard.meta.profiles.iter().any(|p| &p.id == *fid))
                .cloned();
            guard.meta.active_profile_id = if was_running {
                next_active
            } else {
                next_active.or_else(|| guard.meta.profiles.first().map(|p| p.id.clone()))
            };
        }
        save_meta(&guard.meta)?;
        was_active && was_running && guard.meta.active_profile_id.is_none()
    };
    profile::delete_profile_file(&id);

    if need_stop_after_delete {
        let _ = stop_core_internal(&state).await;
    }

    state.schedule_notify.notify_one();
    crate::sync_tray_menu(&app, &state).await;
    Ok(())
}

#[tauri::command]
pub async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let guard = state.inner.lock().await;
    Ok(guard.settings.clone())
}

#[tauri::command]
pub async fn save_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    if settings.mixed_port < 1024 {
        return Err("本地混合代理端口必须在 1024 ~ 65535 之间".to_string());
    }
    if settings.tray_click_action != "main" {
        settings.tray_click_action = "mini".to_string();
    }

    let _profile_guard = state.profile_op_lock.lock().await;
    let core_guard = state.core_op_lock.lock().await;

    let (old_auto_launch, old_silent, old_tun, cur_mode) = {
        let guard = state.inner.lock().await;
        (
            guard.settings.auto_launch,
            guard.settings.silent_start,
            guard.settings.enable_tun,
            guard.auto_launch_mode.clone(),
        )
    };

    let autostart_fields_changed = old_auto_launch != settings.auto_launch
        || old_silent != settings.silent_start
        || (settings.auto_launch && old_tun != settings.enable_tun);
    let effective_mode = if cur_mode == "pending"
        && settings.auto_launch
        && settings.enable_tun
        && system::is_elevated()
    {
        system::detect_auto_launch_mode()
    } else {
        cur_mode.clone()
    };
    let can_upgrade_task = settings.auto_launch
        && settings.enable_tun
        && system::is_elevated()
        && effective_mode != "task";

    let new_auto_launch_mode = if autostart_fields_changed || can_upgrade_task {
        Some(system::set_auto_launch(
            settings.auto_launch,
            settings.silent_start,
            settings.enable_tun,
        )?)
    } else {
        None
    };

    if let Err(err) = persist_settings(&settings) {
        if new_auto_launch_mode.is_some() {
            let _ = system::set_auto_launch(old_auto_launch, old_silent, old_tun);
        }
        return Err(err);
    }

    let (old_settings, need_cold_restart, need_hot_reload, sysproxy_was_on, prev_creds) = {
        let mut guard = state.inner.lock().await;
        let prev = guard.settings.clone();
        if let Some(ref m) = new_auto_launch_mode {
            guard.auto_launch_mode = m.clone();
        }
        refresh_child_alive(&mut guard);
        let running = guard.child.is_some();
        let creds = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if running => Some((a.clone(), s.clone())),
            _ => None,
        };
        let was_on = sysproxy::is_system_proxy_enabled(prev.mixed_port);
        let cold = running
            && (prev.mixed_port != settings.mixed_port
                || prev.enable_tun != settings.enable_tun
                || prev.custom_core_path != settings.custom_core_path
                || (settings.enable_tun && prev.bypass_lan != settings.bypass_lan));
        let hot = running
            && !cold
            && (prev.enable_doh_fakeip != settings.enable_doh_fakeip
                || prev.disable_disk_logs != settings.disable_disk_logs
                || prev.allow_lan != settings.allow_lan
                || prev.use_system_hosts != settings.use_system_hosts
                || prev.bypass_lan != settings.bypass_lan);
        guard.settings = settings.clone();
        state
            .destroy_window_on_close
            .store(settings.destroy_window_on_close, Ordering::Relaxed);
        state
            .auto_fallback_node
            .store(settings.auto_fallback_node, Ordering::Relaxed);
        state
            .tray_click_opens_mini
            .store(settings.tray_click_action != "main", Ordering::Relaxed);
        (prev, cold, hot, was_on, creds)
    };

    if need_cold_restart {
        if let Err(e) = start_core_internal_locked(&state).await {
            if new_auto_launch_mode.is_some() {
                if let Ok(restored_mode) =
                    system::set_auto_launch(old_auto_launch, old_silent, old_tun)
                {
                    let mut guard = state.inner.lock().await;
                    guard.auto_launch_mode = restored_mode;
                }
            }
            {
                let mut guard = state.inner.lock().await;
                guard.settings = old_settings.clone();
                state
                    .destroy_window_on_close
                    .store(old_settings.destroy_window_on_close, Ordering::Relaxed);
                state
                    .auto_fallback_node
                    .store(old_settings.auto_fallback_node, Ordering::Relaxed);
                state
                    .tray_click_opens_mini
                    .store(old_settings.tray_click_action != "main", Ordering::Relaxed);
            }
            let _ = persist_settings(&old_settings);
            let mut rollback_note = String::new();
            if start_core_internal_locked(&state).await.is_ok() {
                if sysproxy_was_on && probe_local_port_ready(old_settings.mixed_port).await {
                    let _ = sysproxy::enable_system_proxy(old_settings.mixed_port);
                }
                rollback_note = "；已自动回退原设置并恢复内核".to_string();
            } else {
                let _ = sysproxy::restore_system_proxy_if_owned(old_settings.mixed_port);
            }
            crate::apply_theme_icons(&app, &old_settings.theme, &old_settings.icon_style);
            crate::sync_tray_menu(&app, &state).await;
            return Err(format!("{e}{rollback_note}"));
        }
        if sysproxy_was_on {
            if probe_local_port_ready(settings.mixed_port).await {
                if let Err(err) = sysproxy::enable_system_proxy(settings.mixed_port) {
                    crate::apply_theme_icons(&app, &settings.theme, &settings.icon_style);
                    crate::sync_tray_menu(&app, &state).await;
                    return Err(format!("设置已生效，但切换系统代理到新端口失败：{err}"));
                }
            } else {
                let restore_note = match sysproxy::restore_system_proxy_if_owned(old_settings.mixed_port) {
                    Ok(true) => "已还原原系统代理以避免断网".to_string(),
                    Ok(false) => "检测到系统代理已由其他程序接管或未启用，未修改系统代理".to_string(),
                    Err(re) => format!("还原系统代理失败（{re}），请手动检查系统代理设置"),
                };
                crate::apply_theme_icons(&app, &settings.theme, &settings.icon_style);
                crate::sync_tray_menu(&app, &state).await;
                return Err(format!(
                    "内核已重启，但新端口 127.0.0.1:{} 未就绪，{restore_note}",
                    settings.mixed_port
                ));
            }
        }
    } else if need_hot_reload {
        drop(core_guard);
        if let Err(e) = reload_core_config_locked(&state).await {
            let _core_guard = state.core_op_lock.lock().await;
            if new_auto_launch_mode.is_some() {
                if let Ok(restored_mode) =
                    system::set_auto_launch(old_auto_launch, old_silent, old_tun)
                {
                    let mut guard = state.inner.lock().await;
                    guard.auto_launch_mode = restored_mode;
                }
            }
            let instance_changed = {
                let mut guard = state.inner.lock().await;
                guard.settings = old_settings.clone();
                state
                    .destroy_window_on_close
                    .store(old_settings.destroy_window_on_close, Ordering::Relaxed);
                state
                    .auto_fallback_node
                    .store(old_settings.auto_fallback_node, Ordering::Relaxed);
                state
                    .tray_click_opens_mini
                    .store(old_settings.tray_click_action != "main", Ordering::Relaxed);
                refresh_child_alive(&mut guard);
                let cur_creds = match (&guard.controller_addr, &guard.controller_secret) {
                    (Some(a), Some(s)) if guard.child.is_some() => Some((a.clone(), s.clone())),
                    _ => None,
                };
                guard.child.is_some() && cur_creds != prev_creds
            };
            let _ = persist_settings(&old_settings);
            if instance_changed {
                let keep_sysproxy =
                    sysproxy_was_on || sysproxy::is_system_proxy_enabled(old_settings.mixed_port);
                if start_core_internal_locked(&state).await.is_ok()
                    && keep_sysproxy
                    && probe_local_port_ready(old_settings.mixed_port).await
                {
                    let _ = sysproxy::enable_system_proxy(old_settings.mixed_port);
                }
            }
            crate::apply_theme_icons(&app, &old_settings.theme, &old_settings.icon_style);
            crate::sync_tray_menu(&app, &state).await;
            return Err(format!("热重载配置失败，已回退原设置: {e}"));
        }
    }

    crate::apply_theme_icons(&app, &settings.theme, &settings.icon_style);
    crate::sync_tray_menu(&app, &state).await;
    let _ = app.emit("clearlink://settings-updated", ());

    Ok(settings)
}

#[tauri::command]
pub async fn clear_local_privacy_data(state: State<'_, AppState>) -> Result<(), String> {
    clear_purity_history()?;
    let mut guard = state.inner.lock().await;
    guard.purity_history.clear();
    Ok(())
}

fn is_preferred_selector_name(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    name.contains("节点选择")
        || name.contains("代理")
        || name.contains("选择")
        || low.contains("proxy")
}

pub async fn check_and_fallback_node_if_needed(
    state: &AppState,
    consecutive_failures: &mut u8,
    last_checked_node: &mut Option<String>,
) -> bool {
    if !state.auto_fallback_node.load(Ordering::Relaxed) {
        *consecutive_failures = 0;
        return false;
    }

    let (addr, secret, mode, auto_close) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_none() || guard.meta.mode == ProxyMode::Direct {
            *consecutive_failures = 0;
            return false;
        }
        match (
            guard.controller_addr.clone(),
            guard.controller_secret.clone(),
        ) {
            (Some(a), Some(s)) => (a, s, guard.meta.mode.clone(), guard.settings.auto_close_connection),
            _ => {
                *consecutive_failures = 0;
                return false;
            }
        }
    };
    let _ = mode;

    let Ok(payload) = clash_api::get_proxies(&addr, &secret).await else {
        return false;
    };

    let Some(selector) = payload
        .groups
        .iter()
        .find(|g| g.group_type == "Selector" && is_preferred_selector_name(&g.name))
        .or_else(|| payload.groups.iter().find(|g| g.group_type == "Selector"))
    else {
        return false;
    };

    let current_now = selector.now.trim().to_string();
    if current_now.is_empty()
        || current_now.eq_ignore_ascii_case("DIRECT")
        || current_now.eq_ignore_ascii_case("REJECT")
    {
        *consecutive_failures = 0;
        return false;
    }

    if let Some(sub_group) = payload.groups.iter().find(|g| g.name == current_now) {
        if matches!(
            sub_group.group_type.as_str(),
            "URLTest" | "Fallback" | "LoadBalance"
        ) {
            *consecutive_failures = 0;
            return false;
        }
    }

    if last_checked_node.as_deref() != Some(current_now.as_str()) {
        *last_checked_node = Some(current_now.clone());
        *consecutive_failures = 0;
    }

    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_millis(5500))
        .build()
    else {
        return false;
    };

    let probe_ok = clash_api::test_proxy_url_delay(
        &client,
        &addr,
        &secret,
        &current_now,
        "https://www.google.com/generate_204",
        "204",
        4000,
    )
    .await
    .is_some();

    if probe_ok {
        *consecutive_failures = 0;
        return false;
    }

    *consecutive_failures = consecutive_failures.saturating_add(1);
    if *consecutive_failures < 2 {
        return false;
    }

    let group_names: HashSet<&str> = payload.groups.iter().map(|g| g.name.as_str()).collect();
    let auto_sub_target = selector.all.iter().find(|cand| {
        payload.groups.iter().any(|g| {
            g.name == **cand && matches!(g.group_type.as_str(), "URLTest" | "Fallback")
        })
    });

    let target = if let Some(auto_name) = auto_sub_target {
        Some(auto_name.clone())
    } else {
        let mut best: Option<(String, u64)> = None;
        for cand in selector
            .all
            .iter()
            .filter(|c| {
                **c != current_now
                    && !c.eq_ignore_ascii_case("DIRECT")
                    && !c.eq_ignore_ascii_case("REJECT")
                    && !group_names.contains(c.as_str())
            })
            .take(12)
        {
            if let Ok(delay) = clash_api::test_proxy_delay(&addr, &secret, cand, 3500).await {
                if delay > 0 && best.as_ref().map_or(true, |(_, d)| delay < *d) {
                    best = Some((cand.clone(), delay));
                }
            }
        }
        best.map(|(n, _)| n)
    };

    let Some(next_node) = target else {
        return false;
    };

    if clash_api::select_proxy(&addr, &secret, &selector.name, &next_node)
        .await
        .is_ok()
    {
        if auto_close {
            let _ = clash_api::close_all_connections(&addr, &secret).await;
        }
        *consecutive_failures = 0;
        *last_checked_node = Some(next_node);
        return true;
    }

    false
}

fn resolve_primary_leaf_node(payload: &ProxiesPayload) -> Option<String> {
    let start_group = payload
        .groups
        .iter()
        .find(|g| g.group_type == "Selector" && is_preferred_selector_name(&g.name))
        .or_else(|| payload.groups.iter().find(|g| g.group_type == "Selector"))
        .or_else(|| payload.groups.first())?;

    let mut cur = start_group.now.trim().to_string();
    if cur.is_empty() {
        return None;
    }

    let mut visited = HashSet::new();
    visited.insert(start_group.name.clone());
    for _ in 0..8 {
        if !visited.insert(cur.clone()) {
            break;
        }
        if let Some(next_group) = payload.groups.iter().find(|g| g.name == cur) {
            let next_now = next_group.now.trim();
            if next_now.is_empty() {
                break;
            }
            cur = next_now.to_string();
        } else {
            break;
        }
    }

    Some(format!("{} / {}", start_group.name, cur))
}

#[tauri::command]
pub async fn run_purity_check(
    state: State<'_, AppState>,
    compare_direct: bool,
) -> Result<PurityReport, String> {
    let (settings, running, tun_active, mode, creds) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let is_running = guard.child.is_some();
        let tun = is_running && guard.settings.enable_tun && system::is_elevated();
        let c = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if is_running => Some((a.clone(), s.clone())),
            _ => None,
        };
        (
            guard.settings.clone(),
            is_running,
            tun,
            guard.meta.mode.clone(),
            c,
        )
    };

    let mut current_node: Option<String> = None;
    if let Some((addr, secret)) = creds {
        if let Ok(p) = clash_api::get_proxies(&addr, &secret).await {
            current_node = resolve_primary_leaf_node(&p);
        }
    }

    let report = purity::run_purity_check(
        &settings,
        running,
        tun_active,
        &mode,
        compare_direct,
        current_node,
    )
    .await?;

    let mut guard = state.inner.lock().await;
    guard.purity_history.insert(0, report.clone());
    if guard.purity_history.len() > 30 {
        guard.purity_history.truncate(30);
    }
    let _ = save_purity_history(&guard.purity_history);

    Ok(report)
}

#[tauri::command]
pub async fn get_purity_history(state: State<'_, AppState>) -> Result<Vec<PurityReport>, String> {
    let guard = state.inner.lock().await;
    Ok(guard.purity_history.clone())
}

#[tauri::command]
pub async fn get_rules(state: State<'_, AppState>) -> Result<Vec<RuleItem>, String> {
    let (creds, active_id) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let creds = match (&guard.controller_addr, &guard.controller_secret) {
            (Some(a), Some(s)) if guard.child.is_some() => Some((a.clone(), s.clone())),
            _ => None,
        };
        (creds, guard.meta.active_profile_id.clone())
    };

    if let Some((addr, secret)) = creds {
        if let Ok(rules) = clash_api::get_rules(&addr, &secret).await {
            return Ok(rules);
        }
    }

    if let Some(pid) = active_id {
        if let Ok(content) = profile::read_profile_content(&pid) {
            return Ok(profile::parse_rules_from_yaml(&content));
        }
    }

    Ok(Vec::new())
}

#[tauri::command]
pub async fn get_profile_content(
    state: State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    if !profile::is_valid_profile_id(&id) {
        return Err("无效的订阅配置 ID".to_string());
    }
    {
        let guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
    }
    profile::read_profile_content(&id)
}

#[tauri::command]
pub async fn save_profile_content(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    yaml_content: String,
) -> Result<ProfileItem, String> {
    profile::validate_clash_yaml(&yaml_content)?;
    let _op_guard = state.profile_op_lock.lock().await;

    let should_reload = {
        let mut guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
        refresh_child_alive(&mut guard);
        guard.meta.active_profile_id.as_deref() == Some(id.as_str()) && guard.child.is_some()
    };

    if should_reload {
        validate_and_reload_candidate_yaml(&state, &yaml_content)
            .await
            .map_err(|e| format!("内核拒绝修改后的配置，原配置已保留: {e}"))?;
    }

    let updated_item = {
        let mut guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置不存在".to_string())?;
        profile::update_existing_profile_file(item, &yaml_content, None)?;
        let cloned = item.clone();
        save_meta(&guard.meta)?;
        cloned
    };

    crate::sync_tray_menu(&app, &state).await;
    Ok(updated_item)
}

#[tauri::command]
pub async fn rename_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    new_name: String,
) -> Result<ProfileItem, String> {
    let trimmed = new_name.trim().to_string();
    if trimmed.is_empty() {
        return Err("配置名称不能为空".to_string());
    }

    let cloned = {
        let mut guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置不存在".to_string())?;
        item.name = trimmed;
        let c = item.clone();
        save_meta(&guard.meta)?;
        c
    };
    crate::sync_tray_menu(&app, &state).await;
    Ok(cloned)
}

#[tauri::command]
pub async fn update_profile_url(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    new_url: String,
    refresh_now: Option<bool>,
) -> Result<ProfileItem, String> {
    let trimmed = new_url.trim().to_string();
    if !trimmed.starts_with("http://") && !trimmed.starts_with("https://") {
        return Err("订阅链接必须以 http:// 或 https:// 开头".to_string());
    }

    let proxy_port = {
        let mut guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
        refresh_child_alive(&mut guard);
        if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        }
    };

    let updated_item = if refresh_now.unwrap_or(true) {
        let (content, sub_info) = profile::fetch_remote_yaml(&trimmed, proxy_port).await?;
        profile::validate_clash_yaml(&content)?;
        let _op_guard = state.profile_op_lock.lock().await;

        let should_reload = {
            let mut guard = state.inner.lock().await;
            if !guard.meta.profiles.iter().any(|p| p.id == id) {
                return Err("配置已被删除".to_string());
            }
            refresh_child_alive(&mut guard);
            guard.meta.active_profile_id.as_deref() == Some(id.as_str()) && guard.child.is_some()
        };

        if should_reload {
            validate_and_reload_candidate_yaml(&state, &content)
                .await
                .map_err(|e| format!("内核拒绝新订阅链接的配置，原链接与配置已保留: {e}"))?;
        }

        let mut guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置已被删除".to_string())?;

        profile::update_existing_profile_file(item, &content, Some(sub_info))?;
        item.url = Some(trimmed);
        item.source_type = "remote".to_string();
        let cloned = item.clone();
        save_meta(&guard.meta)?;
        cloned
    } else {
        let _op_guard = state.profile_op_lock.lock().await;
        let mut guard = state.inner.lock().await;
        let item = guard
            .meta
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "配置不存在".to_string())?;
        item.url = Some(trimmed);
        item.source_type = "remote".to_string();
        item.last_error = None;
        let cloned = item.clone();
        save_meta(&guard.meta)?;
        cloned
    };

    state.schedule_notify.notify_one();
    crate::sync_tray_menu(&app, &state).await;
    Ok(updated_item)
}

#[tauri::command]
pub async fn open_profile_in_folder(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    if !profile::is_valid_profile_id(&id) {
        return Err("无效的订阅配置 ID".to_string());
    }
    {
        let guard = state.inner.lock().await;
        if !guard.meta.profiles.iter().any(|p| p.id == id) {
            return Err("配置不存在".to_string());
        }
    }
    let path = profile::profile_file_path(&id);
    if !path.exists() {
        return Err("配置文件不存在".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", path.display()))
            .spawn()
            .map_err(|e| format!("打开资源管理器失败: {e}"))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }

    Ok(())
}

#[tauri::command]
pub async fn probe_current_ip(state: State<'_, AppState>) -> Result<QuickIpInfo, String> {
    let (settings, running) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        (guard.settings.clone(), guard.child.is_some())
    };
    purity::probe_current_ip(&settings, running).await
}

#[tauri::command]
pub async fn check_app_update(state: State<'_, AppState>) -> Result<AppUpdateInfo, String> {
    let proxy_port = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        }
    };
    updater::check_app_update(proxy_port).await
}

#[tauri::command]
pub async fn open_release_url(url: String) -> Result<(), String> {
    updater::open_official_url(&url)
}

#[tauri::command]
pub async fn install_app_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let Ok(_upd_guard) = state.update_op_lock.try_lock() else {
        return Err("应用升级正在进行中，请勿重复点击".to_string());
    };

    let proxy_port = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        if guard.child.is_some() {
            guard.sub_proxy_port.or(Some(guard.settings.mixed_port))
        } else {
            None
        }
    };

    // 1. Download, verify SHA-256, check writable dir, and stage new EXE before stopping anything
    let prepared = updater::prepare_portable_update(proxy_port).await?;

    // 2. Lock core operations, stop mihomo core and explicitly restore Windows system proxy before exit
    let _core_guard = state.core_op_lock.lock().await;
    let (was_running, sysproxy_was_on, mixed_port) = {
        let mut guard = state.inner.lock().await;
        refresh_child_alive(&mut guard);
        let port = guard.settings.mixed_port;
        (
            guard.child.is_some(),
            sysproxy::is_system_proxy_enabled(port),
            port,
        )
    };
    state.suppress_exit_watcher.store(true, Ordering::SeqCst);
    let _ = stop_core_only_locked(&state).await;
    if let Err(err) = sysproxy::restore_system_proxy_if_owned(mixed_port) {
        state.suppress_exit_watcher.store(false, Ordering::SeqCst);
        updater::cleanup_staged_update(&prepared);
        if was_running && start_core_internal_locked(&state).await.is_ok() {
            if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                let _ = sysproxy::enable_system_proxy(mixed_port);
            }
        }
        crate::sync_tray_menu(&app, &state).await;
        return Err(format!("还原系统代理失败，已中止升级以避免断网: {err}"));
    }

    // 3. Spawn hidden helper script, release single instance mutex, mark exiting, and exit gracefully
    if let Err(err) = updater::spawn_portable_updater_helper(&prepared) {
        state.suppress_exit_watcher.store(false, Ordering::SeqCst);
        updater::cleanup_staged_update(&prepared);
        if was_running && start_core_internal_locked(&state).await.is_ok() {
            if sysproxy_was_on && probe_local_port_ready(mixed_port).await {
                let _ = sysproxy::enable_system_proxy(mixed_port);
            }
        }
        crate::sync_tray_menu(&app, &state).await;
        return Err(err);
    }

    system::release_single_instance();
    state.exiting.store(true, Ordering::SeqCst);
    state.schedule_notify.notify_one();

    let version = prepared.version.clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        app_handle.exit(0);
    });

    Ok(version)
}

pub async fn toggle_lightweight_mode_internal(
    app: &AppHandle,
    state: &AppState,
) -> Result<bool, String> {
    let next_enabled = {
        let mut guard = state.inner.lock().await;
        let mut next = guard.settings.clone();
        next.destroy_window_on_close = !next.destroy_window_on_close;
        persist_settings(&next)?;
        let val = next.destroy_window_on_close;
        guard.settings = next;
        state.destroy_window_on_close.store(val, Ordering::Relaxed);
        val
    };
    crate::sync_tray_menu(app, state).await;
    let _ = app.emit("clearlink://settings-updated", ());
    Ok(next_enabled)
}

#[tauri::command]
pub async fn toggle_lightweight_mode(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    toggle_lightweight_mode_internal(&app, &state).await
}

#[tauri::command]
pub fn open_main_window(app: AppHandle) {
    let handle = app.clone();
    crate::defer_on_main_thread(&app, move || {
        crate::close_or_hide_mini_window(&handle);
        crate::show_or_recreate_main_window(&handle);
    });
}

#[tauri::command]
pub fn hide_mini_window(app: AppHandle) {
    let handle = app.clone();
    crate::defer_on_main_thread(&app, move || {
        crate::close_or_hide_mini_window(&handle);
    });
}

#[tauri::command]
pub fn set_mini_pinned(app: AppHandle, state: State<'_, AppState>, pinned: bool) -> bool {
    state.mini_view_pinned.store(pinned, Ordering::Relaxed);
    if let Some(win) = app.get_webview_window("mini") {
        let _ = win.set_always_on_top(true);
    }
    pinned
}

#[tauri::command]
pub fn get_mini_pinned(state: State<'_, AppState>) -> bool {
    state.mini_view_pinned.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::trigger_shutdown_and_exit(&app);
}
