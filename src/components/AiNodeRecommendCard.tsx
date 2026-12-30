import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import type {
  GoogleNodeProbe,
  GoogleRegionPref,
  ProxiesPayload,
  ProxyGroup,
  PurityReport,
} from "../types";
import {
  getGoogleCandidateNodes,
  rankGoogleFriendlyNodes,
} from "../utils/proxy";

interface AiNodeRecommendCardProps {
  proxies: ProxiesPayload | null;
  recommendGroup: ProxyGroup | null;
  effectiveLeafName: string;
  purityReports: PurityReport[];
  googleProbes: Record<string, GoogleNodeProbe>;
  regionPref: GoogleRegionPref;
  probingGoogle: boolean;
  switchingProxy: boolean;
  onChangeRegionPref: (pref: GoogleRegionPref) => void;
  onProbeGoogleNodes: (nodes: string[]) => Promise<void>;
  onSelectNode: (group: string, node: string) => Promise<void>;
  defaultExpanded?: boolean;
}

export const AiNodeRecommendCard: React.FC<AiNodeRecommendCardProps> = ({
  proxies,
  recommendGroup,
  effectiveLeafName,
  purityReports,
  googleProbes,
  regionPref,
  probingGoogle,
  switchingProxy,
  onChangeRegionPref,
  onProbeGoogleNodes,
  onSelectNode,
  defaultExpanded = true,
}) => {
  const [recExpanded, setRecExpanded] = useState(defaultExpanded);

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

  const topRecommendations = useMemo(
    () => recommendations.slice(0, 3),
    [recommendations]
  );

  const probedInCandidatesCount = useMemo(
    () => candidateNodes.filter((n) => Boolean(googleProbes[n])).length,
    [candidateNodes, googleProbes]
  );

  const latestProbedTimeLabel = useMemo(() => {
    let latest = 0;
    for (const n of candidateNodes) {
      const ts = googleProbes[n]?.probedAt;
      if (typeof ts === "number" && ts > latest) {
        latest = ts;
      }
    }
    if (!latest) return null;
    const d = new Date(latest);
    if (Number.isNaN(d.getTime())) return null;
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }, [candidateNodes, googleProbes]);

  if (!recommendGroup || (topRecommendations.length === 0 && regionPref !== "us")) {
    return null;
  }

  return (
    <div className="mac-card p-3.5 shrink-0 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div
            className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
            style={{ backgroundColor: "rgba(52, 199, 89, 0.14)", color: "#28cd41" }}
          >
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <div className="min-w-0 flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] font-semibold">AI 友好节点推荐</span>
            <span
              className="text-[10px] px-1.5 py-0.2 rounded font-medium"
              style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" }}
            >
              {recommendGroup.name}
            </span>
            <span
              title={
                probingGoogle
                  ? `正在实测 ${candidateNodes.length} 个候选节点的 Google 204、Gemini 连通、AI API 与双包稳定性...`
                  : probedInCandidatesCount > 0
                  ? `已实测 ${probedInCandidatesCount} 个候选节点（含 googleapis 真实 API 与抖动检测${
                      latestProbedTimeLabel ? ` · ${latestProbedTimeLabel} 实测` : ""
                    }）`
                  : "基于地区、协议稳定性与历史 IP 评分初筛 · 点击「实测优选」验证真实 AI API"
              }
              className="text-[10px] px-1.5 py-0.2 rounded-full font-medium tabular-nums"
              style={{
                backgroundColor: probingGoogle
                  ? "var(--accent-soft)"
                  : probedInCandidatesCount > 0
                  ? "rgba(40, 205, 65, 0.14)"
                  : "var(--bg-subtle)",
                color: probingGoogle
                  ? "var(--accent)"
                  : probedInCandidatesCount > 0
                  ? "#28cd41"
                  : "var(--text-tertiary)",
              }}
            >
              {probingGoogle
                ? "实测中..."
                : probedInCandidatesCount > 0
                ? `已实测 ${probedInCandidatesCount} 个${latestProbedTimeLabel ? ` · ${latestProbedTimeLabel}` : ""}`
                : "待实测"}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className="p-0.5 rounded-lg border inline-flex items-center text-[11px]"
            style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-hairline)" }}
          >
            <button
              type="button"
              onClick={() => onChangeRegionPref("us")}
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
              onClick={() => onChangeRegionPref("all")}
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
            <span>无美区节点</span>
            <button
              type="button"
              onClick={() => onChangeRegionPref("all")}
              className="px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer hover:opacity-85"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
            >
              切至全区 →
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
                            className="text-[10px] px-1.5 py-0 rounded font-medium bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          >
                            UDP·易抖动
                          </span>
                        )}
                        {rec.region.residentialHint && (
                          <span className="text-[10px] px-1.5 py-0 rounded font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-400">
                            原生家宽
                          </span>
                        )}
                        {rec.historyScore !== null && (
                          <span
                            title="与上方「Google 账号 & Gemini 风控评分」一致（基于该节点最近一次出口 IP 体检）"
                            className="text-[10px] px-1.5 py-0 rounded font-medium bg-sky-500/15 text-sky-600 dark:text-sky-400"
                          >
                            风控 {rec.historyScore}
                          </span>
                        )}
                      </div>
                      {rec.probe ? (
                        <span
                          title="AI 节点推荐分：综合 AI API/Gemini 实测连通、双包稳定性、延迟、地区与 Google 风控分计算"
                          className="text-[11px] font-bold shrink-0 tabular-nums"
                          style={{
                            color: rec.unavailable
                              ? "var(--danger)"
                              : rec.score >= 80
                              ? "#28cd41"
                              : "var(--text-primary)",
                          }}
                        >
                          推荐 {rec.score} 分
                        </span>
                      ) : (
                        <span
                          className="text-[10px] font-medium shrink-0"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {probingGoogle ? "实测中..." : "待实测"}
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] font-semibold truncate" title={rec.nodeName}>
                      {rec.nodeName}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="text-[10px] truncate">
                      {rec.probe ? (
                        rec.allOk ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            AI API ✓ · Gemini ✓{rec.stable ? " · 稳定" : " · 有抖动"}
                            {rec.delayMs ? ` · ${rec.delayMs}ms` : ""}
                          </span>
                        ) : rec.probe.apiOk ? (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            AI API ✓ · Gemini 网页受限{rec.delayMs ? ` · ${rec.delayMs}ms` : ""}
                          </span>
                        ) : rec.probe.googleOk ? (
                          <span className="text-amber-600 dark:text-amber-400 font-medium">
                            AI API 拦截/超时（Antigravity 易报错）
                          </span>
                        ) : (
                          <span className="text-red-600 dark:text-red-400 font-medium">Google 拦截/超时</span>
                        )
                      ) : rec.delayMs !== null && rec.delayMs > 0 ? (
                        <span style={{ color: "var(--text-secondary)" }}>
                          初筛 · {rec.delayMs} ms
                        </span>
                      ) : rec.delayMs === 0 ? (
                        <span className="text-amber-600 dark:text-amber-400">测速超时 · 待实测</span>
                      ) : (
                        <span style={{ color: "var(--text-tertiary)" }}>待实测</span>
                      )}
                    </div>

                    {isRecActive ? (
                      <span className="text-[10px] px-2 py-0.5 rounded-md font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 shrink-0">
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
  );
};
