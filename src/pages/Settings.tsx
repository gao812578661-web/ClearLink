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
import type { AppSettings, AppUpdateInfo, CoreStatus, ThemeMode } from "../types";
import pkg from "../../package.json";

interface SettingsProps {
  settings: AppSettings | null;
  status: CoreStatus | null;
  busy: boolean;
  onSave: (next: AppSettings) => Promise<void>;
  onChangeTheme: (theme: ThemeMode) => void;
  onDownloadCore: () => Promise<void>;
  onClearPrivacy: () => Promise<void>;
  onRelaunchAdmin: () => Promise<void>;
  onCheckUpdate: () => Promise<AppUpdateInfo>;
  onOpenReleaseUrl: (url: string) => Promise<void>;
  onInstallUpdate: () => Promise<string>;
}

export const Settings: React.FC<SettingsProps> = ({
  settings,
  status,
  busy,
  onSave,
  onChangeTheme,
  onDownloadCore,
  onClearPrivacy,
  onRelaunchAdmin,
  onCheckUpdate,
  onOpenReleaseUrl,
  onInstallUpdate,
}) => {
  const [form, setForm] = useState<AppSettings | null>(settings);
  const [portInput, setPortInput] = useState<string>(settings ? String(settings.mixedPort) : "8080");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const prevSettingsRef = useRef<AppSettings | null>(settings);

  useEffect(() => {
    const prev = prevSettingsRef.current;
    prevSettingsRef.current = settings;
    if (!settings) {
      setForm(null);
      return;
    }
    if (
      prev &&
      prev.theme !== settings.theme &&
      (Object.keys(settings) as (keyof AppSettings)[]).every(
        (k) => k === "theme" || prev[k] === settings[k]
      )
    ) {
      setForm((cur) => (cur ? { ...cur, theme: settings.theme } : settings));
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

  return (
    <div className="p-6 h-full overflow-y-auto space-y-5">
      {/* Appearance */}
      <div className="mac-card p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[14px] font-semibold">外观与主题</div>
          <span className="text-[11px]" style={{ color: "var(--text-tertiary)" }}>
            点选即刻生效并自动保存
          </span>
        </div>
        <div className="mac-segmented grid grid-cols-3 max-w-md">
          {themes.map((t) => {
            const Icon = t.icon;
            const active = form.theme === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setForm((prev) => (prev ? { ...prev, theme: t.id } : prev));
                  onChangeTheme(t.id);
                }}
                className={`py-1.5 px-3 rounded-[7px] text-[12px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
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

      {/* Security & Privacy */}
      <div className="mac-card p-5 space-y-4">
        <div className="flex items-center gap-2 text-[14px] font-semibold">
          <Shield className="w-4 h-4 text-emerald-500" />
          安全可靠性与低内存策略（对标 Clash Verge）
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12px]">
          {[
            {
              key: "enableTun" as const,
              title: "开启 TUN 虚拟网卡模式（gVisor）",
              desc: "接管终端、游戏与全部软件流量（需管理员权限运行 Shadowrocket）",
            },
            {
              key: "autoCloseConnection" as const,
              title: "切换节点时自动断开旧连接",
              desc: "切节点后立即中断旧链路，防止长连接滞留在原节点",
            },
            {
              key: "enableDohFakeip" as const,
              title: "强制启用 DoH + Fake-IP 防 DNS 泄露",
              desc: "向运行时配置注入加密 DNS，防止域名解析明文暴露给本地运营商",
            },
            {
              key: "autoRestoreSysproxy" as const,
              title: "退出时自动还原系统代理",
              desc: "开启代理前备份原注册表配置，关闭或退出程序时恢复，避免断网",
            },
            {
              key: "destroyWindowOnClose" as const,
              title: "关闭窗口销毁 WebView 仅留托盘",
              desc: "极大幅降低后台内存占用，仅保留轻量 Rust 服务与代理内核",
            },
            {
              key: "disableDiskLogs" as const,
              title: "无痕隐私模式（禁用磁盘详细日志）",
              desc: "不将连接访问历史写入磁盘，最大程度减少本地痕迹留存",
            },
            {
              key: "autoLaunch" as const,
              title: "开机自动启动 Shadowrocket",
              desc: autoLaunchDesc,
            },
            {
              key: "silentStart" as const,
              title: "静默启动到系统托盘（自动拉起内核）",
              desc: "启动后不弹出主窗口，直接驻留托盘并按订阅启动内核",
            },
          ].map((item) => (
            <div
              key={item.key}
              className="p-3.5 rounded-xl flex items-center justify-between gap-3"
              style={{ backgroundColor: "var(--bg-subtle)" }}
            >
              <div>
                <div className="font-medium flex items-center gap-1.5 flex-wrap">
                  <span>{item.title}</span>
                  {item.key === "autoLaunch" && status?.autoLaunchMode === "task" && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-500 font-semibold">
                      计划任务 · 支持 TUN
                    </span>
                  )}
                  {item.key === "autoLaunch" && status?.autoLaunchMode === "registry" && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 font-semibold">
                      普通自启
                    </span>
                  )}
                </div>
                <div className="text-[11px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  {item.desc}
                </div>
              </div>
              <button
                type="button"
                onClick={() => toggle(item.key)}
                className={`w-10 h-5.5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
                  form[item.key] ? "bg-[#28cd41]" : "bg-zinc-400/50"
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform ${
                    form[item.key] ? "translate-x-4.5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <label className="space-y-1.5 text-[12px]">
            <span className="font-medium block">本地混合代理端口（Mixed Port）</span>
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
                const valid =
                  portInput.trim() !== "" &&
                  Number.isInteger(parsed) &&
                  parsed >= 1024 &&
                  parsed <= 65535
                    ? parsed
                    : 8080;
                setPortInput(String(valid));
                setForm((prev) => (prev ? { ...prev, mixedPort: valid } : prev));
              }}
              placeholder="1024 - 65535（默认 8080）"
              className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none font-mono"
              style={{ borderColor: "var(--border-strong)" }}
            />
          </label>

          <label className="space-y-1.5 text-[12px]">
            <span className="font-medium block">自定义 mihomo 内核路径（留空则使用内置管理目录）</span>
            <input
              type="text"
              value={form.customCorePath}
              onChange={(e) => setForm({ ...form, customCorePath: e.target.value })}
              placeholder="例如：C:\Tools\mihomo.exe"
              className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none font-mono"
              style={{ borderColor: "var(--border-strong)" }}
            />
          </label>
        </div>
      </div>

      {/* Professional IP Purity API Keys */}
      <div className="mac-card p-5 space-y-3">
        <div className="flex items-center gap-2 text-[14px] font-semibold">
          <KeyRound className="w-4 h-4 text-[#007aff]" />
          专业风控数据源 API Key（可选）
        </div>
        <p className="text-[12px]" style={{ color: "var(--text-secondary)" }}>
          默认已内置免 Key 公开多源检测。如需更高精准度的欺诈分值与黑名单核验，可填入个人 Key（仅保存在本机配置文件）。
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-[12px]">
          <label className="space-y-1.5">
            <span className="font-medium block">IPQualityScore (IPQS) Key</span>
            <input
              type="password"
              value={form.ipqsApiKey}
              onChange={(e) => setForm({ ...form, ipqsApiKey: e.target.value })}
              placeholder="留空则跳过"
              className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none font-mono"
              style={{ borderColor: "var(--border-strong)" }}
            />
          </label>
          <label className="space-y-1.5">
            <span className="font-medium block">AbuseIPDB API Key</span>
            <input
              type="password"
              value={form.abuseIpdbApiKey}
              onChange={(e) => setForm({ ...form, abuseIpdbApiKey: e.target.value })}
              placeholder="留空则跳过"
              className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none font-mono"
              style={{ borderColor: "var(--border-strong)" }}
            />
          </label>
        </div>
      </div>

      {/* App Version & Update */}
      <div className="mac-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#007aff]" />
              <h3 className="text-[14px] font-semibold">应用版本与更新</h3>
            </div>
            <p className="text-[11px] mt-0.5" style={{ color: "var(--text-tertiary)" }}>
              当前版本：v{updateInfo?.currentVersion ?? pkg.version} · 仅检查 GitHub 公开稳定版本
            </p>
          </div>
          <button
            type="button"
            disabled={busy || checkingUpdate || installingUpdate}
            onClick={async () => {
              setCheckingUpdate(true);
              setUpdateError(null);
              try {
                const res = await onCheckUpdate();
                setUpdateInfo(res);
              } catch (err) {
                setUpdateError(String(err));
              } finally {
                setCheckingUpdate(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium border cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate ? "animate-spin" : ""}`} />
            {checkingUpdate ? "正在检查..." : "检查更新"}
          </button>
        </div>

        {updateError && (
          <div className="text-[12px] px-3 py-2 rounded-xl bg-red-500/10 text-red-500">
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
              <div className="text-[12px] font-medium">
                {updateInfo.message}
                {updateInfo.publishedAt && (
                  <span className="ml-2 text-[11px] font-normal" style={{ color: "var(--text-tertiary)" }}>
                    发布于 {updateInfo.publishedAt.slice(0, 10)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={installingUpdate}
                  onClick={() => void onOpenReleaseUrl(updateInfo.releaseUrl)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer disabled:opacity-50"
                  style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
                >
                  <ExternalLink className="w-3 h-3" />
                  打开发布页
                </button>
                {updateInfo.hasUpdate && updateInfo.portableDownloadUrl && (
                  <button
                    type="button"
                    disabled={installingUpdate}
                    onClick={() => void onOpenReleaseUrl(updateInfo.portableDownloadUrl!)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer disabled:opacity-50"
                    style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
                  >
                    <Download className="w-3 h-3" />
                    下载便携版
                  </button>
                )}
                {updateInfo.hasUpdate && (
                  <button
                    type="button"
                    disabled={busy || installingUpdate}
                    onClick={async () => {
                      setInstallingUpdate(true);
                      setUpdateError(null);
                      try {
                        await onInstallUpdate();
                      } catch (err) {
                        setUpdateError(String(err));
                      } finally {
                        setInstallingUpdate(false);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-white bg-[#007aff] hover:brightness-110 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${installingUpdate ? "animate-spin" : ""}`} />
                    {installingUpdate ? "正在校验并升级..." : "一键升级"}
                  </button>
                )}
              </div>
            </div>

            {updateInfo.hasUpdate && updateInfo.notes && (
              <div
                className="text-[11px] leading-relaxed max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg p-2.5 border"
                style={{
                  color: "var(--text-secondary)",
                  borderColor: "var(--border-hairline)",
                  backgroundColor: "var(--bg-card)",
                }}
              >
                {updateInfo.notes}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={onDownloadCore}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium border cursor-pointer"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Download className="w-3.5 h-3.5" />
            {status?.coreInstalled ? "重新下载/更新 mihomo 内核" : "下载官方 mihomo 内核"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onClearPrivacy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium border text-red-500 cursor-pointer"
            style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            清理本地检测历史与痕迹
          </button>
          {!status?.isAdmin ? (
            <button
              type="button"
              disabled={busy}
              onClick={onRelaunchAdmin}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-[12px] font-medium border text-amber-500 cursor-pointer"
              style={{ backgroundColor: "var(--bg-card)", borderColor: "var(--border-hairline)" }}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              以管理员身份重启（启用 TUN）
            </button>
          ) : (
            <span className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-[12px] font-medium text-emerald-500 bg-emerald-500/10">
              <Shield className="w-3.5 h-3.5" />
              已获取管理员权限
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const parsed = Number(portInput);
            const validPort =
              portInput.trim() !== "" &&
              Number.isInteger(parsed) &&
              parsed >= 1024 &&
              parsed <= 65535
                ? parsed
                : 8080;
            const nextForm = { ...form, mixedPort: validPort };
            setPortInput(String(validPort));
            setForm(nextForm);
            void onSave(nextForm);
          }}
          className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl text-[12px] font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          保存设置并应用
        </button>
      </div>
    </div>
  );
};
