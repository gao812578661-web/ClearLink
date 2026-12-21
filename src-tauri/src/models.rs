use serde::{Deserialize, Serialize};
use std::collections::HashMap;

fn default_true() -> bool {
    true
}

fn default_icon_style() -> String {
    "auto".to_string()
}

fn default_tray_click_action() -> String {
    "mini".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ProxyMode {
    Rule,
    Global,
    Direct,
}

impl Default for ProxyMode {
    fn default() -> Self {
        Self::Rule
    }
}

impl ProxyMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Rule => "rule",
            Self::Global => "global",
            Self::Direct => "direct",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreStatus {
    pub running: bool,
    pub core_installed: bool,
    pub core_version: Option<String>,
    pub controller_addr: Option<String>,
    pub controller_secret: Option<String>,
    pub mixed_port: u16,
    pub sys_proxy_enabled: bool,
    pub sys_proxy_backup_active: bool,
    pub tun_enabled: bool,
    pub is_admin: bool,
    pub auto_launch_mode: String,
    pub mode: ProxyMode,
    pub active_profile_id: Option<String>,
    pub active_profile_name: Option<String>,
    pub doh_enabled: bool,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub mixed_port: u16,
    pub enable_doh_fakeip: bool,
    pub auto_restore_sysproxy: bool,
    pub destroy_window_on_close: bool,
    pub disable_disk_logs: bool,
    pub theme: String,
    pub ipqs_api_key: String,
    pub abuse_ipdb_api_key: String,
    pub custom_core_path: String,
    pub allow_lan: bool,
    #[serde(default = "default_true")]
    pub enable_tun: bool,
    #[serde(default = "default_true")]
    pub auto_close_connection: bool,
    #[serde(default)]
    pub auto_launch: bool,
    #[serde(default)]
    pub silent_start: bool,
    #[serde(default = "default_true")]
    pub bypass_lan: bool,
    #[serde(default)]
    pub use_system_hosts: bool,
    #[serde(default)]
    pub auto_fallback_node: bool,
    #[serde(default = "default_icon_style")]
    pub icon_style: String,
    #[serde(default = "default_tray_click_action")]
    pub tray_click_action: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            mixed_port: 8080,
            enable_doh_fakeip: true,
            auto_restore_sysproxy: true,
            destroy_window_on_close: true,
            disable_disk_logs: true,
            theme: "dark".to_string(),
            ipqs_api_key: String::new(),
            abuse_ipdb_api_key: String::new(),
            custom_core_path: String::new(),
            allow_lan: false,
            enable_tun: true,
            auto_close_connection: true,
            auto_launch: false,
            silent_start: false,
            bypass_lan: true,
            use_system_hosts: false,
            auto_fallback_node: false,
            icon_style: "auto".to_string(),
            tray_click_action: "mini".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubscriptionInfo {
    pub upload: u64,
    pub download: u64,
    pub total: u64,
    pub expire: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickIpInfo {
    pub ip: String,
    pub country: String,
    pub city: String,
    pub asn: String,
    pub isp: String,
    pub latency_ms: u64,
    pub checked_at: String,
    pub via_proxy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileItem {
    pub id: String,
    pub name: String,
    pub source_type: String,
    pub url: Option<String>,
    pub updated_at: String,
    pub node_count: usize,
    #[serde(default)]
    pub rule_count: usize,
    pub file_size: u64,
    pub last_error: Option<String>,
    #[serde(default)]
    pub update_interval_hours: u32,
    #[serde(default)]
    pub subscription_info: Option<SubscriptionInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyNode {
    pub name: String,
    pub node_type: String,
    pub delay: Option<u64>,
    pub alive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyGroup {
    pub name: String,
    pub group_type: String,
    pub now: String,
    pub all: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxiesPayload {
    pub groups: Vec<ProxyGroup>,
    pub nodes: HashMap<String, ProxyNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleNodeProbe {
    pub node_name: String,
    pub google_ok: bool,
    pub google_delay_ms: Option<u64>,
    pub gemini_ok: bool,
    pub gemini_delay_ms: Option<u64>,
    #[serde(default)]
    pub api_ok: bool,
    #[serde(default)]
    pub api_delay_ms: Option<u64>,
    #[serde(default)]
    pub stable: bool,
    #[serde(default)]
    pub jitter_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleItem {
    pub rule_type: String,
    pub payload: String,
    pub proxy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PuritySourceResult {
    pub provider: String,
    pub status: String,
    pub latency_ms: u64,
    pub ip: Option<String>,
    pub country: Option<String>,
    #[serde(default)]
    pub country_code: Option<String>,
    pub asn: Option<String>,
    pub isp: Option<String>,
    pub ip_type: Option<String>,
    pub is_vpn: Option<bool>,
    pub is_proxy: Option<bool>,
    pub is_tor: Option<bool>,
    pub is_hosting: Option<bool>,
    pub is_abuser: Option<bool>,
    pub fraud_score: Option<u32>,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurityFlags {
    pub vpn: bool,
    pub proxy: bool,
    pub tor: bool,
    pub hosting: bool,
    pub abuser: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScoreDeduction {
    pub reason: String,
    pub points: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleGeminiAssessment {
    pub score: u8,
    pub grade: String,
    pub country_code: String,
    pub country_mismatch: bool,
    pub is_cloud_asn: bool,
    pub google_status: String,
    pub gemini_status: String,
    pub account_advice: String,
    pub gemini_note: String,
    pub deductions: Vec<ScoreDeduction>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurityReport {
    pub id: String,
    pub checked_at: String,
    pub exit_ip: String,
    pub direct_ip: Option<String>,
    pub ip_match_warning: bool,
    pub dns_leak_risk: String,
    pub dns_leak_note: String,
    pub score: u8,
    pub grade: String,
    pub country: String,
    pub city: String,
    pub asn: String,
    pub isp: String,
    pub ip_type: String,
    pub flags: PurityFlags,
    pub sources: Vec<PuritySourceResult>,
    pub node_name: Option<String>,
    #[serde(default)]
    pub general_deductions: Vec<ScoreDeduction>,
    #[serde(default)]
    pub google_gemini: Option<GoogleGeminiAssessment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PersistedMeta {
    pub active_profile_id: Option<String>,
    pub mode: ProxyMode,
    pub profiles: Vec<ProfileItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SysProxyBackup {
    pub active: bool,
    pub prev_enable: u32,
    pub prev_server: Option<String>,
    pub prev_override: Option<String>,
    #[serde(default)]
    pub owned_server: Option<String>,
    #[serde(default)]
    pub pending_server: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub published_at: Option<String>,
    pub notes: String,
    pub release_url: String,
    pub portable_download_url: Option<String>,
    pub portable_asset_name: Option<String>,
    pub message: String,
}
