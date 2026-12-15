use std::sync::atomic::AtomicBool;
use tokio::process::Child;
use tokio::sync::{Mutex, Notify};

use crate::core::config::{load_meta, load_purity_history, load_settings};
use crate::models::{AppSettings, PersistedMeta, PurityReport};

pub struct RuntimeInner {
    pub child: Option<Child>,
    pub controller_addr: Option<String>,
    pub controller_secret: Option<String>,
    pub sub_proxy_port: Option<u16>,
    pub core_version: Option<String>,
    pub last_error: Option<String>,
    pub auto_launch_mode: String,
    pub settings: AppSettings,
    pub meta: PersistedMeta,
    pub purity_history: Vec<PurityReport>,
}

pub struct AppState {
    pub inner: Mutex<RuntimeInner>,
    pub profile_op_lock: Mutex<()>,
    pub core_op_lock: Mutex<()>,
    pub core_download_lock: Mutex<()>,
    pub update_op_lock: Mutex<()>,
    pub exiting: AtomicBool,
    pub suppress_exit_watcher: AtomicBool,
    pub destroy_window_on_close: AtomicBool,
    pub auto_fallback_node: AtomicBool,
    pub schedule_notify: Notify,
    pub core_started_notify: Notify,
}

impl AppState {
    pub fn new() -> Self {
        let settings = load_settings();
        let destroy_on_close = settings.destroy_window_on_close;
        let auto_fallback = settings.auto_fallback_node;
        Self {
            inner: Mutex::new(RuntimeInner {
                child: None,
                controller_addr: None,
                controller_secret: None,
                sub_proxy_port: None,
                core_version: None,
                last_error: None,
                auto_launch_mode: "pending".to_string(),
                settings,
                meta: load_meta(),
                purity_history: load_purity_history(),
            }),
            profile_op_lock: Mutex::new(()),
            core_op_lock: Mutex::new(()),
            core_download_lock: Mutex::new(()),
            update_op_lock: Mutex::new(()),
            exiting: AtomicBool::new(false),
            suppress_exit_watcher: AtomicBool::new(false),
            destroy_window_on_close: AtomicBool::new(destroy_on_close),
            auto_fallback_node: AtomicBool::new(auto_fallback),
            schedule_notify: Notify::new(),
            core_started_notify: Notify::new(),
        }
    }
}
