import { useEffect, useState } from "react";
import type { Permission, TaskStatus } from "./api";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  queued: "排隊中",
  running: "執行中",
  needs_input: "等你回覆",
  completed: "完成",
  failed: "失敗",
  cancelled: "已取消",
};

export const PERMISSION_LABEL: Record<Permission, { label: string; hint: string }> = {
  read_only: { label: "唯讀", hint: "只能讀檔和查詢，不會修改任何東西" },
  edit: { label: "可改檔", hint: "可以在工作資料夾內新增、修改檔案" },
  full: { label: "完全放行", hint: "可執行任何指令，請只在信任的資料夾使用" },
};

export const AGENT_COLOR: Record<string, string> = {
  antigravity: "#a78bfa",
  "claude-code": "#f0883e",
  codex: "#3fb950",
  hermes: "#39c5cf",
  opencode: "#e3b341",
  dot: "#ff7eb6",
  script: "#8b949e",
};
export const agentColor = (name: string) => AGENT_COLOR[name] ?? "#8b949e";

export function duration(start: number | null, end: number | null, now: number): string {
  if (!start) return "—";
  const s = Math.max(0, Math.round((end ?? now / 1000) - start));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  return `${Math.floor(m / 60)} 小時 ${m % 60} 分`;
}

export function clock(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString("zh-TW", { hour12: false });
}

export function relTime(ts: number, now: number): string {
  const s = Math.round(now / 1000 - ts);
  if (s < 60) return "剛剛";
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
  return new Date(ts * 1000).toLocaleDateString("zh-TW");
}

/** 每秒更新一次，讓執行中的計時器會跳 */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function fmtValue(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  try { return JSON.stringify(v, null, 2); } catch { return String(v); }
}
