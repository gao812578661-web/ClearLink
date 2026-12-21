import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AppSettings,
  AppUpdateInfo,
  CoreStatus,
  GoogleNodeProbe,
  ProfileItem,
  ProxiesPayload,
  ProxyMode,
  PurityReport,
  QuickIpInfo,
  RuleItem,
} from "../types";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function winMinimize(): Promise<void> {
  if (!isTauriEnv()) return;
  await getCurrentWindow().minimize();
}

export async function winToggleMaximize(): Promise<void> {
  if (!isTauriEnv()) return;
  const w = getCurrentWindow();
  const max = await w.isMaximized();
  if (max) await w.unmaximize();
  else await w.maximize();
}

export async function winClose(): Promise<void> {
  if (!isTauriEnv()) return;
  await getCurrentWindow().close();
}

export async function winStartDragging(): Promise<void> {
  if (!isTauriEnv()) return;
  await getCurrentWindow().startDragging();
}

export async function winShowAndFocus(): Promise<void> {
  if (!isTauriEnv()) return;
  const w = getCurrentWindow();
  await w.show();
  await w.setFocus();
}

export const api = {
  getCoreStatus: () => invoke<CoreStatus>("get_core_status"),
  startCore: () => invoke<CoreStatus>("start_core"),
  stopCore: () => invoke<CoreStatus>("stop_core"),
  restartCore: () => invoke<CoreStatus>("restart_core"),
  downloadCore: () => invoke<string>("download_core"),

  toggleSystemProxy: (enable: boolean) =>
    invoke<CoreStatus>("toggle_system_proxy", { enable }),
  toggleTunMode: (enable: boolean) =>
    invoke<CoreStatus>("toggle_tun_mode", { enable }),
  relaunchAsAdmin: () => invoke<void>("relaunch_as_admin"),
  setProxyMode: (mode: ProxyMode) =>
    invoke<CoreStatus>("set_proxy_mode", { mode }),

  getProxies: () => invoke<ProxiesPayload>("get_proxies"),
  selectProxy: (group: string, node: string) =>
    invoke<void>("select_proxy", { group, node }),
  testProxyDelay: (node: string, timeoutMs = 4500) =>
    invoke<number>("test_proxy_delay", { node, timeoutMs }),
  testGroupDelays: (group: string, timeoutMs = 4500) =>
    invoke<Record<string, number>>("test_group_delays", { group, timeoutMs }),
  probeGoogleFriendlyNodes: (nodes: string[], timeoutMs = 6500) =>
    invoke<GoogleNodeProbe[]>("probe_google_friendly_nodes", { nodes, timeoutMs }),

  closeConnection: (id: string) => invoke<void>("close_connection", { id }),
  closeProcessConnections: (processName: string) =>
    invoke<number>("close_process_connections", { processName }),
  closeAllConnections: () => invoke<void>("close_all_connections"),

  getProfiles: () => invoke<ProfileItem[]>("get_profiles"),
  importRemoteProfile: (
    name: string,
    url: string,
    updateIntervalHours = 0
  ) =>
    invoke<ProfileItem>("import_remote_profile", {
      name,
      url,
      updateIntervalHours,
    }),
  importLocalProfile: (name: string, yamlContent: string) =>
    invoke<ProfileItem>("import_local_profile", { name, yamlContent }),
  refreshProfile: (id: string) => invoke<ProfileItem>("refresh_profile", { id }),
  setProfileUpdateInterval: (id: string, intervalHours: number) =>
    invoke<ProfileItem>("set_profile_update_interval", { id, intervalHours }),
  activateProfile: (id: string) => invoke<CoreStatus>("activate_profile", { id }),
  deleteProfile: (id: string) => invoke<void>("delete_profile", { id }),
  createSampleProfile: () => invoke<ProfileItem>("create_sample_profile"),
  getProfileContent: (id: string) => invoke<string>("get_profile_content", { id }),
  saveProfileContent: (id: string, yamlContent: string) =>
    invoke<ProfileItem>("save_profile_content", { id, yamlContent }),
  renameProfile: (id: string, newName: string) =>
    invoke<ProfileItem>("rename_profile", { id, newName }),
  updateProfileUrl: (id: string, newUrl: string, refreshNow = true) =>
    invoke<ProfileItem>("update_profile_url", { id, newUrl, refreshNow }),
  openProfileInFolder: (id: string) =>
    invoke<void>("open_profile_in_folder", { id }),

  getRules: () => invoke<RuleItem[]>("get_rules"),

  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) =>
    invoke<AppSettings>("save_settings", { settings }),
  clearLocalPrivacyData: () => invoke<void>("clear_local_privacy_data"),

  runPurityCheck: (compareDirect: boolean) =>
    invoke<PurityReport>("run_purity_check", { compareDirect }),
  getPurityHistory: () => invoke<PurityReport[]>("get_purity_history"),
  probeCurrentIp: () => invoke<QuickIpInfo>("probe_current_ip"),

  checkAppUpdate: () => invoke<AppUpdateInfo>("check_app_update"),
  openReleaseUrl: (url: string) => invoke<void>("open_release_url", { url }),
  installAppUpdate: () => invoke<string>("install_app_update"),

  openMainWindow: () => invoke<void>("open_main_window"),
  hideMiniWindow: () => invoke<void>("hide_mini_window"),
  setMiniPinned: (pinned: boolean) => invoke<boolean>("set_mini_pinned", { pinned }),
  getMiniPinned: () => invoke<boolean>("get_mini_pinned"),
  toggleLightweightMode: () => invoke<boolean>("toggle_lightweight_mode"),
  quitApp: () => invoke<void>("quit_app"),
};
