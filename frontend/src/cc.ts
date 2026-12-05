// 對話式指揮中心（Orchestrator.inc 引擎）的 API 型別與呼叫
import { ApiError, getToken } from "./api";

// ---------- Orchestrator ----------
export interface AOProject { id: string; name: string; path: string; defaultBranch?: string; agent?: string }

export interface AOSession {
  id: string;
  projectId: string;
  kind: string; // orchestrator | worker | …
  harness: string;
  model?: string;
  displayName?: string;
  terminalTitle?: string;
  status: string;
  displayStatus?: string;
  activity?: { state: string; lastActivityAt?: string };
  isTerminated?: boolean;
  createdAt?: string;
  updatedAt?: string;
  lastInteractionAt?: string;
  branch?: string;
  prs?: { url?: string; number?: number; state?: string }[];
}

export interface AOMessage {
  id: string;
  kind: string;
  role: string; // user | assistant | system
  origin: string;
  text: string;
  sequence: number;
  streaming: boolean;
  createdAt: string;
  authoredByUser?: boolean;
  senderDisplayName?: string;
  senderSessionId?: string;
  turnId?: string;
  clientMessageId?: string;
}

export interface AOActivity {
  id: string;
  kind: string;
  activityKind: string;
  status: string;
  summary: string;
  sequence: number;
  createdAt: string;
  turnId?: string;
  detail?: Record<string, unknown>;
}

export interface AOTurn { id: string; state: string; requestedAt: string; completedAt?: string | null; errorMessage?: string }

export interface AOConversation {
  sessionId: string;
  latestSequence: number;
  messages: AOMessage[];
  activities: AOActivity[];
  turns: AOTurn[];
  hasMoreBefore: boolean;
  title?: string;
  harness?: string;
  rateLimits?: { title?: string; planLabel?: string; primaryUsedPercent?: number; secondaryUsedPercent?: number;
    primaryResetsInSeconds?: number };
  usage?: { contextUsed?: number; contextWindow?: number; totalTokens?: number };
}

export interface AOStatus { daemon: { ok: boolean; url?: string; error?: string }; events: { connected: boolean; error?: string | null } }

// ---------- 團隊 ----------
export interface Role {
  id: string; name: string; harness: string; model?: string | null; duties: string;
  can_spawn_subagents: boolean; max_parallel: number; enabled: boolean;
}
export interface Team {
  orchestrator: { name: string; harness: string; model?: string | null; approval: string; duties: string };
  roles: Role[];
  rules_preview?: string;
}

// ---------- 任務追蹤 ----------
export type TaskState = "active" | "monitoring" | "paused" | "done" | "failed" | "cancelled";
export type View = "running" | "awaiting" | "monitoring" | "delegated" | "done" | "all";
export type Check = "passed" | "partial" | "failed" | "unverified";

export interface TimelineEvent {
  seq: number; task_id: string; type: string; ts: number; title?: string; summary?: string; actor?: string;
  check?: Check; evidence?: string[]; findings?: string[]; limits?: string[]; options?: string[];
  recommended?: number | null; agent?: string; session_id?: string; note?: string; next_step?: string;
}
export interface Decision {
  id: string; task_id: string; status: "pending" | "resolved"; question: string; options: string[];
  recommended: number | null; context: string; choice?: number; note?: string; created_at: number;
}
export interface Blocker { id: string; task_id: string; status: "open" | "cleared"; description: string; needs: string; resolution?: string; created_at: number }
export interface Delegation {
  id: string; task_id: string; status: string; agent: string; role: string; brief: string;
  session_id: string | null; result?: string; created_at: number; updated_at: number;
}
export interface TrackedTask {
  id: string; title: string; goal: string; scope: string; done_criteria: string[]; stage: string; next_step: string;
  project_id: string | null; orchestrator_session_id: string | null; state: TaskState;
  created_at: number; updated_at: number; result_summary?: string;
  decisions: Decision[]; blockers: Blocker[]; delegations: Delegation[]; views: View[];
  timeline?: TimelineEvent[]; milestones_passed?: number; last_event?: TimelineEvent | null;
}
export type Counts = Record<Exclude<View, "all">, number>;

// ---------- 呼叫 ----------
async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", "X-CC-Token": getToken(), ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail ?? body);
    } catch { /* 非 JSON */ }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}
const post = <T,>(path: string, body?: unknown) => req<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });
const q = (params: Record<string, string | number | boolean | undefined | null>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : "";
};

export const cc = {
  status: () => req<AOStatus>("/api/ao/status"),
  projects: () => req<AOProject[]>("/api/ao/projects"),
  sessions: (project?: string, opts: { active?: boolean; orchestrator_only?: boolean } = {}) =>
    req<AOSession[]>(`/api/ao/sessions${q({ project, ...opts })}`),
  session: (id: string) => req<AOSession>(`/api/ao/sessions/${id}`),
  conversation: (id: string, opts: { after?: number; limit?: number } = {}) =>
    req<AOConversation>(`/api/ao/sessions/${id}/conversation${q(opts)}`),
  sendTo: (id: string, text: string) => post(`/api/ao/sessions/${id}/send`, { text }),
  interrupt: (id: string) => post(`/api/ao/sessions/${id}/interrupt`),
  kill: (id: string) => post(`/api/ao/sessions/${id}/kill`),
  spawnWorker: (body: { project_id: string; prompt: string; role?: string; task_id?: string }) =>
    post<AOSession>("/api/ao/workers", body),
  chatStart: (project_id: string, fresh = false) =>
    post<{ session: AOSession; created: boolean }>("/api/chat/start", { project_id, new: fresh }),
  chatSend: (session: string, text: string) => post<{ ok: boolean }>(`/api/chat/${session}/messages`, { text }),

  team: () => req<Team>("/api/roles"),
  saveTeam: (t: Team) => req<Team>("/api/roles", { method: "PUT", body: JSON.stringify({ orchestrator: t.orchestrator, roles: t.roles }) }),
  applyTeam: (project: string) => post(`/api/roles/apply/${project}`),

  tasks: (view: View = "all") => req<TrackedTask[]>(`/api/tracker/tasks${q({ view })}`),
  counts: () => req<Counts>("/api/tracker/counts"),
  task: (id: string) => req<TrackedTask>(`/api/tracker/tasks/${id}`),
  createTask: (body: { title: string; goal: string; done_criteria?: string[]; scope?: string; actor?: string }) =>
    post<TrackedTask>("/api/tracker/tasks", body),
  resolveDecision: (id: string, choice: number, note = "") =>
    post<Decision & { delivered_to_orchestrator: boolean | null }>(`/api/tracker/decisions/${id}/resolve`, { choice, note }),
  clearBlocker: (id: string, resolution: string) => post(`/api/tracker/blockers/${id}/clear`, { resolution, actor: "你" }),
  note: (task: string, text: string) => post(`/api/tracker/tasks/${task}/notes`, { text }),
  reopen: (task: string, reason: string) => post<TrackedTask>(`/api/tracker/tasks/${task}/reopen`, { reason }),
};

// ---------- 即時事件 ----------
export type LiveMsg =
  | { kind: "ao_status"; connected: boolean; error?: string | null }
  | { kind: "ao_event"; event: { type: string; seq?: number; projectId?: string; sessionId?: string; payload?: any } }
  | { kind: "tracker_event"; task_id: string; event: TimelineEvent }
  | { kind: "tracker_item"; task_id: string; item: unknown };

export function connectLive(onMsg: (m: LiveMsg) => void, onOpen: (open: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: number | undefined;
  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws/live?token=${encodeURIComponent(getToken())}`);
    ws.onopen = () => { delay = 1000; onOpen(true); };
    ws.onmessage = (m) => { try { onMsg(JSON.parse(m.data)); } catch { /* 忽略 */ } };
    ws.onclose = () => {
      onOpen(false);
      if (!stopped) timer = window.setTimeout(open, delay);
      delay = Math.min(delay * 2, 15000);
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); ws?.close(); };
}

// ---------- 顯示用 ----------
export const HARNESS_LABEL: Record<string, string> = {
  "claude-code": "Claude Code", codex: "Codex", agy: "Antigravity", antigravity: "Antigravity",
  hermes: "Hermes", opencode: "opencode", dot: "Dot",
};
export const HARNESS_COLOR: Record<string, string> = {
  "claude-code": "#F0883E", codex: "#3FB950", agy: "#A78BFA", antigravity: "#A78BFA",
  hermes: "#39C5CF", opencode: "#E3B341", dot: "#FF7EB6",
};
export const harnessLabel = (h?: string) => (h && HARNESS_LABEL[h]) || h || "?";
export const harnessColor = (h?: string) => (h && HARNESS_COLOR[h]) || "#8A8F99";

export type Live = "working" | "waiting" | "idle" | "done" | "failed" | "ended";
/** 把 Orchestrator 的 session 狀態整理成四五種給人看的狀態 */
export function sessionLive(s: AOSession): { live: Live; label: string } {
  if (s.isTerminated || s.status === "terminated") return { live: "ended", label: "已結束" };
  if (s.status === "merged") return { live: "done", label: "已合併" };
  const a = s.activity?.state;
  if (a === "waiting_input" || a === "blocked" || s.status === "needs_input") return { live: "waiting", label: "等你回覆" };
  if (s.status === "ci_failed") return { live: "failed", label: "CI 失敗" };
  if (a === "active" || s.status === "working") return { live: "working", label: s.displayStatus && s.displayStatus !== "Working" ? s.displayStatus : "執行中" };
  if (a === "exited") return { live: "ended", label: "已退出" };
  if (s.prs?.length) return { live: "idle", label: s.displayStatus || "PR 已開" };
  return { live: "idle", label: "待命" };
}

export const VIEW_LABEL: Record<Exclude<View, "all">, string> = {
  running: "執行中", awaiting: "等你決定", monitoring: "背景監看", delegated: "已委派", done: "已完成",
};
export const STATE_LABEL: Record<TaskState, string> = {
  active: "執行中", monitoring: "背景監看", paused: "暫停", done: "已完成", failed: "失敗", cancelled: "已取消",
};
export const DELEGATION_LABEL: Record<string, string> = {
  queued: "排隊中", running: "執行中", idle: "待命", needs_input: "等回覆", stuck: "卡住",
  done: "完成", failed: "失敗", terminated: "已結束", exited: "已退出",
};

export function when(ts: number | string | undefined | null): string {
  if (ts === undefined || ts === null || ts === "") return "";
  const d = typeof ts === "number" ? new Date(ts * 1000) : new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hm = d.toLocaleTimeString("zh-TW", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return hm;
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

export function ago(ts: number | string | undefined | null, now = Date.now()): string {
  if (ts === undefined || ts === null || ts === "") return "";
  const t = typeof ts === "number" ? ts * 1000 : new Date(ts).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "剛剛";
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
  return when(ts);
}

export const sessionTitle = (s: AOSession) => s.displayName || s.terminalTitle || `${harnessLabel(s.harness)} ${s.id.slice(-6)}`;
