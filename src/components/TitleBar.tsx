import React from "react";
import { ShieldCheck, ShieldAlert, RefreshCw } from "lucide-react";
import { winStartDragging, winToggleMaximize } from "../api/tauri";
import type { CoreStatus, PurityReport } from "../types";
import { gradeLabel, scoreColor } from "../utils/format";

interface TitleBarProps {
  title: string;
  subtitle?: string;
  status: CoreStatus | null;
  latestPurity: PurityReport | null;
  checkingPurity: boolean;
  onOpenPurity: () => void;
  onQuickPurityCheck: () => void;
}

export const TitleBar: React.FC<TitleBarProps> = ({
  title,
  subtitle,
  status,
  latestPurity,
  checkingPurity,
  onOpenPurity,
  onQuickPurityCheck,
}) => {
  const handleMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.buttons === 1) {
      winStartDragging().catch(() => {});
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    winToggleMaximize().catch(() => {});
  };

  return (
    <header
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className="h-[52px] shrink-0 swift-toolbar flex items-center justify-between gap-3 px-5 overflow-hidden select-none"
    >
      <div className="flex items-baseline gap-2.5 min-w-0 pointer-events-none">
        <h1 className="text-[15px] font-semibold tracking-tight shrink-0" style={{ color: "var(--text-primary)" }}>
          {title}
        </h1>
        {subtitle && (
          <span className="hidden 2xl:inline truncate text-[12px]" style={{ color: "var(--text-secondary)" }}>
            {subtitle}
          </span>
        )}
      </div>

      {/* Security, IP Purity & Core Status Capsules */}
      <div className="flex items-center justify-end gap-1.5 min-w-0 overflow-hidden whitespace-nowrap">
        {latestPurity && (
          latestPurity.googleGemini ? (
            <button
              type="button"
              onClick={onOpenPurity}
              title={
                checkingPurity
                  ? "正在更新 Google / Gemini 与 IP 纯净度评分..."
                  : `Google 账号：${latestPurity.googleGemini.accountAdvice} · Gemini：${latestPurity.googleGemini.geminiNote}`
              }
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${checkingPurity ? "animate-pulse" : ""}`}
                style={{ backgroundColor: scoreColor(latestPurity.googleGemini.score) }}
              />
              <span>Google/Gemini {latestPurity.googleGemini.score}</span>
              <span
                className="hidden xl:inline px-1.5 py-0 rounded-full text-[10px] font-semibold"
                style={{
                  backgroundColor: gradeLabel(latestPurity.googleGemini.grade).bg,
                  color: gradeLabel(latestPurity.googleGemini.grade).color,
                }}
              >
                {gradeLabel(latestPurity.googleGemini.grade).text}
              </span>
              {checkingPurity && (
                <RefreshCw className="w-2.5 h-2.5 animate-spin opacity-70 shrink-0" />
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={onQuickPurityCheck}
              disabled={checkingPurity}
              title="当前为旧版历史记录，点击立即检测生成 Google / Gemini 专项评分"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium hover:opacity-85 disabled:opacity-45 cursor-pointer shrink-0"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <span className="w-2 h-2 rounded-full bg-zinc-400 shrink-0" />
              <span>Google/Gemini 待检</span>
            </button>
          )
        )}

        {latestPurity ? (
          <div
            className="inline-flex items-center rounded-full border text-[11px] font-medium overflow-hidden shrink-0"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
            }}
          >
            <button
              type="button"
              onClick={onOpenPurity}
              title={`出口 ${latestPurity.exitIp} · ${latestPurity.country} ${latestPurity.city} · ${latestPurity.ipType}（点击查看完整风控报告）`}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: scoreColor(latestPurity.score) }}
              />
              <span>纯净度 {latestPurity.score}</span>
              <span
                className="hidden xl:inline px-1.5 py-0 rounded-full text-[10px] font-semibold"
                style={{
                  backgroundColor: gradeLabel(latestPurity.grade).bg,
                  color: gradeLabel(latestPurity.grade).color,
                }}
              >
                {gradeLabel(latestPurity.grade).text}
              </span>
            </button>
            <button
              type="button"
              onClick={onQuickPurityCheck}
              disabled={checkingPurity}
              title="立即重新检测出口 IP 纯净度"
              className="px-1.5 py-0.5 border-l hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-45 cursor-pointer"
              style={{ borderColor: "var(--border-hairline)", color: "var(--accent)" }}
            >
              <RefreshCw className={`w-3 h-3 ${checkingPurity ? "animate-spin" : ""}`} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={onQuickPurityCheck}
            disabled={checkingPurity}
            title="一键检测当前出口 IP 纯净度"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium hover:opacity-85 disabled:opacity-45 cursor-pointer shrink-0"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-hairline)",
              color: "var(--accent)",
            }}
          >
            <RefreshCw className={`w-3 h-3 ${checkingPurity ? "animate-spin" : ""}`} />
            {checkingPurity ? "体检中..." : "IP 纯净度 · 体检"}
          </button>
        )}

        {status?.dohEnabled && (
          <span
            className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium pointer-events-none shrink-0"
            style={{
              backgroundColor: "var(--bg-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <ShieldCheck className="w-3 h-3 text-emerald-500" />
            DoH 防泄露
          </span>
        )}
        <span
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium pointer-events-none shrink-0"
          style={{
            backgroundColor: status?.running ? "rgba(40, 205, 65, 0.12)" : "var(--bg-subtle)",
            color: status?.running ? "var(--success)" : "var(--text-secondary)",
          }}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              status?.running ? "bg-emerald-500 animate-pulse" : "bg-zinc-400"
            }`}
          />
          {status?.running ? (
            <>
              <span className="hidden lg:inline">{`内核运行中 · 端口 ${status.mixedPort}`}</span>
              <span className="lg:hidden">{`运行中 · ${status.mixedPort}`}</span>
            </>
          ) : status?.coreInstalled ? (
            <>
              <span className="hidden lg:inline">内核已就绪（未启动）</span>
              <span className="lg:hidden">已就绪</span>
            </>
          ) : (
            "未安装内核"
          )}
          {status?.lastError && <ShieldAlert className="w-3 h-3 text-amber-500 ml-0.5" />}
        </span>
      </div>
    </header>
  );
};
