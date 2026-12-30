import React, { useEffect, useRef, useState } from "react";
import {
  Save,
  Download,
  Trash2,
  Shield,
  Moon,
  Sun,
  Monitor,
  KeyRound,
  ShieldAlert,
  RefreshCw,
  ExternalLink,
  Sparkles,
} from "lucide-react";
import type {
  AppSettings,
  AppUpdateInfo,
  CoreStatus,
  IconStyle,
  ThemeMode,
  TrayClickAction,
} from "../types";
import pkg from "../../package.json";
import iconMidnight from "../assets/icon-midnight.png";
import iconPorcelain from "../assets/icon-porcelain.png";
import iconCobalt from "../assets/icon-cobalt.png";

const Markdown = React.lazy(() => import("react-markdown"));

interface SettingsProps {
  settings: AppSettings | null;
  status: CoreStatus | null;
  busy: boolean;
  onSave: (next: AppSettings) => Promise<boolean>;
  onNotify: (text: string, isError?: boolean) => void;
  onChangeTheme: (theme: ThemeMode) => void;
  onChangeIconStyle: (iconStyle: IconStyle) => void;
  onChangeTrayClickAction: (action: TrayClickAction) => void;
  isDark: boolean;
  onDownloadCore: () => Promise<void>;
  onClearPrivacy: () => Promise<void>;
  onRelaunchAdmin: () => Promise<void>;
  updateInfo: AppUpdateInfo | null;
  updateError: string | null;
  updatePhase: "checking" | "installing" | "restarting" | null;
  onCheckUpdate: () => Promise<void>;
  onOpenReleaseUrl: (url: string) => Promise<void>;
  onInstallUpdate: () => Promise<void>;
}

export const Settings: React.FC<SettingsProps> = ({
  settings,
  status,
  busy,
  onSave,
  onNotify,
  onChangeTheme,
  onChangeIconStyle,
  onChangeTrayClickAction,
  isDark,
  onDownloadCore,
  onClearPrivacy,
  onRelaunchAdmin,
  updateInfo,
  updateError,
  updatePhase,
  onCheckUpdate,
  onOpenReleaseUrl,
  onInstallUpdate,
}) => {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [portInput, setPortInput] = useState<string>(settings ? String(settings.mixedPort) : "8080");
  const prevSettingsRef = useRef<AppSettings | null>(settings);
  const formRef = useRef<AppSettings | null>(form);
  formRef.current = form;
  const portInputRef = useRef<string>(portInput);
  portInputRef.current = portInput;
  const portableUrl = updateInfo?.portableDownloadUrl;

  useEffect(() => {
    const prev = prevSettingsRef.current;
    prevSettingsRef.current = settings;
    if (!settings) {
      setForm(null);
      return;
    }

    const cur = formRef.current;
    if (!cur) {
      setForm(settings);
      setPortInput(String(settings.mixedPort));
      return;
    }

    if (
      prev &&
      (Object.keys(settings) as (keyof AppSettings)[]).every(
        (k) =>
          k === "theme" ||
          k === "iconStyle" ||
          k === "trayClickAction" ||
          k === "destroyWindowOnClose" ||
          prev[k] === settings[k]
      )
    ) {
      setForm((c) =>
        c
          ? {
              ...c,
              theme: settings.theme,
              iconStyle: settings.iconStyle,
              trayClickAction: settings.trayClickAction,
              destroyWindowOnClose: settings.destroyWindowOnClose,
            }
          : settings
      );
      return;
    }

    const isDirty =
      portInputRef.current !== String(prev?.mixedPort ?? cur.mixedPort) ||
      (Object.keys(cur) as (keyof AppSettings)[]).some(
        (k) =>
          k !== "theme" &&
          k !== "iconStyle" &&
          k !== "trayClickAction" &&
          k !== "destroyWindowOnClose" &&
          cur[k] !== (prev?.[k] ?? settings[k])
      );
    if (isDirty) {
      setForm((c) =>
        c
          ? {
              ...c,
              theme: settings.theme,
              iconStyle: settings.iconStyle,
              trayClickAction: settings.trayClickAction,
              destroyWindowOnClose:
                prev && prev.destroyWindowOnClose !== settings.destroyWindowOnClose
                  ? settings.destroyWindowOnClose
                  : c.destroyWindowOnClose,
              enableTun:
                prev && prev.enableTun !== settings.enableTun ? settings.enableTun : c.enableTun,
            }
          : settings
      );
      return;
    }

    setForm(settings);
    setPortInput(String(settings.mixedPort));
  }, [settings]);

  if (!form) {
    return (
      <div className="p-6 text-[13px]" style={{ color: "var(--text-secondary)" }}>
        正在读取配置...
      </div>
    );
  }

  const toggle = (key: keyof AppSettings) => {
    setForm((prev) => (prev ? { ...prev, [key]: !prev[key] } : prev));
  };

  const autoLaunchDesc = (() => {
    if (status?.autoLaunchMode === "task") {
      return "已注册管理员计划任务，开机登录后无 UAC 弹窗直接启动并开启 TUN";
    }
    if (status?.autoLaunchMode === "registry") {
      return "当前为普通权限注册表自启（不支持开机 TUN）；需开机 TUN 请以管理员身份重启后保存";
    }
    if (form.enableTun && !status?.isAdmin) {
      return "勾选 TUN 时需以管理员身份运行后保存，才能注册高权限计划任务（开机无弹窗直进 TUN）";
    }
    return "登录 Windows 后自动运行并拉起代理内核（管理员权限下注册为高权限计划任务支持 TUN）";
  })();

  const themes: { id: ThemeMode; label: string; icon: React.FC<{ className?: string }> }[] = [
    { id: "system", label: "跟随系统", icon: Monitor },
    { id: "light", label: "浅色 macOS", icon: Sun },
    { id: "dark", label: "深色 macOS", icon: Moon },
  ];

  const iconOptions: { id: IconStyle; label: string; desc: string; src: string }[] = [
    {
      id: "auto",
      label: "跟随主题",
      desc: "浅色冰瓷 · 深色午夜",
      src: isDark ? iconMidnight : iconPorcelain,
    },
    {
      id: "porcelain",
      label: "冰瓷蓝紫",
      desc: "通透浅色玻璃",
      src: iconPorcelain,
    },
    {
      id: "midnight",
      label: "午夜极光",
      desc: "深邃暗黑玻璃",
      src: iconMidnight,
    },
    {
      id: "cobalt",
      label: "深钴玻璃",
      desc: "高对比原生质感",
      src: iconCobalt,
    },
  ];
  const currentIconStyle: IconStyle = form.iconStyle ?? "auto";

  const switchGroupMap = {
    network: {
      groupTitle: "网络接管与路由",
      items: [
        {
          key: "enableTun" as keyof AppSettings,
          title: "TUN 虚拟网卡（gVisor）",
          desc: "接管终端、游戏与全部软件流量（需管理员权限运行 Shadowrocket）",
        },
        {
          key: "bypassLan" as keyof AppSettings,
          title: "绕过局域网与内网",
          desc: "分流规则置顶 10/172.16/192.168/127/100.64 等私网直连（DIRECT），并在 TUN 模式下排除这些网段，防止内网 Web/SSH/UDP 被代理拦截",
        },
        {
          key: "autoCloseConnection" as keyof AppSettings,
          title: "切节点自动断开旧连接",
          desc: "切节点后立即中断旧链路，防止长连接滞留在原节点",
        },
        {
          key: "autoFallbackNode" as keyof AppSettings,
          title: "节点故障自动切换",
          desc: "后台巡检当前手动节点，连续 2 次超时后自动切回「自动选择」组或最快可用节点",
        },
        {
          key: "autoRestoreSysproxy" as keyof AppSettings,
          title: "退出自动还原系统代理",
          desc: "开启代理前备份原注册表配置，关闭或退出程序时恢复，避免断网",
        },
      ],
    },
    dns: {
      groupTitle: "DNS 与隐私保护",
      items: [
        {
          key: "enableDohFakeip" as keyof AppSettings,
          title: "DoH + Fake-IP 防泄露",
          desc: "保留订阅原有 DNS 分流与直连解析，并补充加密 DoH + Fake-IP 防 DNS 泄露",
        },
        {
          key: "useSystemHosts" as keyof AppSettings,
          title: "继承系统 Hosts 映射",
          desc: "开启后允许 mihomo DNS 解析读取系统 hosts 文件中的内网自定义域名",
        },
        {
          key: "disableDiskLogs" as keyof AppSettings,
          title: "无痕模式（禁用磁盘日志）",
          desc: "不将连接访问历史写入磁盘，最大程度减少本地痕迹留存",
        },
      ],
    },
    window: {
      groupTitle: "窗口与开机自启",
      items: [
        {
          key: "destroyWindowOnClose" as keyof AppSettings,
          title: "轻量模式（释放 WebView 内存）",
          desc: "关闭主窗口或收起 Mini 悬浮窗时彻底销毁 WebView 进程，后台仅保留轻量 Rust 服务与代理内核",
        },
        {
          key: "autoLaunch" as keyof AppSettings,
          title: "开机自动启动",
          desc: autoLaunchDesc,
        },
        {
          key: "silentStart" as keyof AppSettings,
          title: "静默启动到托盘",
          desc: "启动后不弹出主窗口，直接驻留托盘并按订阅启动内核",
        },
      ],
    },
  };

  const renderSwitchGroup = (group: {
    groupTitle: string;
    items: { key: keyof AppSettings; title: string; desc: string }[];
  }) => (
    <section key={group.groupTitle}>
      <div className="swift-section-label">{group.groupTitle}</div>
      <div className="swift-group">
        {group.groupTitle === "窗口与开机自启" && (
          <div
            title="选择点击系统托盘图标时弹出 Mini 悬浮窗或直接打开主控制台（点选即刻生效）"
            className="swift-row px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[12px]"
          >
            <div className="min-w-0">
              <div className="text-[13px] font-medium">托盘左键单击</div>
            </div>
            <div className="mac-segmented grid grid-cols-2 min-w-[196px]">
              {(
                [
                  { id: "mini", label: "Mini 悬浮窗" },
                  { id: "main", label: "主控制台" },
                ] as { id: TrayClickAction; label: string }[]
              ).map((opt) => {
                const active = (form.trayClickAction ?? "mini") === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setForm((prev) =>
                        prev ? { ...prev, trayClickAction: opt.id } : prev
                      );
                      onChangeTrayClickAction(opt.id);
                    }}
                    className={`py-1.5 px-3 rounded-[7px] text-[12px] font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                      active ? "mac-segmented-item-active" : ""
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {group.items.map((item) => (
          <div
            key={item.key}
            title={item.desc}
            className="swift-row px-4 py-3 flex items-center justify-between gap-4 text-[12px]"
          >
            <div className="min-w-0">
              <div className="font-medium flex items-center gap-1.5 flex-wrap text-[13px]">
                <span>{item.title}</span>
                {item.key === "enableTun" && !status?.isAdmin && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 font-semibold">
                    需管理员
                  </span>
                )}
                {item.key === "autoLaunch" && status?.autoLaunchMode === "task" && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-semibold">
                    计划任务
                  </span>
                )}
                {item.key === "autoLaunch" && status?.autoLaunchMode === "registry" && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 font-semibold">
                    普通自启
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(form[item.key])}
              data-checked={Boolean(form[item.key])}
              onClick={() => toggle(item.key)}
              className="swift-switch"
            >
              <span className="swift-switch-thumb" />
            </button>
          </div>
        ))}
      </div>
    </section>
  );

  return (
    <div className="p-6 h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto space-y-5">
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
          {/* Left Column */}
          <div className="space-y-5">
            {/* Appearance */}
            <section>
              <div className="swift-section-label">外观与主题</div>
              <div className="swift-group">
                <div
                  title="点选即刻生效并自动保存，支持跟随 Windows 深浅色切换"
                  className="swift-row p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="text-[13px] font-medium">显示模式</div>
                  <div className="mac-segmented grid grid-cols-3 min-w-[260px]">
                    {themes.map((t) => {
                      const Icon = t.icon;
                      const active = form.theme === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setForm((prev) => (prev ? { ...prev, theme: t.id } : prev));
                            onChangeTheme(t.id);
                          }}
                          className={`py-1.5 px-2.5 rounded-[7px] text-[12px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${
                            active ? "mac-segmented-item-active" : ""
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          {t.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  title="点选即刻同步侧栏、窗口及系统托盘图标；默认浅色使用「冰瓷蓝紫」、深色使用「午夜极光」"
                  className="swift-row p-4 space-y-3"
                >
                  <div className="text-[13px] font-medium">应用图标</div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {iconOptions.map((opt) => {
                      const active = currentIconStyle === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={busy}
                          title={opt.desc}
                          onClick={() => {
                            setForm((prev) => (prev ? { ...prev, iconStyle: opt.id } : prev));
                            onChangeIconStyle(opt.id);
                          }}
                          className="p-2.5 rounded-xl border text-left flex items-center gap-2.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                          style={{
                            backgroundColor: active ? "var(--accent-soft)" : "var(--bg-subtle)",
                            borderColor: active ? "var(--accent)" : "var(--border-hairline)",
                          }}
                        >
                          <img
                            src={opt.src}
                            alt={opt.label}
                            draggable={false}
                            className="w-9 h-9 rounded-[8px] object-contain shrink-0 select-none"
                          />
                          <div className="min-w-0">
                            <div
                              className="text-[12px] font-semibold truncate"
                              style={{ color: active ? "var(--accent)" : "var(--text-primary)" }}
                            >
                              {opt.label}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>

            {/* Window & Auto-launch */}
            {renderSwitchGroup(switchGroupMap.window)}

            {/* App Version & Update */}
            <section>
              <div className="swift-section-label">应用版本与更新</div>
              <div className="swift-group p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#007aff]" />
                      <h3 className="text-[13px] font-semibold">Shadowrocket Desktop</h3>
                    </div>
                    <p
                      title="仅检查 GitHub 公开稳定版本"
                      className="text-[11px] mt-0.5 font-mono tabular-nums"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      v{updateInfo?.currentVersion ?? pkg.version}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy || updatePhase !== null}
                    onClick={onCheckUpdate}
                    className="swift-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[9px] text-[12px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${updatePhase === "checking" ? "motion-safe:animate-spin" : ""}`} />
                    {updatePhase === "checking" ? "检查中…" : "检查更新"}
                  </button>
                </div>

                {updateError && (
                  <div role="alert" className="break-words text-[12px] px-3 py-2 rounded-xl bg-red-500/10 text-red-500">
                    {updateError}
                  </div>
                )}

                {updateInfo && (
                  <div
                    className="rounded-xl border p-3.5 space-y-2.5"
                    style={{
                      borderColor: updateInfo.hasUpdate ? "rgba(0, 122, 255, 0.35)" : "var(--border-hairline)",
                      backgroundColor: updateInfo.hasUpdate ? "rgba(0, 122, 255, 0.06)" : "transparent",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div role="status" className="text-[12px] font-medium">
                        {updateInfo.message}
                        {updateInfo.publishedAt && (
                          <span className="ml-2 text-[11px] font-normal font-mono" style={{ color: "var(--text-tertiary)" }}>
                            {updateInfo.publishedAt.slice(0, 10)}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={updatePhase !== null}
                          onClick={() => void onOpenReleaseUrl(updateInfo.releaseUrl)}
                          className="swift-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-[8px] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                        >
                          <ExternalLink className="w-3 h-3" />
                          发布页
                        </button>
                        {updateInfo.hasUpdate && portableUrl && (
                          <button
                            type="button"
                            disabled={updatePhase !== null}
                            onClick={() => void onOpenReleaseUrl(portableUrl)}
                            className="swift-btn inline-flex items-center gap-1 px-3 py-1.5 rounded-[8px] text-[11px] font-medium cursor-pointer disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            便携版
                          </button>
                        )}
                        {updateInfo.hasUpdate && (
                          <button
                            type="button"
                            disabled={busy || updatePhase !== null}
                            onClick={onInstallUpdate}
                            className="swift-btn-prominent inline-flex items-center gap-1 px-3 py-1.5 rounded-[8px] text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${updatePhase ? "motion-safe:animate-spin" : ""}`} />
                            {updatePhase === "installing" ? "下载校验中…" : updatePhase === "restarting" ? "重启中…" : "一键升级"}
                          </button>
                        )}
                      </div>
                    </div>

                    {updateInfo.hasUpdate && !portableUrl && (
                      <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        无下载直链，请前往发布页下载。
                      </p>
                    )}

                    {updateInfo.hasUpdate && updateInfo.notes && (
                      <div className="release-notes max-h-56 overflow-auto rounded-lg p-3 border" tabIndex={0} aria-label="版本说明" role="region">
                        <React.Suspense fallback={<p role="status">加载中…</p>}>
                          <Markdown skipHtml disallowedElements={["a", "img"]} unwrapDisallowed>
                            {updateInfo.notes}
                          </Markdown>
                        </React.Suspense>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Right Column */}
          <div className="space-y-5">
            {renderSwitchGroup(switchGroupMap.network)}
            {renderSwitchGroup(switchGroupMap.dns)}

            {/* Network Port & Core Path */}
            <section>
              <div className="swift-section-label">端口与内核路径</div>
              <div className="swift-group p-4 grid grid-cols-1 md:grid-cols-2 gap-3.5 text-[12px]">
                <label className="space-y-1.5">
                  <span className="font-medium block">混合代理端口</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={portInput}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/[^\d]/g, "");
                      setPortInput(raw);
                    }}
                    onBlur={() => {
                      const parsed = Number(portInput);
                      if (
                        portInput.trim() !== "" &&
                        Number.isInteger(parsed) &&
                        parsed >= 1024 &&
                        parsed <= 65535
                      ) {
                        setPortInput(String(parsed));
                        setForm((prev) => (prev ? { ...prev, mixedPort: parsed } : prev));
                      }
                    }}
                    placeholder="1024 - 65535"
                    className="w-full px-3 py-2 rounded-[9px] border bg-transparent outline-none font-mono tabular-nums"
                    style={{ borderColor: "var(--border-strong)" }}
                  />
                </label>

                <label className="space-y-1.5" title="留空则使用内置管理目录">
                  <span className="font-medium block">内核路径（可选）</span>
                  <input
                    type="text"
                    value={form.customCorePath}
                    onChange={(e) => setForm({ ...form, customCorePath: e.target.value })}
                    placeholder="留空使用内置目录"
                    className="w-full px-3 py-2 rounded-[9px] border bg-transparent outline-none font-mono"
                    style={{ borderColor: "var(--border-strong)" }}
                  />
                </label>
              </div>
            </section>

            {/* Professional IP Purity API Keys */}
            <section>
              <div className="swift-section-label">专业风控数据源 API KEY（可选）</div>
              <div
                title="默认已内置免 Key 公开多源检测；个人 Key 仅保存在本机配置文件"
                className="swift-group p-4 space-y-3"
              >
                <div className="flex items-center gap-2 text-[13px] font-semibold">
                  <KeyRound className="w-4 h-4 text-[#007aff]" />
                  IPQS / AbuseIPDB 密钥
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 text-[12px]">
                  <label className="space-y-1.5">
                    <span className="font-medium block">IPQS Key</span>
                    <input
                      type="password"
                      value={form.ipqsApiKey}
                      onChange={(e) => setForm({ ...form, ipqsApiKey: e.target.value })}
                      placeholder="留空跳过"
                      className="w-full px-3 py-2 rounded-[9px] border bg-transparent outline-none font-mono"
                      style={{ borderColor: "var(--border-strong)" }}
                    />
                  </label>
                  <label className="space-y-1.5">
                    <span className="font-medium block">AbuseIPDB Key</span>
                    <input
                      type="password"
                      value={form.abuseIpdbApiKey}
                      onChange={(e) => setForm({ ...form, abuseIpdbApiKey: e.target.value })}
                      placeholder="留空跳过"
                      className="w-full px-3 py-2 rounded-[9px] border bg-transparent outline-none font-mono"
                      style={{ borderColor: "var(--border-strong)" }}
                    />
                  </label>
                </div>
              </div>
            </section>
          </div>
        </div>

        {/* Actions Footer */}
        <div
          className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t pb-4"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={onDownloadCore}
              title={status?.coreInstalled ? "重新下载/更新官方 mihomo 内核" : "下载官方 mihomo 内核"}
              className="swift-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[9px] text-[12px] font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              {status?.coreInstalled ? "更新内核" : "下载内核"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onClearPrivacy}
              title="清理本地检测历史与痕迹"
              className="swift-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[9px] text-[12px] font-medium text-red-500 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              清理历史
            </button>
            {!status?.isAdmin ? (
              <button
                type="button"
                disabled={busy}
                onClick={onRelaunchAdmin}
                title="以管理员身份重启以启用 TUN"
                className="swift-btn inline-flex items-center gap-1.5 px-3.5 py-2 rounded-[9px] text-[12px] font-medium text-amber-500 cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                管理员重启
              </button>
            ) : (
              <span className="inline-flex items-center gap-1 px-3 py-2 rounded-[9px] text-[12px] font-medium text-emerald-500 bg-emerald-500/10">
                <Shield className="w-3.5 h-3.5" />
                已获管理员权限
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const parsed = Number(portInput);
              if (
                portInput.trim() === "" ||
                !Number.isInteger(parsed) ||
                parsed < 1024 ||
                parsed > 65535
              ) {
                onNotify("本地混合代理端口必须在 1024 ~ 65535 之间", true);
                return;
              }
              const nextForm = { ...form, mixedPort: parsed };
              setPortInput(String(parsed));
              setForm(nextForm);
              const ok = await onSave(nextForm);
              if (ok) {
                prevSettingsRef.current = nextForm;
                formRef.current = nextForm;
                portInputRef.current = String(parsed);
              }
            }}
            className="swift-btn-prominent inline-flex items-center gap-1.5 px-5 py-2 rounded-[9px] text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            保存并应用
          </button>
        </div>
      </div>
    </div>
  );
};
