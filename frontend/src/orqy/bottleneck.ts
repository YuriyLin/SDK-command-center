// 瓶頸辨識：從事件重建的狀態算出「時間卡在哪裡」。
// 原則：每一項都要指得出證據事件；資料不夠就列成「資料缺口」，不猜。

import type { AgentId, OrqyEvent, Task } from "./model";
import { AGENTS } from "./model";
import type { SessionInfo } from "./inspect";
import { deriveSessions } from "./inspect";
import type { State } from "./store";

export type BottleneckKind =
  | "human_decision" | "tool_permission" | "blocked" | "agent_error" | "review_gap" | "capacity" | "dependency" | "slow" | "failed";

export interface Bottleneck {
  id: string;
  kind: BottleneckKind;
  severity: "high" | "medium" | "low";
  /** 現在還卡著（false = 已經過去，但值得知道） */
  open: boolean;
  title: string;
  detail: string;
  /** 卡了多久（毫秒）。open 時算到現在；已結案的專案算到交付 */
  waitedMs?: number;
  taskId?: string;
  sessionId?: string;
  evidence: string[]; // event_id
}

export interface Timing {
  taskId: string;
  title: string;
  agent: AgentId | null;
  queueMs: number;
  runMs: number;
  /** 回報完成到通過驗收（還沒驗收就算到現在） */
  reviewMs: number;
  /** 哪一段還在累積 */
  growing: "queue" | "run" | "review" | null;
  isReview: boolean;
}

export interface Analysis {
  items: Bottleneck[];
  timings: Timing[];
  totals: { queueMs: number; runMs: number; reviewMs: number };
  /** 總管沒有記錄、所以判斷不了的事 */
  gaps: string[];
  end: number;
}

export const KIND_LABEL: Record<BottleneckKind, string> = {
  human_decision: "等你決定", tool_permission: "等工具核准", blocked: "受阻", agent_error: "Agent 錯誤", review_gap: "等獨立驗收",
  capacity: "工廠滿載", dependency: "等依賴", slow: "相對變慢", failed: "失敗",
};

const MIN_PAST_WAIT = 60_000; // 已經過去、而且短於一分鐘的等待不列出

function ev(events: OrqyEvent[], pred: (e: OrqyEvent) => boolean): string[] {
  return events.filter(pred).map((e) => e.event_id);
}

function median(xs: number[]) {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : 0;
}

const STUCK: Task["status"][] = ["failed", "cancelled", "blocked"];

/** 往上游找：依賴鏈上有沒有卡住（失敗、停止、受阻）的子任務 */
function stuckUpstream(tasks: Task[], from: Task[]): Task[] {
  const seen = new Set<string>(), out: Task[] = [];
  const walk = (t: Task) => {
    for (const id of t.deps) {
      if (seen.has(id)) continue;
      seen.add(id);
      const d = tasks.find((x) => x.id === id);
      if (!d || d.accepted) continue;
      if (STUCK.includes(d.status)) out.push(d); else walk(d);
    }
  };
  from.forEach(walk);
  return out;
}

function isReviewTask(t: Task) {
  return !!t.reviewOf?.length || /審查|review/i.test(t.role ?? "");
}

export function analyze(s: State, sessions: SessionInfo[] = deriveSessions(s)): Analysis {
  const p = s.project;
  const end = p?.deliveredAt ?? s.clock;
  const closed = p?.state === "delivered" || p?.state === "interrupted";
  const events = s.events.filter((e) => !p || e.project_id === p.id).reverse(); // 只看這個專案，舊的在前
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const items: Bottleneck[] = [];
  const gaps: string[] = [];
  const name = (t: Task) => `${t.id}「${t.title.length > 28 ? t.title.slice(0, 28) + "…" : t.title}」`;

  // 1. 等你決定
  for (const a of s.approvals) {
    const open = a.resolved === undefined;
    const waited = (a.resolvedAt ?? end) - a.requestedAt;
    if (!open && waited < MIN_PAST_WAIT) continue;
    items.push({
      id: `dec:${a.id}`, kind: "human_decision", severity: open ? "high" : "low", open: open && !closed, waitedMs: waited, taskId: a.taskId,
      title: open ? `等你決定：${a.question}` : `曾等你決定：${a.question}`,
      detail: open ? (a.taskId ? `${a.taskId} 停在這裡，你決定後才會繼續。` : "整個專案停在檢查哨，你決定後才會派工。") : "已經決定，列出來是因為等待時間偏長。",
      evidence: ev(events, (e) => (e.type === "approval.requested" || e.type === "approval.resolved") && e.payload?.approval_id === a.id),
    });
  }

  // 2. 等工具核准（在 Agent Orchestrator 裡按，不在 ORQY）
  for (const x of sessions) {
    for (const a of x.toolApprovals) {
      const open = a.resolvedAt === undefined && x.state !== "stopped";
      const waited = (a.resolvedAt ?? end) - a.requestedAt;
      if (!open && waited < MIN_PAST_WAIT) continue;
      items.push({
        id: `tool:${a.id}`, kind: "tool_permission", severity: open ? "high" : "low", open: open && !closed, waitedMs: waited, sessionId: x.id, taskId: x.taskId,
        title: `${open ? "" : "曾"}等工具核准：${a.question}`,
        detail: open ? `session ${x.id} 在等你到 Agent Orchestrator 核准這個工具。ORQY 不代按。` : `等了比較久才核准（${a.choice ?? ""}）。`,
        evidence: ev(events, (e) => e.payload?.approval_id === a.id && e.payload?.kind === "tool_permission"),
      });
    }
  }

  // 3. 受阻（子任務與整個專案）
  for (const t of subs) {
    if (t.status !== "blocked") continue;
    items.push({
      id: `blk:${t.id}`, kind: "blocked", severity: "high", open: !closed, waitedMs: end - (t.blockedAt ?? end), taskId: t.id,
      title: `${name(t)} 受阻`, detail: t.blockedReason ? `原因：${t.blockedReason}` : "沒有記錄原因。",
      evidence: ev(events, (e) => e.type === "task.blocked" && e.task_id === t.id).slice(-1),
    });
  }
  for (const m of p?.milestones ?? []) {
    if (m.title !== "專案受阻") continue;
    items.push({
      id: `pblk:${m.id}`, kind: "blocked", severity: "high", open: !closed, waitedMs: end - m.at,
      title: `專案受阻：${m.summary}`, detail: m.limits?.join("；") || "總管記錄的阻塞，還沒解除。",
      evidence: ev(events, (e) => e.type === "task.blocked" && e.payload?.scope === "project").slice(-1),
    });
  }

  // 4. Agent 錯誤（例如 provider 401 一直重試）
  for (const x of sessions) {
    if (!x.errors.length) continue;
    const last = x.errors[x.errors.length - 1];
    const open = x.state === "error";
    const recovered = !open && x.events.some((e) => e.timestamp > last.at && e.type !== "agent.stopped" && e.type !== "agent.error");
    const who = x.linked ? `${x.taskId}（${x.provider ? AGENTS[x.provider]?.name ?? x.provider : "agent"}）` : `session ${x.id}（沒有對應的委派）`;
    items.push({
      id: `err:${x.id}`, kind: "agent_error", severity: open ? "high" : "medium", open: open && !closed, sessionId: x.id, taskId: x.taskId,
      waitedMs: (x.stoppedAt ?? (open ? end : last.at)) - x.errors[0].at,
      title: `${who} 發生 ${x.errors.length} 次錯誤：${last.message}`,
      detail: open ? "最後一個事件就是錯誤，session 可能卡在重試。"
        : recovered ? "之後 session 有其他活動，看起來已恢復。"
        : x.stoppedAt !== undefined ? "錯誤之後 session 被結束，沒有恢復的紀錄。" : "錯誤之後沒有新的活動。",
      evidence: x.errors.map((e) => e.eventId),
    });
  }

  // 5. 回報完成但沒有獨立驗收
  for (const t of subs) {
    if (t.accepted || isReviewTask(t) || t.finishedAt === undefined || ["failed", "cancelled"].includes(t.status)) continue;
    const reviewing = !!t.reviewer;
    items.push({
      id: `rev:${t.id}`, kind: "review_gap", severity: closed ? "medium" : "medium", open: !closed, waitedMs: end - t.finishedAt, taskId: t.id,
      title: `${name(t)} 回報完成，${reviewing ? "審查中" : "沒有獨立驗收紀錄"}`,
      detail: closed
        ? "專案已經結案，但這個子任務沒有綁定到任何審查結論，所以不算驗收。"
        : reviewing ? "已經送審，等審查結論。" : "agent 說做完了，還沒有不同的 agent 審查並附證據。",
      evidence: ev(events, (e) => e.type === "task.completed" && e.task_id === t.id && !e.payload?.update),
    });
  }

  // 6. 失敗
  for (const t of subs) {
    if (t.status !== "failed") continue;
    items.push({
      id: `fail:${t.id}`, kind: "failed", severity: "high", open: !closed, taskId: t.id, title: `${name(t)} 失敗`,
      detail: t.failure ? `原因：${t.failure}。可以按「重試」請總管重新派工。` : "沒有記錄原因。",
      evidence: ev(events, (e) => e.type === "task.failed" && e.task_id === t.id).slice(-1),
    });
  }

  // 7. 等依賴、工廠滿載（只看排隊中的子任務）
  const busy = (a: AgentId) => subs.filter((x) => x.agent === a && ["dispatching", "running", "blocked", "awaiting_approval", "revision"].includes(x.status)).length;
  for (const t of subs) {
    if (t.status !== "queued" && t.status !== "planning") continue;
    const waitingOn = t.deps.map((d) => s.tasks.find((x) => x.id === d)).filter((d): d is Task => !!d && !d.accepted);
    if (waitingOn.length) {
      const stuck = waitingOn.filter((d) => STUCK.includes(d.status));
      const root = stuck.length ? [] : stuckUpstream(s.tasks, waitingOn);
      const label = (d: Task) => `${d.id}（${d.status === "failed" ? "失敗" : d.status === "cancelled" ? "已停止" : "受阻"}）`;
      items.push({
        id: `dep:${t.id}`, kind: "dependency", severity: stuck.length ? "high" : root.length ? "medium" : "low", open: !closed, waitedMs: end - t.createdAt, taskId: t.id,
        title: `${name(t)} 等 ${waitingOn.map((d) => d.id).join("、")} 驗收`,
        detail: stuck.length ? `其中 ${stuck.map(label).join("、")} 不會自己往前，要先處理。`
          : root.length ? `更上游的 ${root.map(label).join("、")} 卡住了，這條線不會自己往前。` : "前面的子任務還在進行。",
        evidence: ev(events, (e) => e.type === "task.created" && e.task_id === t.id),
      });
    } else if (t.agent && AGENTS[t.agent] && busy(t.agent) >= AGENTS[t.agent].capacity) {
      items.push({
        id: `cap:${t.id}`, kind: "capacity", severity: "medium", open: !closed, waitedMs: end - t.createdAt, taskId: t.id,
        title: `${name(t)} 排隊：${AGENTS[t.agent].name} 工廠滿載（${busy(t.agent)}/${AGENTS[t.agent].capacity}）`,
        detail: "依賴都完成了，但這個 Provider 的 session 數已達上限（ORQY 的容量設定）。",
        evidence: ev(events, (e) => e.type === "task.queued" && e.task_id === t.id),
      });
    }
  }

  // 8. 相對變慢：執行時間超過已回報子任務中位數的 2 倍（至少要有 2 個已回報的才比）
  const runs = subs.filter((t) => t.startedAt !== undefined && t.finishedAt !== undefined).map((t) => t.finishedAt! - t.startedAt!);
  if (runs.length >= 2) {
    const med = median(runs);
    for (const t of subs) {
      if (t.status !== "running" || t.startedAt === undefined) continue;
      const el = end - t.startedAt;
      if (med > 0 && el > 2 * med) {
        items.push({
          id: `slow:${t.id}`, kind: "slow", severity: "low", open: !closed, waitedMs: el, taskId: t.id,
          title: `${name(t)} 跑得比其他子任務久`, detail: `已執行 ${fmtDur(el)}，其他子任務的中位數是 ${fmtDur(med)}。只是相對比較，不代表出錯。`,
          evidence: ev(events, (e) => e.type === "task.started" && e.task_id === t.id).slice(-1),
        });
      }
    }
  }

  // 資料缺口：總管沒記錄的東西，畫面上要說「不知道」
  if (p?.source === "real" && subs.length >= 2 && subs.every((t) => !t.deps.length)) {
    gaps.push("總管沒有記錄子任務之間的依賴（depends_on），所以無法判斷誰在等誰；任務圖上的子任務都排在同一欄。");
  }
  if (p?.source === "real" && subs.some((t) => t.finishedAt !== undefined) && !events.some((e) => e.type === "review.passed" || e.type === "review.failed")) {
    const reviewers = subs.filter((t) => isReviewTask(t) && t.finishedAt !== undefined);
    gaps.push(reviewers.length
      ? `有審查員的委派（${reviewers.map((t) => t.id).join("、")}）回報了結果，但總管沒有把審查結論綁定到被審查的子任務（reviewer_delegation_id），所以子任務都不算驗收。`
      : "沒有任何審查結論，子任務都不算驗收。");
  }
  if (p?.source === "real" && sessions.some((x) => !x.linked)) {
    gaps.push(`有 ${sessions.filter((x) => !x.linked).length} 個 session 沒有對應的委派（通常是總管自己），看得到它的錯誤與工具核准，但不知道它屬於哪個子任務。`);
  }

  // 時間分布：每個子任務的排隊／執行／等驗收
  const timings: Timing[] = subs.map((t) => {
    const started = t.startedAt;
    const reported = t.finishedAt;
    const queueMs = (started ?? end) - t.createdAt;
    const runMs = started !== undefined ? (reported ?? end) - started : 0;
    const review = isReviewTask(t);
    const stopped = t.status === "failed" || t.status === "cancelled";
    const reviewMs = reported !== undefined && !review ? (t.acceptedAt ?? (stopped ? reported : end)) - reported : 0;
    const growing = closed || stopped || t.accepted ? null : started === undefined ? "queue" : reported === undefined ? "run" : review ? null : "review";
    return { taskId: t.id, title: t.title, agent: t.agent, queueMs: Math.max(0, queueMs), runMs: Math.max(0, runMs), reviewMs: Math.max(0, reviewMs), growing, isReview: review };
  });
  const totals = timings.reduce((a, x) => ({ queueMs: a.queueMs + x.queueMs, runMs: a.runMs + x.runMs, reviewMs: a.reviewMs + x.reviewMs }), { queueMs: 0, runMs: 0, reviewMs: 0 });

  const sev = { high: 0, medium: 1, low: 2 };
  items.sort((a, b) => Number(b.open) - Number(a.open) || sev[a.severity] - sev[b.severity] || (b.waitedMs ?? 0) - (a.waitedMs ?? 0));
  return { items, timings, totals, gaps, end };
}

export function fmtDur(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} 分 ${s % 60} 秒`;
  const h = Math.floor(m / 60);
  return `${h} 小時 ${m % 60} 分`;
}
