import React, { useMemo, useState } from "react";
import { ListFilter, RefreshCw, Search, ChevronLeft, ChevronRight } from "lucide-react";
import type { RuleItem } from "../types";
import { MacSelect } from "../components/MacSelect";

interface RulesProps {
  rules: RuleItem[];
  coreRunning: boolean;
  activeProfileName: string | null;
  busy: boolean;
  onRefresh: () => void;
}

const PAGE_SIZE = 100;

function proxyStyle(proxy: string): { color: string; bg: string } {
  const upper = proxy.toUpperCase();
  if (upper === "DIRECT") {
    return { color: "#28cd41", bg: "rgba(40, 205, 65, 0.14)" };
  }
  if (upper === "REJECT" || upper === "REJECT-DROP") {
    return { color: "#ff453a", bg: "rgba(255, 69, 58, 0.14)" };
  }
  return { color: "#0a84ff", bg: "rgba(10, 132, 255, 0.14)" };
}

export const Rules: React.FC<RulesProps> = ({
  rules,
  coreRunning,
  activeProfileName,
  busy,
  onRefresh,
}) => {
  const [query, setQuery] = useState("");
  const [selectedType, setSelectedType] = useState<string>("ALL");
  const [selectedProxy, setSelectedProxy] = useState<string>("ALL");
  const [page, setPage] = useState(1);

  const typeStats = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rules) {
      map.set(r.ruleType, (map.get(r.ruleType) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [rules]);

  const proxyOptions = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rules) {
      map.set(r.proxy, (map.get(r.proxy) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [rules]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rules.filter((r) => {
      if (selectedType !== "ALL" && r.ruleType !== selectedType) return false;
      if (selectedProxy !== "ALL" && r.proxy !== selectedProxy) return false;
      if (
        q &&
        !r.payload.toLowerCase().includes(q) &&
        !r.proxy.toLowerCase().includes(q) &&
        !r.ruleType.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [rules, query, selectedType, selectedProxy]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, safePage]);

  return (
    <div className="p-6 h-full flex flex-col gap-4 overflow-hidden">
      {/* Header Controls */}
      <div className="mac-card p-4 shrink-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ListFilter className="w-4.5 h-4.5 text-[#007aff]" />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-semibold tabular-nums">
                分流规则 · {rules.length} 条
              </span>
              <span
                title={
                  coreRunning
                    ? "数据来源：运行中的 mihomo 内核实时规则引擎"
                    : `数据来源：当前激活配置「${activeProfileName ?? "未激活"}」静态解析预览`
                }
                className="text-[10px] px-2 py-0.5 rounded-full font-medium cursor-help"
                style={{
                  backgroundColor: coreRunning
                    ? "rgba(40, 205, 65, 0.14)"
                    : "var(--bg-subtle)",
                  color: coreRunning ? "#28cd41" : "var(--text-secondary)",
                }}
              >
                {coreRunning ? "实时引擎" : "静态预览"}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[12px]"
              style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-hairline)" }}
            >
              <Search className="w-3.5 h-3.5" style={{ color: "var(--text-tertiary)" }} />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="搜索域名 / CIDR / 关键字..."
                className="bg-transparent outline-none w-48 text-[12px]"
              />
            </div>

            <MacSelect
              ariaLabel="按出口策略筛选"
              value={selectedProxy}
              onChange={(v) => {
                setSelectedProxy(v);
                setPage(1);
              }}
              options={[
                { value: "ALL", label: `全部出口策略 (${rules.length})` },
                ...proxyOptions.map(([p, cnt]) => ({
                  value: p,
                  label: `${p} (${cnt})`,
                })),
              ]}
              triggerStyle={{ backgroundColor: "var(--bg-card)" }}
              className="min-w-[165px]"
            />

            <button
              type="button"
              disabled={busy}
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[12px] font-medium cursor-pointer disabled:opacity-50"
              style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${busy ? "animate-spin" : ""}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Rule Type Filter Pills */}
        {typeStats.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => {
                setSelectedType("ALL");
                setPage(1);
              }}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer border"
              style={{
                backgroundColor: selectedType === "ALL" ? "var(--accent)" : "var(--bg-subtle)",
                color: selectedType === "ALL" ? "#ffffff" : "var(--text-secondary)",
                borderColor: "transparent",
              }}
            >
              全部类型 ({rules.length})
            </button>
            {typeStats.slice(0, 10).map(([type, count]) => {
              const active = selectedType === type;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    setSelectedType(type);
                    setPage(1);
                  }}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap cursor-pointer border"
                  style={{
                    backgroundColor: active ? "var(--accent)" : "var(--bg-subtle)",
                    color: active ? "#ffffff" : "var(--text-secondary)",
                    borderColor: "transparent",
                  }}
                >
                  {type} · {count}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Rules List */}
      <div className="mac-card flex-1 min-h-0 flex flex-col overflow-hidden">
        <div className="flex-1 overflow-auto">
          {pageItems.length === 0 ? (
            <div className="h-full flex items-center justify-center p-8 text-[13px]" style={{ color: "var(--text-tertiary)" }}>
              {rules.length === 0 ? "当前订阅未包含规则或尚未激活配置" : "没有符合筛选条件的规则"}
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-[12px]">
              <thead
                className="sticky top-0 text-[11px] border-b"
                style={{
                  backgroundColor: "var(--bg-card)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-tertiary)",
                }}
              >
                <tr>
                  <th className="py-2.5 px-4 w-16 font-medium">#</th>
                  <th className="py-2.5 px-4 w-44 font-medium">规则类型</th>
                  <th className="py-2.5 px-4 font-medium">匹配内容</th>
                  <th className="py-2.5 px-4 w-48 font-medium text-right">出口策略</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: "var(--border-hairline)" }}>
                {pageItems.map((r, idx) => {
                  const style = proxyStyle(r.proxy);
                  const rowNo = (safePage - 1) * PAGE_SIZE + idx + 1;
                  return (
                    <tr key={`${rowNo}-${r.ruleType}-${r.payload}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02]">
                      <td className="py-2 px-4 text-[11px] font-mono" style={{ color: "var(--text-tertiary)" }}>
                        {rowNo}
                      </td>
                      <td className="py-2 px-4">
                        <span
                          className="inline-block px-2 py-0.5 rounded-md text-[11px] font-medium font-mono"
                          style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-primary)" }}
                        >
                          {r.ruleType}
                        </span>
                      </td>
                      <td className="py-2 px-4 font-mono text-[12px] selectable">
                        {r.payload || <span style={{ color: "var(--text-tertiary)" }}>（兜底匹配全部）</span>}
                      </td>
                      <td className="py-2 px-4 text-right">
                        <span
                          className="inline-block px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                          style={{ backgroundColor: style.bg, color: style.color }}
                        >
                          {r.proxy}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Pagination Footer */}
        <div
          className="px-4 py-2.5 border-t flex items-center justify-between text-[12px] shrink-0"
          style={{ borderColor: "var(--border-hairline)", color: "var(--text-secondary)" }}
        >
          <span>
            筛选命中 {filtered.length} 条 · 第 {safePage} / {totalPages} 页
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="p-1.5 rounded-lg border disabled:opacity-40 cursor-pointer"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="p-1.5 rounded-lg border disabled:opacity-40 cursor-pointer"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
