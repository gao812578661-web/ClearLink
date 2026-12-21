import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Power,
  ShieldCheck,
  Activity,
  GitBranch,
  ArrowUpRight,
  ArrowDownLeft,
  Download,
  RefreshCw,
  AlertTriangle,
  Lock,
  ShieldAlert,
  Globe,
  Gauge,
  Copy,
  Check,
} from "lucide-react";
import type {
  ClashConnectionsStream,
  CoreStatus,
  PageId,
  ProxiesPayload,
  ProxyMode,
  PurityReport,
  QuickIpInfo,
} from "../types";
import {
  delayColor,
  formatBytes,
  formatSpeed,
  formatTime,
} from "../utils/format";
import {
  groupTypeLabel,
  pickDefaultGroup,
  resolveProxyChain,
} from "../utils/proxy";
import { MacSelect } from "../components/MacSelect";

interface DashboardProps {
  status: CoreStatus | null;
  stream: ClashConnectionsStream;
  coreMemory?: number;
  speedHistory: { up: number; down: number }[];
  latestPurity: PurityReport | null;
  proxies: ProxiesPayload | null;
  selectedGroupName: string;
  switchingProxy: boolean;
  autoDelayTesting?: boolean;
  ruleCount: number;
  quickIp: QuickIpInfo | null;
  ipLoading: boolean;
  ipError: string | null;
  busyAction: string | null;
  onStartStopCore: () => void;
  onDownloadCore: () => void;
  onToggleSysProxy: (enable: boolean) => void;
  onToggleTun: (enable: boolean) => void;
  onRelaunchAdmin: () => void;
  onChangeMode: (mode: ProxyMode) => void;
  onNavigate: (page: PageId) => void;
  onSelectGroup: (group: string) => void;
  onSelectNode: (group: string, node: string) => Promise<void>;
  onTestNode: (node: string) => Promise<void>;
  onRefreshIp: () => Promise<void>;
}

export const Dashboard: React.FC<DashboardProps> = ({
  status,
  stream,
  coreMemory,
  speedHistory,
  latestPurity,
  proxies,
  selectedGroupName,
  switchingProxy,
  autoDelayTesting = false,
  ruleCount,
  quickIp,
  ipLoading,
  ipError,
  busyAction,
  onStartStopCore,
  onDownloadCore,
  onToggleSysProxy,
  onToggleTun,
  onRelaunchAdmin,
  onChangeMode,
  onNavigate,
  onSelectGroup,
  onSelectNode,
  onTestNode,
  onRefreshIp,
}) => {
  const [switchingNode, setSwitchingNode] = useState(false);
  const [testingLeaf, setTestingLeaf] = useState(false);
  const [copiedIp, setCopiedIp] = useState(false);

  const groups = proxies?.groups ?? [];
  const currentGroup = useMemo(() => {
    if (groups.length === 0) return null;
    return (
      groups.find((g) => g.name === selectedGroupName) ?? pickDefaultGroup(groups)
    );
  }, [groups, selectedGroupName]);

  const firstSelector = useMemo(
    () => groups.find((g) => g.groupType === "Selector") ?? null,
    [groups]
  );

  const resolved = useMemo(
    () => resolveProxyChain(proxies, currentGroup?.name ?? ""),
    [proxies, currentGroup?.name]
  );
  const leaf = { name: resolved.leafName, node: resolved.leafNode };

  const copiedIpTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedIpTimerRef.current), []);

  const handleCopyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(true);
      window.clearTimeout(copiedIpTimerRef.current);
      copiedIpTimerRef.current = window.setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSwitchNode = async (nodeName: string) => {
    if (!currentGroup || !nodeName || nodeName === currentGroup.now) return;
    setSwitchingNode(true);
    try {
      await onSelectNode(currentGroup.name, nodeName);
    } finally {
      setSwitchingNode(false);
    }
  };

  const handleTestLeafNode = async () => {
    if (!leaf.name) return;
    setTestingLeaf(true);
    try {
      await onTestNode(leaf.name);
    } finally {
      setTestingLeaf(false);
    }
  };

  const displayIp: QuickIpInfo | null = quickIp
    ? quickIp
    : latestPurity
    ? {
        ip: latestPurity.exitIp,
        country: latestPurity.country,
        city: latestPurity.city,
        asn: latestPurity.asn,
        isp: latestPurity.isp,
        latencyMs: 0,
        checkedAt: latestPurity.checkedAt,
        viaProxy: Boolean(status?.running),
      }
    : null;
  const latestSpeed = speedHistory[speedHistory.length - 1] ?? { up: 0, down: 0 };
  const maxVal = Math.max(
    1024,
    ...speedHistory.map((p) => Math.max(p.up, p.down))
  );

  const buildPolyline = (key: "up" | "down") => {
    if (speedHistory.length < 2) return "";
    const w = 360;
    const h = 88;
    return speedHistory
      .map((pt, i) => {
        const x = (i / Math.max(1, speedHistory.length - 1)) * w;
        const y = h - (pt[key] / maxVal) * (h - 12) - 6;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  };

  const uniqueApps = new Set(
    stream.connections.map((c) => c.metadata.process || "系统/未知")
  ).size;

  const modes: { id: ProxyMode; label: string; desc: string }[] = [
    { id: "rule", label: "规则模式", desc: "按规则智能分流" },
    { id: "global", label: "全局代理", desc: "全部流量走代理" },
    { id: "direct", label: "直连模式", desc: "全部流量直连" },
  ];

  return (
    <div className="p-6 space-y-5 overflow-y-auto h-full">
      {/* Core missing banner */}
      {status && !status.coreInstalled && (
        <div
          className="mac-card p-4 flex items-center justify-between gap-4"
          style={{ borderColor: "rgba(255, 149, 0, 0.45)", backgroundColor: "rgba(255, 149, 0, 0.08)" }}
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
            <div>
              <div className="text-[13px] font-semibold">尚未检测到 mihomo 代理内核</div>
              <div className="text-[12px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                点击右侧按钮可自动从 GitHub Releases 下载官方 mihomo 内核到应用安全目录，或在「安全设置」中指定本地 mihomo.exe。
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onDownloadCore}
            className="swift-btn-prominent shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[9px] text-[12px] font-medium disabled:opacity-50 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            {busyAction === "downloadCore" ? "下载中..." : "一键安装内核"}
          </button>
        </div>
      )}

      {/* Top Hero Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Control Card */}
        <div className="mac-card p-5 flex flex-col justify-between gap-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[12px] font-medium" style={{ color: "var(--text-secondary)" }}>
                代理控制台
              </div>
              <div className="text-[20px] font-semibold tracking-tight mt-1 flex items-center gap-2.5">
                {status?.running ? "内核已保护本地流量" : "代理引擎待命"}
              </div>
              <div className="text-[12px] mt-1 truncate" style={{ color: "var(--text-secondary)" }}>
                当前配置：{status?.activeProfileName ?? "暂无激活订阅（可在订阅配置一键创建演示或导入）"}
                {status?.coreVersion ? ` · ${status.coreVersion}` : ""}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {status && !status.isAdmin && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={onRelaunchAdmin}
                  title="以管理员身份重启以启用 TUN 虚拟网卡"
                  className="swift-btn inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] text-[12px] font-medium cursor-pointer disabled:opacity-45"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                  管理员重启
                </button>
              )}
              <button
                type="button"
                disabled={busyAction !== null || !status?.coreInstalled}
                onClick={onStartStopCore}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[9px] text-[12px] font-semibold cursor-pointer disabled:opacity-45 ${
                  status?.running ? "transition-transform active:scale-[0.98]" : "swift-btn-prominent"
                }`}
                style={
                  status?.running
                    ? { backgroundColor: "rgba(255, 59, 48, 0.14)", color: "var(--danger)" }
                    : undefined
                }
              >
                <Power className="w-3.5 h-3.5" />
                {busyAction === "core"
                  ? "处理中..."
                  : status?.running
                  ? "停止内核"
                  : "启动内核"}
              </button>
            </div>
          </div>

          {/* Runtime Overview Metrics */}
          <div className="grid grid-cols-3 gap-2">
            <div className="px-3 py-2 rounded-xl" style={{ backgroundColor: "var(--bg-subtle)" }}>
              <div className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                代理端口
              </div>
              <div className="text-[12px] font-semibold mt-0.5 tabular-nums truncate">
                127.0.0.1:{status?.mixedPort ?? 8080}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onNavigate("rules")}
              title="点击查看完整分流规则"
              className="px-3 py-2 rounded-xl text-left cursor-pointer hover:opacity-85 transition-opacity"
              style={{ backgroundColor: "var(--bg-subtle)" }}
            >
              <div className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                生效规则
              </div>
              <div className="text-[12px] font-semibold mt-0.5 tabular-nums truncate">
                {ruleCount} 条
              </div>
            </button>
            <div className="px-3 py-2 rounded-xl" style={{ backgroundColor: "var(--bg-subtle)" }}>
              <div className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                加密 DNS
              </div>
              <div
                className={`text-[12px] font-semibold mt-0.5 truncate ${
                  status?.dohEnabled ? "text-emerald-500" : "text-amber-500"
                }`}
              >
                {status?.dohEnabled ? "DoH 已开启" : "未开启"}
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-2.5 border-t" style={{ borderColor: "var(--border-hairline)" }}>
            {/* SwiftUI Inset Grouped Toggles */}
            <div
              className="rounded-[10px] border overflow-hidden"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {/* TUN Mode Toggle */}
              <div className="swift-row px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium flex items-center gap-1.5">
                    TUN 虚拟网卡
                    {status?.isAdmin && (
                      <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-500 font-semibold">
                        ADMIN
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] truncate" style={{ color: "var(--text-secondary)" }}>
                    {status?.isAdmin
                      ? "Mixed 混合栈全机接管 · 无需开系统代理"
                      : "需管理员权限才能建立虚拟网卡"}
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(status?.tunEnabled)}
                  data-checked={Boolean(status?.tunEnabled)}
                  disabled={busyAction !== null}
                  onClick={() => onToggleTun(!status?.tunEnabled)}
                  className="swift-switch"
                >
                  <span className="swift-switch-thumb" />
                </button>
              </div>

              {/* System Proxy Toggle */}
              <div className="swift-row px-3.5 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] font-medium">系统代理接管</div>
                  <div className="text-[11px] truncate" style={{ color: "var(--text-secondary)" }}>
                    127.0.0.1:{status?.mixedPort ?? 8080}（退出自动还原）
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(status?.sysProxyEnabled)}
                  data-checked={Boolean(status?.sysProxyEnabled)}
                  disabled={busyAction !== null}
                  onClick={() => onToggleSysProxy(!status?.sysProxyEnabled)}
                  className="swift-switch"
                >
                  <span className="swift-switch-thumb" />
                </button>
              </div>
            </div>

            {/* Segmented Mode Control */}
            <div className="pt-1 flex flex-col justify-center">
              <div className="mac-segmented grid grid-cols-3">
                {modes.map((m) => {
                  const active = (status?.mode ?? "rule") === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => onChangeMode(m.id)}
                      title={m.desc}
                      className={`py-1.5 text-[12px] font-medium rounded-[7px] transition-all cursor-pointer ${
                        active ? "mac-segmented-item-active" : ""
                      }`}
                      style={{
                        color: active ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Node Selector + Live Exit IP */}
        <div className="mac-card p-5 flex flex-col justify-between gap-3.5">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-4 h-4 text-[#007aff] shrink-0" />
                <span className="text-[13px] font-semibold">当前节点与出口 IP</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("proxies")}
                className="text-[11px] font-medium hover:underline cursor-pointer shrink-0"
                style={{ color: "var(--accent)" }}
              >
                全部节点 →
              </button>
            </div>

            {status?.running && currentGroup ? (
              <div className="space-y-2">
                {/* Highlighted Effective Node Banner */}
                <div
                  className="p-3 rounded-xl border flex items-center justify-between gap-3"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    borderColor: "var(--border-hairline)",
                  }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                      <span className="text-[15px] font-bold truncate" title={leaf.name || currentGroup.now}>
                        {leaf.name || currentGroup.now || "未选择"}
                      </span>
                    </div>
                    <div className="text-[10px] truncate" style={{ color: "var(--text-tertiary)" }} title={resolved.chain.join(" → ")}>
                      路径：{resolved.chain.length > 0 ? resolved.chain.join(" → ") : currentGroup.name}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {leaf.node && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase"
                        style={{ backgroundColor: "var(--bg-card)", color: "var(--text-secondary)" }}
                      >
                        {leaf.node.nodeType}
                      </span>
                    )}
                    <span
                      className="px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold"
                      style={{
                        backgroundColor: "var(--bg-card)",
                        color:
                          (testingLeaf || autoDelayTesting) &&
                          (leaf.node?.delay === null ||
                            leaf.node?.delay === undefined ||
                            leaf.node.delay <= 0)
                            ? "var(--text-secondary)"
                            : delayColor(leaf.node?.delay ?? null),
                      }}
                    >
                      {(testingLeaf || autoDelayTesting) &&
                      (leaf.node?.delay === null ||
                        leaf.node?.delay === undefined ||
                        leaf.node.delay <= 0)
                        ? "测速中..."
                        : leaf.node?.delay === null || leaf.node?.delay === undefined
                        ? "未测速"
                        : leaf.node.delay <= 0
                        ? "超时"
                        : `${leaf.node.delay} ms`}
                    </span>
                  </div>
                </div>

                {/* Group + Test Row */}
                <div className="flex items-center gap-2">
                  <MacSelect
                    ariaLabel="选择策略组"
                    className="flex-1 min-w-0"
                    value={currentGroup.name}
                    onChange={onSelectGroup}
                    options={groups.map((g) => ({
                      value: g.name,
                      label: `${g.name} · ${groupTypeLabel(g.groupType)}`,
                    }))}
                  />

                  <button
                    type="button"
                    disabled={testingLeaf || !leaf.name}
                    onClick={() => void handleTestLeafNode()}
                    className="shrink-0 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-xl text-[12px] font-medium border hover:opacity-85 disabled:opacity-45 cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <Gauge className={`w-3.5 h-3.5 ${testingLeaf ? "animate-spin" : ""}`} />
                    {testingLeaf ? "测速中" : "测速"}
                  </button>
                </div>

                {/* Node Selector or Auto Group Hint */}
                {currentGroup.groupType === "Selector" ? (
                  <MacSelect
                    ariaLabel="选择代理节点"
                    className="w-full"
                    disabled={switchingNode || switchingProxy}
                    value={currentGroup.now}
                    onChange={(val) => void handleSwitchNode(val)}
                    options={[
                      ...(!currentGroup.all.includes(currentGroup.now) && currentGroup.now
                        ? [{ value: currentGroup.now, label: currentGroup.now }]
                        : []),
                      ...currentGroup.all.map((nodeName) => {
                        const d = proxies?.nodes[nodeName]?.delay ?? null;
                        return {
                          value: nodeName,
                          label: nodeName,
                          meta: d === null ? undefined : d <= 0 ? "超时" : `${d} ms`,
                          metaColor: d === null ? undefined : delayColor(d),
                        };
                      }),
                    ]}
                  />
                ) : (
                  <div
                    className="px-3 py-1.5 rounded-xl text-[11px] flex items-center justify-between gap-2"
                    style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                  >
                    <span className="truncate">
                      {groupTypeLabel(currentGroup.groupType)}策略组由测速自动决定
                    </span>
                    {firstSelector && (
                      <button
                        type="button"
                        onClick={() => onSelectGroup(firstSelector.name)}
                        className="font-semibold hover:underline cursor-pointer shrink-0"
                        style={{ color: "var(--accent)" }}
                      >
                        切到 {firstSelector.name} →
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div
                className="p-3 rounded-xl text-[12px] flex items-center justify-between gap-3"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
              >
                <span>内核未启动，启动代理内核后可在此直接切换策略组与节点。</span>
                <button
                  type="button"
                  onClick={() => onNavigate("proxies")}
                  className="text-[11px] font-medium shrink-0 cursor-pointer"
                  style={{ color: "var(--accent)" }}
                >
                  节点页 →
                </button>
              </div>
            )}
          </div>

          {/* Live Exit IP Section */}
          <div className="pt-3 border-t space-y-2" style={{ borderColor: "var(--border-hairline)" }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[12px] font-medium shrink-0" style={{ color: "var(--text-secondary)" }}>
                  实时出口 IP
                </span>
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0"
                  style={{
                    backgroundColor: (displayIp?.viaProxy ?? status?.running)
                      ? "rgba(40, 205, 65, 0.14)"
                      : "var(--bg-subtle)",
                    color: (displayIp?.viaProxy ?? status?.running)
                      ? "#28cd41"
                      : "var(--text-secondary)",
                  }}
                >
                  {(displayIp?.viaProxy ?? status?.running) ? "代理出口" : "本地直连"}
                </span>
                {switchingProxy ? (
                  <span className="text-[10px] truncate text-sky-500 font-medium">
                    已断旧连 · 探测新出口...
                  </span>
                ) : (
                  !quickIp &&
                  latestPurity && (
                    <span className="text-[10px] truncate" style={{ color: "var(--text-tertiary)" }}>
                      来自最近体检
                    </span>
                  )
                )}
              </div>

              <button
                type="button"
                disabled={ipLoading}
                onClick={() => void onRefreshIp()}
                className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-lg hover:opacity-80 disabled:opacity-45 cursor-pointer shrink-0"
                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <RefreshCw className={`w-3 h-3 ${ipLoading ? "animate-spin" : ""}`} />
                {ipLoading ? "探测中" : "刷新 IP"}
              </button>
            </div>

            {displayIp ? (
              <div
                className="p-3 rounded-xl space-y-2"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[18px] font-bold font-mono tracking-tight selectable truncate">
                      {displayIp.ip}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyIp(displayIp.ip)}
                      title="复制当前 IP"
                      className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                      style={{ color: copiedIp ? "#28cd41" : "var(--text-tertiary)" }}
                    >
                      {copiedIp ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                    {copiedIp && (
                      <span className="text-[10px] font-medium text-emerald-500 shrink-0">已复制</span>
                    )}
                  </div>
                  <span className="text-[10px] font-mono shrink-0" style={{ color: "var(--text-tertiary)" }}>
                    {displayIp.latencyMs > 0 ? `${displayIp.latencyMs} ms · ` : ""}
                    {formatTime(displayIp.checkedAt)}
                  </span>
                </div>

                <div
                  className="grid grid-cols-2 gap-2 pt-2 border-t text-[11px]"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <div className="min-w-0">
                    <div className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>出口地区</div>
                    <div className="font-medium truncate mt-0.5" title={`${displayIp.country} ${displayIp.city}`}>
                      {displayIp.country} {displayIp.city !== "-" ? `· ${displayIp.city}` : ""}
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>运营商 / ASN</div>
                    <div
                      className="font-medium truncate mt-0.5"
                      title={`${displayIp.isp} (${displayIp.asn})`}
                    >
                      {displayIp.isp !== "-" ? displayIp.isp : displayIp.asn}
                      {displayIp.isp !== "-" && displayIp.asn !== "-" ? ` · ${displayIp.asn}` : ""}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div
                className="p-3 rounded-xl flex items-center justify-between gap-3 text-[12px]"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
              >
                <span className="truncate">
                  {ipLoading
                    ? "正在探测当前出口 IP 归属与运营商信息..."
                    : ipError ?? "点击右上角「刷新 IP」探测当前实时出口地址"}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Traffic + App Chains + Security Overview */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Live Traffic Chart */}
        <div className="mac-card p-5 lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#007aff]" />
              <span className="text-[13px] font-semibold">实时吞吐速率</span>
            </div>
            <div className="flex items-center gap-4 text-[12px]">
              <span className="flex items-center gap-1 text-emerald-500 font-medium">
                <ArrowDownLeft className="w-3.5 h-3.5" />
                下行 {formatSpeed(latestSpeed.down)}
              </span>
              <span className="flex items-center gap-1 text-sky-500 font-medium">
                <ArrowUpRight className="w-3.5 h-3.5" />
                上行 {formatSpeed(latestSpeed.up)}
              </span>
            </div>
          </div>

          <div
            className="w-full h-24 rounded-xl p-2 flex items-center justify-center overflow-hidden"
            style={{ backgroundColor: "var(--bg-subtle)" }}
          >
            <svg viewBox="0 0 360 88" className="w-full h-full preserve-3d">
              <line x1="0" y1="22" x2="360" y2="22" stroke="currentColor" strokeOpacity="0.06" />
              <line x1="0" y1="44" x2="360" y2="44" stroke="currentColor" strokeOpacity="0.06" />
              <line x1="0" y1="66" x2="360" y2="66" stroke="currentColor" strokeOpacity="0.06" />
              {speedHistory.length >= 2 && (
                <>
                  <polyline
                    fill="none"
                    stroke="#28cd41"
                    strokeWidth="2"
                    strokeLinejoin="round"
                    points={buildPolyline("down")}
                  />
                  <polyline
                    fill="none"
                    stroke="#0a84ff"
                    strokeWidth="1.8"
                    strokeLinejoin="round"
                    strokeDasharray="4 2"
                    points={buildPolyline("up")}
                  />
                </>
              )}
            </svg>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]" style={{ color: "var(--text-secondary)" }}>
            <span>累计下载：{formatBytes(stream.downloadTotal)}</span>
            <span>累计上传：{formatBytes(stream.uploadTotal)}</span>
            <span>活跃连接：{stream.connections.length} 条</span>
            <span>内核内存：{(coreMemory ?? stream.memory) ? formatBytes((coreMemory ?? stream.memory)!) : "-"}</span>
          </div>
        </div>

        {/* App Chain & Security Summary */}
        <div className="mac-card p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-[13px] font-semibold">
                <GitBranch className="w-4 h-4 text-[#007aff]" />
                应用链路概览
              </span>
              <button
                type="button"
                onClick={() => onNavigate("chains")}
                className="text-[11px] font-medium cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                实时追踪 →
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl" style={{ backgroundColor: "var(--bg-subtle)" }}>
                <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>活跃应用</div>
                <div className="text-[20px] font-bold mt-0.5">{uniqueApps}</div>
              </div>
              <div className="p-3 rounded-xl" style={{ backgroundColor: "var(--bg-subtle)" }}>
                <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>活跃链路</div>
                <div className="text-[20px] font-bold mt-0.5">{stream.connections.length}</div>
              </div>
            </div>
          </div>

          <div
            className="p-3 rounded-xl border text-[11px] space-y-1.5"
            style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-hairline)" }}
          >
            <div className="font-semibold flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-emerald-500" />
              安全可靠性检查
            </div>
            <div className="flex items-center justify-between gap-2" style={{ color: "var(--text-secondary)" }}>
              <span className="shrink-0">控制端口回环隔离</span>
              <span className="text-emerald-500 font-medium truncate">127.0.0.1 + Token</span>
            </div>
            <div className="flex items-center justify-between gap-2" style={{ color: "var(--text-secondary)" }}>
              <span className="shrink-0">加密 DNS 防泄露</span>
              <span className={`truncate ${status?.dohEnabled ? "text-emerald-500 font-medium" : "text-amber-500"}`}>
                {status?.dohEnabled ? "DoH + Fake-IP" : "未开启"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2" style={{ color: "var(--text-secondary)" }}>
              <span className="shrink-0">远程遥测与数据上报</span>
              <span className="text-emerald-500 font-medium shrink-0">0 上报</span>
            </div>
          </div>
        </div>
      </div>

      {status?.lastError && (
        <div
          className="mac-card p-3.5 text-[12px] flex items-center gap-2 text-red-500"
          style={{ borderColor: "rgba(255, 59, 48, 0.35)" }}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>最近状态提示：{status.lastError}</span>
        </div>
      )}
    </div>
  );
};
