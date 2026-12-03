use crate::core::config::{load_sysproxy_backup, save_sysproxy_backup};
use crate::models::SysProxyBackup;

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    use winreg::enums::*;
    use winreg::RegKey;

    const INTERNET_SETTINGS_KEY: &str =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings";
    const DEFAULT_BYPASS: &str = "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>";

    fn notify_wininet() {
        unsafe {
            InternetSetOptionW(null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, null_mut(), 0);
            InternetSetOptionW(null_mut(), INTERNET_OPTION_REFRESH, null_mut(), 0);
        }
    }

    pub fn is_system_proxy_server_active(expected_server: &str) -> bool {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let Ok(key) = hkcu.open_subkey_with_flags(INTERNET_SETTINGS_KEY, KEY_READ) else {
            return false;
        };
        let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
        let server: String = key.get_value("ProxyServer").unwrap_or_default();
        enabled == 1 && server == expected_server
    }

    pub fn is_system_proxy_enabled(port: u16) -> bool {
        is_system_proxy_server_active(&format!("127.0.0.1:{port}"))
    }

    pub fn enable_system_proxy(port: u16) -> Result<(), String> {
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(INTERNET_SETTINGS_KEY)
            .map_err(|e| format!("打开系统代理注册表失败: {e}"))?;

        let target_server = format!("127.0.0.1:{port}");
        let mut backup = load_sysproxy_backup();
        if !backup.active {
            let prev_enable: u32 = key.get_value("ProxyEnable").unwrap_or(0);
            let prev_server: Option<String> = key.get_value("ProxyServer").ok();
            let prev_override: Option<String> = key.get_value("ProxyOverride").ok();
            backup = SysProxyBackup {
                active: true,
                prev_enable,
                prev_server,
                prev_override,
                owned_server: Some(target_server.clone()),
            };
            save_sysproxy_backup(&backup)?;
        } else if backup.owned_server.as_deref() != Some(target_server.as_str()) {
            backup.owned_server = Some(target_server.clone());
            save_sysproxy_backup(&backup)?;
        }

        key.set_value("ProxyEnable", &1u32)
            .map_err(|e| format!("写入 ProxyEnable 失败: {e}"))?;
        key.set_value("ProxyServer", &target_server)
            .map_err(|e| format!("写入 ProxyServer 失败: {e}"))?;
        key.set_value("ProxyOverride", &DEFAULT_BYPASS)
            .map_err(|e| format!("写入 ProxyOverride 失败: {e}"))?;

        notify_wininet();
        Ok(())
    }

    pub fn restore_system_proxy() -> Result<(), String> {
        let backup = load_sysproxy_backup();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(INTERNET_SETTINGS_KEY)
            .map_err(|e| format!("打开系统代理注册表失败: {e}"))?;

        if backup.active {
            key.set_value("ProxyEnable", &backup.prev_enable)
                .map_err(|e| format!("还原 ProxyEnable 失败: {e}"))?;
            match backup.prev_server {
                Some(ref s) => {
                    let _ = key.set_value("ProxyServer", s);
                }
                None => {
                    let _ = key.delete_value("ProxyServer");
                }
            }
            match backup.prev_override {
                Some(ref s) => {
                    let _ = key.set_value("ProxyOverride", s);
                }
                None => {
                    let _ = key.delete_value("ProxyOverride");
                }
            }
            save_sysproxy_backup(&SysProxyBackup::default())?;
        } else {
            let _ = key.set_value("ProxyEnable", &0u32);
        }

        notify_wininet();
        Ok(())
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::*;

    pub fn is_system_proxy_server_active(expected_server: &str) -> bool {
        let b = load_sysproxy_backup();
        b.active && b.owned_server.as_deref() == Some(expected_server)
    }

    pub fn is_system_proxy_enabled(_port: u16) -> bool {
        load_sysproxy_backup().active
    }

    pub fn enable_system_proxy(port: u16) -> Result<(), String> {
        let mut b = load_sysproxy_backup();
        b.active = true;
        b.owned_server = Some(format!("127.0.0.1:{port}"));
        save_sysproxy_backup(&b)
    }

    pub fn restore_system_proxy() -> Result<(), String> {
        save_sysproxy_backup(&SysProxyBackup::default())
    }
}

pub use platform::{
    enable_system_proxy, is_system_proxy_enabled, is_system_proxy_server_active,
    restore_system_proxy,
};

pub fn restore_system_proxy_if_owned(port: u16) -> Result<(), String> {
    let backup = load_sysproxy_backup();
    let owned_active = match backup.owned_server.as_deref() {
        Some(owned) => is_system_proxy_server_active(owned) || is_system_proxy_enabled(port),
        None => is_system_proxy_enabled(port),
    };
    if owned_active {
        restore_system_proxy()?;
    } else if backup.active {
        save_sysproxy_backup(&SysProxyBackup::default())?;
    }
    Ok(())
}
