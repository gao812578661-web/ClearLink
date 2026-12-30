import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Feather,
  Gauge,
  Globe,
  Maximize2,
  Pin,
  Power,
  RefreshCw,
  Shield,
  Sparkles,
  X,
} from "lucide-react";
import { api, isTauriEnv, winStartDragging } from "../api/tauri";
import type {
  AppSettings,
  CoreStatus,
  GoogleNodeProbe,
  GoogleRegionPref,
  ProxiesPayload,
  ProxyMode,
  PurityReport,
  QuickIpInfo,
} from "../types";
import {
  getGoogleCandidateNodes,
  isInfoOrMetaNode,
  pickDefaultGroup,
  rankGoogleFriendlyNodes,
  resolveProxyChain,
} from "../utils/proxy";
import { delayColor, formatSpeed } from "../utils/format";
import iconMidnight from "../assets/icon-midnight.png";
import iconPorcelain from "../assets/icon-porcelain.png";
import iconCobalt from "../assets/icon-cobalt.png";

const MODES: { id: ProxyMode; label: string }[] = [
  { id: "rule", label: "规则" },
  { id: "global", label: "全局" },
  { id: "direct", label: "直连" },
];

const GOOGLE_PROBES_CACHE_KEY = "sr_google_probes_cache";
const GOOGLE_PROBES_CACHE_TTL_MS = 30 * 60 * 1000;
const MINI_AUTO_DELAY_COOLDOWN_MS = 180_000;

function readGoogleProbesCache(
  profileId: string | null | undefined
): Record<string, GoogleNodeProbe> {
  if (!profileId) return {};
  try {
    const raw = localStorage.getItem(GOOGLE_PROBES_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as {
      profileId?: string;
      updatedAt?: number;
      probes?: Record<string, GoogleNodeProbe>;
    };
    if (
      parsed.profileId !== profileId ||
      typeof parsed.updatedAt !== "number" ||
      Date.now() - parsed.updatedAt > GOOGLE_PROBES_CACHE_TTL_MS ||
      !parsed.probes ||
      typeof parsed.probes !== "object"
    ) {
      return {};
    }
    return parsed.probes;
  } catch {
    return {};
  }
}

function writeGoogleProbesCache(
  profileId: string | null | undefined,
  probes: Record<string, GoogleNodeProbe>
) {
  if (!profileId) return;
  try {
    localStorage.setItem(
      GOOGLE_PROBES_CACHE_KEY,
      JSON.stringify({ profileId, updatedAt: Date.now(), probes })
    );
  } catch {
    // ignore storage errors
  }
}

export const MiniView: React.FC = () => {
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [proxies, setProxies] = useState<ProxiesPayload | null>(null);
  const [quickIp, setQuickIp] = useState<QuickIpInfo | null>(null);
  const [purityReports, setPurityReports] = useState<PurityReport[]>([]);
  const [googleProbes, setGoogleProbes] = useState<Record<string, GoogleNodeProbe>>({});
  const [regionPref, setRegionPref] = useState<GoogleRegionPref>(() => {
    try {
      return localStorage.getItem("sr_google_region_pref") === "all" ? "all" : "us";
    } catch {
      return "us";
    }
  });
  const [traffic, setTraffic] = useState<{ down: number; up: number }>({ down: 0, up: 0 });
  const [pinned, setPinned] = useState(false);
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const [testingGroup, setTestingGroup] = useState(false);
  const [probingGoogle, setProbingGoogle] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [docVisible, setDocVisible] = useState(
    () => (typeof document === "undefined" ? true : !document.hidden)
  );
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
  const activeProfileIdRef = useRef<string | null>(null);
  const nodeMenuRef = useRef<HTMLDivElement | null>(null);
  const lastAutoDelayTsRef = useRef<number>(0);
  const lastAutoDelayKeyRef = useRef<string>("");
  const autoDelayInFlightRef = useRef<boolean>(false);

  const showError = useCallback((msg: string) => {
    setError(msg);
    window.clearTimeout(errorTimerRef.current);
    errorTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setError(null);
    }, 3200);
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onVis = () => setDocVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  useEffect(() => {
    if (!nodeMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (nodeMenuRef.current && !nodeMenuRef.current.contains(e.target as Node)) {
        setNodeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [nodeMenuOpen]);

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

  const loadSnapshot = useCallback(
    async (probeIp = false) => {
      if (!isTauriEnv()) return;
      setRefreshing(true);
      try {
        const [s, setts, pin, hist] = await Promise.all([
          api.getCoreStatus(),
          api.getSettings(),
          api.getMiniPinned().catch(() => false),
          api.getPurityHistory().catch(() => [] as PurityReport[]),
        ]);
        if (!mountedRef.current) return;
        setStatus(s);
        setSettings(setts);
        setPinned(pin);
        setPurityReports(hist);
        activeProfileIdRef.current = s.activeProfileId ?? null;
        setGoogleProbes(readGoogleProbesCache(s.activeProfileId));
        if (s.running) {
          api
            .getProxies()
            .then((p) => {
              if (mountedRef.current) setProxies(p);
            })
            .catch(() => {});
        } else {
          setProxies(null);
          setTraffic({ down: 0, up: 0 });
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
    },
    [showError]
  );

  useEffect(() => {
    mountedRef.current = true;
    void loadSnapshot(true);
    if (!isTauriEnv()) {
      return () => {
        mountedRef.current = false;
      };
    }

    const unlisteners: (() => void)[] = [];
    let disposed = false;
    const attach = async () => {
      const u1 = await listen("clearlink://mini-show", () => {
        setDocVisible(true);
        setNodeMenuOpen(false);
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

  // Lightweight mihomo /traffic WebSocket for live upload/download speed
  useEffect(() => {
    if (
      !status?.running ||
      !status.controllerAddr ||
      !status.controllerSecret ||
      !docVisible
    ) {
      setTraffic({ down: 0, up: 0 });
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | null = null;
    const url = `ws://${status.controllerAddr}/traffic?token=${encodeURIComponent(
      status.controllerSecret
    )}`;

    const connect = () => {
      if (disposed || document.hidden) return;
      const sock = new WebSocket(url);
      ws = sock;
      sock.onmessage = (evt) => {
        if (disposed) return;
        try {
          const data = JSON.parse(evt.data) as { up?: number; down?: number };
          setTraffic({
            up: typeof data.up === "number" ? data.up : 0,
            down: typeof data.down === "number" ? data.down : 0,
          });
        } catch {
          // ignore malformed packet
        }
      };
      sock.onerror = () => sock.close();
      sock.onclose = () => {
        if (ws === sock) ws = null;
        if (!disposed && !document.hidden) {
          retryTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [status?.running, status?.controllerAddr, status?.controllerSecret, docVisible]);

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

  const candidateNodes = useMemo(
    () => getGoogleCandidateNodes(proxies, primaryGroup ?? null, regionPref),
    [proxies, primaryGroup, regionPref]
  );
  const topRecommendations = useMemo(
    () =>
      rankGoogleFriendlyNodes({
        proxies,
        group: primaryGroup ?? null,
        regionPref,
        probeMap: googleProbes,
        purityReports,
      }).slice(0, 3),
    [proxies, primaryGroup, regionPref, googleProbes, purityReports]
  );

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
        setTraffic({ down: 0, up: 0 });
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

  const handleTestGroupDelays = async () => {
    if (!status?.running || !primaryGroup || testingGroup) return;
    lastAutoDelayTsRef.current = Date.now();
    lastAutoDelayKeyRef.current = `${status.activeProfileId ?? ""}:${primaryGroup.name}:${activeChain.leafName ?? ""}`;
    setTestingGroup(true);
    try {
      await api.testGroupDelays(primaryGroup.name);
      if (mountedRef.current) {
        setProxies(await api.getProxies());
      }
    } catch (err) {
      if (mountedRef.current) showError(String(err));
    } finally {
      if (mountedRef.current) setTestingGroup(false);
    }
  };

  // Cooldown-gated silent group delay test when Mini window opens/shows
  useEffect(() => {
    if (
      !isTauriEnv() ||
      !docVisible ||
      !status?.running ||
      !primaryGroup ||
      testingGroup ||
      busy !== null ||
      autoDelayInFlightRef.current
    ) {
      return;
    }
    const key = `${status.activeProfileId ?? ""}:${primaryGroup.name}:${activeChain.leafName ?? ""}`;
    const leafDelayVal = activeChain.leafNode?.delay ?? null;
    const keyChanged = lastAutoDelayKeyRef.current !== key;
    const cooldownElapsed = Date.now() - lastAutoDelayTsRef.current >= MINI_AUTO_DELAY_COOLDOWN_MS;
    const shouldRun = (keyChanged && leafDelayVal === null) || cooldownElapsed;
    if (!shouldRun) return;

    autoDelayInFlightRef.current = true;
    lastAutoDelayTsRef.current = Date.now();
    lastAutoDelayKeyRef.current = key;
    setTestingGroup(true);
    void (async () => {
      try {
        await api.testGroupDelays(primaryGroup.name);
        if (mountedRef.current) {
          setProxies(await api.getProxies());
        }
      } catch {
        // silent background test on mini open
      } finally {
        autoDelayInFlightRef.current = false;
        if (mountedRef.current) {
          setTestingGroup(false);
        }
      }
    })();
  }, [
    docVisible,
    status?.running,
    status?.activeProfileId,
    primaryGroup,
    activeChain.leafName,
    activeChain.leafNode?.delay,
    testingGroup,
    busy,
  ]);

  const handleProbeGoogle = async () => {
    if (!status?.running || candidateNodes.length === 0 || probingGoogle) return;
    setProbingGoogle(true);
    try {
      const targets = candidateNodes.slice(0, 12);
      const res = await api.probeGoogleFriendlyNodes(targets);
      if (!mountedRef.current) return;
      const probedAt = Date.now();
      setGoogleProbes((prev) => {
        const next = { ...prev };
        for (const item of res) {
          next[item.nodeName] = { ...item, probedAt };
        }
        writeGoogleProbesCache(activeProfileIdRef.current, next);
        return next;
      });
      try {
        setProxies(await api.getProxies());
      } catch {
        // ignore transient refresh failure
      }
    } catch (err) {
      if (mountedRef.current) showError(String(err));
    } finally {
      if (mountedRef.current) setProbingGoogle(false);
    }
  };

  const handleToggleRegionPref = () => {
    const next: GoogleRegionPref = regionPref === "us" ? "all" : "us";
    setRegionPref(next);
    try {
      localStorage.setItem("sr_google_region_pref", next);
    } catch {
      // ignore storage errors
    }
  };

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
  const canSwitchHere = Boolean(
    status?.running && primaryGroup?.groupType === "Selector" && selectableNodes.length > 0
  );

  return (
    <div
      className="relative h-screen w-screen flex flex-col overflow-hidden select-none border"
      style={{
        backgroundColor: "var(--bg-canvas)",
        borderColor: "var(--border-strong)",
        color: "var(--text-primary)",
      }}
    >
      {/* Floating Error Toast (does not shift layout) */}
      {error && (
        <div
          className="absolute top-11 inset-x-2.5 z-50 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border shadow-md break-words"
          style={{
            backgroundColor: "rgba(255, 59, 48, 0.94)",
            borderColor: "rgba(255, 255, 255, 0.2)",
            color: "#ffffff",
          }}
        >
          {error}
        </div>
      )}

      {/* Top Bar: Mode Pills + Window Controls (matching reference screenshot) */}
      <div
        onMouseDown={handleDragMouseDown}
        className="h-10 px-2.5 flex items-center justify-between gap-2 border-b shrink-0"
        style={{
          backgroundColor: "var(--bg-card)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0" data-no-drag="true">
          <img
            src={brandIcon}
            alt="Shadowrocket"
            draggable={false}
            className="w-5 h-5 rounded-md object-contain shrink-0"
          />
          <div
            className="p-0.5 rounded-lg border inline-flex items-center gap-0.5"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-hairline)",
            }}
          >
            {MODES.map((m) => {
              const active = status?.mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void handleChangeMode(m.id)}
                  className="px-2 py-0.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors disabled:opacity-50"
                  style={{
                    backgroundColor: active ? "var(--accent-soft)" : "transparent",
                    color: active ? "var(--accent)" : "var(--text-secondary)",
                    boxShadow: active ? "inset 0 0 0 1px rgba(10,132,255,0.35)" : "none",
                  }}
                >
                  <span>{m.label}</span>
                  {active && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        status?.running ? "bg-emerald-500" : "bg-slate-400"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadSnapshot(true)}
            title="刷新状态与出口 IP"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-80 disabled:opacity-45"
            style={{ color: "var(--text-secondary)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => void handleTogglePin()}
            title={pinned ? "取消固定（失焦自动收起）" : "固定悬浮窗（失焦不收起）"}
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-80"
            style={{
              backgroundColor: pinned ? "var(--accent-soft)" : "transparent",
              color: pinned ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <Pin className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void api.hideMiniWindow()}
            title="收起悬浮窗"
            className="w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Zero-Scroll Main Body */}
      <div className="flex-1 overflow-hidden p-2.5 flex flex-col justify-between gap-2">
        {/* Card 1: Active Node, Switch/SpeedTest Actions & Live Speed */}
        <div
          className="rounded-xl p-2.5 border space-y-2 shrink-0"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {/* Row 1: Current node + delay + core toggle */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  status?.running ? "bg-emerald-500" : "bg-slate-400"
                }`}
              />
              <span
                className="text-[12.5px] font-semibold truncate"
                title={activeChain.leafName || status?.activeProfileName || ""}
              >
                {status?.running
                  ? activeChain.leafName || primaryGroup?.now || "运行中"
                  : status?.activeProfileName ?? "内核待命"}
              </span>
              {status?.running && (
                <span
                  className="text-[10.5px] font-mono font-semibold tabular-nums shrink-0"
                  style={{ color: delayColor(leafDelay) }}
                >
                  {leafDelay === null ? "-" : leafDelay === 0 ? "超时" : `${leafDelay}ms`}
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void handleToggleCore()}
              className="px-2.5 py-0.5 rounded-md text-[10.5px] font-semibold cursor-pointer hover:opacity-90 disabled:opacity-50 shrink-0"
              style={{
                backgroundColor: status?.running
                  ? "rgba(255, 59, 48, 0.14)"
                  : "var(--accent)",
                color: status?.running ? "var(--danger)" : "#ffffff",
              }}
            >
              {busy === "core" ? "处理中" : status?.running ? "停止" : "启动"}
            </button>
          </div>

          {/* Row 2: Switch Node dropdown (floating) + Delay Test button */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0" ref={nodeMenuRef}>
              <button
                type="button"
                disabled={!canSwitchHere || busy !== null}
                onClick={() => setNodeMenuOpen((v) => !v)}
                className="w-full h-8 px-2.5 rounded-lg border text-[11.5px] flex items-center justify-between gap-2 cursor-pointer hover:opacity-90 disabled:opacity-45"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              >
                <span className="truncate">
                  {canSwitchHere ? "切换节点" : status?.running ? "自动策略组" : "内核未启动"}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    nodeMenuOpen ? "rotate-180" : ""
                  }`}
                  style={{ color: "var(--text-secondary)" }}
                />
              </button>

              {nodeMenuOpen && (
                <div
                  className="absolute left-0 right-0 top-9 z-40 max-h-52 overflow-y-auto rounded-xl border p-1 shadow-xl space-y-0.5"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  {selectableNodes.map((n) => {
                    const active = n === primaryGroup?.now;
                    const d = proxies?.nodes[n]?.delay ?? null;
                    return (
                      <button
                        key={n}
                        type="button"
                        onClick={() => {
                          setNodeMenuOpen(false);
                          void handleSelectNode(n);
                        }}
                        className="w-full px-2 py-1.5 rounded-lg text-left text-[11px] flex items-center justify-between gap-2 cursor-pointer hover:opacity-90"
                        style={{
                          backgroundColor: active ? "var(--accent-soft)" : "transparent",
                          color: active ? "var(--accent)" : "var(--text-primary)",
                        }}
                      >
                        <span className="flex items-center gap-1.5 min-w-0 truncate">
                          {active && <Check className="w-3 h-3 shrink-0" />}
                          <span className="truncate">{n}</span>
                        </span>
                        <span
                          className="font-mono tabular-nums text-[10px] shrink-0"
                          style={{ color: delayColor(d) }}
                        >
                          {d === null ? "-" : d === 0 ? "超时" : `${d}ms`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={!status?.running || !primaryGroup || testingGroup}
              onClick={() => void handleTestGroupDelays()}
              className="h-8 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90 disabled:opacity-45 shrink-0"
              style={{
                backgroundColor: "var(--accent-soft)",
                borderColor: "rgba(10, 132, 255, 0.3)",
                color: "var(--accent)",
              }}
            >
              <Gauge className={`w-3.5 h-3.5 ${testingGroup ? "animate-spin" : ""}`} />
              <span>{testingGroup ? "测速中" : "节点测速"}</span>
            </button>
          </div>

          {/* Row 3: Live Speed + Exit IP */}
          <div
            className="pt-1.5 border-t flex items-center justify-between gap-2 text-[11px]"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-2.5 font-mono tabular-nums shrink-0">
              <span className="inline-flex items-center gap-0.5 text-emerald-500 font-medium">
                <ArrowDown className="w-3 h-3" />
                {formatSpeed(traffic.down)}
              </span>
              <span className="inline-flex items-center gap-0.5 text-sky-500 font-medium">
                <ArrowUp className="w-3 h-3" />
                {formatSpeed(traffic.up)}
              </span>
            </div>

            <div
              className="flex items-center gap-1 min-w-0 font-mono text-[10.5px]"
              style={{ color: "var(--text-secondary)" }}
              title={quickIp ? `${quickIp.ip} · ${quickIp.country} ${quickIp.city}` : ""}
            >
              <Globe className="w-3 h-3 shrink-0" />
              <span className="truncate">{quickIp?.ip ?? "待探测"}</span>
            </div>
          </div>
        </div>

        {/* Card 2: Compact Dual Quick Switches (TUN + SysProxy) */}
        <div className="grid grid-cols-2 gap-2 shrink-0">
          <div
            className="rounded-xl px-2.5 py-2 border flex items-center justify-between gap-2"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-hairline)",
            }}
            title={status?.isAdmin ? "gVisor 全机接管" : "需管理员权限启用 TUN"}
          >
            <span className="inline-flex items-center gap-1 text-[11.5px] font-medium truncate">
              <Shield className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="truncate">TUN 网卡</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(status?.tunEnabled)}
              data-checked={Boolean(status?.tunEnabled)}
              disabled={busy !== null}
              onClick={() => void handleToggleTun()}
              className="swift-switch shrink-0"
              style={{ transform: "scale(0.84)", transformOrigin: "right center" }}
            >
              <span className="swift-switch-thumb" />
            </button>
          </div>

          <div
            className="rounded-xl px-2.5 py-2 border flex items-center justify-between gap-2"
            style={{
              backgroundColor: "var(--bg-card)",
              borderColor: "var(--border-hairline)",
            }}
            title={`127.0.0.1:${status?.mixedPort ?? 8080}`}
          >
            <span className="text-[11.5px] font-medium truncate">系统代理</span>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(status?.sysProxyEnabled)}
              data-checked={Boolean(status?.sysProxyEnabled)}
              disabled={busy !== null}
              onClick={() => void handleToggleSysProxy()}
              className="swift-switch shrink-0"
              style={{ transform: "scale(0.84)", transformOrigin: "right center" }}
            >
              <span className="swift-switch-thumb" />
            </button>
          </div>
        </div>

        {/* Card 3: AI Friendly Node Recommendations (Top 3 Progress Bars, Zero Scroll) */}
        <div
          className="rounded-xl p-2.5 border flex-1 min-h-0 flex flex-col justify-between gap-1.5"
          style={{
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <div className="flex items-center justify-between gap-1.5 shrink-0">
            <div className="flex items-center gap-1 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="text-[11.5px] font-semibold truncate">AI 推荐节点</span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={handleToggleRegionPref}
                className="px-1.5 py-0.5 rounded-md text-[10px] font-medium border cursor-pointer hover:opacity-85"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-secondary)",
                }}
              >
                {regionPref === "us" ? "仅美区" : "全区"}
              </button>
              <button
                type="button"
                disabled={!status?.running || candidateNodes.length === 0 || probingGoogle}
                onClick={() => void handleProbeGoogle()}
                className="px-2 py-0.5 rounded-md text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer hover:opacity-85 disabled:opacity-45"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <Sparkles className={`w-2.5 h-2.5 ${probingGoogle ? "animate-spin" : ""}`} />
                <span>{probingGoogle ? "实测中" : "实测优选"}</span>
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col justify-center gap-1.5 min-h-0">
            {!status?.running ? (
              <div
                className="text-center text-[11px] py-4 rounded-lg border"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-tertiary)",
                }}
              >
                启动内核后自动显示 AI 推荐节点
              </div>
            ) : topRecommendations.length === 0 ? (
              <div
                className="text-center text-[11px] py-4 rounded-lg border"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-tertiary)",
                }}
              >
                当前范围无候选节点，可切换「{regionPref === "us" ? "全区" : "仅美区"}」
              </div>
            ) : (
              topRecommendations.map((rec, idx) => {
                const isRecActive =
                  activeChain.leafName === rec.nodeName || primaryGroup?.now === rec.nodeName;
                const fillPct = rec.unavailable
                  ? 12
                  : Math.max(12, Math.min(100, rec.score));
                const barBg = rec.unavailable
                  ? "rgba(255, 59, 48, 0.16)"
                  : rec.score >= 70
                  ? "rgba(40, 205, 65, 0.16)"
                  : rec.score >= 45
                  ? "rgba(10, 132, 255, 0.16)"
                  : "rgba(255, 149, 0, 0.16)";
                const scoreTextColor = rec.unavailable
                  ? "#ff3b30"
                  : rec.score >= 70
                  ? "#28cd41"
                  : rec.score >= 45
                  ? "#0a84ff"
                  : "#ff9500";

                return (
                  <button
                    key={rec.nodeName}
                    type="button"
                    disabled={!canSwitchHere || busy !== null || probingGoogle}
                    onClick={() => void handleSelectNode(rec.nodeName)}
                    title={`点击切换至 ${rec.nodeName}`}
                    className="relative w-full h-9 px-2.5 rounded-lg border overflow-hidden flex items-center justify-between gap-2 text-left cursor-pointer hover:opacity-95 disabled:opacity-65 transition-all"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: isRecActive
                        ? "var(--accent)"
                        : "var(--border-hairline)",
                    }}
                  >
                    <div
                      className="absolute inset-y-0 left-0 pointer-events-none transition-all duration-300"
                      style={{
                        width: `${fillPct}%`,
                        backgroundColor: barBg,
                      }}
                    />

                    <div className="relative z-10 flex items-center gap-1.5 min-w-0">
                      <span
                        className="text-[10px] font-bold shrink-0 px-1 rounded"
                        style={{
                          backgroundColor: idx === 0 ? "var(--accent)" : "var(--bg-card)",
                          color: idx === 0 ? "#ffffff" : "var(--text-secondary)",
                        }}
                      >
                        #{idx + 1}
                      </span>
                      <span className="text-[11.5px] font-semibold truncate">
                        {rec.nodeName}
                      </span>
                      {isRecActive && (
                        <span className="text-[9.5px] px-1 py-0 rounded bg-emerald-500/20 text-emerald-500 font-semibold shrink-0">
                          当前
                        </span>
                      )}
                    </div>

                    <div className="relative z-10 flex items-center gap-2 shrink-0 font-mono tabular-nums">
                      <span
                        className="text-[10px]"
                        style={{ color: delayColor(rec.delayMs) }}
                      >
                        {rec.delayMs === null
                          ? "-"
                          : rec.delayMs === 0
                          ? "超时"
                          : `${rec.delayMs}ms`}
                      </span>
                      <span
                        className="text-[11px] font-bold min-w-[34px] text-right"
                        style={{ color: rec.probe ? scoreTextColor : "var(--text-secondary)" }}
                      >
                        {rec.probe ? `${rec.score}分` : "初筛"}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Tray Bar: Lightweight Toggle + Open Main Console + Quit */}
      <div
        onMouseDown={handleDragMouseDown}
        className="h-10 px-2.5 border-t flex items-center justify-between gap-2 shrink-0"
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
          title="开启后关闭主窗口或收起 Mini 悬浮窗将延迟销毁 WebView 释放内存"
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
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-[11px] font-semibold border cursor-pointer hover:opacity-90"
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
