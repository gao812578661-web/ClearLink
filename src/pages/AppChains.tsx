import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  GitBranch,
  Pause,
  Play,
  Search,
  Trash2,
  XCircle,
  X,
} from "lucide-react";
import type { ClashConnection, ClashConnectionsStream } from "../types";
import { formatBytes } from "../utils/format";

interface AppChainsProps {
  coreRunning: boolean;
  stream: ClashConnectionsStream;
  paused: boolean;
  onTogglePause: () => void;
  onCloseConnection: (id: string, silent?: boolean) => Promise<void>;
  onCloseProcess: (processName: string) => Promise<void>;
  onCloseAll: () => Promise<void>;
}

type ColKey = "app" | "rule" | "outlet" | "target";

interface GraphNode {
  key: string; // `${col}:${name}`
  col: ColKey;
  name: string;
  sub: string;
  traffic: number;
  count: number;
  kind: "proxy" | "direct" | "reject" | "neutral";
  y: number;
}

interface GraphEdge {
  id: string;
  fromKey: string;
  toKey: string;
  fromCol: ColKey;
  toCol: ColKey;
  traffic: number;
  count: number;
  kind: "proxy" | "direct" | "reject";
  pathIds: string[]; // quad keys passing through this edge
}

interface QuadPath {
  id: string;
  app: string;
  rule: string;
  outlet: string;
  target: string;
  appKey: string;
  ruleKey: string;
  outletKey: string;
  targetKey: string;
  traffic: number;
  connIds: string[];
  rawConns: ClashConnection[];
  kind: "proxy" | "direct" | "reject";
  chainDisplay: string;
}

function classifyKind(outlet: string): "proxy" | "direct" | "reject" {
  const up = outlet.toUpperCase();
  if (up === "DIRECT") return "direct";
  if (up === "REJECT" || up === "REJECT-DROP") return "reject";
  return "proxy";
}

function kindColor(kind: "proxy" | "direct" | "reject" | "neutral"): string {
  switch (kind) {
    case "direct":
      return "#30d158";
    case "reject":
      return "#ff453a";
    case "proxy":
      return "#0a84ff";
    default:
      return "#8e8e93";
  }
}

const NODE_HEIGHT = 44;
const ROW_GAP = 14;
const TOP_PAD = 18;

export const AppChains: React.FC<AppChainsProps> = ({
  coreRunning,
  stream,
  paused,
  onTogglePause,
  onCloseConnection,
  onCloseProcess,
  onCloseAll,
}) => {
  const [search, setSearch] = useState("");
  const [selectedNodeKey, setSelectedNodeKey] = useState<string | null>(null);
  const canvasInnerRef = useRef<HTMLDivElement | null>(null);
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);

  const focusNodeKey = hoveredNodeKey ?? selectedNodeKey;

  const graph = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filteredConns = stream.connections.filter((c) => {
      if (!q) return true;
      const proc = (c.metadata.process || "系统 / 未知进程").toLowerCase();
      const target = (c.metadata.host || c.metadata.destinationIP || "").toLowerCase();
      const rule = `${c.rule} ${c.rulePayload}`.toLowerCase();
      const chains = c.chains.join(" ").toLowerCase();
      return proc.includes(q) || target.includes(q) || rule.includes(q) || chains.includes(q);
    });

    // Aggregate raw counts per dimension to keep top nodes crisp
    const tally = {
      app: new Map<string, number>(),
      rule: new Map<string, number>(),
      outlet: new Map<string, number>(),
      target: new Map<string, number>(),
    };

    const extract = (c: ClashConnection) => {
      const app = c.metadata.process?.trim() || "系统 / 未知进程";
      const rule = c.rulePayload ? `${c.rule} · ${c.rulePayload}` : c.rule || "MATCH";
      const outlet = c.chains[0] || "DIRECT";
      const target = c.metadata.host || c.metadata.destinationIP || "unknown";
      const traffic = Math.max(1, c.upload + c.download);
      return { app, rule, outlet, target, traffic };
    };

    for (const c of filteredConns) {
      const e = extract(c);
      tally.app.set(e.app, (tally.app.get(e.app) ?? 0) + e.traffic);
      tally.rule.set(e.rule, (tally.rule.get(e.rule) ?? 0) + e.traffic);
      tally.outlet.set(e.outlet, (tally.outlet.get(e.outlet) ?? 0) + e.traffic);
      tally.target.set(e.target, (tally.target.get(e.target) ?? 0) + e.traffic);
    }

    const pickTop = (m: Map<string, number>, limit: number) =>
      new Set(
        Array.from(m.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, limit)
          .map(([k]) => k)
      );

    const topApps = pickTop(tally.app, 8);
    const topRules = pickTop(tally.rule, 8);
    const topOutlets = pickTop(tally.outlet, 8);
    const topTargets = pickTop(tally.target, 10);

    const nodeAgg = new Map<
      string,
      { col: ColKey; name: string; traffic: number; count: number; kind: "proxy" | "direct" | "reject" | "neutral" }
    >();
    const quadMap = new Map<string, QuadPath>();

    const touchNode = (
      col: ColKey,
      name: string,
      traffic: number,
      kind: "proxy" | "direct" | "reject" | "neutral"
    ) => {
      const key = `${col}:${name}`;
      const existing = nodeAgg.get(key);
      if (existing) {
        existing.traffic += traffic;
        existing.count += 1;
      } else {
        nodeAgg.set(key, { col, name, traffic, count: 1, kind });
      }
      return key;
    };

    for (const c of filteredConns) {
      const e = extract(c);
      const appName = topApps.has(e.app) ? e.app : "其他应用";
      const ruleName = topRules.has(e.rule) ? e.rule : "其他规则";
      const outletName = topOutlets.has(e.outlet) ? e.outlet : "其他出口";
      const targetName = topTargets.has(e.target) ? e.target : "其他目标站点";
      const k = classifyKind(e.outlet);

      const appKey = touchNode("app", appName, e.traffic, "neutral");
      const ruleKey = touchNode("rule", ruleName, e.traffic, k);
      const outletKey = touchNode("outlet", outletName, e.traffic, k);
      const targetKey = touchNode("target", targetName, e.traffic, k);

      const quadId = `${appKey}|${ruleKey}|${outletKey}|${targetKey}`;
      const existingQuad = quadMap.get(quadId);
      if (existingQuad) {
        existingQuad.traffic += e.traffic;
        existingQuad.connIds.push(c.id);
        existingQuad.rawConns.push(c);
      } else {
        quadMap.set(quadId, {
          id: quadId,
          app: appName,
          rule: ruleName,
          outlet: outletName,
          target: targetName,
          appKey,
          ruleKey,
          outletKey,
          targetKey,
          traffic: e.traffic,
          connIds: [c.id],
          rawConns: [c],
          kind: k,
          chainDisplay: [...c.chains].reverse().join(" → "),
        });
      }
    }

    const layoutCol = (col: ColKey): GraphNode[] =>
      Array.from(nodeAgg.entries())
        .filter(([, v]) => v.col === col)
        .sort((a, b) => b[1].traffic - a[1].traffic)
        .map(([key, v], idx) => ({
          key,
          col,
          name: v.name,
          sub: `${v.count} 连接 · ${formatBytes(v.traffic)}`,
          traffic: v.traffic,
          count: v.count,
          kind: v.kind,
          y: TOP_PAD + idx * (NODE_HEIGHT + ROW_GAP),
        }));

    const cols: Record<ColKey, GraphNode[]> = {
      app: layoutCol("app"),
      rule: layoutCol("rule"),
      outlet: layoutCol("outlet"),
      target: layoutCol("target"),
    };

    const maxRows = Math.max(
      cols.app.length,
      cols.rule.length,
      cols.outlet.length,
      cols.target.length,
      1
    );
    const canvasHeight = Math.max(460, TOP_PAD * 2 + maxRows * (NODE_HEIGHT + ROW_GAP) - ROW_GAP);

    // Center shorter columns vertically for balanced symmetry
    (["app", "rule", "outlet", "target"] as ColKey[]).forEach((c) => {
      const list = cols[c];
      if (list.length > 0 && list.length < maxRows) {
        const usedH = list.length * (NODE_HEIGHT + ROW_GAP) - ROW_GAP;
        const offset = Math.max(0, (canvasHeight - TOP_PAD * 2 - usedH) / 2);
        list.forEach((n) => {
          n.y += offset;
        });
      }
    });

    const nodeLookup = new Map<string, GraphNode>();
    (["app", "rule", "outlet", "target"] as ColKey[]).forEach((c) => {
      cols[c].forEach((n) => nodeLookup.set(n.key, n));
    });

    // Build edges between adjacent columns
    const edgeMap = new Map<string, GraphEdge>();
    const quads = Array.from(quadMap.values());

    const pushEdge = (
      fromCol: ColKey,
      fromKey: string,
      toCol: ColKey,
      toKey: string,
      qItem: QuadPath
    ) => {
      const id = `${fromKey}=>${toKey}`;
      const existing = edgeMap.get(id);
      if (existing) {
        existing.traffic += qItem.traffic;
        existing.count += qItem.connIds.length;
        existing.pathIds.push(qItem.id);
      } else {
        edgeMap.set(id, {
          id,
          fromKey,
          toKey,
          fromCol,
          toCol,
          traffic: qItem.traffic,
          count: qItem.connIds.length,
          kind: qItem.kind,
          pathIds: [qItem.id],
        });
      }
    };

    for (const qItem of quads) {
      pushEdge("app", qItem.appKey, "rule", qItem.ruleKey, qItem);
      pushEdge("rule", qItem.ruleKey, "outlet", qItem.outletKey, qItem);
      pushEdge("outlet", qItem.outletKey, "target", qItem.targetKey, qItem);
    }

    const edges = Array.from(edgeMap.values());
    const maxEdgeTraffic = Math.max(1024, ...edges.map((e) => e.traffic));

    return {
      cols,
      nodeLookup,
      edges,
      quads,
      canvasHeight,
      maxEdgeTraffic,
      totalFiltered: filteredConns.length,
    };
  }, [stream.connections, search]);

  // Compute highlighted pathIds and nodeKeys when hovering/selecting a node
  const highlight = useMemo(() => {
    if (!focusNodeKey || !graph.nodeLookup.has(focusNodeKey)) return null;
    const matchedQuads = graph.quads.filter(
      (q) =>
        q.appKey === focusNodeKey ||
        q.ruleKey === focusNodeKey ||
        q.outletKey === focusNodeKey ||
        q.targetKey === focusNodeKey
    );
    const quadIds = new Set(matchedQuads.map((q) => q.id));
    const nodeKeys = new Set<string>([focusNodeKey]);
    for (const q of matchedQuads) {
      nodeKeys.add(q.appKey);
      nodeKeys.add(q.ruleKey);
      nodeKeys.add(q.outletKey);
      nodeKeys.add(q.targetKey);
    }
    return { matchedQuads, quadIds, nodeKeys };
  }, [focusNodeKey, graph.quads, graph.nodeLookup]);

  useEffect(() => {
    if (hoveredNodeKey && !graph.nodeLookup.has(hoveredNodeKey)) {
      setHoveredNodeKey(null);
    }
    if (selectedNodeKey && !graph.nodeLookup.has(selectedNodeKey)) {
      setSelectedNodeKey(null);
    }
  }, [hoveredNodeKey, selectedNodeKey, graph.nodeLookup]);

  const selectedNode = selectedNodeKey ? graph.nodeLookup.get(selectedNodeKey) ?? null : null;
  const selectedQuads = useMemo(() => {
    if (!selectedNodeKey) return [];
    return graph.quads
      .filter(
        (q) =>
          q.appKey === selectedNodeKey ||
          q.ruleKey === selectedNodeKey ||
          q.outletKey === selectedNodeKey ||
          q.targetKey === selectedNodeKey
      )
      .sort((a, b) => b.traffic - a.traffic);
  }, [selectedNodeKey, graph.quads]);

  // Column anchor geometry inside viewBox 0..1000
  const COL_BOX: Record<ColKey, { leftPct: number; widthPct: number; inX: number; outX: number; title: string }> = {
    app: { leftPct: 1.5, widthPct: 18.5, inX: 15, outX: 200, title: "① 本地应用" },
    rule: { leftPct: 27.5, widthPct: 18.5, inX: 275, outX: 460, title: "② 命中规则" },
    outlet: { leftPct: 53.5, widthPct: 18.5, inX: 535, outX: 720, title: "③ 出口策略 / 节点" },
    target: { leftPct: 79.5, widthPct: 19, inX: 795, outX: 985, title: "④ 目标站点" },
  };

  const handleCloseSelected = async () => {
    if (!selectedNode) return;
    if (selectedNode.col === "app" && selectedNode.name !== "其他应用") {
      try {
        await onCloseProcess(selectedNode.name);
      } finally {
        setSelectedNodeKey(null);
      }
      return;
    }
    const ids = Array.from(new Set(selectedQuads.flatMap((q) => q.connIds)));
    for (const id of ids.slice(0, 40)) {
      try {
        await onCloseConnection(id, true);
      } catch {
        // ignore connections that already closed
      }
    }
    setSelectedNodeKey(null);
  };

  if (!coreRunning) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-3">
        <GitBranch className="w-10 h-10 opacity-40" />
        <div className="text-[16px] font-semibold">实时链路拓扑待命</div>
        <p className="text-[13px] max-w-md" style={{ color: "var(--text-secondary)" }}>
          启动内核后，Shadowrocket 将在此以可视化连线实时绘制「本地应用 ── 命中规则 ── 出口节点 ── 目标站点」全部链路流向。
        </p>
      </div>
    );
  }

  return (
    <div className="p-5 h-full flex flex-col gap-3.5 overflow-hidden">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl border text-[12px]"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Search className="w-3.5 h-3.5" style={{ color: "var(--text-tertiary)" }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="过滤应用 / 规则 / 节点 / 域名..."
              className="bg-transparent outline-none w-56 text-[12px]"
            />
          </div>
          <div className="flex items-center gap-3 text-[11px]" style={{ color: "var(--text-secondary)" }}>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#0a84ff]" /> 代理节点
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#30d158]" /> 直连 DIRECT
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#ff453a]" /> 拦截 REJECT
            </span>
            <span>· 活跃 {graph.totalFiltered} 条连接</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePause}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-medium border cursor-pointer"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            {paused ? <Play className="w-3.5 h-3.5 text-emerald-500" /> : <Pause className="w-3.5 h-3.5" />}
            {paused ? "恢复连线" : "冻结画面"}
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedNodeKey(null);
              onCloseAll();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-medium border cursor-pointer text-red-500"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            断开全部连接
          </button>
        </div>
      </div>

      {/* Full Canvas Link Topology */}
      <div className="mac-card flex-1 min-h-0 flex flex-col overflow-hidden relative">
        {/* Column Headers */}
        <div
          className="relative h-9 border-b shrink-0 text-[11px] font-semibold"
          style={{ borderColor: "var(--border-hairline)", color: "var(--text-secondary)" }}
        >
          {(["app", "rule", "outlet", "target"] as ColKey[]).map((col) => (
            <div
              key={col}
              className="absolute top-0 bottom-0 flex items-center px-2"
              style={{ left: `${COL_BOX[col].leftPct}%`, width: `${COL_BOX[col].widthPct}%` }}
            >
              {COL_BOX[col].title}
            </div>
          ))}
        </div>

        {/* Scrollable Graph Canvas */}
        {graph.totalFiltered === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2">
            <GitBranch className="w-9 h-9 opacity-30" />
            <div className="text-[14px] font-medium">暂无活跃连接连线</div>
            <div className="text-[12px]" style={{ color: "var(--text-tertiary)" }}>
              打开浏览器或任何联网应用后，节点与贝塞尔流量连线将实时出现；悬停或点击任意节点可聚焦整条链路。
            </div>
          </div>
        ) : (
          <div
            className="flex-1 overflow-auto relative"
            onClick={(e) => {
              if (e.target === e.currentTarget || e.target === canvasInnerRef.current) {
                setSelectedNodeKey(null);
              }
            }}
          >
            <div
              ref={canvasInnerRef}
              className="relative min-w-[840px] w-full"
              style={{ height: `${graph.canvasHeight}px` }}
            >
              {/* SVG Bezier Curves Layer */}
              <svg
                viewBox={`0 0 1000 ${graph.canvasHeight}`}
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {graph.edges.map((edge) => {
                  const fromN = graph.nodeLookup.get(edge.fromKey);
                  const toN = graph.nodeLookup.get(edge.toKey);
                  if (!fromN || !toN) return null;

                  const x1 = COL_BOX[edge.fromCol].outX;
                  const y1 = fromN.y + NODE_HEIGHT / 2;
                  const x2 = COL_BOX[edge.toCol].inX;
                  const y2 = toN.y + NODE_HEIGHT / 2;
                  const cx1 = x1 + (x2 - x1) * 0.48;
                  const cx2 = x2 - (x2 - x1) * 0.48;
                  const d = `M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`;

                  const isActive =
                    !highlight || edge.pathIds.some((pid) => highlight.quadIds.has(pid));
                  const ratio = Math.sqrt(edge.traffic / graph.maxEdgeTraffic);
                  const width = 1.6 + ratio * 3.6;
                  const stroke = kindColor(edge.kind);

                  return (
                    <g
                      key={edge.id}
                      style={{
                        opacity: highlight ? (isActive ? 0.92 : 0.1) : 0.48,
                        transition: "opacity 0.16s ease",
                      }}
                    >
                      <path
                        d={d}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={isActive && highlight ? width + 0.8 : width}
                        strokeLinecap="round"
                      />
                      {(!highlight || isActive) && (
                        <path
                          d={d}
                          fill="none"
                          stroke="#ffffff"
                          strokeOpacity={highlight && isActive ? 0.65 : 0.35}
                          strokeWidth={Math.max(1, width * 0.42)}
                          className="chain-flow-line"
                        />
                      )}
                    </g>
                  );
                })}
              </svg>

              {/* HTML Interactive Nodes Layer */}
              {(["app", "rule", "outlet", "target"] as ColKey[]).map((col) =>
                graph.cols[col].map((node) => {
                  const box = COL_BOX[col];
                  const isFocused = highlight?.nodeKeys.has(node.key) ?? true;
                  const isSelected = selectedNodeKey === node.key;
                  const accent = kindColor(node.kind);

                  return (
                    <button
                      key={node.key}
                      type="button"
                      onMouseEnter={() => setHoveredNodeKey(node.key)}
                      onMouseLeave={() => setHoveredNodeKey(null)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedNodeKey((prev) => (prev === node.key ? null : node.key));
                      }}
                      title={`${node.name}\n${node.sub}`}
                      className="absolute px-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-center"
                      style={{
                        left: `${box.leftPct}%`,
                        width: `${box.widthPct}%`,
                        top: `${node.y}px`,
                        height: `${NODE_HEIGHT}px`,
                        backgroundColor: isSelected ? "var(--accent-soft)" : "var(--bg-card)",
                        borderColor: isSelected ? "var(--accent)" : "var(--border-strong)",
                        boxShadow: isSelected
                          ? "0 0 0 1px var(--accent)"
                          : "0 2px 6px rgba(0,0,0,0.08)",
                        opacity: highlight ? (isFocused ? 1 : 0.22) : 1,
                      }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: accent }}
                        />
                        <span className="text-[12px] font-semibold truncate">{node.name}</span>
                      </div>
                      <div className="text-[10px] truncate mt-0.5" style={{ color: "var(--text-tertiary)" }}>
                        {node.sub}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Bottom Floating Focus Bar */}
        {selectedNode && (
          <div
            className="absolute bottom-3 left-3 right-3 px-4 py-2.5 rounded-xl border shadow-lg backdrop-blur-md flex flex-wrap items-center justify-between gap-3 z-20"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-strong)",
            }}
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-[12px] font-semibold flex items-center gap-2">
                <span>已聚焦：{selectedNode.name}</span>
                <span className="text-[11px] font-normal" style={{ color: "var(--text-secondary)" }}>
                  ({selectedNode.sub})
                </span>
              </div>
              {selectedQuads[0] && (
                <div className="text-[11px] font-mono truncate" style={{ color: "var(--text-secondary)" }}>
                  主路径：{selectedQuads[0].app} ── {selectedQuads[0].rule} ──{" "}
                  {selectedQuads[0].chainDisplay || selectedQuads[0].outlet} ──{" "}
                  {selectedQuads[0].target}
                  {selectedQuads.length > 1 ? ` （另有 ${selectedQuads.length - 1} 条关联链路）` : ""}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCloseSelected}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-red-500/12 text-red-500 hover:bg-red-500/20 cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" />
                {selectedNode.col === "app" ? "断开该应用连接" : "断开关联连接"}
              </button>
              <button
                type="button"
                onClick={() => setSelectedNodeKey(null)}
                className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                title="取消聚焦"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
