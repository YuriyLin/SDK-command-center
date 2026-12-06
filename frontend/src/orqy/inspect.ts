// Agent Inspection：從事件整理出每個 agent session 的樣貌。
// 只用事件裡有的資訊；session 沒有對應的委派時不猜它是誰（可能是總管，也可能是手動開的 session）。

import type { AgentId, OrqyEvent, Task } from "./model";
import type { State } from "./store";

export type SessionState = "running" | "waiting" | "error" | "idle" | "stopped";

export interface SessionInfo {
  id: string;
  provider: AgentId | null;
  role?: string;
  taskId?: string;
  taskTitle?: string;
  /** 有沒有委派連到這個 session */
  linked: boolean;
  state: SessionState;
  stateNote: string;
  startedAt?: number;
  stoppedAt?: number;
  /** 回報完成後只是閒著（AO 不會自動結束 session） */
  idleAfterReport: boolean;
  firstAt: number;
  lastAt: number;
  errors: { at: number; message: string; retrying: boolean; eventId: string }[];
  toolApprovals: { id: string; question: string; requestedAt: number; resolvedAt?: number; choice?: string }[];
  interventions: { at: number; action: string; ok: boolean; note: string; eventId: string }[];
  /** 這個 session 的事件（舊的在前） */
  events: OrqyEvent[];
}

const SESSION_TYPES = new Set(["agent.started", "agent.stopped", "agent.error", "agent.output", "approval.requested", "approval.resolved",
  "task.assigned", "task.started", "task.blocked", "task.completed", "task.failed", "intervention.recorded"]);

/** events：跟 State.events 一樣新的在前。同一時間的事件保留原本的先後（核准的請求與結果常常同一秒） */
export function deriveSessions(s: State, events: OrqyEvent[] = s.events): SessionInfo[] {
  // 真實模式的事件紀錄包含之前的專案：只看目前這個專案的 session
  const pid = s.project?.id;
  const ordered = events.filter((e) => !pid || e.project_id === pid).reverse().sort((a, b) => a.timestamp - b.timestamp);
  const byId = new Map<string, SessionInfo>();
  const taskOf = (sid: string, e?: OrqyEvent): Task | undefined =>
    (e?.task_id ? s.tasks.find((t) => t.id === e.task_id && t.kind === "subtask") : undefined) ?? s.tasks.find((t) => t.sessionId === sid);

  for (const e of ordered) {
    const sid = e.session_id;
    if (!sid || !SESSION_TYPES.has(e.type)) continue;
    let x = byId.get(sid);
    if (!x) {
      x = { id: sid, provider: null, linked: false, state: "idle", stateNote: "", idleAfterReport: false, firstAt: e.timestamp, lastAt: e.timestamp,
        errors: [], toolApprovals: [], interventions: [], events: [] };
      byId.set(sid, x);
    }
    x.events.push(e);
    x.lastAt = Math.max(x.lastAt, e.timestamp);
    x.firstAt = Math.min(x.firstAt, e.timestamp);
    const p = e.payload ?? {};
    switch (e.type) {
      case "agent.started": x.startedAt ??= e.timestamp; break;
      case "agent.stopped":
        if (p.reason === "delegation_finished" && p.session_alive !== false) x.idleAfterReport = true;
        else x.stoppedAt = e.timestamp;
        break;
      case "agent.error": x.errors.push({ at: e.timestamp, message: p.message || p.summary || "錯誤", retrying: !!p.retrying, eventId: e.event_id }); break;
      case "approval.requested":
        if (p.kind === "tool_permission") x.toolApprovals.push({ id: p.approval_id, question: p.question, requestedAt: e.timestamp });
        break;
      case "approval.resolved": {
        const a = x.toolApprovals.find((y) => y.id === p.approval_id && y.resolvedAt === undefined);
        if (a) { a.resolvedAt = e.timestamp; a.choice = p.choice_label ?? p.decision; }
        break;
      }
      case "intervention.recorded": x.interventions.push({ at: e.timestamp, action: p.action, ok: !!p.ok, note: p.note ?? "", eventId: e.event_id }); break;
    }
  }

  for (const x of byId.values()) {
    const t = taskOf(x.id, x.events.find((e) => e.task_id));
    if (t) { x.linked = true; x.taskId = t.id; x.taskTitle = t.title; x.provider = t.agent; x.role = t.role; }
    const last = x.events[x.events.length - 1];
    const pendingTool = x.toolApprovals.find((a) => a.resolvedAt === undefined);
    if (x.stoppedAt !== undefined) { x.state = "stopped"; x.stateNote = "session 已結束"; }
    else if (pendingTool) { x.state = "waiting"; x.stateNote = `等工具核准：${pendingTool.question}`; }
    else if (t && (t.status === "blocked" || t.status === "awaiting_approval")) { x.state = "waiting"; x.stateNote = t.blockedReason ?? "受阻"; }
    else if (last?.type === "agent.error") { x.state = "error"; x.stateNote = x.errors[x.errors.length - 1].retrying ? "最後一個事件是錯誤（agent 說會重試）" : "最後一個事件是錯誤"; }
    else if (x.idleAfterReport || (t && ["reviewing", "completed", "failed", "cancelled"].includes(t.status))) { x.state = "idle"; x.stateNote = "已回報，session 閒置中"; }
    else if (t && (t.status === "running" || t.status === "dispatching" || t.status === "revision")) { x.state = "running"; x.stateNote = "執行中"; }
    else { x.state = "idle"; x.stateNote = x.linked ? "沒有新的活動" : "沒有對應的委派，無法判斷在做什麼"; }
  }
  return [...byId.values()].sort((a, b) => a.firstAt - b.firstAt);
}

export const SESSION_STATE_LABEL: Record<SessionState, string> = {
  running: "執行中", waiting: "等待中", error: "錯誤", idle: "閒置", stopped: "已結束",
};
