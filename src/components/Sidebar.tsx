import React from "react";
import {
  LayoutDashboard,
  Globe2,
  GitBranch,
  ListFilter,
  ShieldCheck,
  FileCode2,
  Settings,
  Lock,
  Database,
  RefreshCw,
} from "lucide-react";
import type { CoreStatus, PageId, ProfileItem } from "../types";

import { formatBytes, formatExpire } from "../utils/format";
import { winClose, winMinimize, winStartDragging, winToggleMaximize } from "../api/tauri";

interface SidebarProps {
  activePage: PageId;
  onSelect: (page: PageId) => void;
  status: CoreStatus | null;
  activeConnCount: number;
  memoryBytes?: number;
  activeProfile: ProfileItem | null;
  refreshingProfile: boolean;
  onRefreshProfile: (id: string) => void;
}

type NavItem = { id: PageId; label: string; icon: React.FC<{ className?: string }> };

const NAV_SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: "网络核心",
    items: [
      { id: "dashboard", label: "概览仪表", icon: LayoutDashboard },
      { id: "proxies", label: "代理节点", icon: Globe2 },
      { id: "chains", label: "应用链路", icon: GitBranch },
      { id: "rules", label: "规则分流", icon: ListFilter },
    ],
  },
  {
    title: "安全与管理",
    items: [
      { id: "purity", label: "IP 纯净度", icon: ShieldCheck },
      { id: "profiles", label: "订阅配置", icon: FileCode2 },
      { id: "settings", label: "安全设置", icon: Settings },
    ],
  },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onSelect,
  status,
  activeConnCount,
  memoryBytes,
  activeProfile,
  refreshingProfile,
  onRefreshProfile,
}) => {
  const handleTopMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.buttons === 1) {
      winStartDragging().catch(() => {});
    }
  };

  const handleTopDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    winToggleMaximize().catch(() => {});
  };

  return (
    <aside className="mac-sidebar w-56 shrink-0 flex flex-col justify-between pb-3.5 px-3 gap-3 overflow-y-auto select-none">
      <div>
        {/* SwiftUI NavigationSplitView Top Drag Area + Window Traffic Lights */}
        <div
          onMouseDown={handleTopMouseDown}
          onDoubleClick={handleTopDoubleClick}
          className="h-[52px] flex items-center px-1.5"
        >
          <div className="traffic-lights flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => winClose()}
              title="隐藏到托盘（低内存模式）"
              className="tl-dot w-3 h-3 rounded-full bg-[#ff5f57] border border-black/15 flex items-center justify-center cursor-pointer active:brightness-90 transition-colors"
            >
              <svg viewBox="0 0 8 8" className="tl-glyph w-2 h-2 stroke-[#4d0000]" strokeWidth="1.5" fill="none">
                <path d="M1.8 1.8 L6.2 6.2 M6.2 1.8 L1.8 6.2" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => winMinimize()}
              title="最小化"
              className="tl-dot w-3 h-3 rounded-full bg-[#febc2e] border border-black/15 flex items-center justify-center cursor-pointer active:brightness-90 transition-colors"
            >
              <svg viewBox="0 0 8 8" className="tl-glyph w-2 h-2 stroke-[#664100]" strokeWidth="1.5" fill="none">
                <path d="M1.5 4 L6.5 4" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => winToggleMaximize()}
              title="缩放窗口"
              className="tl-dot w-3 h-3 rounded-full bg-[#28c840] border border-black/15 flex items-center justify-center cursor-pointer active:brightness-90 transition-colors"
            >
              <svg viewBox="0 0 8 8" className="tl-glyph w-2 h-2 stroke-[#004d0c]" strokeWidth="1.4" fill="none">
                <path d="M2 5.2 L5.2 2 M3.2 2 L5.5 2 L5.5 4.3" />
              </svg>
            </button>
          </div>
        </div>

        {/* Brand Header */}
        <div className="flex items-center gap-2.5 px-2 mb-4">
          <div
            className="w-7.5 h-7.5 rounded-[8px] border flex items-center justify-center transition-colors"
            style={{
              background: "var(--brand-icon-bg)",
              borderColor: "var(--brand-icon-border)",
              boxShadow: "var(--brand-icon-shadow)",
            }}
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none">
              <defs>
                <linearGradient id="sr-grad" x1="0" y1="2" x2="0" y2="22" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#33b6ff" />
                  <stop offset="52%" stopColor="#6086f6" />
                  <stop offset="100%" stopColor="#a35ee8" />
                </linearGradient>
              </defs>
              <path
                d="M12 3.2C8.7 6.2 7.8 10 8.3 13.1c-1.8 1.4-2.5 3-2.3 4.8 1.5-.6 2.8-1 4-0.6.6.8 1.3 1.1 2 1.1s1.4-.3 2-1.1c1.2-.4 2.5 0 4 .6.2-1.8-.5-3.4-2.3-4.8.5-3.1-.4-6.9-3.7-9.9z"
                stroke="url(#sr-grad)"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="12" cy="10" r="1.9" stroke="url(#sr-grad)" strokeWidth="1.6" />
              <path
                d="M12 18.9c-1.3 0-1.6 1.5 0 3.1 1.6-1.6 1.3-3.1 0-3.1z"
                stroke="url(#sr-grad)"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <div className="leading-tight">
            <div className="text-[13.5px] font-semibold tracking-tight" style={{ color: "var(--text-primary)" }}>
              Shadowrocket
            </div>
            <div className="text-[10.5px]" style={{ color: "var(--text-tertiary)" }}>
              纯净链路代理
            </div>
          </div>
        </div>

        {/* SwiftUI .listStyle(.sidebar) Sections */}
        <nav className="space-y-4">
          {NAV_SECTIONS.map((section) => (
            <div key={section.title}>
              <div
                className="px-2.5 pb-1 text-[10.5px] font-semibold tracking-wide"
                style={{ color: "var(--text-tertiary)" }}
              >
                {section.title}
              </div>
              <div className="space-y-0.5">
                {section.items.map((item) => {
                  const Icon = item.icon;
                  const active = activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onSelect(item.id)}
                      className="w-full flex items-center justify-between px-2.5 py-[7px] rounded-[7px] text-[13px] transition-colors cursor-pointer hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                      style={{
                        backgroundColor: active ? "var(--accent-soft)" : undefined,
                        color: active ? "var(--accent)" : "var(--text-secondary)",
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </span>
                      {item.id === "chains" && activeConnCount > 0 && (
                        <span
                          className="text-[10px] px-1.5 py-0.2 rounded-full font-semibold tabular-nums"
                          style={{
                            backgroundColor: active ? "var(--accent)" : "var(--bg-control)",
                            color: active ? "#fff" : "var(--text-secondary)",
                          }}
                        >
                          {activeConnCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </div>

      {/* Bottom Subscription & Security Cards */}
      <div className="space-y-2">
        {/* Compact Active Subscription Card */}
        <div
          className="p-2.5 rounded-[10px] border text-[11px] space-y-2"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
        >
          {activeProfile ? (
            <>
              <div className="flex items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={() => onSelect("profiles")}
                  title="前往订阅配置"
                  className="flex items-center gap-1.5 min-w-0 font-semibold hover:opacity-80 cursor-pointer text-left"
                  style={{ color: "var(--text-primary)" }}
                >
                  <Database className="w-3.5 h-3.5 text-[#007aff] shrink-0" />
                  <span className="truncate">{activeProfile.name}</span>
                </button>
                {activeProfile.sourceType === "remote" && (
                  <button
                    type="button"
                    disabled={refreshingProfile}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRefreshProfile(activeProfile.id);
                    }}
                    title="刷新当前订阅与流量用量"
                    className="p-1 rounded-md hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 cursor-pointer shrink-0"
                    style={{ color: "var(--accent)" }}
                  >
                    <RefreshCw className={`w-3 h-3 ${refreshingProfile ? "animate-spin" : ""}`} />
                  </button>
                )}
              </div>

              {activeProfile.subscriptionInfo && activeProfile.subscriptionInfo.total > 0 ? (
                (() => {
                  const sub = activeProfile.subscriptionInfo;
                  const used = sub.upload + sub.download;
                  const remaining = Math.max(0, sub.total - used);
                  const pct = Math.min(100, (used / sub.total) * 100);
                  const barColor =
                    pct >= 90 ? "#ff3b30" : pct >= 75 ? "#ff9500" : "#28cd41";
                  const exp = formatExpire(sub.expire);

                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[10px]">
                        <span>
                          已用 <strong style={{ color: "var(--text-primary)" }}>{formatBytes(used)}</strong> / {formatBytes(sub.total)}
                        </span>
                        <span className="font-mono font-semibold" style={{ color: barColor }}>
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                      <div
                        className="w-full h-1.5 rounded-full overflow-hidden"
                        style={{ backgroundColor: "var(--bg-control)" }}
                      >
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct.toFixed(1)}%`, backgroundColor: barColor }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[10px]">
                        <span>剩余 {formatBytes(remaining)}</span>
                        <span
                          className="font-medium"
                          title={
                            exp.daysLeft !== null
                              ? exp.expired
                                ? "已过期"
                                : `剩余 ${exp.daysLeft} 天`
                              : exp.text
                          }
                          style={{
                            color: exp.expired
                              ? "var(--danger)"
                              : exp.daysLeft !== null && exp.daysLeft <= 7
                              ? "var(--warning)"
                              : "var(--text-primary)",
                          }}
                        >
                          {exp.text}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono" style={{ color: "var(--text-tertiary)" }}>
                        <span>↑ {formatBytes(sub.upload)}</span>
                        <span>↓ {formatBytes(sub.download)}</span>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div className="text-[10px] space-y-0.5" style={{ color: "var(--text-tertiary)" }}>
                  <div>
                    {activeProfile.nodeCount} 节点 · {formatBytes(activeProfile.fileSize)}
                  </div>
                  <div>
                    {activeProfile.sourceType === "remote"
                      ? "点击刷新拉取流量信息"
                      : "本地 YAML 配置"}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex items-center justify-between">
              <span>尚未激活订阅</span>
              <button
                type="button"
                onClick={() => onSelect("profiles")}
                className="font-medium cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                前往配置 →
              </button>
            </div>
          )}
        </div>

        {/* Bottom Security Card */}
        <div
          className="p-2.5 rounded-[10px] border text-[11px] space-y-1.5"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
        >
          <div className="flex items-center justify-between font-medium" style={{ color: "var(--text-primary)" }}>
            <span className="flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-emerald-500" />
              本地安全隔离
            </span>
            <span className="text-[10px] text-emerald-500 font-semibold">ACTIVE</span>
          </div>
          <div className="flex items-center justify-between">
            <span>TUN 网卡</span>
            <span className={status?.tunEnabled ? "text-emerald-500 font-medium" : ""}>
              {status?.tunEnabled ? "已接管" : "未启用"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>系统代理</span>
            <span className={status?.sysProxyEnabled ? "text-emerald-500 font-medium" : ""}>
              {status?.sysProxyEnabled ? "已接管" : "未开启"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>内核内存</span>
            <span style={{ color: "var(--text-primary)" }}>
              {memoryBytes ? formatBytes(memoryBytes) : "-"}
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span>当前模式</span>
            <span className="uppercase font-medium" style={{ color: "var(--text-primary)" }}>
              {status?.mode === "rule" ? "规则 Rule" : status?.mode === "global" ? "全局 Global" : "直连 Direct"}
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
};
