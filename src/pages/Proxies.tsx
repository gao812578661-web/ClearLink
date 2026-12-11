import React, { useMemo, useState } from "react";
import {
  Gauge,
  CheckCircle2,
  RefreshCw,
  Search,
  Globe,
  Copy,
  Check,
  Sparkles,
  ChevronDown,
  ChevronUp,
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
  getGoogleCandidateNodes,
  groupTypeLabel,
  isInfoOrMetaNode,
  pickDefaultGroup,
  rankGoogleFriendlyNodes,
  resolveProxyChain,
} from "../utils/proxy";

interface ProxiesProps {
  proxies: ProxiesPayload | null;
  coreRunning: boolean;
  selectedGroupName: string;
  quickIp: QuickIpInfo | null;
  ipLoading: boolean;
  switchingProxy: boolean;
  purityReports: PurityReport[];
  googleProbes: Record<string, GoogleNodeProbe>;
  probingGoogle: boolean;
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
  probingGoogle,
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
  const [regionPref, setRegionPref] = useState<GoogleRegionPref>(() => {
    try {
      return localStorage.getItem("sr_google_region_pref") === "all" ? "all" : "us";
    } catch {
      return "us";
    }
  });
  const [recExpanded, setRecExpanded] = useState(true);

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

  const candidateNodes = useMemo(
    () => getGoogleCandidateNodes(proxies, recommendGroup ?? null, regionPref),
    [proxies, recommendGroup, regionPref]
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

  const topRecommendations = useMemo(() => recommendations.slice(0, 3), [recommendations]);
  const topCandidateSet = useMemo(
    () => new Set(topRecommendations.filter((r) => !r.unavailable).map((r) => r.nodeName)),
    [topRecommendations]
  );
  const probedInCandidatesCount = useMemo(
    () => candidateNodes.filter((n) => Boolean(googleProbes[n])).length,
    [candidateNodes, googleProbes]
  );
  const effectiveLeafName = primaryChain.leafName || primaryGroup?.now || "";

  const handleChangeRegionPref = (pref: GoogleRegionPref) => {
    setRegionPref(pref);
    try {
      localStorage.setItem("sr_google_region_pref", pref);
    } catch {
      // ignore storage errors
    }
  };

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
      window.setTimeout(() => setCopiedIp(false), 1800);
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
      {recommendGroup && (topRecommendations.length > 0 || regionPref === "us") && (
        <div className="mac-card p-3.5 shrink-0 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div
                className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                style={{ backgroundColor: "rgba(52, 199, 89, 0.14)", color: "#28cd41" }}
              >
                <Sparkles className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold flex items-center gap-1.5">
                  <span>Google / Gemini / AI 友好节点推荐</span>
                  <span
                    className="text-[10px] px-1.5 py-0.2 rounded font-medium"
                    style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                  >
                    {recommendGroup.name}
                  </span>
                </div>
                <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>
                  {probingGoogle
                    ? `正在并发实测 ${candidateNodes.length} 个候选节点的 Google 204、Gemini 200、AI API 与双包稳定性...`
                    : probedInCandidatesCount > 0
                    ? `已实测 ${probedInCandidatesCount} 个候选节点（含 googleapis 真实 API 与抖动检测）`
                    : "基于地区、协议稳定性与历史 IP 评分初筛 · 点击「实测优选」验证真实 AI API"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div
                className="p-0.5 rounded-lg border inline-flex items-center text-[11px]"
                style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-hairline)" }}
              >
                <button
                  type="button"
                  onClick={() => handleChangeRegionPref("us")}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                    regionPref === "us" ? "shadow-xs" : ""
                  }`}
                  style={{
                    backgroundColor: regionPref === "us" ? "var(--bg-card)" : "transparent",
                    color: regionPref === "us" ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  仅美区
                </button>
                <button
                  type="button"
                  onClick={() => handleChangeRegionPref("all")}
                  className={`px-2 py-0.5 rounded-md font-medium transition-colors cursor-pointer ${
                    regionPref === "all" ? "shadow-xs" : ""
                  }`}
                  style={{
                    backgroundColor: regionPref === "all" ? "var(--bg-card)" : "transparent",
                    color: regionPref === "all" ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  全区综合
                </button>
              </div>

              <button
                type="button"
                disabled={probingGoogle || candidateNodes.length === 0}
                onClick={() => void onProbeGoogleNodes(candidateNodes)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer hover:opacity-85 disabled:opacity-45"
                style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
              >
                <Sparkles className={`w-3 h-3 ${probingGoogle ? "animate-spin" : ""}`} />
                {probingGoogle ? "实测中..." : "实测优选"}
              </button>

              <button
                type="button"
                onClick={() => setRecExpanded((v) => !v)}
                aria-label={recExpanded ? "收起推荐" : "展开推荐"}
                className="p-1 rounded-lg hover:opacity-80 cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                {recExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {recExpanded && (
            topRecommendations.length === 0 && regionPref === "us" ? (
              <div
                className="p-3 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-secondary)",
                }}
              >
                <span>当前策略组未检测到美区节点（「仅美区」模式下不混排其他地区节点）</span>
                <button
                  type="button"
                  onClick={() => handleChangeRegionPref("all")}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer hover:opacity-85"
                  style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                >
                  切换至全区综合 →
                </button>
              </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {topRecommendations.map((rec, idx) => {
                const isRecActive =
                  effectiveLeafName === rec.nodeName || recommendGroup.now === rec.nodeName;
                const canSwitchHere = recommendGroup.groupType === "Selector";
                return (
                  <div
                    key={rec.nodeName}
                    className="p-2.5 rounded-xl border flex flex-col justify-between gap-2"
                    style={{
                      backgroundColor: isRecActive ? "var(--accent-soft)" : "var(--bg-subtle)",
                      borderColor: isRecActive ? "var(--accent)" : "var(--border-hairline)",
                    }}
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1 flex-wrap min-w-0">
                          <span
                            className="text-[10px] px-1.5 py-0 rounded font-bold"
                            style={{
                              backgroundColor: idx === 0 ? "var(--accent)" : "var(--bg-card)",
                              color: idx === 0 ? "#ffffff" : "var(--text-secondary)",
                            }}
                          >
                            {idx === 0 ? "#1 推荐" : `#${idx + 1}`}
                          </span>
                          <span
                            className="text-[10px] px-1.5 py-0 rounded font-medium"
                            style={{ backgroundColor: "var(--bg-card)", color: "var(--text-secondary)" }}
                          >
                            {rec.region.label}
                          </span>
                          {rec.isUdp && (
                            <span
                              title="Hysteria / TUIC 等 UDP 协议在 AI 长连接场景易受运营商 QoS 限流影响"
                              className="text-[10px] px-1.5 py-0 rounded font-medium bg-amber-500/15 text-amber-500"
                            >
                              UDP·易抖动
                            </span>
                          )}
                          {rec.region.residentialHint && (
                            <span className="text-[10px] px-1.5 py-0 rounded font-medium bg-emerald-500/15 text-emerald-500">
                              原生家宽
                            </span>
                          )}
                          {rec.historyScore !== null && (
                            <span className="text-[10px] px-1.5 py-0 rounded font-medium bg-sky-500/15 text-sky-500">
                              IP {rec.historyScore}分
                            </span>
                          )}
                        </div>
                        <span
                          className="text-[11px] font-bold shrink-0 tabular-nums"
                          style={{
                            color: rec.unavailable
                              ? "var(--danger)"
                              : rec.score >= 80
                              ? "#28cd41"
                              : "var(--text-primary)",
                          }}
                        >
                          {rec.score} 分
                        </span>
                      </div>
                      <div className="text-[12px] font-semibold truncate" title={rec.nodeName}>
                        {rec.nodeName}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <div className="text-[10px] truncate">
                        {rec.probe ? (
                          rec.allOk ? (
                            <span className="text-emerald-500 font-medium">
                              AI API ✓ · Gemini ✓{rec.stable ? " · 稳定" : " · 有抖动"}
                              {rec.delayMs ? ` · ${rec.delayMs}ms` : ""}
                            </span>
                          ) : rec.probe.apiOk ? (
                            <span className="text-amber-500 font-medium">
                              AI API ✓ · Gemini 网页受限{rec.delayMs ? ` · ${rec.delayMs}ms` : ""}
                            </span>
                          ) : rec.probe.googleOk ? (
                            <span className="text-amber-500 font-medium">
                              AI API 拦截/超时（Antigravity 易报错）
                            </span>
                          ) : (
                            <span className="text-red-500 font-medium">Google 拦截/超时</span>
                          )
                        ) : rec.delayMs !== null && rec.delayMs > 0 ? (
                          <span style={{ color: "var(--text-secondary)" }}>
                            初筛 · {rec.delayMs} ms
                          </span>
                        ) : rec.delayMs === 0 ? (
                          <span className="text-amber-500">测速超时 · 待实测</span>
                        ) : (
                          <span style={{ color: "var(--text-tertiary)" }}>待实测</span>
                        )}
                      </div>

                      {isRecActive ? (
                        <span className="text-[10px] px-2 py-0.5 rounded-md font-semibold bg-emerald-500/15 text-emerald-500 shrink-0">
                          当前使用
                        </span>
                      ) : canSwitchHere ? (
                        <button
                          type="button"
                          disabled={switchingProxy || probingGoogle}
                          onClick={() => void onSelectNode(recommendGroup.name, rec.nodeName)}
                          className="text-[10px] px-2 py-0.5 rounded-md font-semibold cursor-pointer hover:opacity-85 disabled:opacity-45 shrink-0"
                          style={{ backgroundColor: "var(--accent)", color: "#ffffff" }}
                        >
                          使用此节点
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            )
          )}
        </div>
      )}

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
                onClick={() => isSelectable && activeGroup && onSelectNode(activeGroup.name, nodeName)}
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
                    onClick={(e) => handleNodeTest(nodeName, e)}
                    className="text-[11px] px-2 py-0.5 rounded-md hover:opacity-80 cursor-pointer shrink-0"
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
