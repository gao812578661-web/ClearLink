import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  History,
  Server,
  Copy,
  Check,
} from "lucide-react";
import type {
  GoogleNodeProbe,
  GoogleRegionPref,
  ProxiesPayload,
  PurityReport,
  QuickIpInfo,
  ScoreDeduction,
} from "../types";
import { formatTime, gradeLabel, scoreColor } from "../utils/format";
import { pickDefaultGroup, resolveProxyChain } from "../utils/proxy";
import { AiNodeRecommendCard } from "../components/AiNodeRecommendCard";

interface IpPurityProps {
  reports: PurityReport[];
  busy: boolean;
  coreRunning: boolean;
  proxies: ProxiesPayload | null;
  selectedGroupName: string;
  quickIp: QuickIpInfo | null;
  switchingProxy: boolean;
  googleProbes: Record<string, GoogleNodeProbe>;
  regionPref: GoogleRegionPref;
  probingGoogle: boolean;
  onRunCheck: (compareDirect: boolean) => Promise<void>;
  onChangeRegionPref: (pref: GoogleRegionPref) => void;
  onProbeGoogleNodes: (nodes: string[]) => Promise<void>;
  onSelectNode: (group: string, node: string) => Promise<void>;
}

const RING_R = 44;
const RING_C = 2 * Math.PI * RING_R;

const ScoreRing: React.FC<{ score: number; caption: string }> = ({ score, caption }) => {
  const color = scoreColor(score);
  const dashOffset = RING_C * (1 - Math.max(0, Math.min(100, score)) / 100);
  return (
    <div className="relative w-26 h-26 shrink-0 flex items-center justify-center">
      <svg viewBox="0 0 104 104" className="w-26 h-26 -rotate-90">
        <circle cx="52" cy="52" r={RING_R} fill="none" stroke="var(--bg-control)" strokeWidth="8" />
        <circle
          cx="52"
          cy="52"
          r={RING_R}
          fill="none"
          stroke={color}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={RING_C}
          strokeDashoffset={dashOffset}
          style={{ transition: "stroke-dashoffset 0.5s ease" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-[26px] font-bold leading-none" style={{ color }}>
          {score}
        </span>
        <span className="text-[10px] mt-1" style={{ color: "var(--text-tertiary)" }}>
          {caption}
        </span>
      </div>
    </div>
  );
};

const DeductionList: React.FC<{
  items: ScoreDeduction[];
  emptyText: string;
}> = ({ items, emptyText }) => {
  if (items.length === 0) {
    return (
      <div
        className="p-2.5 rounded-xl text-[12px] flex items-center gap-2 text-emerald-500"
        style={{ backgroundColor: "rgba(40, 205, 65, 0.08)" }}
      >
        <CheckCircle2 className="w-4 h-4 shrink-0" />
        <span>{emptyText}</span>
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      {items.map((item, idx) => (
        <div
          key={`${item.reason}-${idx}`}
          className="px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[12px]"
          style={{ backgroundColor: "var(--bg-subtle)" }}
        >
          <span className="truncate" style={{ color: "var(--text-primary)" }}>
            {item.reason}
          </span>
          <span className="font-mono font-semibold text-red-500 shrink-0">
            -{Math.abs(item.points)} 分
          </span>
        </div>
      ))}
    </div>
  );
};

function googleProbeTag(status: string): { text: string; className: string } {
  if (status === "ok") {
    return {
      text: "Google 连通正常",
      className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    };
  }
  if (status === "blocked") {
    return {
      text: "Google 触发拦截",
      className: "bg-red-500/15 text-red-600 dark:text-red-400",
    };
  }
  return {
    text: "Google 探测超时",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  };
}

function geminiProbeTag(status: string): { text: string; className: string } {
  if (status === "supported") {
    return {
      text: "Gemini 可用",
      className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    };
  }
  if (status === "unsupported_region") {
    return {
      text: "Gemini 地区不支持",
      className: "bg-red-500/15 text-red-600 dark:text-red-400",
    };
  }
  if (status === "blocked") {
    return {
      text: "Gemini 入口被拒",
      className: "bg-red-500/15 text-red-600 dark:text-red-400",
    };
  }
  return {
    text: "Gemini 探测超时",
    className: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
  };
}

export const IpPurity: React.FC<IpPurityProps> = ({
  reports,
  busy,
  coreRunning,
  proxies,
  selectedGroupName,
  quickIp,
  switchingProxy,
  googleProbes,
  regionPref,
  probingGoogle,
  onRunCheck,
  onChangeRegionPref,
  onProbeGoogleNodes,
  onSelectNode,
}) => {
  const [compareDirect, setCompareDirect] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [copiedIp, setCopiedIp] = useState(false);
  const prevLatestIdRef = useRef<string | null>(reports[0]?.id ?? null);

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

  const effectiveLeafName =
    recommendChain.leafName || recommendGroup?.now || primaryChain.leafName || primaryGroup?.now || "";

  const copiedIpTimerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copiedIpTimerRef.current), []);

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

  useEffect(() => {
    const latestId = reports[0]?.id ?? null;
    if (latestId !== prevLatestIdRef.current) {
      prevLatestIdRef.current = latestId;
      setSelectedId(null);
    }
  }, [reports]);

  const handleTriggerCheck = () => {
    setSelectedId(null);
    void onRunCheck(compareDirect);
  };

  const activeReport =
    reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  const badge = activeReport ? gradeLabel(activeReport.grade) : null;
  const gg = activeReport?.googleGemini ?? null;
  const ggBadge = gg ? gradeLabel(gg.grade) : null;
  const gTag = gg ? googleProbeTag(gg.googleStatus) : null;
  const gemTag = gg ? geminiProbeTag(gg.geminiStatus) : null;

  const isStaleExitIp = Boolean(
    activeReport &&
      selectedId === null &&
      quickIp?.ip &&
      activeReport.exitIp &&
      quickIp.ip !== activeReport.exitIp &&
      !busy
  );

  const visibleSources = useMemo(() => {
    if (!activeReport) return [];
    const active = activeReport.sources.filter((s) => s.status !== "skipped");
    return active.length > 0 ? active : activeReport.sources;
  }, [activeReport]);

  const skippedProviders = useMemo(() => {
    if (!activeReport) return [];
    const active = activeReport.sources.filter((s) => s.status !== "skipped");
    if (active.length === 0) return [];
    return activeReport.sources
      .filter((s) => s.status === "skipped")
      .map((s) => s.provider);
  }, [activeReport]);

  const flagItems = activeReport
    ? [
        { label: "VPN 标记", hit: activeReport.flags.vpn },
        { label: "Proxy 代理", hit: activeReport.flags.proxy },
        { label: "Tor 节点", hit: activeReport.flags.tor },
        { label: "机房 / Hosting", hit: activeReport.flags.hosting },
        { label: "滥用 / 黑名单", hit: activeReport.flags.abuser },
      ]
    : [];

  return (
    <div className="p-6 h-full overflow-y-auto space-y-5">
      {/* Header Control Bar */}
      <div className="mac-card p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="text-[15px] font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4.5 h-4.5 text-[#007aff]" />
            IP 纯净度与泄露体检中心
          </div>
          <div className="text-[12px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
            强制经由代理出口进行多源风控交叉检测，并可选对比直连 IP 排查分流或 DNS 泄露。
          </div>
        </div>

        <div className="flex items-center gap-4">
          <label className="inline-flex items-center gap-2 text-[12px] cursor-pointer">
            <input
              type="checkbox"
              checked={compareDirect}
              onChange={(e) => setCompareDirect(e.target.checked)}
              className="accent-[#007aff] w-3.5 h-3.5"
            />
            <span style={{ color: "var(--text-secondary)" }}>同时对比直连 IP</span>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={handleTriggerCheck}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-[12px] font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
            {busy ? "正在多源检测..." : "开始深度体检"}
          </button>
        </div>
      </div>

      {!activeReport ? (
        <>
          <div className="mac-card p-10 text-center space-y-3">
            <ShieldCheck className="w-10 h-10 mx-auto opacity-35" />
            <div className="text-[15px] font-semibold">尚无检测记录</div>
            <p className="text-[12px] max-w-md mx-auto" style={{ color: "var(--text-secondary)" }}>
              点击右上角「开始深度体检」，ClearLink 会向多个独立风控与 IP 画像数据源并发请求，自动给出 0-100 纯净度评分。
            </p>
          </div>
          {coreRunning && recommendGroup && (
            <AiNodeRecommendCard
              proxies={proxies}
              recommendGroup={recommendGroup}
              effectiveLeafName={effectiveLeafName}
              purityReports={reports}
              googleProbes={googleProbes}
              regionPref={regionPref}
              probingGoogle={probingGoogle}
              switchingProxy={switchingProxy}
              onChangeRegionPref={onChangeRegionPref}
              onProbeGoogleNodes={onProbeGoogleNodes}
              onSelectNode={onSelectNode}
            />
          )}
        </>
      ) : (
        <>
          {isStaleExitIp && quickIp && (
            <div className="px-4 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-[12px] bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-400">
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  检测到实时出口 IP 已变为 <strong className="font-mono">{quickIp.ip}</strong>（当前报告为 <strong className="font-mono">{activeReport.exitIp}</strong>）
                </span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleTriggerCheck}
                className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-amber-500/20 hover:bg-amber-500/30 cursor-pointer shrink-0 disabled:opacity-50"
              >
                立即重检
              </button>
            </div>
          )}

          {/* Dual Score Gauges Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* General IP Purity Card */}
            <div className="mac-card p-5 flex items-center gap-5">
              <ScoreRing score={activeReport.score} caption="通用纯净度" />

              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                    通用 IP 纯净度评分
                  </span>
                  {badge && (
                    <span
                      className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold"
                      style={{ backgroundColor: badge.bg, color: badge.color }}
                    >
                      {badge.text}
                    </span>
                  )}
                </div>
                <div className="text-[13px] font-semibold truncate">
                  IP 属性：{activeReport.ipType}
                </div>
                <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  检测时间：{formatTime(activeReport.checkedAt)}
                </div>
                {activeReport.nodeName && (
                  <div className="text-[11px] truncate" style={{ color: "var(--text-tertiary)" }}>
                    节点：{activeReport.nodeName}
                  </div>
                )}
              </div>
            </div>

            {/* Google Account & Gemini Risk Card */}
            {gg ? (
              <div className="mac-card p-5 flex items-center gap-5">
                <ScoreRing score={gg.score} caption="Google 风控" />

                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                      Google 账号 & Gemini 风控评分
                    </span>
                    {ggBadge && (
                      <span
                        className="inline-block px-2 py-0.5 rounded-full text-[10px] font-semibold"
                        style={{ backgroundColor: ggBadge.bg, color: ggBadge.color }}
                      >
                        {ggBadge.text}
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] font-medium leading-snug" style={{ color: "var(--text-primary)" }}>
                    {gg.accountAdvice}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {gemTag && (
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${gemTag.className}`}>
                        {gemTag.text}
                      </span>
                    )}
                    {gTag && (
                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${gTag.className}`}>
                        {gTag.text}
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                        gg.countryMismatch
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                      }`}
                    >
                      {gg.countryMismatch ? "多库国家存在分歧" : `多库归属一致 (${gg.countryCode || "-"})`}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mac-card p-5 flex items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="text-[13px] font-semibold">Google 账号 & Gemini 风控评分</div>
                  <div className="text-[12px]" style={{ color: "var(--text-secondary)" }}>
                    当前选中的是旧版历史记录，尚未包含 Google / Gemini 专项评估与扣分明细。
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleTriggerCheck}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[12px] font-medium text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
                  立即重检
                </button>
              </div>
            )}
          </div>

          {/* Google / Gemini / AI Friendly Node Recommendations */}
          {coreRunning && recommendGroup && (
            <AiNodeRecommendCard
              proxies={proxies}
              recommendGroup={recommendGroup}
              effectiveLeafName={effectiveLeafName}
              purityReports={reports}
              googleProbes={googleProbes}
              regionPref={regionPref}
              probingGoogle={probingGoogle}
              switchingProxy={switchingProxy}
              onChangeRegionPref={onChangeRegionPref}
              onProbeGoogleNodes={onProbeGoogleNodes}
              onSelectNode={onSelectNode}
            />
          )}

          {/* Network Attribution & Leakage Row */}
          <div className="mac-card p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                出口地址与归属
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[18px] font-bold font-mono selectable">
                  {activeReport.exitIp}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyIp(activeReport.exitIp)}
                  title="复制出口 IP"
                  className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                  style={{ color: copiedIp ? "#28cd41" : "var(--text-tertiary)" }}
                >
                  {copiedIp ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
              <div className="text-[12px] space-y-1" style={{ color: "var(--text-secondary)" }}>
                <div>地理位置：{activeReport.country} {activeReport.city}</div>
                <div>ASN 归属：{activeReport.asn}</div>
                <div className="truncate">运营商：{activeReport.isp}</div>
              </div>
            </div>

            <div className="space-y-2.5">
              <div className="text-[12px] font-semibold" style={{ color: "var(--text-secondary)" }}>
                泄露与一致性核验
              </div>
              <div
                className="p-2.5 rounded-xl text-[12px] flex items-start gap-2"
                style={{
                  backgroundColor: activeReport.ipMatchWarning
                    ? "rgba(255, 59, 48, 0.1)"
                    : "var(--bg-subtle)",
                }}
              >
                {activeReport.ipMatchWarning ? (
                  <AlertTriangle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
                )}
                <div>
                  <div className="font-medium">
                    {activeReport.directIp
                      ? activeReport.ipMatchWarning
                        ? "警告：代理出口 IP 与直连 IP 相同！"
                        : activeReport.directIp === activeReport.exitIp
                        ? "全机流量已由当前境外节点接管"
                        : `代理已生效（国内直连 IP: ${activeReport.directIp}）`
                      : "未开启直连对比"}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                    {activeReport.dnsLeakNote}
                  </div>
                </div>
              </div>

              {/* Risk Flag Chips */}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {flagItems.map((f) => (
                  <span
                    key={f.label}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium ${
                      f.hit
                        ? "bg-red-500/15 text-red-600 dark:text-red-400"
                        : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                    }`}
                  >
                    {f.hit ? <XCircle className="w-3 h-3" /> : <CheckCircle2 className="w-3 h-3" />}
                    {f.label}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Dual Scoring Rules & Deductions Comparison */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* General Rules Breakdown */}
            <div className="mac-card p-5 flex flex-col justify-between gap-3">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">通用 IP 纯净度扣分明细</span>
                  <span className="font-mono text-[12px] font-bold" style={{ color: scoreColor(activeReport.score) }}>
                    {activeReport.score} / 100
                  </span>
                </div>
                {activeReport.generalDeductions && activeReport.generalDeductions.length > 0 ? (
                  <DeductionList items={activeReport.generalDeductions} emptyText="" />
                ) : activeReport.score < 100 ? (
                  <div className="p-2.5 rounded-xl text-[12px]" style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                    旧版记录未保存逐条扣分原因，重新点击「开始深度体检」即可查看完整扣分明细。
                  </div>
                ) : (
                  <DeductionList items={[]} emptyText="全部通用风控项通过，无扣分" />
                )}
              </div>
              <div className="text-[11px] pt-2 border-t leading-relaxed" style={{ borderColor: "var(--border-hairline)", color: "var(--text-tertiary)" }}>
                规则权重：Tor (-45) · 滥用 (-25) · 直连警告 (-25) · 高欺诈分 (-20/-10) · 公开代理 (-18) · 商业机房 (-18) · VPN (-12)
              </div>
            </div>

            {/* Google / Gemini Rules Breakdown */}
            <div className="mac-card p-5 flex flex-col justify-between gap-3">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">Google 账号 & Gemini 风控扣分明细</span>
                  {gg && (
                    <span className="font-mono text-[12px] font-bold" style={{ color: scoreColor(gg.score) }}>
                      {gg.score} / 100
                    </span>
                  )}
                </div>
                {gg ? (
                  <>
                    <DeductionList
                      items={gg.deductions}
                      emptyText="全部 Google / Gemini 风控项通过，无扣分"
                    />
                    <div className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      Gemini 判定：{gg.geminiNote}
                    </div>
                  </>
                ) : (
                  <div className="p-2.5 rounded-xl text-[12px]" style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}>
                    点击右上角「开始深度体检」后，将按 Gemini 地区支持、Google 实测连通、云机房 ASN、欺诈黑名单与多库漂移给出明细。
                  </div>
                )}
              </div>
              <div className="text-[11px] pt-2 border-t leading-relaxed" style={{ borderColor: "var(--border-hairline)", color: "var(--text-tertiary)" }}>
                规则权重：Gemini受限区 (-40/封顶35) · Google拦截 (-30) · Gemini拦截 (-20) · Tor (-50) · 滥用 (-30) · Proxy (-22) · VPN (-15) · 机房 (-20)/云段 (-8) · 多库国家不一致 (-12) · 未开DoH (-8)
              </div>
            </div>
          </div>

          {/* Multi-source Comparison Table */}
          <div className="mac-card overflow-hidden">
            <div
              className="px-4 py-3 border-b text-[13px] font-semibold flex items-center gap-2"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <Server className="w-4 h-4 text-[#007aff]" />
              多源风控交叉检测明细
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr
                    className="border-b text-[11px]"
                    style={{ borderColor: "var(--border-hairline)", color: "var(--text-tertiary)" }}
                  >
                    <th className="py-2.5 px-4 font-medium">数据源</th>
                    <th className="py-2.5 px-4 font-medium">状态 / 耗时</th>
                    <th className="py-2.5 px-4 font-medium">识别 IP / 地区</th>
                    <th className="py-2.5 px-4 font-medium">网络类型</th>
                    <th className="py-2.5 px-4 font-medium">风控判定</th>
                    <th className="py-2.5 px-4 font-medium">备注</th>
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: "var(--border-hairline)" }}>
                  {visibleSources.map((src) => (
                    <tr key={src.provider}>
                      <td className="py-2.5 px-4 font-semibold">{src.provider}</td>
                      <td className="py-2.5 px-4 text-[11px]">
                        {src.status === "ok" ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">成功 · {src.latencyMs} ms</span>
                        ) : src.status === "skipped" ? (
                          <span style={{ color: "var(--text-tertiary)" }}>未配置 Key</span>
                        ) : (
                          <span className="text-red-600 dark:text-red-400">请求失败</span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px]">
                        <span>{src.ip ?? "-"}</span>
                        {src.countryCode && (
                          <span
                            className="ml-1.5 px-1.5 py-0.2 rounded text-[10px] font-semibold"
                            style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
                          >
                            {src.countryCode}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4">{src.ipType ?? "-"}</td>
                      <td className="py-2.5 px-4 text-[11px]">
                        {[
                          src.isVpn ? "VPN" : null,
                          src.isProxy ? "Proxy" : null,
                          src.isTor ? "Tor" : null,
                          src.isHosting ? "Hosting" : null,
                          src.isAbuser ? "Abuser" : null,
                        ]
                          .filter(Boolean)
                          .join(" / ") || (src.status === "ok" ? "无高危标记" : "-")}
                        {src.fraudScore !== null && ` (风险值 ${src.fraudScore})`}
                      </td>
                      <td className="py-2.5 px-4 text-[11px] max-w-[240px] truncate" style={{ color: "var(--text-secondary)" }}>
                        {src.note ?? "-"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {skippedProviders.length > 0 && (
              <div
                className="px-4 py-2 border-t text-[11px]"
                style={{ borderColor: "var(--border-hairline)", color: "var(--text-tertiary)" }}
              >
                已跳过未配置 API Key 的可选数据源：{skippedProviders.join(" / ")}（可在「安全设置」配置后启用）
              </div>
            )}
          </div>

          {/* History List */}
          {reports.length > 1 && (
            <div className="mac-card p-4 space-y-2.5">
              <div className="text-[12px] font-semibold flex items-center gap-1.5" style={{ color: "var(--text-secondary)" }}>
                <History className="w-3.5 h-3.5" />
                近期体检历史（点击切换查看）
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {reports.slice(0, 9).map((r) => {
                  const selected = r.id === activeReport.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => setSelectedId(r.id)}
                      className="p-3 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between gap-2"
                      style={{
                        backgroundColor: selected ? "var(--accent-soft)" : "var(--bg-subtle)",
                        borderColor: selected ? "var(--accent)" : "var(--border-hairline)",
                      }}
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-mono font-semibold truncate">{r.exitIp}</div>
                        <div className="text-[10px] truncate" style={{ color: "var(--text-tertiary)" }}>
                          {formatTime(r.checkedAt)} · {r.country}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className="text-[14px] font-bold font-mono"
                          style={{ color: scoreColor(r.score) }}
                          title="通用纯净度评分"
                        >
                          {r.score}
                        </span>
                        {r.googleGemini && (
                          <span
                            className="text-[11px] font-semibold font-mono px-1.5 py-0.5 rounded-md"
                            style={{
                              backgroundColor: "var(--bg-card)",
                              color: scoreColor(r.googleGemini.score),
                            }}
                            title="Google / Gemini 风控评分"
                          >
                            G:{r.googleGemini.score}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <div className="flex items-center gap-2 text-[11px]" style={{ color: "var(--text-tertiary)" }}>
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        <span>
          提示：若需更高风控准确度，可在「安全设置」填入个人的 IPQualityScore / AbuseIPDB API Key，数据仅本地直连查询。
        </span>
      </div>
    </div>
  );
};
