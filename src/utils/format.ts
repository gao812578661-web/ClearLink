export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(Math.max(0, bytesPerSec))}/s`;
}

export function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function delayColor(delay: number | null): string {
  if (delay === null) return "var(--text-tertiary)";
  if (delay <= 0) return "var(--danger)";
  if (delay < 150) return "var(--success)";
  if (delay < 320) return "var(--warning)";
  return "var(--danger)";
}

export function scoreColor(score: number): string {
  if (score >= 85) return "#28cd41";
  if (score >= 65) return "#0a84ff";
  if (score >= 40) return "#ff9500";
  return "#ff3b30";
}

export function gradeLabel(grade: string): { text: string; color: string; bg: string } {
  switch (grade) {
    case "clean":
      return { text: "纯净原生", color: "#15803d", bg: "rgba(40, 205, 65, 0.14)" };
    case "low":
      return { text: "低风险", color: "#0369a1", bg: "rgba(10, 132, 255, 0.14)" };
    case "medium":
      return { text: "中等风险", color: "#b45309", bg: "rgba(255, 149, 0, 0.16)" };
    default:
      return { text: "高风险 / 机房特征", color: "#b91c1c", bg: "rgba(255, 59, 48, 0.16)" };
  }
}

export function formatExpire(unixSec: number | null | undefined): {
  text: string;
  daysLeft: number | null;
  expired: boolean;
} {
  if (!unixSec || unixSec <= 0) {
    return { text: "长期有效", daysLeft: null, expired: false };
  }
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) {
    return { text: "长期有效", daysLeft: null, expired: false };
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const daysLeft = Math.ceil((unixSec * 1000 - Date.now()) / 86400000);
  return {
    text: `${yyyy}-${mm}-${dd}`,
    daysLeft,
    expired: daysLeft <= 0,
  };
}
