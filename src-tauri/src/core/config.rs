use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use crate::models::{AppSettings, PersistedMeta, PurityReport, SysProxyBackup};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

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

    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let pid = std::process::id();
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));

    let write_res = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        file.write_all(data)
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("刷新临时文件到磁盘失败: {e}"))?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    #[cfg(target_os = "windows")]
    let replace_res = {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{
            MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
        };

        let mut src_wide: Vec<u16> = tmp.as_os_str().encode_wide().collect();
        src_wide.push(0);
        let mut dst_wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        dst_wide.push(0);

        let mut last_err = None;
        for attempt in 0..6u64 {
            let ok = unsafe {
                MoveFileExW(
                    src_wide.as_ptr(),
                    dst_wide.as_ptr(),
                    MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
                )
            };
            if ok != 0 {
                last_err = None;
                break;
            }
            let err = std::io::Error::last_os_error();
            let raw = err.raw_os_error().unwrap_or(0);
            last_err = Some(err);
            if (raw == 5 || raw == 32) && attempt < 5 {
                std::thread::sleep(std::time::Duration::from_millis(30 * (attempt + 1)));
                continue;
            }
            break;
        }
        match last_err {
            None => Ok(()),
            Some(err) => Err(format!("原子替换文件失败: {err}")),
        }
    };

    #[cfg(not(target_os = "windows"))]
    let replace_res = fs::rename(&tmp, path).map_err(|e| format!("原子替换文件失败: {e}"));

    if let Err(e) = replace_res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    Ok(())
}

fn read_json_with_retry<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    for attempt in 0..3u8 {
        match fs::read_to_string(path) {
            Ok(s) => return serde_json::from_str(&s).unwrap_or_default(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return T::default(),
            Err(_) if attempt < 2 => {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(_) => return T::default(),
        }
    }
    T::default()
}

pub fn load_settings() -> AppSettings {
    read_json_with_retry(&settings_path())
}

pub fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    atomic_write_bytes(&settings_path(), &json)
}

pub fn load_meta() -> PersistedMeta {
    read_json_with_retry(&meta_path())
}

pub fn save_meta(meta: &PersistedMeta) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(meta).map_err(|e| e.to_string())?;
    atomic_write_bytes(&meta_path(), &json)
}

pub fn load_purity_history() -> Vec<PurityReport> {
    read_json_with_retry(&purity_history_path())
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
    read_json_with_retry(&sysproxy_backup_path())
}

pub fn save_sysproxy_backup(backup: &SysProxyBackup) -> Result<(), String> {
    let _ = ensure_dirs();
    let json = serde_json::to_vec_pretty(backup).map_err(|e| e.to_string())?;
    atomic_write_bytes(&sysproxy_backup_path(), &json)
}
