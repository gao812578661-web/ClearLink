import React, { useEffect, useState } from "react";
import {
  FileCode2,
  Plus,
  RefreshCw,
  CheckCircle2,
  Trash2,
  Sparkles,
  Link2,
  FileText,
  FileEdit,
  FolderOpen,
  Copy,
  Pencil,
  MoreHorizontal,
  X,
  Save,
  Clock,
} from "lucide-react";
import type { CoreStatus, ProfileItem } from "../types";
import { MacSelect } from "../components/MacSelect";
import { formatBytes, formatExpire, formatTime } from "../utils/format";

interface ProfilesProps {
  profiles: ProfileItem[];
  status: CoreStatus | null;
  busy: boolean;
  refreshingProfileId: string | null;
  onImportRemote: (name: string, url: string, intervalHours: number) => Promise<boolean>;
  onImportLocal: (name: string, yaml: string) => Promise<boolean>;
  onCreateSample: () => Promise<boolean | void>;
  onRefresh: (id: string) => Promise<boolean | void>;
  onSetInterval: (id: string, intervalHours: number) => Promise<boolean>;
  onActivate: (id: string) => Promise<boolean | void>;
  onDelete: (id: string) => Promise<boolean | void>;
  onReadContent: (id: string) => Promise<string>;
  onSaveContent: (id: string, yamlContent: string) => Promise<boolean>;
  onRename: (id: string, newName: string) => Promise<boolean>;
  onUpdateUrl: (id: string, newUrl: string, refreshNow: boolean) => Promise<boolean>;
  onOpenFolder: (id: string) => Promise<boolean | void>;
  onNotify: (text: string, isError?: boolean) => void;
}

const INTERVAL_PRESETS = [
  { hours: 0, label: "手动更新" },
  { hours: 6, label: "每 6 小时" },
  { hours: 12, label: "每 12 小时" },
  { hours: 24, label: "每 24 小时" },
  { hours: 72, label: "每 3 天" },
  { hours: 168, label: "每 7 天" },
];

export const Profiles: React.FC<ProfilesProps> = ({
  profiles,
  status,
  busy,
  refreshingProfileId,
  onImportRemote,
  onImportLocal,
  onCreateSample,
  onRefresh,
  onSetInterval,
  onActivate,
  onDelete,
  onReadContent,
  onSaveContent,
  onRename,
  onUpdateUrl,
  onOpenFolder,
  onNotify,
}) => {
  const [tab, setTab] = useState<"remote" | "local">("remote");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [importInterval, setImportInterval] = useState(24);
  const [yamlText, setYamlText] = useState("");
  const [dragOver, setDragOver] = useState(false);

  // Context Menu State
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    profile: ProfileItem;
  } | null>(null);

  // Editor Modal State
  const [editorTarget, setEditorTarget] = useState<{
    profile: ProfileItem;
    content: string;
  } | null>(null);

  // Rename Modal State
  const [renameTarget, setRenameTarget] = useState<{
    profile: ProfileItem;
    newName: string;
  } | null>(null);

  // Edit URL Modal State
  const [urlTarget, setUrlTarget] = useState<{
    profile: ProfileItem;
    newUrl: string;
    refreshNow: boolean;
  } | null>(null);

  // Schedule Modal State
  const [intervalTarget, setIntervalTarget] = useState<{
    profile: ProfileItem;
    hours: number;
  } | null>(null);
  const [savingInterval, setSavingInterval] = useState(false);
  const [savingRename, setSavingRename] = useState(false);

  useEffect(() => {
    const closeMenu = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCtxMenu(null);
      }
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const openContextMenu = (e: React.MouseEvent, profile: ProfileItem) => {
    e.preventDefault();
    e.stopPropagation();
    const menuW = 210;
    const menuH = 340;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setCtxMenu({ x: Math.max(8, x), y: Math.max(8, y), profile });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab === "remote") {
      if (!url.trim()) return;
      const ok = await onImportRemote(name.trim() || "远程订阅", url.trim(), importInterval);
      if (ok) {
        setName("");
        setUrl("");
      }
    } else {
      if (!yamlText.trim()) return;
      const ok = await onImportLocal(name.trim() || "本地配置", yamlText);
      if (ok) {
        setName("");
        setYamlText("");
      }
    }
  };

  const handleOpenEditor = async (p: ProfileItem) => {
    try {
      const content = await onReadContent(p.id);
      setEditorTarget({ profile: p, content });
    } catch (err) {
      onNotify(String(err), true);
    }
  };

  const handleCopyUrl = async (p: ProfileItem) => {
    if (!p.url) return;
    try {
      await navigator.clipboard.writeText(p.url);
      onNotify("订阅链接已复制到剪贴板");
    } catch {
      onNotify("复制失败，请手动查看", true);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLFormElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (!/\.ya?ml$/i.test(file.name)) {
      onNotify("仅支持拖入 .yaml 或 .yml 订阅配置文件", true);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      onNotify("YAML 文件超过 5 MB 大小限制", true);
      return;
    }
    try {
      const text = await file.text();
      if (!text.trim()) {
        onNotify("拖入的 YAML 文件内容为空", true);
        return;
      }
      setTab("local");
      setName(file.name.replace(/\.ya?ml$/i, ""));
      setYamlText(text);
      onNotify(`已载入「${file.name}」，点击「导入并校验」保存`);
    } catch (err) {
      onNotify(`读取拖入文件失败: ${String(err)}`, true);
    }
  };

  return (
    <div className="p-6 h-full overflow-y-auto space-y-5 relative">
      {/* Import Card */}
      <form
        onSubmit={handleSubmit}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={`mac-card p-5 space-y-4 transition-colors ${
          dragOver ? "ring-2 ring-[#007aff]/70 bg-[#007aff]/5" : ""
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileCode2 className="w-4.5 h-4.5 text-[#007aff]" />
            <span className="text-[15px] font-semibold">导入 Clash / mihomo 订阅配置</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="mac-segmented flex">
              <button
                type="button"
                onClick={() => setTab("remote")}
                className={`px-3 py-1 text-[12px] font-medium rounded-[7px] cursor-pointer flex items-center gap-1.5 ${
                  tab === "remote" ? "mac-segmented-item-active" : ""
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                远程订阅链接
              </button>
              <button
                type="button"
                onClick={() => setTab("local")}
                className={`px-3 py-1 text-[12px] font-medium rounded-[7px] cursor-pointer flex items-center gap-1.5 ${
                  tab === "local" ? "mac-segmented-item-active" : ""
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                本地 YAML 导入
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onCreateSample}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer hover:opacity-80"
              style={{ borderColor: "var(--border-hairline)", color: "var(--text-secondary)" }}
            >
              <Sparkles className="w-3 h-3 text-amber-500" />
              生成安全直连示例
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="配置名称（如：主力机场）"
            className="px-3 py-2 rounded-xl border text-[12px] bg-transparent outline-none"
            style={{ borderColor: "var(--border-strong)" }}
          />
          {tab === "remote" ? (
            <>
              <input
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="粘贴 Clash 订阅 URL (https://...)"
                className="md:col-span-2 px-3 py-2 rounded-xl border text-[12px] bg-transparent outline-none font-mono"
                style={{ borderColor: "var(--border-strong)" }}
              />
              <MacSelect
                ariaLabel="自动更新间隔"
                title="自动更新间隔"
                value={String(importInterval)}
                onChange={(v) => setImportInterval(Number(v))}
                options={INTERVAL_PRESETS.map((opt) => ({
                  value: String(opt.hours),
                  label: `自动更新：${opt.label}`,
                }))}
                className="px-3 py-2"
                triggerStyle={{
                  backgroundColor: "var(--bg-card)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </>
          ) : (
            <div className="md:col-span-3 text-[12px] flex items-center" style={{ color: "var(--text-secondary)" }}>
              在下方粘贴完整的 Clash YAML 配置内容，或直接将 .yaml / .yml 文件拖入此卡片（保存前自动校验）
            </div>
          )}
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-[12px] font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {busy ? "校验导入中..." : "导入并校验"}
          </button>
        </div>

        {tab === "local" && (
          <textarea
            value={yamlText}
            onChange={(e) => setYamlText(e.target.value)}
            rows={5}
            placeholder="proxies:&#10;  - name: ..."
            className="w-full p-3 rounded-xl border text-[12px] font-mono bg-transparent outline-none"
            style={{ borderColor: "var(--border-strong)" }}
          />
        )}
      </form>

      {/* Hint */}
      <div className="text-[11px] px-1" style={{ color: "var(--text-tertiary)" }}>
        提示：左键点击卡片切换配置，<strong>右键点击卡片</strong>可打开完整操作菜单；也支持将本地 <code>.yaml</code> / <code>.yml</code> 文件直接拖入上方导入区。
      </div>

      {/* Profile List */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {profiles.length === 0 ? (
          <div className="mac-card p-8 md:col-span-2 text-center text-[13px]" style={{ color: "var(--text-secondary)" }}>
            尚未导入任何订阅配置。你可以粘贴 Clash 订阅 URL，或先点击上方「生成安全直连示例」。
          </div>
        ) : (
          profiles.map((p) => {
            const active = status?.activeProfileId === p.id;
            return (
              <div
                key={p.id}
                onClick={() => !busy && onActivate(p.id)}
                onContextMenu={(e) => openContextMenu(e, p)}
                className="mac-card p-4 cursor-pointer transition-all flex flex-col justify-between gap-3"
                style={{
                  borderColor: active ? "var(--accent)" : "var(--border-hairline)",
                  backgroundColor: active ? "var(--accent-soft)" : "var(--bg-card)",
                }}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[14px] font-semibold truncate">{p.name}</span>
                      {active && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#007aff] text-white shrink-0">
                          <CheckCircle2 className="w-3 h-3" /> 使用中
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] mt-1 truncate font-mono" style={{ color: "var(--text-tertiary)" }}>
                      {p.sourceType === "remote" ? p.url : "本地 YAML 配置"}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    {p.sourceType === "remote" && (() => {
                      const isRefreshing = refreshingProfileId === p.id;
                      return (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onRefresh(p.id)}
                          title={isRefreshing ? "正在更新订阅..." : "更新远程订阅"}
                          className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 cursor-pointer"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin text-[#007aff]" : ""}`}
                          />
                        </button>
                      );
                    })()}
                    <button
                      type="button"
                      onClick={(e) => openContextMenu(e, p)}
                      title="更多操作（也可直接右键卡片）"
                      className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {p.subscriptionInfo && p.subscriptionInfo.total > 0 && (() => {
                  const used = p.subscriptionInfo.upload + p.subscriptionInfo.download;
                  const total = p.subscriptionInfo.total;
                  const pct = Math.min(100, (used / total) * 100);
                  const barColor =
                    pct >= 90 ? "#ff3b30" : pct >= 75 ? "#ff9500" : "#28cd41";
                  const exp = formatExpire(p.subscriptionInfo.expire);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
                        <span>
                          已用 {formatBytes(used)} / {formatBytes(total)}
                        </span>
                        <span style={{ color: exp.expired ? "var(--danger)" : "var(--text-tertiary)" }}>
                          到期：{exp.text}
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
                    </div>
                  );
                })()}

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  <span>节点数：{p.nodeCount} · 大小：{formatBytes(p.fileSize)}</span>
                  <div className="flex items-center gap-2">
                    {p.sourceType === "remote" && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium"
                        style={{
                          backgroundColor:
                            (p.updateIntervalHours ?? 0) > 0
                              ? "rgba(40, 205, 65, 0.14)"
                              : "var(--bg-subtle)",
                          color:
                            (p.updateIntervalHours ?? 0) > 0
                              ? "#28cd41"
                              : "var(--text-tertiary)",
                        }}
                      >
                        <Clock className="w-2.5 h-2.5" />
                        {(p.updateIntervalHours ?? 0) > 0
                          ? `每 ${p.updateIntervalHours}h 自动更新`
                          : "手动更新"}
                      </span>
                    )}
                    <span>更新：{formatTime(p.updatedAt)}</span>
                  </div>
                </div>
                {p.lastError && (
                  <div className="text-[11px] text-red-500">{p.lastError}</div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Clash Verge Style Context Menu */}
      {ctxMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-48 py-1.5 rounded-xl border shadow-xl backdrop-blur-xl text-[12px]"
          style={{
            left: `${ctxMenu.x}px`,
            top: `${ctxMenu.y}px`,
            backgroundColor: "var(--bg-card)",
            borderColor: "var(--border-strong)",
          }}
        >
          <button
            type="button"
            disabled={busy || Boolean(refreshingProfileId)}
            onClick={() => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              onActivate(id);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-[#0a84ff]" />
            设为使用中
          </button>

          {ctxMenu.profile.sourceType === "remote" && (
            <>
              <button
                type="button"
                disabled={busy || Boolean(refreshingProfileId)}
                onClick={() => {
                  const id = ctxMenu.profile.id;
                  setCtxMenu(null);
                  onRefresh(id);
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                立即更新订阅
              </button>
              <button
                type="button"
                onClick={() => {
                  const p = ctxMenu.profile;
                  setCtxMenu(null);
                  setIntervalTarget({ profile: p, hours: p.updateIntervalHours ?? 0 });
                }}
                className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                设置自动更新时间
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => {
              const p = ctxMenu.profile;
              setCtxMenu(null);
              handleOpenEditor(p);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <FileEdit className="w-3.5 h-3.5" />
            编辑 YAML 文件
          </button>

          <button
            type="button"
            onClick={() => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              onOpenFolder(id);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            打开所在目录
          </button>

          <button
            type="button"
            onClick={() => {
              const p = ctxMenu.profile;
              setCtxMenu(null);
              setUrlTarget({
                profile: p,
                newUrl: p.url ?? "",
                refreshNow: true,
              });
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Link2 className="w-3.5 h-3.5" />
            修改订阅链接
          </button>

          {ctxMenu.profile.sourceType === "remote" && ctxMenu.profile.url && (
            <button
              type="button"
              onClick={() => {
                const p = ctxMenu.profile;
                setCtxMenu(null);
                handleCopyUrl(p);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              复制订阅链接
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const p = ctxMenu.profile;
              setCtxMenu(null);
              setRenameTarget({ profile: p, newName: p.name });
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
          >
            <Pencil className="w-3.5 h-3.5" />
            重命名
          </button>

          <div className="my-1 border-t" style={{ borderColor: "var(--border-hairline)" }} />

          <button
            type="button"
            disabled={busy || Boolean(refreshingProfileId)}
            onClick={() => {
              const id = ctxMenu.profile.id;
              setCtxMenu(null);
              onDelete(id);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 text-red-500 hover:bg-red-500/10 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            删除配置
          </button>
        </div>
      )}

      {/* YAML Editor Modal */}
      {editorTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-6">
          <div
            className="mac-card w-full max-w-4xl h-[80vh] flex flex-col overflow-hidden"
            style={{ borderColor: "var(--border-strong)" }}
          >
            <div
              className="px-4 py-3 border-b flex items-center justify-between"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="text-[13px] font-semibold">
                编辑配置：{editorTarget.profile.name}
              </div>
              <button
                type="button"
                onClick={() => setEditorTarget(null)}
                className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <textarea
              value={editorTarget.content}
              onChange={(e) =>
                setEditorTarget((prev) => (prev ? { ...prev, content: e.target.value } : null))
              }
              spellCheck={false}
              className="flex-1 w-full p-4 bg-transparent outline-none font-mono text-[12px] leading-relaxed resize-none selectable"
            />
            <div
              className="px-4 py-3 border-t flex items-center justify-between text-[12px]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <span style={{ color: "var(--text-tertiary)" }}>
                保存时将自动做 YAML 校验；若是当前激活配置且内核运行中，会自动平滑重载。
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorTarget(null)}
                  className="px-3.5 py-1.5 rounded-xl border cursor-pointer"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    const t = editorTarget;
                    const ok = await onSaveContent(t.profile.id, t.content);
                    if (ok) {
                      setEditorTarget(null);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  保存配置
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Subscription URL Modal */}
      {urlTarget && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const t = urlTarget;
              if (!t.newUrl.trim()) return;
              const ok = await onUpdateUrl(t.profile.id, t.newUrl.trim(), t.refreshNow);
              if (ok) setUrlTarget(null);
            }}
            className="mac-card w-full max-w-lg p-5 space-y-4"
            style={{ borderColor: "var(--border-strong)" }}
          >
            <div>
              <div className="text-[14px] font-semibold flex items-center gap-2">
                <Link2 className="w-4 h-4 text-[#007aff]" />
                修改订阅链接
              </div>
              <div className="text-[12px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                配置：{urlTarget.profile.name}
              </div>
            </div>
            <input
              type="url"
              autoFocus
              required
              placeholder="输入新的 Clash 订阅地址 (https://...)"
              value={urlTarget.newUrl}
              onChange={(e) =>
                setUrlTarget((prev) => (prev ? { ...prev, newUrl: e.target.value } : null))
              }
              className="w-full px-3 py-2 rounded-xl border text-[12px] font-mono bg-transparent outline-none"
              style={{ borderColor: "var(--border-strong)" }}
            />
            <label className="flex items-center gap-2 text-[12px] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={urlTarget.refreshNow}
                onChange={(e) =>
                  setUrlTarget((prev) => (prev ? { ...prev, refreshNow: e.target.checked } : null))
                }
                className="rounded accent-[#007aff]"
              />
              <span style={{ color: "var(--text-secondary)" }}>
                保存后立即拉取并校验新订阅（失败不会覆盖原有效配置）
              </span>
            </label>
            <div className="flex justify-end gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => setUrlTarget(null)}
                className="px-3.5 py-1.5 rounded-xl border cursor-pointer"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-1.5 rounded-xl font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {busy ? "处理中..." : urlTarget.refreshNow ? "保存并更新" : "仅保存链接"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingRename) return;
              const t = renameTarget;
              if (!t.newName.trim()) return;
              setSavingRename(true);
              try {
                const ok = await onRename(t.profile.id, t.newName.trim());
                if (ok) setRenameTarget(null);
              } finally {
                setSavingRename(false);
              }
            }}
            className="mac-card w-full max-w-sm p-5 space-y-4"
            style={{ borderColor: "var(--border-strong)" }}
          >
            <div className="text-[14px] font-semibold">重命名订阅配置</div>
            <input
              type="text"
              autoFocus
              value={renameTarget.newName}
              onChange={(e) =>
                setRenameTarget((prev) => (prev ? { ...prev, newName: e.target.value } : null))
              }
              className="w-full px-3 py-2 rounded-xl border text-[13px] bg-transparent outline-none"
              style={{ borderColor: "var(--border-strong)" }}
            />
            <div className="flex justify-end gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="px-3.5 py-1.5 rounded-xl border cursor-pointer"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingRename}
                className="px-4 py-1.5 rounded-xl font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {savingRename ? "保存中..." : "确认保存"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Auto Update Interval Modal */}
      {intervalTarget && (
        <div className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (savingInterval) return;
              const t = intervalTarget;
              const hours = Math.max(0, Math.min(8760, Math.round(t.hours)));
              setSavingInterval(true);
              try {
                const ok = await onSetInterval(t.profile.id, hours);
                if (ok) setIntervalTarget(null);
              } finally {
                setSavingInterval(false);
              }
            }}
            className="mac-card w-full max-w-md p-5 space-y-4"
            style={{ borderColor: "var(--border-strong)" }}
          >
            <div>
              <div className="text-[14px] font-semibold flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#007aff]" />
                设置自动更新时间
              </div>
              <div className="text-[12px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
                订阅：{intervalTarget.profile.name}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {INTERVAL_PRESETS.map((opt) => {
                const active = intervalTarget.hours === opt.hours;
                return (
                  <button
                    key={opt.hours}
                    type="button"
                    onClick={() =>
                      setIntervalTarget((prev) => (prev ? { ...prev, hours: opt.hours } : null))
                    }
                    className="py-2 px-2.5 rounded-xl border text-[12px] font-medium cursor-pointer transition-all"
                    style={{
                      backgroundColor: active ? "var(--accent-soft)" : "var(--bg-subtle)",
                      borderColor: active ? "var(--accent)" : "var(--border-hairline)",
                      color: active ? "var(--accent)" : "var(--text-primary)",
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <label className="block space-y-1.5 text-[12px]">
              <span style={{ color: "var(--text-secondary)" }}>
                自定义更新周期（小时，填 0 表示关闭自动更新）：
              </span>
              <input
                type="number"
                min={0}
                max={8760}
                value={intervalTarget.hours}
                onChange={(e) =>
                  setIntervalTarget((prev) =>
                    prev ? { ...prev, hours: Number(e.target.value) || 0 } : null
                  )
                }
                className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none font-mono"
                style={{ borderColor: "var(--border-strong)" }}
              />
            </label>

            <div className="flex justify-end gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => setIntervalTarget(null)}
                className="px-3.5 py-1.5 rounded-xl border cursor-pointer"
                style={{ borderColor: "var(--border-hairline)" }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingInterval}
                className="px-4 py-1.5 rounded-xl font-semibold text-white bg-[#007aff] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                {savingInterval ? "保存中..." : "保存计划"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
