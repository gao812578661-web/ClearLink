export type PageId =
  | "dashboard"
  | "proxies"
  | "chains"
  | "rules"
  | "purity"
  | "profiles"
  | "settings";

export interface RuleItem {
  ruleType: string;
  payload: string;
  proxy: string;
}

export type ProxyMode = "rule" | "global" | "direct";
export type ThemeMode = "system" | "light" | "dark";
export type IconStyle = "auto" | "midnight" | "porcelain" | "cobalt";
export type TrayClickAction = "mini" | "main";

export interface CoreStatus {
  running: boolean;
  coreInstalled: boolean;
  coreVersion: string | null;
  controllerAddr: string | null;
  controllerSecret: string | null;
  mixedPort: number;
  sysProxyEnabled: boolean;
  sysProxyBackupActive: boolean;
  tunEnabled: boolean;
  isAdmin: boolean;
  autoLaunchMode?: "task" | "registry" | "off";
  mode: ProxyMode;
  activeProfileId: string | null;
  activeProfileName: string | null;
  dohEnabled: boolean;
  lastError: string | null;
}

export interface ProxyNode {
  name: string;
  nodeType: string;
  delay: number | null; // ms, null = untested, 0 = timeout
  alive: boolean;
}

export interface ProxyGroup {
  name: string;
  groupType: string;
  now: string;
  all: string[];
}

export interface ProxiesPayload {
  groups: ProxyGroup[];
  nodes: Record<string, ProxyNode>;
}

export type GoogleRegionPref = "us" | "all";

export interface GoogleNodeProbe {
  nodeName: string;
  googleOk: boolean;
  googleDelayMs: number | null;
  geminiOk: boolean;
  geminiDelayMs: number | null;
  apiOk: boolean;
  apiDelayMs: number | null;
  stable: boolean;
  jitterMs: number | null;
  probedAt?: number;
}

export interface SubscriptionInfo {
  upload: number;
  download: number;
  total: number;
  expire: number | null;
}

export interface QuickIpInfo {
  ip: string;
  country: string;
  city: string;
  asn: string;
  isp: string;
  latencyMs: number;
  checkedAt: string;
  viaProxy: boolean;
}

export interface ProfileItem {
  id: string;
  name: string;
  sourceType: "remote" | "local";
  url: string | null;
  updatedAt: string;
  nodeCount: number;
  fileSize: number;
  lastError: string | null;
  updateIntervalHours: number;
  subscriptionInfo?: SubscriptionInfo | null;
}

export interface AppSettings {
  mixedPort: number;
  enableDohFakeip: boolean;
  autoRestoreSysproxy: boolean;
  destroyWindowOnClose: boolean;
  disableDiskLogs: boolean;
  theme: ThemeMode;
  iconStyle: IconStyle;
  ipqsApiKey: string;
  abuseIpdbApiKey: string;
  customCorePath: string;
  allowLan: boolean;
  enableTun: boolean;
  autoCloseConnection: boolean;
  autoLaunch: boolean;
  silentStart: boolean;
  bypassLan: boolean;
  useSystemHosts: boolean;
  autoFallbackNode: boolean;
  trayClickAction: TrayClickAction;
}

export interface PuritySourceResult {
  provider: string;
  status: "ok" | "error" | "skipped";
  latencyMs: number;
  ip: string | null;
  country: string | null;
  countryCode?: string | null;
  asn: string | null;
  isp: string | null;
  ipType: string | null; // residential / isp / hosting / mobile / business
  isVpn: boolean | null;
  isProxy: boolean | null;
  isTor: boolean | null;
  isHosting: boolean | null;
  isAbuser: boolean | null;
  fraudScore: number | null;
  note: string | null;
}

export interface ScoreDeduction {
  reason: string;
  points: number;
}

export interface GoogleGeminiAssessment {
  score: number;
  grade: "clean" | "low" | "medium" | "high";
  countryCode: string;
  countryMismatch: boolean;
  isCloudAsn: boolean;
  googleStatus: string;
  geminiStatus: string;
  accountAdvice: string;
  geminiNote: string;
  deductions: ScoreDeduction[];
}

export interface PurityReport {
  id: string;
  checkedAt: string;
  exitIp: string;
  directIp: string | null;
  ipMatchWarning: boolean;
  dnsLeakRisk: "low" | "medium" | "high";
  dnsLeakNote: string;
  score: number; // 0 - 100
  grade: "clean" | "low" | "medium" | "high";
  country: string;
  city: string;
  asn: string;
  isp: string;
  ipType: string;
  flags: {
    vpn: boolean;
    proxy: boolean;
    tor: boolean;
    hosting: boolean;
    abuser: boolean;
  };
  sources: PuritySourceResult[];
  nodeName: string | null;
  generalDeductions?: ScoreDeduction[];
  googleGemini?: GoogleGeminiAssessment | null;
}

export interface ClashConnectionMetadata {
  network: string;
  type: string;
  sourceIP: string;
  destinationIP: string;
  sourcePort: string;
  destinationPort: string;
  host: string;
  dnsMode: string;
  process: string;
  processPath: string;
  remoteDestination?: string;
}

export interface ClashConnection {
  id: string;
  metadata: ClashConnectionMetadata;
  upload: number;
  download: number;
  start: string;
  chains: string[];
  rule: string;
  rulePayload: string;
}

export interface ClashConnectionsStream {
  downloadTotal: number;
  uploadTotal: number;
  connections: ClashConnection[];
  memory?: number;
}

export interface AppChainGroup {
  processName: string;
  processPath: string;
  activeCount: number;
  totalUpload: number;
  totalDownload: number;
  primaryOutlet: string;
  primaryRule: string;
  connections: ClashConnection[];
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  publishedAt: string | null;
  notes: string;
  releaseUrl: string;
  portableDownloadUrl: string | null;
  portableAssetName: string | null;
  message: string;
}
