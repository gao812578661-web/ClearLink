mod commands;
mod core;
mod models;
mod state;

use std::sync::atomic::Ordering;
use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, RunEvent, WebviewWindowBuilder, WindowEvent,
};

use crate::commands::{
    activate_profile, check_app_update, clear_local_privacy_data, close_all_connections,
    close_connection, close_process_connections, create_sample_profile, delete_profile,
    download_core, get_core_status, get_profile_content, get_profiles, get_proxies,
    get_purity_history, get_rules, get_settings, import_local_profile, import_remote_profile,
    install_app_update, open_profile_in_folder, open_release_url, probe_current_ip,
    probe_google_friendly_nodes, refresh_profile, refresh_profile_internal, relaunch_as_admin,
    rename_profile, restart_core, run_purity_check, save_profile_content, save_settings,
    select_proxy, set_profile_update_interval, set_proxy_mode, start_core, start_core_internal,
    stop_core, stop_core_internal, test_group_delays, test_proxy_delay, toggle_system_proxy,
    toggle_tun_mode, update_profile_url,
};
use crate::core::{clash_api, config, sysproxy, system};
use crate::models::ProxyMode;
use crate::state::AppState;

pub const MAIN_TRAY_ID: &str = "main-tray";

pub struct TraySnapshot {
    pub running: bool,
    pub mode: ProxyMode,
    pub tun_enabled: bool,
    pub sys_proxy_enabled: bool,
    pub profile_name: String,
    pub rule_count: usize,
    pub node_count: usize,
}

pub fn mode_display_zh(mode: &ProxyMode) -> &'static str {
    match mode {
        ProxyMode::Rule => "规则 (Rule)",
        ProxyMode::Global => "全局 (Global)",
        ProxyMode::Direct => "直连 (Direct)",
    }
}

pub fn snapshot_from_inner(inner: &mut crate::state::RuntimeInner) -> TraySnapshot {
    let running = inner.child.is_some();
    let mode = inner.meta.mode.clone();
    let tun_enabled = inner.settings.enable_tun && system::is_elevated();
    let sys_proxy_enabled = sysproxy::is_system_proxy_enabled(inner.settings.mixed_port);
    let active_id = inner.meta.active_profile_id.clone();

    let (profile_name, rule_count, node_count) = if let Some(pid) = active_id {
        if let Some(p) = inner.meta.profiles.iter_mut().find(|x| x.id == pid) {
            if p.rule_count == 0 {
                p.rule_count = core::profile::count_rules_for_profile(&p.id);
            }
            (p.name.clone(), p.rule_count, p.node_count)
        } else {
            ("未激活".to_string(), 0, 0)
        }
    } else {
        ("未激活".to_string(), 0, 0)
    };

    TraySnapshot {
        running,
        mode,
        tun_enabled,
        sys_proxy_enabled,
        profile_name,
        rule_count,
        node_count,
    }
}

pub fn build_tray_menu(app: &AppHandle, snap: &TraySnapshot) -> tauri::Result<Menu<tauri::Wry>> {
    let show_item =
        MenuItem::with_id(app, "show", "打开 Shadowrocket 主界面", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let status_mode = MenuItem::with_id(
        app,
        "status_mode",
        format!(
            "状态：{} · 模式：{}",
            if snap.running { "运行中" } else { "待命" },
            mode_display_zh(&snap.mode)
        ),
        false,
        None::<&str>,
    )?;
    let status_rules = MenuItem::with_id(
        app,
        "status_rules",
        format!(
            "配置：{} · {} 条规则 / {} 节点",
            snap.profile_name, snap.rule_count, snap.node_count
        ),
        false,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let mode_rule = CheckMenuItem::with_id(
        app,
        "mode_rule",
        "模式：规则 (Rule)",
        true,
        snap.mode == ProxyMode::Rule,
        None::<&str>,
    )?;
    let mode_global = CheckMenuItem::with_id(
        app,
        "mode_global",
        "模式：全局 (Global)",
        true,
        snap.mode == ProxyMode::Global,
        None::<&str>,
    )?;
    let mode_direct = CheckMenuItem::with_id(
        app,
        "mode_direct",
        "模式：直连 (Direct)",
        true,
        snap.mode == ProxyMode::Direct,
        None::<&str>,
    )?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let toggle_tun = CheckMenuItem::with_id(
        app,
        "toggle_tun",
        "TUN 虚拟网卡",
        true,
        snap.tun_enabled,
        None::<&str>,
    )?;
    let toggle_proxy = CheckMenuItem::with_id(
        app,
        "toggle_sysproxy",
        "系统代理",
        true,
        snap.sys_proxy_enabled,
        None::<&str>,
    )?;
    let sep4 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(
        app,
        "quit",
        "安全退出（自动还原系统代理）",
        true,
        None::<&str>,
    )?;

    Menu::with_items(
        app,
        &[
            &show_item,
            &sep1,
            &status_mode,
            &status_rules,
            &sep2,
            &mode_rule,
            &mode_global,
            &mode_direct,
            &sep3,
            &toggle_tun,
            &toggle_proxy,
            &sep4,
            &quit_item,
        ],
    )
}

pub fn update_tray_menu(app: &AppHandle, snap: &TraySnapshot) {
    if let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) {
        if let Ok(menu) = build_tray_menu(app, snap) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub async fn sync_tray_menu(app: &AppHandle, state: &AppState) {
    let snap = {
        let mut guard = state.inner.lock().await;
        snapshot_from_inner(&mut guard)
    };
    update_tray_menu(app, &snap);
}

pub fn resolve_is_dark(theme: &str) -> bool {
    match theme {
        "dark" => true,
        "light" => false,
        _ => system::is_system_dark_mode(),
    }
}

fn theme_window_colors(is_dark: bool) -> (tauri::window::Color, tauri::Theme) {
    if is_dark {
        (tauri::window::Color(0x16, 0x17, 0x1a, 0xff), tauri::Theme::Dark)
    } else {
        (tauri::window::Color(0xf5, 0xf5, 0xf7, 0xff), tauri::Theme::Light)
    }
}

pub fn resolve_icon_bytes(theme: &str, icon_style: &str) -> (&'static [u8], &'static [u8]) {
    match icon_style {
        "midnight" => (
            include_bytes!("../icons/32x32-dark.png"),
            include_bytes!("../icons/128x128-dark.png"),
        ),
        "porcelain" => (
            include_bytes!("../icons/32x32.png"),
            include_bytes!("../icons/128x128.png"),
        ),
        "cobalt" => (
            include_bytes!("../icons/32x32-cobalt.png"),
            include_bytes!("../icons/128x128-cobalt.png"),
        ),
        _ => {
            if resolve_is_dark(theme) {
                (
                    include_bytes!("../icons/32x32-dark.png"),
                    include_bytes!("../icons/128x128-dark.png"),
                )
            } else {
                (
                    include_bytes!("../icons/32x32.png"),
                    include_bytes!("../icons/128x128.png"),
                )
            }
        }
    }
}

pub fn apply_theme_icons(app: &AppHandle, theme: &str, icon_style: &str) {
    let dark = resolve_is_dark(theme);
    let (tray_bytes, win_bytes) = resolve_icon_bytes(theme, icon_style);

    if let Some(tray) = app.tray_by_id(MAIN_TRAY_ID) {
        if let Ok(img) = Image::from_bytes(tray_bytes) {
            let _ = tray.set_icon(Some(img));
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let (bg, win_theme) = theme_window_colors(dark);
        let _ = win.set_background_color(Some(bg));
        let _ = win.set_theme(Some(win_theme));
        if let Ok(img) = Image::from_bytes(win_bytes) {
            let _ = win.set_icon(img);
        }
    }
}

fn create_main_window(
    app: &AppHandle,
    theme: &str,
    icon_style: &str,
) -> tauri::Result<tauri::WebviewWindow> {
    let is_dark = resolve_is_dark(theme);
    let (bg, win_theme) = theme_window_colors(is_dark);
    let theme_json = serde_json::to_string(theme).unwrap_or_else(|_| "\"system\"".to_string());
    let init_script = format!(
        r##"(function() {{
  var mode = {theme_json};
  var isDark = mode === "dark" || (mode === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  window.__SR_INITIAL_THEME__ = mode;
  window.__SR_INITIAL_DARK__ = isDark;
  try {{ localStorage.setItem("sr_theme", mode); }} catch (e) {{}}
  var apply = function() {{
    var root = document.documentElement;
    if (!root) return;
    root.classList.toggle("dark", isDark);
    root.style.backgroundColor = isDark ? "#16171a" : "#f5f5f7";
    root.style.colorScheme = isDark ? "dark" : "light";
  }};
  apply();
  if (!document.documentElement) {{
    document.addEventListener("DOMContentLoaded", apply, {{ once: true }});
  }}
}})();"##
    );

    let (_, win_bytes) = resolve_icon_bytes(theme, icon_style);
    let mut builder = WebviewWindowBuilder::new(
        app,
        "main",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Shadowrocket")
    .inner_size(1120.0, 740.0)
    .min_inner_size(920.0, 620.0)
    .decorations(false)
    .resizable(true)
    .center()
    .background_color(bg)
    .theme(Some(win_theme))
    .visible(false)
    .initialization_script(&init_script);
    if let Ok(img) = Image::from_bytes(win_bytes) {
        builder = builder.icon(img)?;
    }
    let win = builder.build()?;
    let fallback_win = win.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        if !fallback_win.is_visible().unwrap_or(true) {
            let _ = fallback_win.show();
            let _ = fallback_win.set_focus();
        }
    });
    Ok(win)
}

fn show_or_recreate_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return;
    }

    let state = app.state::<AppState>();
    let (theme, icon_style) = tauri::async_runtime::block_on(async {
        let guard = state.inner.lock().await;
        (
            guard.settings.theme.clone(),
            guard.settings.icon_style.clone(),
        )
    });
    let _ = create_main_window(app, &theme, &icon_style);
}

fn shutdown_cleanup(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.suppress_exit_watcher.store(true, Ordering::SeqCst);
    state.exiting.store(true, Ordering::SeqCst);
    state.schedule_notify.notify_one();

    tauri::async_runtime::block_on(async {
        let _ = stop_core_internal(&state).await;
        let guard = state.inner.lock().await;
        if guard.settings.auto_restore_sysproxy {
            let _ = sysproxy::restore_system_proxy_if_owned(guard.settings.mixed_port);
        }
    });
    system::release_single_instance();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    if !system::acquire_single_instance() {
        return;
    }
    let _ = config::ensure_dirs();
    let app_state = AppState::new();

    let app = tauri::Builder::default()
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_core_status,
            start_core,
            stop_core,
            restart_core,
            download_core,
            toggle_system_proxy,
            toggle_tun_mode,
            relaunch_as_admin,
            set_proxy_mode,
            get_proxies,
            select_proxy,
            test_proxy_delay,
            test_group_delays,
            close_connection,
            close_process_connections,
            close_all_connections,
            get_profiles,
            import_remote_profile,
            import_local_profile,
            create_sample_profile,
            refresh_profile,
            set_profile_update_interval,
            activate_profile,
            delete_profile,
            get_profile_content,
            save_profile_content,
            rename_profile,
            update_profile_url,
            open_profile_in_folder,
            get_rules,
            get_settings,
            save_settings,
            clear_local_privacy_data,
            run_purity_check,
            get_purity_history,
            probe_current_ip,
            probe_google_friendly_nodes,
            check_app_update,
            open_release_url,
            install_app_update
        ])
        .setup(|app| {
            let state = app.state::<AppState>();
            let (initial_theme, initial_icon_style, silent_setting, initial_snap) =
                tauri::async_runtime::block_on(async {
                    let mut guard = state.inner.lock().await;
                    let snap = snapshot_from_inner(&mut guard);
                    (
                        guard.settings.theme.clone(),
                        guard.settings.icon_style.clone(),
                        guard.settings.silent_start,
                        snap,
                    )
                });

            let silent_flag = std::env::args().any(|a| a == "--silent");
            let autostart_flag = std::env::args().any(|a| a == "--autostart");
            let should_hide = silent_flag || silent_setting;

            if autostart_flag || should_hide {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let st = handle.state::<AppState>();
                    let _ = start_core_internal(&st).await;
                    sync_tray_menu(&handle, &st).await;
                });
            }

            let menu = build_tray_menu(app.handle(), &initial_snap)?;

            let (icon_bytes, _) = resolve_icon_bytes(&initial_theme, &initial_icon_style);
            let icon = Image::from_bytes(icon_bytes)
                .expect("valid embedded tray icon");

            TrayIconBuilder::with_id(MAIN_TRAY_ID)
                .icon(icon)
                .tooltip("Shadowrocket 安全纯净代理")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_or_recreate_main_window(tray.app_handle());
                    }
                })
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_or_recreate_main_window(app),
                    "toggle_tun" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let state = handle.state::<AppState>();
                            if !system::is_elevated() {
                                sync_tray_menu(&handle, &state).await;
                                return;
                            }
                            let next_tun = {
                                let guard = state.inner.lock().await;
                                !guard.settings.enable_tun
                            };
                            let _ = crate::commands::toggle_tun_mode_internal(&state, next_tun).await;
                            sync_tray_menu(&handle, &state).await;
                        });
                    }
                    "toggle_sysproxy" => {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let state = handle.state::<AppState>();
                            let port = {
                                let guard = state.inner.lock().await;
                                guard.settings.mixed_port
                            };
                            let currently_enabled = sysproxy::is_system_proxy_enabled(port);
                            let _ = crate::commands::toggle_system_proxy_internal(
                                &state,
                                !currently_enabled,
                            )
                            .await;
                            sync_tray_menu(&handle, &state).await;
                        });
                    }
                    "mode_rule" | "mode_global" | "mode_direct" => {
                        let next_mode = match event.id.as_ref() {
                            "mode_global" => ProxyMode::Global,
                            "mode_direct" => ProxyMode::Direct,
                            _ => ProxyMode::Rule,
                        };
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let state = handle.state::<AppState>();
                            let creds = {
                                let mut guard = state.inner.lock().await;
                                guard.meta.mode = next_mode.clone();
                                let _ = config::save_meta(&guard.meta);
                                match (&guard.controller_addr, &guard.controller_secret) {
                                    (Some(a), Some(s)) if guard.child.is_some() => {
                                        Some((a.clone(), s.clone()))
                                    }
                                    _ => None,
                                }
                            };
                            if let Some((addr, secret)) = creds {
                                let _ = clash_api::set_mode(&addr, &secret, &next_mode).await;
                            }
                            sync_tray_menu(&handle, &state).await;
                        });
                    }
                    "quit" => {
                        shutdown_cleanup(app);
                        app.exit(0);
                    }
                    _ => {}
                })
                .build(app)?;

            if !should_hide {
                let _ = create_main_window(app.handle(), &initial_theme, &initial_icon_style);
            }

            let detect_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let detected = tokio::task::spawn_blocking(system::detect_auto_launch_mode)
                    .await
                    .unwrap_or_else(|_| "off".to_string());
                let state = detect_handle.state::<AppState>();
                let mut guard = state.inner.lock().await;
                if guard.auto_launch_mode == "pending" {
                    guard.auto_launch_mode = detected;
                }
            });

            // Zero-polling background watcher to restore system proxy if mihomo exits unexpectedly
            let watch_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let state = watch_handle.state::<AppState>();
                    if state.exiting.load(Ordering::SeqCst) {
                        break;
                    }

                    let pid_opt = {
                        let guard = state.inner.lock().await;
                        let pid = guard.child.as_ref().and_then(|c| c.id());
                        if pid.is_none() && guard.child.is_some() {
                            drop(guard);
                            crate::commands::check_core_exit_and_restore(&state).await;
                            None
                        } else {
                            pid
                        }
                    };

                    let Some(pid) = pid_opt else {
                        state.core_started_notify.notified().await;
                        continue;
                    };

                    #[cfg(target_os = "windows")]
                    {
                        let _ = tokio::task::spawn_blocking(move || unsafe {
                            use windows_sys::Win32::Foundation::CloseHandle;
                            use windows_sys::Win32::System::Threading::{
                                OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
                            };
                            let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
                            if !handle.is_null() {
                                WaitForSingleObject(handle, INFINITE);
                                CloseHandle(handle);
                            }
                        })
                        .await;
                    }

                    #[cfg(not(target_os = "windows"))]
                    {
                        let _ = pid;
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    }

                    if !state.exiting.load(Ordering::SeqCst)
                        && !state.suppress_exit_watcher.load(Ordering::SeqCst)
                        && crate::commands::check_core_exit_and_restore(&state).await
                    {
                        sync_tray_menu(&watch_handle, &state).await;
                    }
                }
            });

            // Zero-polling event-driven scheduler for automatic profile updates
            let sched_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                use std::collections::HashMap;
                use std::time::{Duration, Instant};

                let mut failed_until: HashMap<String, Instant> = HashMap::new();

                loop {
                    let state = sched_handle.state::<AppState>();
                    if state.exiting.load(Ordering::SeqCst) {
                        break;
                    }

                    let (due_ids, next_wait): (Vec<String>, Option<Duration>) = {
                        let guard = state.inner.lock().await;
                        let now_utc = chrono::Utc::now();
                        let now_mono = Instant::now();
                        let mut due = Vec::new();
                        let mut min_wait: Option<Duration> = None;

                        for p in &guard.meta.profiles {
                            if p.source_type != "remote" || p.update_interval_hours == 0 {
                                continue;
                            }

                            if let Some(&retry_at) = failed_until.get(&p.id) {
                                if retry_at > now_mono {
                                    let w = retry_at - now_mono;
                                    min_wait = Some(min_wait.map_or(w, |m| m.min(w)));
                                    continue;
                                }
                            }

                            let interval_secs = (p.update_interval_hours as i64) * 3600;
                            let elapsed_secs = chrono::DateTime::parse_from_rfc3339(&p.updated_at)
                                .map(|dt| {
                                    now_utc
                                        .signed_duration_since(dt.with_timezone(&chrono::Utc))
                                        .num_seconds()
                                })
                                .unwrap_or(interval_secs);

                            if elapsed_secs >= interval_secs {
                                due.push(p.id.clone());
                            } else {
                                let rem = Duration::from_secs((interval_secs - elapsed_secs) as u64);
                                min_wait = Some(min_wait.map_or(rem, |m| m.min(rem)));
                            }
                        }

                        (due, min_wait)
                    };

                    if !due_ids.is_empty() {
                        for pid in due_ids {
                            if state.exiting.load(Ordering::SeqCst) {
                                break;
                            }
                            match refresh_profile_internal(&state, &pid).await {
                                Ok(_) => {
                                    failed_until.remove(&pid);
                                    sync_tray_menu(&sched_handle, &state).await;
                                }
                                Err(_) => {
                                    // Backoff 30 minutes on transient failure to avoid tight retries
                                    failed_until.insert(
                                        pid,
                                        Instant::now() + Duration::from_secs(1800),
                                    );
                                }
                            }
                        }
                        continue;
                    }

                    match next_wait {
                        None => {
                            // No scheduled remote profiles: sleep indefinitely until config changes
                            state.schedule_notify.notified().await;
                            failed_until.clear();
                        }
                        Some(wait_dur) => {
                            tokio::select! {
                                _ = tokio::time::sleep(wait_dur) => {}
                                _ = state.schedule_notify.notified() => {
                                    failed_until.clear();
                                }
                            }
                        }
                    }
                }
            });

            crate::core::updater::mark_startup_healthy_and_cleanup();

            // Optional background health check for auto-fallback when manual node stalls
            let fallback_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut consecutive_failures: u8 = 0;
                let mut last_checked_node: Option<String> = None;
                loop {
                    tokio::time::sleep(std::time::Duration::from_secs(35)).await;
                    let state = fallback_handle.state::<AppState>();
                    if state.exiting.load(Ordering::SeqCst) {
                        break;
                    }
                    if crate::commands::check_and_fallback_node_if_needed(
                        &state,
                        &mut consecutive_failures,
                        &mut last_checked_node,
                    )
                    .await
                    {
                        sync_tray_menu(&fallback_handle, &state).await;
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let state = app.state::<AppState>();
                let destroy_on_close = state.destroy_window_on_close.load(Ordering::Relaxed);
                if !destroy_on_close {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building ClearLink application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            let state = app_handle.state::<AppState>();
            if code.is_none() && !state.exiting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            let state = app_handle.state::<AppState>();
            if !state.exiting.load(Ordering::SeqCst) {
                shutdown_cleanup(app_handle);
            }
        }
        _ => {}
    });
}
