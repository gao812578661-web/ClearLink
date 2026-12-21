import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  Feather,
  Globe,
  Maximize2,
  Pin,
  Power,
  RefreshCw,
  Shield,
  X,
} from "lucide-react";
import { api, isTauriEnv, winStartDragging } from "../api/tauri";
import type {
  AppSettings,
  CoreStatus,
  ProxiesPayload,
  ProxyMode,
  QuickIpInfo,
} from "../types";
import { isInfoOrMetaNode, pickDefaultGroup, resolveProxyChain } from "../utils/proxy";
import { delayColor } from "../utils/format";
import iconMidnight from "../assets/icon-midnight.png";
import iconPorcelain from "../assets/icon-porcelain.png";
import iconCobalt from "../assets/icon-cobalt.png";

const MODES: { id: ProxyMode; label: string }[] = [
  { id: "rule", label: "规则" },
  { id: "global", label: "全局" },
  { id: "direct", label: "直连" },
];

export const MiniView: React.FC = () => {
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [proxies, setProxies] = useState<ProxiesPayload | null>(null);
  const [quickIp, setQuickIp] = useState<QuickIpInfo | null>(null);
  const [pinned, setPinned] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [systemDark, setSystemDark] = useState(() => {
    const injectedDark = (window as unknown as { __SR_INITIAL_DARK__?: boolean })
      .__SR_INITIAL_DARK__;
    if (typeof injectedDark === "boolean") return injectedDark;
    return (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    );
  });
  const mountedRef = useRef(true);
  const errorTimerRef = useRef<number | undefined>(undefined);

  const showError = useCallback((msg: string) => {
    setError(msg);
    window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setError(null);
    }, 3500);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const resolvedDark = useMemo(() => {
    const mode = settings?.theme ?? "system";
    if (mode === "dark") return true;
    if (mode === "light") return false;
    return systemDark;
  }, [settings?.theme, systemDark]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", resolvedDark);
    root.style.backgroundColor = resolvedDark ? "#16171a" : "#f5f5f7";
    root.style.colorScheme = resolvedDark ? "dark" : "light";
  }, [resolvedDark]);

  const brandIcon = useMemo(() => {
    const style = settings?.iconStyle ?? "auto";
    if (style === "midnight") return iconMidnight;
    if (style === "porcelain") return iconPorcelain;
    if (style === "cobalt") return iconCobalt;
    return resolvedDark ? iconMidnight : iconPorcelain;
  }, [settings?.iconStyle, resolvedDark]);

  const loadSnapshot = useCallback(async (probeIp = false) => {
    if (!isTauriEnv()) return;
    setRefreshing(true);
    try {
      const [s, setts, pin] = await Promise.all([
        api.getCoreStatus(),
        api.getSettings(),
        api.getMiniPinned().catch(() => false),
      ]);
      if (!mountedRef.current) return;
      setStatus(s);
      setSettings(setts);
      setPinned(pin);
      if (s.running) {
        api
          .getProxies()
          .then((p) => {
            if (mountedRef.current) setProxies(p);
          })
          .catch(() => {});
      } else {
        setProxies(null);
      }
      if (probeIp) {
        api
          .probeCurrentIp()
          .then((info) => {
            if (mountedRef.current) setQuickIp(info);
          })
          .catch(() => {});
      }
    } catch (err) {
      if (mountedRef.current) showError(String(err));
    } finally {
      if (mountedRef.current) setRefreshing(false);
    }
  }, [showError]);

  useEffect(() => {
    mountedRef.current = true;
    void loadSnapshot(true);
    if (!isTauriEnv()) return () => {
      mountedRef.current = false;
    };

    const unlisteners: (() => void)[] = [];
    let disposed = false;
    const attach = async () => {
      const u1 = await listen("clearlink://mini-show", () => {
        void loadSnapshot(true);
      });
      const u2 = await listen("clearlink://state-changed", () => {
        void loadSnapshot(false);
      });
      const u3 = await listen("clearlink://settings-updated", () => {
        void loadSnapshot(false);
      });
      if (disposed) {
        u1();
        u2();
        u3();
      } else {
        unlisteners.push(u1, u2, u3);
      }
    };
    void attach();

    return () => {
      disposed = true;
      mountedRef.current = false;
      window.clearTimeout(errorTimerRef.current);
      for (const u of unlisteners) u();
    };
  }, [loadSnapshot]);

  const primaryGroup = useMemo(
    () => pickDefaultGroup(proxies?.groups ?? []),
    [proxies?.groups]
  );
  const activeChain = useMemo(
    () => resolveProxyChain(proxies, primaryGroup?.name ?? ""),
    [proxies, primaryGroup?.name]
  );
  const selectableNodes = useMemo(() => {
    if (!primaryGroup || primaryGroup.groupType !== "Selector") return [];
    return primaryGroup.all.filter(
      (n) => !isInfoOrMetaNode(n, proxies?.nodes[n]?.nodeType) || n === primaryGroup.now
    );
  }, [primaryGroup, proxies?.nodes]);

  const runMiniAction = async (key: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      showError(String(err));
    } finally {
      if (mountedRef.current) setBusy(null);
    }
  };

  const handleToggleCore = () =>
    runMiniAction("core", async () => {
      const next = status?.running ? await api.stopCore() : await api.startCore();
      setStatus(next);
      if (next.running) {
        try {
          setProxies(await api.getProxies());
        } catch {
          // ignore
        }
      } else {
        setProxies(null);
      }
      api
        .probeCurrentIp()
        .then((info) => {
          if (mountedRef.current) setQuickIp(info);
        })
        .catch(() => {});
    });

  const handleChangeMode = (mode: ProxyMode) =>
    runMiniAction("mode", async () => {
      const next = await api.setProxyMode(mode);
      setStatus(next);
    });

  const handleToggleTun = () =>
    runMiniAction("tun", async () => {
      const enable = !status?.tunEnabled;
      const next = await api.toggleTunMode(enable);
      setStatus(next);
      setSettings((prev) => (prev ? { ...prev, enableTun: enable } : prev));
    });

  const handleToggleSysProxy = () =>
    runMiniAction("sysproxy", async () => {
      const next = await api.toggleSystemProxy(!status?.sysProxyEnabled);
      setStatus(next);
    });

  const handleSelectNode = (node: string) =>
    runMiniAction("node", async () => {
      if (!primaryGroup || !node || node === primaryGroup.now) return;
      await api.selectProxy(primaryGroup.name, node);
      setProxies(await api.getProxies());
      api
        .probeCurrentIp()
        .then((info) => {
          if (mountedRef.current) setQuickIp(info);
        })
        .catch(() => {});
    });

  const handleTogglePin = async () => {
    try {
      const next = await api.setMiniPinned(!pinned);
      if (mountedRef.current) setPinned(next);
    } catch (err) {
      showError(String(err));
    }
  };

  const handleToggleLightweight = () =>
    runMiniAction("lightweight", async () => {
      const next = await api.toggleLightweightMode();
      setSettings((prev) =>
        prev ? { ...prev, destroyWindowOnClose: next } : prev
      );
    });

  const handleDragMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, select, input, a, [data-no-drag='true']")) {
      return;
    }
    void winStartDragging();
  };

  const leafDelay = activeChain.leafNode?.delay ?? null;
  const lightweightEnabled = Boolean(settings?.destroyWindowOnClose);

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden select-none border"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: "var(--border-hairline)",
        color: "var(--text-primary)",
      }}
    >
      {/* Top Bar */}
      <div
        onMouseDown={handleDragMouseDown}
        className="h-11 px-3 flex items-center justify-between border-b shrink-0"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <img
            src={brandIcon}
            alt="Shadowrocket"
            draggable={false}
            className="w-6 h-6 rounded-md object-contain shrink-0"
          />
          <span className="text-[13px] font-semibold tracking-tight truncate">
            Shadowrocket
          </span>
          <span
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
              status?.running
                ? "bg-emerald-500/15 text-emerald-500"
                : "bg-slate-500/15 text-slate-400"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                status?.running ? "bg-emerald-500" : "bg-slate-400"
              }`}
            />
            {status?.running ? "运行中" : "待命"}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0" data-no-drag="true">
          <button
            type="button"
            onClick={() => void handleTogglePin()}
            title={pinned ? "取消置顶" : "置顶固定悬浮窗"}
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-85"
            style={{
              backgroundColor: pinned ? "var(--accent-soft)" : "transparent",
              color: pinned ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadSnapshot(true)}
            title="刷新状态与出口 IP"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-85 disabled:opacity-50"
            style={{ color: "var(--text-secondary)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => void api.hideMiniWindow()}
            title="收起悬浮窗"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-85"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {error && (
          <div
            className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium border break-words"
            style={{
              backgroundColor: "rgba(255, 59, 48, 0.12)",
              borderColor: "rgba(255, 59, 48, 0.35)",
              color: "var(--danger)",
            }}
          >
            {error}
          </div>
        )}

        {/* Core & Exit IP Card */}
        <div
          className="rounded-xl p-3 border space-y-2"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
                当前配置
              </div>
              <div className="text-[13px] font-semibold truncate">
                {status?.activeProfileName ?? "未激活订阅"}
              </div>
            </div>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleToggleCore()}
              className="px-3 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer hover:opacity-90 disabled:opacity-50 shrink-0"
              style={{
                backgroundColor: status?.running
                  ? "rgba(255, 59, 48, 0.14)"
                  : "var(--accent)",
                color: status?.running ? "var(--danger)" : "#ffffff",
              }}
            >
              {busy === "core"
                ? "处理中..."
                : status?.running
                ? "停止内核"
                : "启动内核"}
            </button>
          </div>

          <div
            className="pt-2 border-t flex items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--accent)" }} />
              <span className="font-mono tabular-nums truncate">
                {quickIp?.ip ?? "待探测出口 IP"}
              </span>
            </div>
            <span
              className="truncate max-w-[140px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {quickIp
                ? [quickIp.country, quickIp.city].filter(Boolean).join(" · ") ||
                  (quickIp.viaProxy ? "经代理" : "直连")
                : "-"}
            </span>
          </div>
        </div>

        {/* Mode Segmented */}
        <div
          className="mac-segmented grid grid-cols-3 p-1"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          {MODES.map((m) => {
            const active = status?.mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                disabled={busy !== null}
                onClick={() => void handleChangeMode(m.id)}
                className={`py-1.5 rounded-[7px] text-[12px] font-medium cursor-pointer disabled:opacity-50 ${
                  active ? "mac-segmented-item-active" : ""
                }`}
              >
                {m.label}
              </button>
            );
          })}
        </div>

        {/* Quick Switches */}
        <div
          className="rounded-xl border divide-y overflow-hidden"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="px-3 py-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[12px] font-medium flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 text-emerald-500" />
                <span>TUN 虚拟网卡</span>
              </div>
              <div className="text-[10px] truncate" style={{ color: "var(--text-tertiary)" }}>
                {status?.isAdmin ? "全机接管 · gVisor" : "需管理员权限"}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(status?.tunEnabled)}
              data-checked={Boolean(status?.tunEnabled)}
              disabled={busy !== null}
              onClick={() => void handleToggleTun()}
              className="swift-switch"
            >
              <span className="swift-switch-thumb" />
            </button>
          </div>

          <div
            className="px-3 py-2.5 flex items-center justify-between gap-3 border-t"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="min-w-0">
              <div className="text-[12px] font-medium">系统代理接管</div>
              <div className="text-[10px] font-mono" style={{ color: "var(--text-tertiary)" }}>
                127.0.0.1:{status?.mixedPort ?? 8080}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(status?.sysProxyEnabled)}
              data-checked={Boolean(status?.sysProxyEnabled)}
              disabled={busy !== null}
              onClick={() => void handleToggleSysProxy()}
              className="swift-switch"
            >
              <span className="swift-switch-thumb" />
            </button>
          </div>
        </div>

        {/* Active Node Selector */}
        {status?.running && primaryGroup && (
          <div
            className="rounded-xl p-3 border space-y-1.5"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-hairline)",
            }}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium" style={{ color: "var(--text-secondary)" }}>
                {primaryGroup.name}
              </span>
              <span
                className={`font-mono tabular-nums font-semibold shrink-0 ${delayColor(
                  leafDelay
                )}`}
              >
                {leafDelay === null ? "未测速" : leafDelay === 0 ? "超时" : `${leafDelay} ms`}
              </span>
            </div>
            {primaryGroup.groupType === "Selector" && selectableNodes.length > 0 ? (
              <select
                value={primaryGroup.now}
                disabled={busy !== null}
                onChange={(e) => void handleSelectNode(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border text-[12px] outline-none cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              >
                {selectableNodes.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            ) : (
              <div className="text-[12px] font-medium truncate">
                {activeChain.leafName || primaryGroup.now || "-"}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Tray Control Bar */}
      <div
        onMouseDown={handleDragMouseDown}
        className="h-11 px-3 border-t flex items-center justify-between gap-2 shrink-0"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <button
          type="button"
          data-no-drag="true"
          disabled={busy !== null}
          onClick={() => void handleToggleLightweight()}
          title="开启后关闭主窗口或收起 Mini 悬浮窗将彻底释放 WebView 内存"
          className="flex items-center gap-1.5 text-[11px] font-medium cursor-pointer hover:opacity-85 disabled:opacity-50"
          style={{ color: "var(--text-secondary)" }}
        >
          <Feather
            className={`w-3.5 h-3.5 ${
              lightweightEnabled ? "text-emerald-500" : ""
            }`}
          />
          <span>轻量模式</span>
          <span
            className={`w-6 h-3.5 rounded-full p-0.5 transition-colors inline-flex items-center ${
              lightweightEnabled ? "bg-emerald-500" : "bg-slate-400/50"
            }`}
          >
            <span
              className={`w-2.5 h-2.5 rounded-full bg-white transition-transform ${
                lightweightEnabled ? "translate-x-2.5" : "translate-x-0"
              }`}
            />
          </span>
        </button>

        <button
          type="button"
          data-no-drag="true"
          onClick={() => void api.openMainWindow()}
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer hover:opacity-90"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-strong)",
            color: "var(--text-primary)",
          }}
        >
          <Maximize2 className="w-3 h-3" style={{ color: "var(--accent)" }} />
          <span>打开主控制台</span>
        </button>

        <button
          type="button"
          data-no-drag="true"
          onClick={() => void api.quitApp()}
          title="安全退出（自动还原系统代理）"
          className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer hover:bg-red-500/15 text-slate-400 hover:text-red-500 transition-colors"
        >
          <Power className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
