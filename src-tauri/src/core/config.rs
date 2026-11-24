use std::fs;
use std::path::{Path, PathBuf};
use crate::models::{AppSettings, PersistedMeta, PurityReport, SysProxyBackup};

pub fn app_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join("ClearLink");
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".config").join("ClearLink");
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join(".clearlink")
}

pub fn ensure_dirs() -> Result<PathBuf, String> {
    let base = app_data_dir();
    fs::create_dir_all(base.join("profiles")).map_err(|e| e.to_string())?;
    fs::create_dir_all(base.join("bin")).map_err(|e| e.to_string())?;
    Ok(base)
}

pub fn settings_path() -> PathBuf {
    app_data_dir().join("settings.json")
}

pub fn meta_path() -> PathBuf {
    app_data_dir().join("meta.json")
}

pub fn purity_history_path() -> PathBuf {
    app_data_dir().join("purity_history.json")
}

pub fn sysproxy_backup_path() -> PathBuf {
    app_data_dir().join("sysproxy_backup.json")
}

pub fn profiles_dir() -> PathBuf {
    app_data_dir().join("profiles")
}

pub fn bin_dir() -> PathBuf {
    app_data_dir().join("bin")
}

pub fn runtime_config_path() -> PathBuf {
    app_data_dir().join("runtime.yaml")
}

pub fn atomic_write_bytes(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, data).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("原子替换文件失败: {e}"))?;
    Ok(())
}

pub fn load_settings() -> AppSettings {
    let p = settings_path();
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    atomic_write_bytes(&settings_path(), &json)
}

pub fn load_meta() -> PersistedMeta {
    fs::read_to_string(meta_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_meta(meta: &PersistedMeta) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(meta).map_err(|e| e.to_string())?;
    atomic_write_bytes(&meta_path(), &json)
}

pub fn load_purity_history() -> Vec<PurityReport> {
    fs::read_to_string(purity_history_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_purity_history(reports: &[PurityReport]) -> Result<(), String> {
    let _ = ensure_dirs();
    let capped: Vec<&PurityReport> = reports.iter().take(30).collect();
    let json = serde_json::to_vec_pretty(&capped).map_err(|e| e.to_string())?;
    atomic_write_bytes(&purity_history_path(), &json)
}

pub fn clear_purity_history() -> Result<(), String> {
    let p = purity_history_path();
    if p.exists() {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn load_sysproxy_backup() -> SysProxyBackup {
    fs::read_to_string(sysproxy_backup_path())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_sysproxy_backup(backup: &SysProxyBackup) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(backup).map_err(|e| e.to_string())?;
    atomic_write_bytes(&sysproxy_backup_path(), &json)
}
