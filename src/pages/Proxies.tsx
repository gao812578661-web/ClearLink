import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Gauge,
  CheckCircle2,
  RefreshCw,
  Search,
  Globe,
  Copy,
  Check,
} from "lucide-react";
import type {
  GoogleNodeProbe,
  GoogleRegionPref,
  ProxiesPayload,
  PurityReport,
  QuickIpInfo,
} from "../types";
import { delayColor, formatTime } from "../utils/format";
import {
  detectNodeRegion,
  groupTypeLabel,
  isInfoOrMetaNode,
  pickDefaultGroup,
  rankGoogleFriendlyNodes,
  resolveProxyChain,
} from "../utils/proxy";
import { AiNodeRecommendCard } from "../components/AiNodeRecommendCard";

interface ProxiesProps {
  proxies: ProxiesPayload | null;
  coreRunning: boolean;
  selectedGroupName: string;
  quickIp: QuickIpInfo | null;
  ipLoading: boolean;
  switchingProxy: boolean;
  purityReports: PurityReport[];
  googleProbes: Record<string, GoogleNodeProbe>;
  regionPref: GoogleRegionPref;
  probingGoogle: boolean;
  onChangeRegionPref: (pref: GoogleRegionPref) => void;
  onSelectGroup: (group: string) => void;
  onRefresh: () => void;
  onSelectNode: (group: string, node: string) => Promise<void>;
  onTestGroup: (group: string) => Promise<void>;
  onTestNode: (node: string) => Promise<void>;
  onProbeGoogleNodes: (nodes: string[]) => Promise<void>;
  onRefreshIp: () => Promise<void>;
}

export const Proxies: React.FC<ProxiesProps> = ({
  proxies,
  coreRunning,
  selectedGroupName,
  quickIp,
  ipLoading,
  switchingProxy,
  purityReports,
  googleProbes,
  regionPref,
  probingGoogle,
  onChangeRegionPref,
  onSelectGroup,
  onRefresh,
  onSelectNode,
  onTestGroup,
  onTestNode,
  onProbeGoogleNodes,
  onRefreshIp,
}) => {
  const [query, setQuery] = useState("");
  const [testingGroup, setTestingGroup] = useState(false);
  const [testingNode, setTestingNode] = useState<string | null>(null);
  const [copiedIp, setCopiedIp] = useState(false);
  const copiedIpTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedIpTimerRef.current), []);

  const groups = proxies?.groups ?? [];
  const activeGroup = useMemo(() => {
    if (groups.length === 0) return null;
    return (
      groups.find((g) => g.name === selectedGroupName) ?? pickDefaultGroup(groups)
    );
  }, [groups, selectedGroupName]);

  const firstSelector = useMemo(
    () => groups.find((g) => g.groupType === "Selector") ?? null,
    [groups]
  );

  const primaryGroup = useMemo(() => pickDefaultGroup(groups), [groups]);
  const primaryChain = useMemo(
    () => resolveProxyChain(proxies, primaryGroup?.name ?? ""),
    [proxies, primaryGroup?.name]
  );

  const recommendGroup = useMemo(() => {
    if (!activeGroup) return firstSelector;
    return activeGroup.groupType === "Selector"
      ? activeGroup
      : firstSelector ?? activeGroup;
  }, [activeGroup, firstSelector]);
  const recommendChain = useMemo(
    () => resolveProxyChain(proxies, recommendGroup?.name ?? ""),
    [proxies, recommendGroup?.name]
  );

  const recommendations = useMemo(
    () =>
      rankGoogleFriendlyNodes({
        proxies,
        group: recommendGroup ?? null,
        regionPref,
        probeMap: googleProbes,
        purityReports,
      }),
    [proxies, recommendGroup, regionPref, googleProbes, purityReports]
  );

  const topCandidateSet = useMemo(
    () => new Set(recommendations.slice(0, 3).filter((r) => !r.unavailable).map((r) => r.nodeName)),
    [recommendations]
  );
  const effectiveLeafName =
    recommendChain.leafName || recommendGroup?.now || primaryChain.leafName || primaryGroup?.now || "";

  const visibleNodes = useMemo(() => {
    if (!activeGroup) return [];
    const q = query.trim().toLowerCase();
    return activeGroup.all.filter((name) => !q || name.toLowerCase().includes(q));
  }, [activeGroup, query]);

  const handleGroupTest = async () => {
    if (!activeGroup) return;
    setTestingGroup(true);
    try {
      await onTestGroup(activeGroup.name);
    } finally {
      setTestingGroup(false);
    }
  };

  const handleNodeTest = async (name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setTestingNode(name);
    try {
      await onTestNode(name);
    } finally {
      setTestingNode(null);
    }
  };

  const handleCopyIp = async (ip: string) => {
    try {
      await navigator.clipboard.writeText(ip);
      setCopiedIp(true);
      window.clearTimeout(copiedIpTimerRef.current);
      copiedIpTimerRef.current = window.setTimeout(() => setCopiedIp(false), 1800);
    } catch {
      // ignore
    }
  };

  if (!coreRunning) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
        <div className="text-[16px] font-semibold">代理内核尚未启动</div>
        <p className="text-[13px] max-w-md" style={{ color: "var(--text-secondary)" }}>
          请在「概览仪表」启动内核并激活一份订阅配置，即可在此查看全部策略组、切换落地节点与并发测速。
        </p>
      </div>
    );
  }

  return (
    <div className="p-6 h-full flex flex-col gap-4 overflow-hidden">
      {/* Effective Node + Live Exit IP Status Banner */}
      <div className="mac-card p-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0" style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}>
            <Globe className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                当前生效节点：
              </span>
              <span className="text-[13px] font-bold truncate">
                {primaryChain.leafName || primaryGroup?.now || "未选择"}
              </span>
              {primaryChain.leafNode && (
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase"
                  style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                >
                  {primaryChain.leafNode.nodeType}
                </span>
              )}
              {primaryChain.leafNode?.delay !== null && primaryChain.leafNode?.delay !== undefined && (
                <span
                  className="text-[11px] font-mono font-semibold"
                  style={{ color: delayColor(primaryChain.leafNode.delay) }}
                >
                  {primaryChain.leafNode.delay <= 0 ? "超时" : `${primaryChain.leafNode.delay} ms`}
                </span>
              )}
            </div>
            <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>
              策略链路：{primaryChain.chain.length > 0 ? primaryChain.chain.join(" → ") : "-"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {quickIp ? (
            <div className="text-right">
              <div className="flex items-center justify-end gap-1.5">
                <span className="text-[13px] font-bold font-mono selectable">{quickIp.ip}</span>
                <button
                  type="button"
                  onClick={() => void handleCopyIp(quickIp.ip)}
                  title="复制当前出口 IP"
                  className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  style={{ color: copiedIp ? "#28cd41" : "var(--text-tertiary)" }}
                >
                  {copiedIp ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                </button>
              </div>
              <div className="text-[10px]" style={{ color: "var(--text-secondary)" }}>
                {quickIp.country}{quickIp.city !== "-" ? ` · ${quickIp.city}` : ""} · {formatTime(quickIp.checkedAt)}
              </div>
            </div>
          ) : (
            <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
              {switchingProxy || ipLoading ? "正在探测新出口 IP..." : "未探测出口 IP"}
            </span>
          )}
          <button
            type="button"
            disabled={ipLoading}
            onClick={() => void onRefreshIp()}
            title="刷新当前出口 IP"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium hover:opacity-85 disabled:opacity-45 cursor-pointer"
            style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
          >
            <RefreshCw className={`w-3 h-3 ${ipLoading || switchingProxy ? "animate-spin" : ""}`} />
            {switchingProxy || ipLoading ? "探测中" : "查 IP"}
          </button>
        </div>
      </div>

      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {groups.map((g) => {
            const active = activeGroup?.name === g.name;
            return (
              <button
                key={g.name}
                type="button"
                onClick={() => onSelectGroup(g.name)}
                className="px-3 py-1.5 rounded-xl text-[12px] font-medium transition-all cursor-pointer whitespace-nowrap border inline-flex items-center gap-1.5"
                style={{
                  backgroundColor: active ? "var(--accent)" : "var(--bg-card)",
                  color: active ? "#ffffff" : "var(--text-primary)",
                  borderColor: active ? "transparent" : "var(--border-hairline)",
                }}
              >
                <span>{g.name}</span>
                <span
                  className="text-[10px] px-1.5 py-0 rounded"
                  style={{
                    backgroundColor: active ? "rgba(255,255,255,0.2)" : "var(--bg-subtle)",
                    color: active ? "#ffffff" : "var(--text-tertiary)",
                  }}
                >
                  {groupTypeLabel(g.groupType)} · {g.all.length}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <div
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[12px]"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Search className="w-3.5 h-3.5" style={{ color: "var(--text-tertiary)" }} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="筛选节点..."
              className="bg-transparent outline-none w-32 text-[12px]"
            />
          </div>
          <button
            type="button"
            disabled={!activeGroup || testingGroup}
            onClick={handleGroupTest}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-medium border cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Gauge className={`w-3.5 h-3.5 ${testingGroup ? "animate-spin text-[#007aff]" : ""}`} />
            {testingGroup ? "测速中..." : "全组测速"}
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="p-1.5 rounded-xl border cursor-pointer"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
            title="刷新节点列表"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Group Summary */}
      {activeGroup && (
        <div className="text-[12px] flex flex-wrap items-center justify-between gap-2 shrink-0" style={{ color: "var(--text-secondary)" }}>
          <div className="flex items-center gap-3">
            <span>策略类型：{groupTypeLabel(activeGroup.groupType)} ({activeGroup.groupType})</span>
            <span>·</span>
            <span>
              当前使用：<strong style={{ color: "var(--text-primary)" }}>{activeGroup.now || "未选择"}</strong>
            </span>
          </div>
          {activeGroup.groupType !== "Selector" && (
            <div className="flex items-center gap-2 text-[11px]">
              <span style={{ color: "var(--text-tertiary)" }}>
                自动策略组只读展示，由内核自动测速优选
              </span>
              {firstSelector && (
                <button
                  type="button"
                  onClick={() => onSelectGroup(firstSelector.name)}
                  className="font-semibold hover:underline cursor-pointer"
                  style={{ color: "var(--accent)" }}
                >
                  切回手动组 ({firstSelector.name}) →
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Google / Gemini Friendly Recommendations */}
      <AiNodeRecommendCard
        proxies={proxies}
        recommendGroup={recommendGroup ?? null}
        effectiveLeafName={effectiveLeafName}
        purityReports={purityReports}
        googleProbes={googleProbes}
        regionPref={regionPref}
        probingGoogle={probingGoogle}
        switchingProxy={switchingProxy}
        onChangeRegionPref={onChangeRegionPref}
        onProbeGoogleNodes={onProbeGoogleNodes}
        onSelectNode={onSelectNode}
      />

      {/* Node Grid */}
      <div className="flex-1 overflow-y-auto pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {visibleNodes.map((nodeName) => {
            const info = proxies?.nodes[nodeName];
            const isSelected = activeGroup?.now === nodeName;
            const isSelectable = activeGroup?.groupType === "Selector";
            const delay = info?.delay ?? null;
            const isMeta = isInfoOrMetaNode(nodeName, info?.nodeType);
            const regionInfo = isMeta ? null : detectNodeRegion(nodeName);
            const probe = googleProbes[nodeName];
            const isGoogleFriendly = Boolean(probe?.googleOk && probe?.geminiOk && probe?.apiOk);
            const isTopCandidate = !probe && topCandidateSet.has(nodeName);
            return (
              <div
                key={nodeName}
                onClick={() =>
                  isSelectable &&
                  activeGroup &&
                  !isSelected &&
                  !switchingProxy &&
                  onSelectNode(activeGroup.name, nodeName)
                }
                className={`mac-card p-3.5 transition-all flex flex-col justify-between gap-2.5 ${
                  isSelectable ? "cursor-pointer hover:scale-[1.005]" : "cursor-default"
                }`}
                style={{
                  borderColor: isSelected ? "var(--accent)" : "var(--border-hairline)",
                  backgroundColor: isSelected ? "var(--accent-soft)" : "var(--bg-card)",
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium truncate" title={nodeName}>
                      {nodeName}
                    </div>
                    <div className="text-[11px] mt-0.5 uppercase" style={{ color: "var(--text-tertiary)" }}>
                      {info?.nodeType ?? "PROXY"}
                    </div>
                  </div>
                  {isSelected && <CheckCircle2 className="w-4 h-4 text-[#007aff] shrink-0" />}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={testingNode !== null || testingGroup}
                    onClick={(e) => handleNodeTest(nodeName, e)}
                    className="text-[11px] px-2 py-0.5 rounded-md hover:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      color: delayColor(delay),
                    }}
                  >
                    {testingNode === nodeName
                      ? "测速中..."
                      : delay === null
                      ? "点击测速"
                      : delay <= 0
                      ? "超时"
                      : `${delay} ms`}
                  </button>

                  {isGoogleFriendly ? (
                    <span
                      title={`Google 204 ${probe.googleDelayMs ?? "-"}ms · Gemini ${probe.geminiDelayMs ?? "-"}ms`}
                      className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-emerald-500/15 text-emerald-500 shrink-0"
                    >
                      Google 友好
                    </span>
                  ) : probe && probe.googleOk && !probe.geminiOk ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-amber-500/15 text-amber-500 shrink-0">
                      Gemini 受限
                    </span>
                  ) : probe && !probe.googleOk ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-red-500/15 text-red-500 shrink-0">
                      Google 异常
                    </span>
                  ) : regionInfo?.restricted ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-amber-500/15 text-amber-500 shrink-0">
                      Gemini 受限
                    </span>
                  ) : isTopCandidate ? (
                    <span className="text-[10px] px-1.5 py-0.5 rounded font-medium bg-sky-500/15 text-sky-500 shrink-0">
                      推荐候选
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
