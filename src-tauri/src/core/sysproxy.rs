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

    fn delete_value_allow_missing(key: &RegKey, name: &str) -> Result<(), String> {
        match key.delete_value(name) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(format!("删除 {name} 失败: {e}")),
        }
    }

    fn apply_backup_to_registry(key: &RegKey, backup: &SysProxyBackup) -> Result<(), String> {
        if backup.active {
            key.set_value("ProxyEnable", &backup.prev_enable)
                .map_err(|e| format!("还原 ProxyEnable 失败: {e}"))?;
            match backup.prev_server {
                Some(ref s) => key
                    .set_value("ProxyServer", s)
                    .map_err(|e| format!("还原 ProxyServer 失败: {e}"))?,
                None => delete_value_allow_missing(key, "ProxyServer")?,
            }
            match backup.prev_override {
                Some(ref s) => key
                    .set_value("ProxyOverride", s)
                    .map_err(|e| format!("还原 ProxyOverride 失败: {e}"))?,
                None => delete_value_allow_missing(key, "ProxyOverride")?,
            }
        } else {
            key.set_value("ProxyEnable", &0u32)
                .map_err(|e| format!("关闭 ProxyEnable 失败: {e}"))?;
        }
        notify_wininet();
        Ok(())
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
                owned_server: None,
                pending_server: None,
            };
            save_sysproxy_backup(&backup)?;
        }

        let write_res: Result<(), String> = (|| {
            key.set_value("ProxyOverride", &DEFAULT_BYPASS)
                .map_err(|e| format!("写入 ProxyOverride 失败: {e}"))?;
            key.set_value("ProxyServer", &target_server)
                .map_err(|e| format!("写入 ProxyServer 失败: {e}"))?;
            key.set_value("ProxyEnable", &1u32)
                .map_err(|e| format!("写入 ProxyEnable 失败: {e}"))?;
            notify_wininet();

            if backup.owned_server.as_deref() != Some(target_server.as_str())
                || backup.pending_server.is_some()
            {
                backup.owned_server = Some(target_server.clone());
                backup.pending_server = None;
                save_sysproxy_backup(&backup)?;
            }
            Ok(())
        })();

        if let Err(err) = write_res {
            return match apply_backup_to_registry(&key, &backup) {
                Ok(()) => {
                    let _ = save_sysproxy_backup(&SysProxyBackup::default());
                    Err(format!("{err}；已自动还原原系统代理"))
                }
                Err(rb_err) => {
                    backup.pending_server = Some(target_server);
                    let _ = save_sysproxy_backup(&backup);
                    Err(format!(
                        "{err}；尝试还原原系统代理也失败（{rb_err}），已保留原备份与待恢复记录"
                    ))
                }
            };
        }

        Ok(())
    }

    pub fn restore_system_proxy() -> Result<(), String> {
        let backup = load_sysproxy_backup();
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let (key, _) = hkcu
            .create_subkey(INTERNET_SETTINGS_KEY)
            .map_err(|e| format!("打开系统代理注册表失败: {e}"))?;

        apply_backup_to_registry(&key, &backup)?;
        if backup.active {
            save_sysproxy_backup(&SysProxyBackup::default())?;
        }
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
        b.pending_server = None;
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

pub fn restore_system_proxy_if_owned(port: u16) -> Result<bool, String> {
    let backup = load_sysproxy_backup();
    let owned_active = if backup.owned_server.is_some() || backup.pending_server.is_some() {
        backup
            .owned_server
            .as_deref()
            .is_some_and(is_system_proxy_server_active)
            || backup
                .pending_server
                .as_deref()
                .is_some_and(is_system_proxy_server_active)
    } else {
        is_system_proxy_enabled(port)
    };

    if owned_active {
        restore_system_proxy()?;
        Ok(true)
    } else {
        if backup.active {
            save_sysproxy_backup(&SysProxyBackup::default())?;
        }
        Ok(false)
    }
}
