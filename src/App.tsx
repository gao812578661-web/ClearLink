import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriEnv, winShowAndFocus } from "./api/tauri";
import { getGoogleCandidateNodes, pickDefaultGroup, resolveProxyChain } from "./utils/proxy";
import { Sidebar } from "./components/Sidebar";
import { TitleBar } from "./components/TitleBar";
import { Dashboard } from "./pages/Dashboard";
import { Proxies } from "./pages/Proxies";
import { AppChains } from "./pages/AppChains";
import { Rules } from "./pages/Rules";
import { IpPurity } from "./pages/IpPurity";
import { Profiles } from "./pages/Profiles";
import { Settings } from "./pages/Settings";
import type {
  AppSettings,
  AppUpdateInfo,
  ClashConnectionsStream,
  CoreStatus,
  GoogleNodeProbe,
  GoogleRegionPref,
  IconStyle,
  PageId,
  ProfileItem,
  ProxiesPayload,
  ProxyMode,
  PurityReport,
  QuickIpInfo,
  RuleItem,
  ThemeMode,
  TrayClickAction,
} from "./types";

const PAGE_TITLES: Record<PageId, { title: string; subtitle: string }> = {
  dashboard: { title: "概览仪表", subtitle: "代理运行态、安全隔离与即时出口指标" },
  proxies: { title: "代理节点", subtitle: "策略分组切换与并发延迟测速" },
  chains: { title: "应用链路", subtitle: "全画布可视化连线追踪进程到目标节点流向" },
  rules: { title: "规则分流", subtitle: "查看当前订阅与内核生效的域名/IP 路由规则" },
  purity: { title: "IP 纯净度", subtitle: "多源风控评分、IP 属性与泄露核验" },
  profiles: { title: "订阅配置", subtitle: "右键管理、YAML 编辑与安全校验" },
  settings: { title: "安全设置", subtitle: "DoH 防泄露、TUN 网卡、自启与隐私控制" },
};

const EMPTY_STREAM: ClashConnectionsStream = {
  downloadTotal: 0,
  uploadTotal: 0,
  connections: [],
};

const AUTO_PURITY_COOLDOWN_MS = 10 * 60 * 1000;
const OPEN_PURITY_GUARD_MS = 5 * 1000;
const VISIBILITY_REFRESH_COOLDOWN_MS = 30 * 1000;
const GOOGLE_PROBES_CACHE_KEY = "sr_google_probes_cache";
const GOOGLE_PROBES_CACHE_TTL_MS = 30 * 60 * 1000;

function readGoogleProbesCache(profileId: string): Record<string, GoogleNodeProbe> | null {
  try {
    const raw = localStorage.getItem(GOOGLE_PROBES_CACHE_KEY);
    if (!raw) return null;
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
      return null;
    }
    const normalized: Record<string, GoogleNodeProbe> = {};
    for (const [name, probe] of Object.entries(parsed.probes)) {
      normalized[name] = {
        ...probe,
        probedAt: typeof probe.probedAt === "number" ? probe.probedAt : parsed.updatedAt,
      };
    }
    return normalized;
  } catch {
    return null;
  }
}

function writeGoogleProbesCache(profileId: string, probes: Record<string, GoogleNodeProbe>) {
  try {
    localStorage.setItem(
      GOOGLE_PROBES_CACHE_KEY,
      JSON.stringify({ profileId, updatedAt: Date.now(), probes })
    );
  } catch {
    // ignore storage errors
  }
}

function clearGoogleProbesCache() {
  try {
    localStorage.removeItem(GOOGLE_PROBES_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
}

export const App: React.FC = () => {
  const [page, setPage] = useState<PageId>("dashboard");
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [proxies, setProxies] = useState<ProxiesPayload | null>(null);
  const [profiles, setProfiles] = useState<ProfileItem[]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [purityReports, setPurityReports] = useState<PurityReport[]>([]);
  const [rules, setRules] = useState<RuleItem[]>([]);
  const [stream, setStream] = useState<ClashConnectionsStream>(EMPTY_STREAM);
  const [coreMemory, setCoreMemory] = useState<number | undefined>(undefined);
  const [speedHistory, setSpeedHistory] = useState<{ up: number; down: number }[]>([]);
  const [quickIp, setQuickIp] = useState<QuickIpInfo | null>(null);
  const [ipLoading, setIpLoading] = useState(false);
  const [ipError, setIpError] = useState<string | null>(null);
  const [selectedGroupName, setSelectedGroupName] = useState<string>(() => {
    try {
      return localStorage.getItem("sr_selected_group") || "";
    } catch {
      return "";
    }
  });
  const [switchingProxy, setSwitchingProxy] = useState(false);
  const [googleProbes, setGoogleProbes] = useState<Record<string, GoogleNodeProbe>>({});
  const [regionPref, setRegionPref] = useState<GoogleRegionPref>(() => {
    try {
      return localStorage.getItem("sr_google_region_pref") === "all" ? "all" : "us";
    } catch {
      return "us";
    }
  });
  const [probingGoogle, setProbingGoogle] = useState(false);
  const [chainsPaused, setChainsPaused] = useState(false);
  const [frozenChainsStream, setFrozenChainsStream] = useState<ClashConnectionsStream | null>(null);
  const [busyCounts, setBusyCounts] = useState<Map<string, number>>(() => new Map());
  const isBusy = useCallback((key: string) => (busyCounts.get(key) ?? 0) > 0, [busyCounts]);
  const busyAction = useMemo(() => {
    for (const [k, count] of busyCounts.entries()) {
      if (count > 0) return k;
    }
    return null;
  }, [busyCounts]);
  const [refreshingProfileId, setRefreshingProfileId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; isError?: boolean } | null>(null);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [updatePhase, setUpdatePhase] = useState<"checking" | "installing" | "restarting" | null>(null);
  const [autoPurityChecking, setAutoPurityChecking] = useState(false);
  const [autoDelayTesting, setAutoDelayTesting] = useState(false);
  const [resolvedDark, setResolvedDark] = useState<boolean>(() => {
    const injectedDark = (window as unknown as { __SR_INITIAL_DARK__?: boolean }).__SR_INITIAL_DARK__;
    if (typeof injectedDark === "boolean") return injectedDark;
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  });

  const prevTotalsRef = useRef<{ up: number; down: number; ts: number } | null>(null);
  const ipReqSeqRef = useRef(0);
  const refreshSeqRef = useRef(0);
  const statusSeqRef = useRef(0);
  const selectSeqRef = useRef(0);
  const purityEpochRef = useRef(0);
  const googleProbeEpochRef = useRef(0);
  const pendingAutoPurityRef = useRef(false);
  const pendingGoogleProbeRef = useRef(false);
  const prevActiveProfileIdRef = useRef<string | null>(null);
  const prevTunEnabledRef = useRef<boolean | null>(null);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const tunTimerRef = useRef<number | undefined>(undefined);
  const modeTimerRef = useRef<number | undefined>(undefined);
  const selectTimerRef = useRef<number | undefined>(undefined);
  const autoDelayInFlightRef = useRef(false);
  const autoPurityInFlightRef = useRef(false);
  const autoPurityPromiseRef = useRef<Promise<void> | null>(null);
  const googleProbeInFlightRef = useRef(false);
  const lastOpenRefreshTsRef = useRef(0);
  const selectedGroupNameRef = useRef(selectedGroupName);
  selectedGroupNameRef.current = selectedGroupName;
  const regionPrefRef = useRef(regionPref);
  regionPrefRef.current = regionPref;
  const googleProbesRef = useRef(googleProbes);
  googleProbesRef.current = googleProbes;
  const busyCountsRef = useRef(busyCounts);
  busyCountsRef.current = busyCounts;
  const purityReportsRef = useRef(purityReports);
  purityReportsRef.current = purityReports;
  const statusRef = useRef(status);
  statusRef.current = status;
  const proxiesRef = useRef(proxies);
  proxiesRef.current = proxies;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const updatePhaseRef = useRef(updatePhase);
  updatePhaseRef.current = updatePhase;
  const activeProfileIdRef = useRef<string | null>(null);
  activeProfileIdRef.current = status?.activeProfileId ?? null;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(tunTimerRef.current);
      window.clearTimeout(modeTimerRef.current);
      window.clearTimeout(selectTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const curId = status?.activeProfileId ?? null;
    if (prevActiveProfileIdRef.current === null && curId !== null) {
      const cached = readGoogleProbesCache(curId);
      if (cached) {
        setGoogleProbes(cached);
      }
    } else if (prevActiveProfileIdRef.current !== null && prevActiveProfileIdRef.current !== curId) {
      setGoogleProbes({});
      clearGoogleProbesCache();
    }
    prevActiveProfileIdRef.current = curId;
  }, [status?.activeProfileId]);

  const showToast = useCallback((text: string, isError = false) => {
    window.clearTimeout(toastTimerRef.current);
    setToast({ text, isError });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, isError ? 6000 : 3500);
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimerRef.current), []);

  const handleCheckAppUpdate = async () => {
    setUpdatePhase("checking");
    setUpdateError(null);
    setUpdateInfo(null);
    try {
      setUpdateInfo(await api.checkAppUpdate());
    } catch (err) {
      setUpdateError(String(err));
    } finally {
      setUpdatePhase(null);
    }
  };

  const handleInstallAppUpdate = async () => {
    setUpdatePhase("installing");
    setUpdateError(null);
    try {
      const version = await api.installAppUpdate();
      setUpdatePhase("restarting");
      showToast(`v${version} 校验通过，正在退出并重启`);
    } catch (err) {
      setUpdateError(String(err));
      setUpdatePhase(null);
    }
  };

  // Apply theme class without resetting before settings load
  useEffect(() => {
    const readInitialTheme = (): ThemeMode => {
      const injected = (window as unknown as { __SR_INITIAL_THEME__?: string }).__SR_INITIAL_THEME__;
      if (injected === "dark" || injected === "light" || injected === "system") {
        return injected;
      }
      try {
        const stored = localStorage.getItem("sr_theme");
        if (stored === "dark" || stored === "light" || stored === "system") {
          return stored;
        }
      } catch {
        // ignore storage errors
      }
      return "system";
    };

    const mode: ThemeMode = settings?.theme ?? readInitialTheme();
    if (settings?.theme) {
      try {
        localStorage.setItem("sr_theme", settings.theme);
      } catch {
        // ignore storage errors
      }
    }

    const apply = () => {
      const dark =
        mode === "dark" ||
        (mode === "system" &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      setResolvedDark(dark);
      const root = document.documentElement;
      root.classList.toggle("dark", dark);
      root.style.backgroundColor = dark ? "#16171a" : "#f5f5f7";
      root.style.colorScheme = dark ? "dark" : "light";
    };
    apply();
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [settings?.theme]);

  // Reveal main window only after the first styled frame has painted
  useEffect(() => {
    if (!isTauriEnv()) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        void winShowAndFocus().catch(() => {});
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, []);

  const handleProbeQuickIp = useCallback(async (): Promise<QuickIpInfo | null> => {
    if (!isTauriEnv()) return null;
    const seq = ++ipReqSeqRef.current;
    setIpLoading(true);
    setIpError(null);
    try {
      const info = await api.probeCurrentIp();
      if (seq === ipReqSeqRef.current) {
        setQuickIp(info);
        return info;
      }
      return null;
    } catch (err) {
      if (seq === ipReqSeqRef.current) {
        setIpError(String(err));
      }
      return null;
    } finally {
      if (seq === ipReqSeqRef.current) {
        setIpLoading(false);
      }
    }
  }, []);

  const testActiveLeafDelayWithRetry = useCallback(
    async (proxiesSnap: ProxiesPayload | null): Promise<ProxiesPayload | null> => {
      if (!isTauriEnv() || !proxiesSnap || autoDelayInFlightRef.current) {
        return proxiesSnap;
      }
      const groups = proxiesSnap.groups ?? [];
      const targetGroup =
        groups.find((g) => g.name === selectedGroupNameRef.current) ??
        pickDefaultGroup(groups);
      if (!targetGroup) return proxiesSnap;

      const { leafName } = resolveProxyChain(proxiesSnap, targetGroup.name);
      const upper = leafName.toUpperCase();
      if (!leafName || upper === "DIRECT" || upper === "REJECT" || upper === "REJECT-DROP") {
        return proxiesSnap;
      }

      autoDelayInFlightRef.current = true;
      setAutoDelayTesting(true);
      try {
        let delay = 0;
        try {
          delay = await api.testProxyDelay(leafName, 5000);
        } catch {
          delay = 0;
        }
        if (delay <= 0 && mountedRef.current) {
          await new Promise((r) => window.setTimeout(r, 600));
          if (mountedRef.current) {
            try {
              delay = await api.testProxyDelay(leafName, 5000);
            } catch {
              delay = 0;
            }
          }
        }
        const updated = await api.getProxies();
        if (mountedRef.current) {
          setProxies(updated);
        }
        return updated;
      } catch {
        return proxiesSnap;
      } finally {
        autoDelayInFlightRef.current = false;
        if (mountedRef.current) {
          setAutoDelayTesting(false);
        }
      }
    },
    []
  );

  const runSilentGoogleProbe = useCallback((proxiesSnap: ProxiesPayload | null) => {
    if (!isTauriEnv() || !statusRef.current?.running || !proxiesSnap) return;
    const groups = proxiesSnap.groups ?? [];
    const activeGroup =
      groups.find((g) => g.name === selectedGroupNameRef.current) ??
      pickDefaultGroup(groups);
    const firstSelector = groups.find((g) => g.groupType === "Selector") ?? null;
    const recommendGroup = !activeGroup
      ? firstSelector
      : activeGroup.groupType === "Selector"
      ? activeGroup
      : firstSelector ?? activeGroup;
    const candidates = getGoogleCandidateNodes(
      proxiesSnap,
      recommendGroup ?? null,
      regionPrefRef.current
    ).slice(0, 12);
    const hasUncached = candidates.some((n) => !googleProbesRef.current[n]);
    if (candidates.length === 0 || !hasUncached) return;
    if (googleProbeInFlightRef.current) {
      pendingGoogleProbeRef.current = true;
      return;
    }
    const reqEpoch = googleProbeEpochRef.current;
    const reqProfileId = activeProfileIdRef.current;
    pendingGoogleProbeRef.current = false;
    googleProbeInFlightRef.current = true;
    setProbingGoogle(true);
    void api
      .probeGoogleFriendlyNodes(candidates)
      .then((res) => {
        if (
          !mountedRef.current ||
          reqEpoch !== googleProbeEpochRef.current ||
          reqProfileId !== activeProfileIdRef.current
        ) {
          return;
        }
        setGoogleProbes((prev) => {
          const next = { ...prev };
          const probedAt = Date.now();
          for (const item of res) {
            next[item.nodeName] = { ...item, probedAt };
          }
          googleProbesRef.current = next;
          if (reqProfileId) {
            writeGoogleProbesCache(reqProfileId, next);
          }
          return next;
        });
        void api
          .getProxies()
          .then((updated) => {
            if (mountedRef.current && statusRef.current?.running) {
              setProxies(updated);
            }
          })
          .catch(() => {});
      })
      .catch(() => {
        // Silent failure for background probe
      })
      .finally(() => {
        googleProbeInFlightRef.current = false;
        if (mountedRef.current) {
          setProbingGoogle(false);
          if (pendingGoogleProbeRef.current && statusRef.current?.running) {
            pendingGoogleProbeRef.current = false;
            runSilentGoogleProbe(proxiesRef.current);
          }
        }
      });
  }, []);

  const runAutoDisplayRefresh = useCallback(
    async (
      coreRunning: boolean,
      proxiesSnap: ProxiesPayload | null,
      latestReport: PurityReport | null,
      probedIp: QuickIpInfo | null,
      forcePurity = false,
      existingDelayPromise?: Promise<ProxiesPayload | null>,
      bypassOpenGuard = false
    ) => {
      if (!isTauriEnv() || !coreRunning) return;

      let currentNodeLabel: string | null = null;
      if (proxiesSnap) {
        const groups = proxiesSnap.groups ?? [];
        const targetGroup =
          groups.find((g) => g.name === selectedGroupNameRef.current) ??
          pickDefaultGroup(groups);
        if (targetGroup) {
          const { leafName } = resolveProxyChain(proxiesSnap, targetGroup.name);
          if (leafName) {
            currentNodeLabel = `${targetGroup.name} / ${leafName}`;
          }
        }
      }

      // 1. Prioritize active leaf node latency test with single retry
      const delayPromise =
        existingDelayPromise ?? testActiveLeafDelayWithRetry(proxiesSnap);

      // 2. Silently refresh IP purity & Google/Gemini score on open, node/IP change, or stale report
      const checkedTs = latestReport ? Date.parse(latestReport.checkedAt) : NaN;
      const ipChanged =
        Boolean(probedIp?.ip) &&
        Boolean(latestReport?.exitIp) &&
        probedIp!.ip !== latestReport!.exitIp;
      const nodeChanged =
        Boolean(currentNodeLabel) &&
        Boolean(latestReport?.nodeName) &&
        latestReport!.nodeName !== currentNodeLabel;
      const recentlyCheckedForOpen =
        !bypassOpenGuard &&
        !Number.isNaN(checkedTs) &&
        Date.now() - checkedTs < OPEN_PURITY_GUARD_MS;
      const isStale =
        bypassOpenGuard ||
        !latestReport ||
        !latestReport.googleGemini ||
        ipChanged ||
        nodeChanged ||
        (forcePurity && !recentlyCheckedForOpen) ||
        Number.isNaN(checkedTs) ||
        Date.now() - checkedTs >= AUTO_PURITY_COOLDOWN_MS;

      if (isStale && (busyCountsRef.current.get("purity") ?? 0) === 0) {
        if (autoPurityInFlightRef.current) {
          if (nodeChanged || ipChanged || forcePurity || bypassOpenGuard) {
            pendingAutoPurityRef.current = true;
          }
        } else {
          const reqEpoch = purityEpochRef.current;
          pendingAutoPurityRef.current = false;
          autoPurityInFlightRef.current = true;
          setAutoPurityChecking(true);
          const purityPromise = api
            .runPurityCheck(true)
            .then((report) => {
              if (!mountedRef.current || reqEpoch !== purityEpochRef.current) return;
              const ipSeq = ++ipReqSeqRef.current;
              setPurityReports((prev) =>
                [report, ...prev.filter((r) => r.id !== report.id)].slice(0, 30)
              );
              const okLatency =
                report.sources.find((s) => s.status === "ok")?.latencyMs ?? 0;
              if (ipSeq === ipReqSeqRef.current) {
                setIpError(null);
                setQuickIp({
                  ip: report.exitIp,
                  country: report.country,
                  city: report.city,
                  asn: report.asn,
                  isp: report.isp,
                  latencyMs: okLatency,
                  checkedAt: report.checkedAt,
                  viaProxy: true,
                });
              }
            })
            .catch(() => {
              // Silent failure for background refresh
            })
            .finally(() => {
              autoPurityInFlightRef.current = false;
              if (autoPurityPromiseRef.current === purityPromise) {
                autoPurityPromiseRef.current = null;
              }
              if (mountedRef.current) {
                setAutoPurityChecking(false);
                if (pendingAutoPurityRef.current && statusRef.current?.running) {
                  pendingAutoPurityRef.current = false;
                  void handleProbeQuickIp().then((latestIp) => {
                    if (!mountedRef.current || !statusRef.current?.running) return;
                    void runAutoDisplayRefresh(
                      true,
                      proxiesRef.current,
                      purityReportsRef.current[0] ?? null,
                      latestIp,
                      true,
                      undefined,
                      true
                    );
                  });
                }
              }
            });
          autoPurityPromiseRef.current = purityPromise;
        }
      }

      // 3. Wait for active-node delay test and background IP purity check to finish before AI candidate probes
      await Promise.all([delayPromise, autoPurityPromiseRef.current ?? Promise.resolve()]);
      if (!mountedRef.current || !statusRef.current?.running) return;

      // Silently probe uncached AI-friendly candidate nodes on open (up to 12, 8 concurrent)
      if (proxiesSnap) {
        runSilentGoogleProbe(proxiesSnap);
      }
    },
    [handleProbeQuickIp, runSilentGoogleProbe, testActiveLeafDelayWithRetry]
  );

  const refreshAll = useCallback(
    async (autoRefreshDisplay = false) => {
      if (!isTauriEnv()) return;
      const reqSeq = ++refreshSeqRef.current;
      if (autoRefreshDisplay) {
        lastOpenRefreshTsRef.current = Date.now();
      }
      try {
        const [s, profs, setts, hist] = await Promise.all([
          api.getCoreStatus(),
          api.getProfiles(),
          api.getSettings(),
          api.getPurityHistory(),
        ]);
        if (!mountedRef.current || reqSeq !== refreshSeqRef.current) return;
        prevTunEnabledRef.current = s.tunEnabled;
        setStatus(s);
        activeProfileIdRef.current = s.activeProfileId ?? null;
        if (s.activeProfileId && Object.keys(googleProbesRef.current).length === 0) {
          const cached = readGoogleProbesCache(s.activeProfileId);
          if (cached) {
            googleProbesRef.current = cached;
            setGoogleProbes(cached);
          }
        }
        setProfiles(profs);
        setSettings(setts);
        setPurityReports(hist);
        api
          .getRules()
          .then((r) => {
            if (mountedRef.current && reqSeq === refreshSeqRef.current) setRules(r);
          })
          .catch(() => {});
        let latestProxies: ProxiesPayload | null = null;
        let activeDelayPromise: Promise<ProxiesPayload | null> | undefined;
        if (s.running) {
          try {
            latestProxies = await api.getProxies();
            if (!mountedRef.current || reqSeq !== refreshSeqRef.current) return;
            setProxies(latestProxies);
            if (autoRefreshDisplay) {
              activeDelayPromise = testActiveLeafDelayWithRetry(latestProxies);
            }
          } catch {
            // core might still be booting
          }
        } else {
          setProxies(null);
        }
        const probedIp = await handleProbeQuickIp();
        if (!mountedRef.current || reqSeq !== refreshSeqRef.current) return;
        if (autoRefreshDisplay && s.running) {
          lastOpenRefreshTsRef.current = Date.now();
          void runAutoDisplayRefresh(
            s.running,
            latestProxies,
            hist[0] ?? null,
            probedIp,
            true,
            activeDelayPromise
          );
        }
      } catch (err) {
        showToast(String(err), true);
      }
    },
    [handleProbeQuickIp, runAutoDisplayRefresh, showToast, testActiveLeafDelayWithRetry]
  );

  useEffect(() => {
    void refreshAll(true);
    if (!isTauriEnv()) return;

    const syncStatus = async () => {
      if (document.hidden) return;
      const counts = busyCountsRef.current;
      if (
        (counts.get("core") ?? 0) > 0 ||
        (counts.get("tun") ?? 0) > 0 ||
        (counts.get("settings") ?? 0) > 0 ||
        (counts.get("downloadCore") ?? 0) > 0 ||
        (counts.get("relaunch") ?? 0) > 0 ||
        updatePhaseRef.current !== null
      ) {
        return;
      }
      const seq = ++statusSeqRef.current;
      try {
        const s = await api.getCoreStatus();
        if (!mountedRef.current || seq !== statusSeqRef.current) return;
        const c2 = busyCountsRef.current;
        if (
          (c2.get("core") ?? 0) > 0 ||
          (c2.get("tun") ?? 0) > 0 ||
          (c2.get("settings") ?? 0) > 0 ||
          (c2.get("downloadCore") ?? 0) > 0 ||
          (c2.get("relaunch") ?? 0) > 0 ||
          updatePhaseRef.current !== null
        ) {
          return;
        }
        const prevTun = prevTunEnabledRef.current;
        prevTunEnabledRef.current = s.tunEnabled;
        setStatus(s);
        if (prevTun !== null && prevTun !== s.tunEnabled) {
          api
            .getSettings()
            .then((setts) => {
              if (mountedRef.current) setSettings(setts);
            })
            .catch(() => {});
        }
      } catch {
        // ignore transient errors
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        if (Date.now() - lastOpenRefreshTsRef.current >= VISIBILITY_REFRESH_COOLDOWN_MS) {
          void refreshAll(true);
        } else {
          void syncStatus();
        }
      }
    };

    const timer = window.setInterval(syncStatus, 3000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refreshAll]);

  const [docVisible, setDocVisible] = useState<boolean>(() =>
    typeof document === "undefined" ? true : !document.hidden
  );

  useEffect(() => {
    const onVisibility = () => {
      setDocVisible(!document.hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Connect to mihomo local WebSocket /memory while core is running & window visible
  useEffect(() => {
    if (!status?.running || !status.controllerAddr || !status.controllerSecret) {
      setCoreMemory(undefined);
      return;
    }
    if (!docVisible) {
      return;
    }

    const tokenParam = encodeURIComponent(status.controllerSecret);
    const memUrl = `ws://${status.controllerAddr}/memory?token=${tokenParam}`;

    let disposed = false;
    let memWs: WebSocket | null = null;
    let memTimer: number | null = null;

    const connectMemory = () => {
      if (disposed || document.hidden) return;
      if (memTimer !== null) {
        window.clearTimeout(memTimer);
        memTimer = null;
      }
      const sock = new WebSocket(memUrl);
      memWs = sock;

      sock.onmessage = (evt) => {
        if (disposed || document.hidden) return;
        try {
          const data = JSON.parse(evt.data) as { inuse?: number };
          if (typeof data.inuse === "number" && data.inuse > 0) {
            setCoreMemory(data.inuse);
          }
        } catch {
          // ignore parse error
        }
      };

      sock.onerror = () => {
        sock.close();
      };

      sock.onclose = () => {
        if (memWs === sock) memWs = null;
        if (!disposed && !document.hidden) {
          memTimer = window.setTimeout(connectMemory, 2000);
        }
      };
    };

    connectMemory();

    return () => {
      disposed = true;
      if (memTimer !== null) window.clearTimeout(memTimer);
      memWs?.close();
    };
  }, [status?.running, status?.controllerAddr, status?.controllerSecret, docVisible]);

  // Connect to mihomo local WebSocket /connections only when visible & on dashboard/chains
  const needConnectionsStream = page === "dashboard" || page === "chains";
  useEffect(() => {
    if (!status?.running || !status.controllerAddr || !status.controllerSecret) {
      setStream(EMPTY_STREAM);
      prevTotalsRef.current = null;
      return;
    }
    if (!docVisible || !needConnectionsStream) {
      prevTotalsRef.current = null;
      return;
    }

    const tokenParam = encodeURIComponent(status.controllerSecret);
    const connUrl = `ws://${status.controllerAddr}/connections?token=${tokenParam}`;

    let disposed = false;
    let ws: WebSocket | null = null;
    let connTimer: number | null = null;

    const connectConnections = () => {
      if (disposed || document.hidden) return;
      if (connTimer !== null) {
        window.clearTimeout(connTimer);
        connTimer = null;
      }
      const sock = new WebSocket(connUrl);
      ws = sock;

      sock.onmessage = (evt) => {
        if (disposed || document.hidden) return;
        try {
          const data = JSON.parse(evt.data) as ClashConnectionsStream;
          const now = Date.now();
          const prev = prevTotalsRef.current;
          if (prev) {
            const dt = Math.max(0.2, (now - prev.ts) / 1000);
            const up = Math.max(0, (data.uploadTotal - prev.up) / dt);
            const down = Math.max(0, (data.downloadTotal - prev.down) / dt);
            setSpeedHistory((h) => [...h.slice(-29), { up, down }]);
          }
          prevTotalsRef.current = {
            up: data.uploadTotal,
            down: data.downloadTotal,
            ts: now,
          };
          setStream({
            downloadTotal: data.downloadTotal ?? 0,
            uploadTotal: data.uploadTotal ?? 0,
            connections: data.connections ?? [],
            memory: data.memory,
          });
        } catch {
          // ignore parse error
        }
      };

      sock.onerror = () => {
        sock.close();
      };

      sock.onclose = () => {
        if (ws === sock) ws = null;
        if (!disposed && !document.hidden) {
          connTimer = window.setTimeout(connectConnections, 2000);
        }
      };
    };

    connectConnections();

    return () => {
      disposed = true;
      if (connTimer !== null) window.clearTimeout(connTimer);
      ws?.close();
    };
  }, [status?.running, status?.controllerAddr, status?.controllerSecret, docVisible, needConnectionsStream]);

  const prevRunningRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isTauriEnv() || !status) return;
    const curRunning = status.running;
    const prevRunning = prevRunningRef.current;
    prevRunningRef.current = curRunning;

    if (prevRunning === null) return;
    let cancelled = false;
    let bootTimer: number | undefined;
    if (!prevRunning && curRunning) {
      const proxiesPromise = api.getProxies().catch(() => null);
      void proxiesPromise.then((p) => {
        if (!cancelled && p && mountedRef.current && statusRef.current?.running) setProxies(p);
      });
      api
        .getRules()
        .then((r) => {
          if (!cancelled && mountedRef.current && statusRef.current?.running) setRules(r);
        })
        .catch(() => {});
      bootTimer = window.setTimeout(() => {
        void Promise.all([handleProbeQuickIp(), proxiesPromise]).then(([probedIp, fetchedProxies]) => {
          if (cancelled || !mountedRef.current || !statusRef.current?.running) return;
          lastOpenRefreshTsRef.current = Date.now();
          void runAutoDisplayRefresh(
            true,
            fetchedProxies,
            purityReportsRef.current[0] ?? null,
            probedIp,
            true
          );
        });
      }, 450);
    } else if (prevRunning && !curRunning) {
      window.clearTimeout(selectTimerRef.current);
      selectSeqRef.current += 1;
      purityEpochRef.current += 1;
      googleProbeEpochRef.current += 1;
      pendingAutoPurityRef.current = false;
      pendingGoogleProbeRef.current = false;
      setSwitchingProxy(false);
      setProxies(null);
      setSpeedHistory([]);
      setChainsPaused(false);
      setFrozenChainsStream(null);
      googleProbesRef.current = {};
      setGoogleProbes({});
      clearGoogleProbesCache();
      void handleProbeQuickIp();
    }
    return () => {
      cancelled = true;
      if (bootTimer !== undefined) {
        window.clearTimeout(bootTimer);
      }
    };
  }, [status?.running, handleProbeQuickIp, runAutoDisplayRefresh]);

  const runActionBool = async (
    key: string,
    fn: () => Promise<void>,
    okMsg?: string
  ): Promise<boolean> => {
    if (!isTauriEnv()) {
      showToast("当前处于浏览器预览模式，请在桌面端运行", true);
      return false;
    }
    setBusyCounts((prev) => {
      const next = new Map(prev);
      next.set(key, (next.get(key) ?? 0) + 1);
      return next;
    });
    try {
      await fn();
      if (okMsg) showToast(okMsg);
      return true;
    } catch (err) {
      showToast(String(err), true);
      return false;
    } finally {
      setBusyCounts((prev) => {
        const cur = prev.get(key) ?? 0;
        if (cur <= 0) return prev;
        const next = new Map(prev);
        if (cur <= 1) next.delete(key);
        else next.set(key, cur - 1);
        return next;
      });
    }
  };

  const runAction = async (
    key: string,
    fn: () => Promise<void>,
    okMsg?: string
  ): Promise<void> => {
    await runActionBool(key, fn, okMsg);
  };

  const handleStartStopCore = () =>
    runAction("core", async () => {
      statusSeqRef.current += 1;
      const next = status?.running ? await api.stopCore() : await api.startCore();
      prevTunEnabledRef.current = next.tunEnabled;
      setStatus(next);
    }, status?.running ? "内核已停止" : "内核已安全启动");

  const handleDownloadCore = () =>
    runAction("downloadCore", async () => {
      const ver = await api.downloadCore();
      await refreshAll();
      showToast(`内核已更新并就绪：${ver}`);
    });

  const handleToggleSysProxy = (enable: boolean) =>
    runAction("sysproxy", async () => {
      const next = await api.toggleSystemProxy(enable);
      setStatus(next);
    }, enable ? "系统代理已接管" : "系统代理已安全还原");

  const handleToggleTun = (enable: boolean) =>
    runAction("tun", async () => {
      statusSeqRef.current += 1;
      purityEpochRef.current += 1;
      const next = await api.toggleTunMode(enable);
      prevTunEnabledRef.current = next.tunEnabled;
      setStatus(next);
      setSettings((prev) => (prev ? { ...prev, enableTun: enable } : prev));
      if (next.running) {
        try {
          setProxies(await api.getProxies());
        } catch {
          // ignore
        }
      }
      window.clearTimeout(tunTimerRef.current);
      tunTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          void handleProbeQuickIp();
        }
      }, 350);
    }, enable ? "TUN 虚拟网卡已启用" : "TUN 虚拟网卡已关闭");

  const handleRelaunchAdmin = () =>
    runAction("relaunch", async () => {
      await api.relaunchAsAdmin();
    });

  const handleChangeMode = (mode: ProxyMode) =>
    runAction("mode", async () => {
      statusSeqRef.current += 1;
      purityEpochRef.current += 1;
      const next = await api.setProxyMode(mode);
      setStatus(next);
      window.clearTimeout(modeTimerRef.current);
      modeTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) {
          void handleProbeQuickIp();
        }
      }, 350);
    });

  const handlePurityCheck = (compareDirect = true) =>
    runAction("purity", async () => {
      const reqEpoch = purityEpochRef.current;
      const viaProxySnapshot = Boolean(statusRef.current?.running);
      const report = await api.runPurityCheck(compareDirect);
      if (!mountedRef.current || reqEpoch !== purityEpochRef.current) return;
      const ipSeq = ++ipReqSeqRef.current;
      setPurityReports((prev) =>
        [report, ...prev.filter((r) => r.id !== report.id)].slice(0, 30)
      );
      const okLatency = report.sources.find((s) => s.status === "ok")?.latencyMs ?? 0;
      if (ipSeq === ipReqSeqRef.current) {
        setIpError(null);
        setQuickIp({
          ip: report.exitIp,
          country: report.country,
          city: report.city,
          asn: report.asn,
          isp: report.isp,
          latencyMs: okLatency,
          checkedAt: report.checkedAt,
          viaProxy: viaProxySnapshot,
        });
      }
      showToast(`检测完成：出口 ${report.exitIp} · 纯净度 ${report.score} 分`);
    });

  const handleChangeSelectedGroup = useCallback((name: string) => {
    setSelectedGroupName(name);
    try {
      localStorage.setItem("sr_selected_group", name);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleChangeRegionPref = useCallback((pref: GoogleRegionPref) => {
    setRegionPref(pref);
    try {
      localStorage.setItem("sr_google_region_pref", pref);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleSelectNode = async (group: string, node: string) => {
    window.clearTimeout(selectTimerRef.current);
    const seq = ++selectSeqRef.current;
    purityEpochRef.current += 1;
    setSwitchingProxy(true);
    try {
      await api.selectProxy(group, node);
      if (!mountedRef.current || seq !== selectSeqRef.current) return;
      handleChangeSelectedGroup(group);
      const updatedProxies = await api.getProxies();
      if (!mountedRef.current || seq !== selectSeqRef.current) return;
      setProxies(updatedProxies);
      showToast(`已切换 ${group} → ${node}（旧连接已断开）`);
      selectTimerRef.current = window.setTimeout(() => {
        void handleProbeQuickIp()
          .then((probedIp) => {
            if (!mountedRef.current || seq !== selectSeqRef.current || !statusRef.current?.running) return;
            lastOpenRefreshTsRef.current = Date.now();
            void runAutoDisplayRefresh(
              true,
              updatedProxies,
              purityReportsRef.current[0] ?? null,
              probedIp,
              true
            );
          })
          .finally(() => {
            if (mountedRef.current && seq === selectSeqRef.current) {
              setSwitchingProxy(false);
            }
          });
      }, 450);
    } catch (err) {
      if (mountedRef.current && seq === selectSeqRef.current) {
        setSwitchingProxy(false);
      }
      showToast(String(err), true);
    }
  };

  const handleTestNode = async (node: string) => {
    try {
      await api.testProxyDelay(node);
      if (mountedRef.current) {
        setProxies(await api.getProxies());
      }
    } catch (err) {
      showToast(String(err), true);
    }
  };

  const handleProbeGoogleNodes = useCallback(
    async (nodes: string[]) => {
      if (!isTauriEnv() || nodes.length === 0 || googleProbeInFlightRef.current) return;
      const reqEpoch = googleProbeEpochRef.current;
      const reqProfileId = activeProfileIdRef.current;
      pendingGoogleProbeRef.current = false;
      googleProbeInFlightRef.current = true;
      setProbingGoogle(true);
      try {
        const res = await api.probeGoogleFriendlyNodes(nodes);
        if (
          !mountedRef.current ||
          reqEpoch !== googleProbeEpochRef.current ||
          reqProfileId !== activeProfileIdRef.current
        ) {
          return;
        }
        setGoogleProbes((prev) => {
          const next = { ...prev };
          const probedAt = Date.now();
          for (const item of res) {
            next[item.nodeName] = { ...item, probedAt };
          }
          googleProbesRef.current = next;
          if (reqProfileId) {
            writeGoogleProbesCache(reqProfileId, next);
          }
          return next;
        });
        try {
          setProxies(await api.getProxies());
        } catch {
          // ignore transient proxy refresh error
        }
        const bothOkCount = res.filter((x) => x.googleOk && x.geminiOk).length;
        showToast(
          `Google 实测完成：${bothOkCount}/${res.length} 个节点通过 Google 204 与 Gemini 连通检测`
        );
      } catch (err) {
        showToast(String(err), true);
      } finally {
        googleProbeInFlightRef.current = false;
        if (mountedRef.current) {
          setProbingGoogle(false);
          if (pendingGoogleProbeRef.current && statusRef.current?.running) {
            pendingGoogleProbeRef.current = false;
            runSilentGoogleProbe(proxiesRef.current);
          }
        }
      }
    },
    [runSilentGoogleProbe, showToast]
  );

  const handleChangeTheme = (theme: ThemeMode) =>
    runAction("settings", async () => {
      const prev = settingsRef.current;
      if (!prev || prev.theme === theme) return;
      const next: AppSettings = { ...prev, theme };
      setSettings(next);
      try {
        const saved = await api.saveSettings(next);
        if (mountedRef.current) setSettings(saved);
      } catch (err) {
        if (mountedRef.current) setSettings(prev);
        throw err;
      }
    });

  const handleChangeIconStyle = (iconStyle: IconStyle) =>
    runAction("settings", async () => {
      const prev = settingsRef.current;
      if (!prev || (prev.iconStyle ?? "auto") === iconStyle) return;
      const next: AppSettings = { ...prev, iconStyle };
      setSettings(next);
      try {
        const saved = await api.saveSettings(next);
        if (mountedRef.current) setSettings(saved);
      } catch (err) {
        if (mountedRef.current) setSettings(prev);
        throw err;
      }
    });

  const handleChangeTrayClickAction = (trayClickAction: TrayClickAction) =>
    runAction("settings", async () => {
      const prev = settingsRef.current;
      if (!prev || (prev.trayClickAction ?? "mini") === trayClickAction) return;
      const next: AppSettings = { ...prev, trayClickAction };
      setSettings(next);
      try {
        const saved = await api.saveSettings(next);
        if (mountedRef.current) setSettings(saved);
      } catch (err) {
        if (mountedRef.current) setSettings(prev);
        throw err;
      }
    });

  useEffect(() => {
    if (!isTauriEnv()) return;
    let disposed = false;
    let stateTimer: number | undefined;
    const unlisteners: (() => void)[] = [];

    const attach = async () => {
      const u1 = await listen("clearlink://settings-updated", () => {
        api
          .getSettings()
          .then((next) => {
            if (mountedRef.current) setSettings(next);
          })
          .catch(() => {});
      });
      const u2 = await listen("clearlink://state-changed", () => {
        window.clearTimeout(stateTimer);
        stateTimer = window.setTimeout(() => {
          api
            .getCoreStatus()
            .then((next) => {
              if (!mountedRef.current) return;
              prevTunEnabledRef.current = next.tunEnabled;
              setStatus(next);
              if (next.running) {
                api
                  .getProxies()
                  .then((p) => {
                    if (mountedRef.current && statusRef.current?.running) setProxies(p);
                  })
                  .catch(() => {});
              }
            })
            .catch(() => {});
        }, 120);
      });
      if (disposed) {
        u1();
        u2();
      } else {
        unlisteners.push(u1, u2);
      }
    };
    void attach();

    return () => {
      disposed = true;
      window.clearTimeout(stateTimer);
      for (const u of unlisteners) u();
    };
  }, []);

  useEffect(() => {
    if (page === "rules" && isTauriEnv()) {
      api.getRules().then(setRules).catch(() => {});
    }
  }, [page]);

  const meta = PAGE_TITLES[page];
  const activeProfile = profiles.find((p) => p.id === status?.activeProfileId) ?? null;

  const handleRefreshProfile = (id: string): Promise<void> => {
    if (refreshingProfileId !== null || isBusy("profile")) return Promise.resolve();
    return runAction(
      "profile",
      async () => {
        setRefreshingProfileId(id);
        try {
          await api.refreshProfile(id);
          const isCurrent = id === activeProfileIdRef.current;
          if (isCurrent) {
            window.clearTimeout(selectTimerRef.current);
            selectSeqRef.current += 1;
            setSwitchingProxy(false);
            purityEpochRef.current += 1;
            googleProbeEpochRef.current += 1;
            googleProbesRef.current = {};
            setGoogleProbes({});
            clearGoogleProbesCache();
          }
          await refreshAll(isCurrent && Boolean(statusRef.current?.running));
        } finally {
          setRefreshingProfileId(null);
        }
      },
      "订阅已更新"
    );
  };

  const [windowFocused, setWindowFocused] = useState<boolean>(() =>
    typeof document === "undefined" ? true : document.hasFocus()
  );

  useEffect(() => {
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, []);

  return (
    <div
      className={`h-screen w-screen flex overflow-hidden ${windowFocused ? "" : "window-unfocused"}`}
      style={{ backgroundColor: "var(--bg-canvas)", color: "var(--text-primary)" }}
    >
      <Sidebar
        activePage={page}
        onSelect={setPage}
        status={status}
        activeConnCount={needConnectionsStream ? stream.connections.length : 0}
        memoryBytes={coreMemory ?? stream.memory}
        activeProfile={activeProfile}
        refreshingProfile={Boolean(activeProfile && refreshingProfileId === activeProfile.id)}
        profileBusy={isBusy("profile") || Boolean(refreshingProfileId)}
        onRefreshProfile={handleRefreshProfile}
        iconStyle={settings?.iconStyle ?? "auto"}
        isDark={resolvedDark}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <TitleBar
          title={meta.title}
          subtitle={meta.subtitle}
          status={status}
          latestPurity={purityReports[0] ?? null}
          checkingPurity={isBusy("purity") || autoPurityChecking}
          onOpenPurity={() => setPage("purity")}
          onQuickPurityCheck={() => handlePurityCheck(true)}
        />

        <main className="flex-1 min-h-0 relative overflow-hidden">
          {page === "dashboard" && (
            <Dashboard
              status={status}
              stream={stream}
              coreMemory={coreMemory}
              speedHistory={speedHistory}
              latestPurity={purityReports[0] ?? null}
              proxies={proxies}
              selectedGroupName={selectedGroupName}
              switchingProxy={switchingProxy}
              autoDelayTesting={autoDelayTesting}
              ruleCount={rules.length}
              quickIp={quickIp}
              ipLoading={ipLoading}
              ipError={ipError}
              busyAction={busyAction}
              onStartStopCore={handleStartStopCore}
              onDownloadCore={handleDownloadCore}
              onToggleSysProxy={handleToggleSysProxy}
              onToggleTun={handleToggleTun}
              onRelaunchAdmin={handleRelaunchAdmin}
              onChangeMode={handleChangeMode}
              onNavigate={setPage}
              onSelectGroup={handleChangeSelectedGroup}
              onSelectNode={handleSelectNode}
              onTestNode={handleTestNode}
              onRefreshIp={async () => {
                await handleProbeQuickIp();
              }}
            />
          )}

          {page === "proxies" && (
            <Proxies
              proxies={proxies}
              coreRunning={Boolean(status?.running)}
              selectedGroupName={selectedGroupName}
              quickIp={quickIp}
              ipLoading={ipLoading}
              switchingProxy={switchingProxy}
              purityReports={purityReports}
              googleProbes={googleProbes}
              regionPref={regionPref}
              probingGoogle={probingGoogle}
              onChangeRegionPref={handleChangeRegionPref}
              onSelectGroup={handleChangeSelectedGroup}
              onRefresh={() =>
                runAction("refreshProxies", async () => {
                  setProxies(await api.getProxies());
                })
              }
              onSelectNode={handleSelectNode}
              onTestGroup={async (group) => {
                try {
                  await api.testGroupDelays(group);
                  if (mountedRef.current) {
                    setProxies(await api.getProxies());
                  }
                } catch (err) {
                  showToast(String(err), true);
                }
              }}
              onTestNode={handleTestNode}
              onProbeGoogleNodes={handleProbeGoogleNodes}
              onRefreshIp={async () => {
                await handleProbeQuickIp();
              }}
            />
          )}

          {page === "chains" && (
            <AppChains
              coreRunning={Boolean(status?.running)}
              stream={chainsPaused && frozenChainsStream ? frozenChainsStream : stream}
              paused={chainsPaused}
              onTogglePause={() => {
                setFrozenChainsStream(chainsPaused ? null : stream);
                setChainsPaused((p) => !p);
              }}
              onCloseConnection={async (id, silent = false) => {
                try {
                  await api.closeConnection(id);
                } catch (err) {
                  if (silent) throw err;
                  showToast(String(err), true);
                }
              }}
              onCloseProcess={async (proc) => {
                try {
                  const count = await api.closeProcessConnections(proc);
                  showToast(`已断开 ${proc} 的 ${count} 条连接`);
                } catch (err) {
                  showToast(String(err), true);
                }
              }}
              onCloseAll={async () => {
                try {
                  await api.closeAllConnections();
                  showToast("已断开全部活跃连接");
                } catch (err) {
                  showToast(String(err), true);
                }
              }}
            />
          )}

          {page === "rules" && (
            <Rules
              rules={rules}
              coreRunning={Boolean(status?.running)}
              activeProfileName={status?.activeProfileName ?? null}
              busy={isBusy("rules")}
              onRefresh={() =>
                runAction("rules", async () => {
                  setRules(await api.getRules());
                })
              }
            />
          )}

          {page === "purity" && (
            <IpPurity
              reports={purityReports}
              busy={isBusy("purity") || autoPurityChecking}
              coreRunning={Boolean(status?.running)}
              proxies={proxies}
              selectedGroupName={selectedGroupName}
              quickIp={quickIp}
              switchingProxy={switchingProxy}
              googleProbes={googleProbes}
              regionPref={regionPref}
              probingGoogle={probingGoogle}
              onRunCheck={handlePurityCheck}
              onChangeRegionPref={handleChangeRegionPref}
              onProbeGoogleNodes={handleProbeGoogleNodes}
              onSelectNode={handleSelectNode}
            />
          )}

          {page === "profiles" && (
            <Profiles
              profiles={profiles}
              status={status}
              busy={isBusy("profile")}
              refreshingProfileId={refreshingProfileId}
              onImportRemote={(name, url, intervalHours) =>
                runActionBool("profile", async () => {
                  await api.importRemoteProfile(name, url, intervalHours);
                  await refreshAll();
                }, "远程订阅已校验并导入")
              }
              onImportLocal={(name, yamlContent) =>
                runActionBool("profile", async () => {
                  await api.importLocalProfile(name, yamlContent);
                  await refreshAll();
                }, "本地配置已校验并导入")
              }
              onCreateSample={() =>
                runAction("profile", async () => {
                  await api.createSampleProfile();
                  await refreshAll();
                }, "已生成安全直连示例配置")
              }
              onRefresh={handleRefreshProfile}
              onSetInterval={async (id, intervalHours) => {
                if (!isTauriEnv()) {
                  showToast("当前处于浏览器预览模式，请在桌面端运行", true);
                  return false;
                }
                try {
                  const updated = await api.setProfileUpdateInterval(id, intervalHours);
                  setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                  showToast(
                    intervalHours > 0
                      ? `已设为每 ${intervalHours} 小时自动更新`
                      : "已关闭自动更新"
                  );
                  return true;
                } catch (err) {
                  showToast(String(err), true);
                  return false;
                }
              }}
              onActivate={(id) =>
                runAction("profile", async () => {
                  const s = await api.activateProfile(id);
                  setStatus(s);
                  window.clearTimeout(selectTimerRef.current);
                  selectSeqRef.current += 1;
                  setSwitchingProxy(false);
                  purityEpochRef.current += 1;
                  googleProbeEpochRef.current += 1;
                  googleProbesRef.current = {};
                  setGoogleProbes({});
                  clearGoogleProbesCache();
                  setChainsPaused(false);
                  setFrozenChainsStream(null);
                  await refreshAll(s.running);
                }, "配置已激活")
              }
              onDelete={(id) =>
                runAction("profile", async () => {
                  const wasActive = id === activeProfileIdRef.current;
                  await api.deleteProfile(id);
                  if (wasActive) {
                    window.clearTimeout(selectTimerRef.current);
                    selectSeqRef.current += 1;
                    setSwitchingProxy(false);
                    purityEpochRef.current += 1;
                    googleProbeEpochRef.current += 1;
                    googleProbesRef.current = {};
                    setGoogleProbes({});
                    clearGoogleProbesCache();
                    setChainsPaused(false);
                    setFrozenChainsStream(null);
                  }
                  await refreshAll(wasActive && Boolean(statusRef.current?.running));
                }, "配置已删除")
              }
              onReadContent={(id) => api.getProfileContent(id)}
              onSaveContent={(id, yamlContent) =>
                runActionBool("profile", async () => {
                  await api.saveProfileContent(id, yamlContent);
                  if (id === activeProfileIdRef.current) {
                    purityEpochRef.current += 1;
                    googleProbeEpochRef.current += 1;
                    googleProbesRef.current = {};
                    setGoogleProbes({});
                    clearGoogleProbesCache();
                  }
                  await refreshAll(
                    id === activeProfileIdRef.current && Boolean(statusRef.current?.running)
                  );
                }, "配置已保存并校验通过")
              }
              onRename={async (id, newName) => {
                if (!isTauriEnv()) {
                  showToast("当前处于浏览器预览模式，请在桌面端运行", true);
                  return false;
                }
                try {
                  const updated = await api.renameProfile(id, newName);
                  setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
                  setStatus((prev) =>
                    prev && prev.activeProfileId === updated.id
                      ? { ...prev, activeProfileName: updated.name }
                      : prev
                  );
                  showToast("配置已重命名");
                  return true;
                } catch (err) {
                  showToast(String(err), true);
                  return false;
                }
              }}
              onUpdateUrl={(id, newUrl, refreshNow) =>
                runActionBool(
                  "profile",
                  async () => {
                    await api.updateProfileUrl(id, newUrl, refreshNow);
                    if (refreshNow && id === activeProfileIdRef.current) {
                      purityEpochRef.current += 1;
                      googleProbeEpochRef.current += 1;
                      googleProbesRef.current = {};
                      setGoogleProbes({});
                      clearGoogleProbesCache();
                    }
                    await refreshAll(
                      Boolean(
                        refreshNow &&
                          id === activeProfileIdRef.current &&
                          statusRef.current?.running
                      )
                    );
                  },
                  refreshNow ? "订阅链接已更新并拉取最新配置" : "订阅链接已保存"
                )
              }
              onOpenFolder={(id) =>
                runAction("profileFolder", async () => {
                  await api.openProfileInFolder(id);
                })
              }
              onNotify={showToast}
            />
          )}

          {page === "settings" && (
            <Settings
              settings={settings}
              status={status}
              busy={
                isBusy("settings") ||
                isBusy("downloadCore") ||
                isBusy("privacy") ||
                isBusy("relaunch") ||
                updatePhase !== null
              }
              onSave={(next) =>
                runActionBool("settings", async () => {
                  try {
                    const saved = await api.saveSettings(next);
                    setSettings(saved);
                    await refreshAll();
                  } catch (err) {
                    await refreshAll(false);
                    throw err;
                  }
                }, "设置已保存")
              }
              onNotify={showToast}
              onChangeTheme={handleChangeTheme}
              onChangeIconStyle={handleChangeIconStyle}
              onChangeTrayClickAction={handleChangeTrayClickAction}
              isDark={resolvedDark}
              onDownloadCore={handleDownloadCore}
              onClearPrivacy={() =>
                runAction("privacy", async () => {
                  await api.clearLocalPrivacyData();
                  purityEpochRef.current += 1;
                  googleProbeEpochRef.current += 1;
                  pendingAutoPurityRef.current = false;
                  pendingGoogleProbeRef.current = false;
                  setPurityReports([]);
                  googleProbesRef.current = {};
                  setGoogleProbes({});
                  clearGoogleProbesCache();
                }, "已清理本地历史与痕迹")
              }
              onRelaunchAdmin={handleRelaunchAdmin}
              updateInfo={updateInfo}
              updateError={updateError}
              updatePhase={updatePhase}
              onCheckUpdate={handleCheckAppUpdate}
              onOpenReleaseUrl={(url) =>
                runAction("openUrl", async () => {
                  await api.openReleaseUrl(url);
                })
              }
              onInstallUpdate={handleInstallAppUpdate}
            />
          )}

          {toast && (
            <div
              role={toast.isError ? "alert" : "status"}
              className={`fixed bottom-5 right-5 max-w-[calc(100vw-2.5rem)] break-words px-4 py-2.5 rounded-xl text-[12px] font-medium z-50 ${
                toast.isError ? "shadow-lg border" : "swift-popover"
              }`}
              style={{
                backgroundColor: toast.isError ? "rgba(255, 59, 48, 0.94)" : undefined,
                color: toast.isError ? "#ffffff" : "var(--text-primary)",
                borderColor: toast.isError ? "rgba(255, 255, 255, 0.2)" : undefined,
              }}
            >
              {toast.text}
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

export default App;
