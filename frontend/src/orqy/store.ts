// 事件儲存與投影：所有畫面狀態都由事件流 reduce 出來（Single Source of Truth 在「後端」，
// 這裡的後端是 Mock Event Generator；換成真實的 /ws/live 時，這個檔案不用改）。

import type { AgentId, Approval, ChatMsg, Connection, Milestone, OrqyEvent, PlaceId, Project, Task, Transfer } from "./model";
import type { InterventionKind } from "./model";
import { AGENTS, INTERVENTION_LABEL, PLACE_LABEL } from "./model";

const ARCHIVE_KEY = "orqy_tracking_v1";
/** 畫面保留的事件數（Agent Inspection、瓶頸分析都讀這裡；更早的請用重播） */
export const EVENT_CAP = 2000;

export interface State {
  clock: number;
  project: Project | null;
  tasks: Task[];
  approvals: Approval[];
  transfers: Transfer[];
  events: OrqyEvent[]; // 新的在前
  chat: ChatMsg[];
  archive: Project[]; // 持久化追蹤：之前跑過的專案
  connection: Connection; // 真實模式的後端連線狀態
}

const empty = (archive: Project[]): State => ({
  clock: 0, project: null, tasks: [], approvals: [], transfers: [], events: [], chat: [], archive,
  connection: { connected: null },
});

function loadArchive(): Project[] {
  try { return JSON.parse(localStorage.getItem(ARCHIVE_KEY) || "[]"); } catch { return []; }
}

const TRAVEL: Record<Transfer["kind"], number> = {
  project: 2600, dispatch: 2800, review: 2600, revision: 2600, artifact: 2400, module: 2400, delivery: 2600,
};

export class Store {
  /** persist=false：重播、檢視舊專案用的暫時 Store，不讀也不寫 localStorage */
  s: State;
  private persistent: boolean;
  constructor(opts: { persist?: boolean } = {}) {
    this.persistent = opts.persist !== false;
    this.s = empty(this.persistent ? loadArchive() : []);
  }
  private seen = new Set<string>();
  private listeners = new Set<() => void>();
  private seq = 0;

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  notify() { for (const l of this.listeners) l(); }

  reset() {
    this.persist(true);
    this.s = empty(this.s.archive);
    this.seen.clear();
    this.seq = 0; // 里程碑與訊息的 id 從頭編，重播往回拖才會得到一樣的狀態
    this.notify();
  }

  tick(clock: number) {
    this.s.clock = clock;
    const arrived = this.s.transfers.filter((t) => clock >= t.t0 + t.dur);
    if (!arrived.length) return;
    this.s.transfers = this.s.transfers.filter((t) => clock < t.t0 + t.dur);
    for (const tr of arrived) {
      for (const id of tr.cargo) {
        const t = this.task(id);
        if (t && t.place === "road" && !this.s.transfers.some((x) => x.cargo.includes(id))) t.place = tr.to;
      }
    }
  }

  task(id: string) { return this.s.tasks.find((t) => t.id === id); }

  say(from: ChatMsg["from"], text: string, extra: Partial<ChatMsg> = {}) {
    this.s.chat.push({ id: `m${++this.seq}`, from, at: this.s.clock, text, ...extra });
  }

  /** 套用一個事件。重複的 event_id 會被忽略（斷線重連、重播時需要） */
  apply(e: OrqyEvent) {
    if (this.seen.has(e.event_id)) return;
    this.seen.add(e.event_id);
    if (e.type === "system.connection") {
      this.s.connection = { connected: !!e.payload.connected, error: e.payload.error };
      this.pushLog(e);
      return;
    }
    this.pushLog(e);
    const p = e.payload ?? {};
    const real = this.s.project?.source === "real";
    // 不同專案的事件：真實後端會把所有專案都送來，新專案開始時把舊的收進追蹤紀錄
    if (e.type === "project.created" && this.s.project && this.s.project.id !== e.project_id) {
      this.persist(true);
      this.s = { ...empty(this.s.archive), connection: this.s.connection, events: this.s.events, clock: this.s.clock };
    }
    const t = e.task_id ? this.task(e.task_id) : undefined;
    const now = e.timestamp;
    const log = (task: Task | undefined, text: string) => task?.logs.push({ at: now, text });
    const move = (kind: Transfer["kind"], from: PlaceId, to: PlaceId, cargo: string[]) => {
      // 同一個貨箱又有新的一趟（突發、重試）：舊的那趟作廢，貨箱只看最新的一趟，抵達時才不會被舊的一趟拉回去
      if (cargo.length) {
        this.s.transfers = this.s.transfers.flatMap((x) => {
          if (!x.cargo.some((c) => cargo.includes(c))) return [x];
          const rest = x.cargo.filter((c) => !cargo.includes(c));
          return rest.length ? [{ ...x, cargo: rest }] : [];
        });
      }
      this.s.transfers.push({ id: `tr-${e.event_id}`, kind, from, to, cargo, t0: now, dur: TRAVEL[kind] });
    };
    const projectScope = p.scope === "project";

    switch (e.type) {
      case "project.created":
        this.s.project = {
          id: e.project_id, title: p.title || e.project_id, brief: p.brief ?? "", goal: p.goal ?? "",
          acceptance: p.acceptance ?? [], scope: p.scope ?? [], budgetUsd: p.budget_usd ?? 0, phase: 1, revisions: 0,
          createdAt: now, state: "planning", milestones: [], source: p.source === "mock" ? "mock" : "real",
        };
        move("project", "entrance", "hq", []);
        this.milestone({ title: "已接單", summary: p.brief || p.goal || p.title || "", who: p.actor ?? "你", check: "info" }, now);
        break;
      case "project.phase_changed":
        if (this.s.project) { if (p.phase) this.s.project.phase = p.phase; if (p.stage) this.s.project.stage = p.stage; }
        break;
      case "task.created": {
        const parent = p.parent_id ?? (p.kind === "subtask" ? this.ensureFeature(e.project_id, now) : null);
        this.s.tasks.push({
          id: e.task_id!, projectId: e.project_id, parentId: parent, kind: p.kind ?? "subtask", title: p.title || e.task_id!,
          department: p.department ?? "工程部", agent: p.agent ?? null, role: p.role, deps: p.deps ?? [],
          acceptance: p.acceptance ?? [], input: p.input ?? "", status: "planning", place: "hq", attempts: 0,
          subagents: [], artifacts: [], logs: [{ at: now, text: "建立任務" }], createdAt: now, accepted: false,
        });
        break;
      }
      case "task.decomposed": {
        const subs = this.s.tasks.filter((x) => x.kind === "subtask").length;
        this.milestone({ title: "規劃完成", summary: `拆成 ${p.features} 個功能、${subs} 個子任務，並建立相依關係圖`, who: "總部（Claude Code）", check: "info" }, now);
        break;
      }
      case "task.queued":
        if (t) { t.status = "queued"; t.place = "queue"; log(t, "進入任務倉庫"); }
        break;
      case "task.assigned":
        if (t) {
          const agent = (p.agent ?? t.agent) as AgentId;
          t.status = "dispatching"; t.agent = agent; t.model = p.model ?? t.model; t.role = p.role ?? t.role; t.sessionId = e.session_id ?? t.sessionId;
          log(t, `指派給 ${AGENTS[agent]?.name ?? agent}${p.role ? `（${p.role}）` : ""}${p.reason ? `：${p.reason}` : ""}`);
          const from = (p.from ?? "queue") as PlaceId, to = (p.to ?? agent) as PlaceId;
          if (from !== to) { t.place = "road"; move("dispatch", from, to, [t.id]); } else t.place = to;
        }
        break;
      case "agent.started":
        if (t) { const at = p.place ?? t.agent; if (at) t.place = at; t.sessionId = e.session_id ?? t.sessionId; log(t, `agent session 啟動 ${e.session_id ?? ""}`); }
        break;
      case "task.started":
        if (projectScope) {
          this.resolveProjectBlock(now, p.resolution || p.reason || "已繼續");
        } else if (t) {
          t.status = "running"; t.attempts = p.attempt ?? Math.max(t.attempts, 1); t.startedAt ??= now; t.blockedReason = undefined;
          if (p.place) t.place = p.place; else if (t.place === "road" || t.place === "queue" || t.place === "hq") t.place = t.agent ?? t.place;
          log(t, p.resumed ? "繼續執行" : `開始執行（第 ${t.attempts} 次）`);
        }
        break;
      case "subagent.spawned":
        if (t) { t.subagents.push({ id: p.subagent_id, name: p.name, done: false }); log(t, `建立子 agent：${p.name}`); }
        break;
      case "subagent.completed":
        if (t) { const sa = t.subagents.find((x) => x.id === p.subagent_id); if (sa) sa.done = true; log(t, `子 agent 完成：${sa?.name}`); }
        break;
      case "agent.output":
        if (t) log(t, `› ${p.line}`);
        break;
      case "task.blocked":
        if (projectScope) {
          if (this.s.project) this.s.project.state = "awaiting";
          this.milestone({ title: "專案受阻", summary: p.reason ?? "", who: "總部", check: "pending", limits: p.needs ? [`需要：${p.needs}`] : undefined }, now);
        } else if (t) {
          t.status = p.approval ? "awaiting_approval" : "blocked";
          t.blockedReason = p.reason; t.blockedAt = now;
          log(t, `${p.approval ? "等待核准" : "受阻"}：${p.reason}`);
        }
        break;
      case "agent.error": {
        const msg = p.message || p.summary || "agent 發生錯誤";
        if (t) { t.error = msg; log(t, `錯誤：${msg}`); }
        const who = t?.agent ? AGENTS[t.agent]?.name ?? t.agent : e.session_id ?? "agent";
        this.milestone({ title: "Agent 錯誤", summary: `${who}：${msg}`, who: e.session_id ?? "agent", check: "failed", taskId: t?.id,
          limits: p.retrying ? ["系統自動重試中"] : undefined }, now);
        break;
      }
      case "approval.requested": {
        if (p.kind === "tool_permission") {
          // agent 執行工具前要的權限（在 Agent Orchestrator 裡核准），不是要你拍板的決定事項
          if (t) { t.status = "awaiting_approval"; t.blockedReason = `等工具核准：${p.question}`; t.blockedAt = now; log(t, `等工具核准：${p.question}`); }
          break;
        }
        const a: Approval = {
          id: p.approval_id, taskId: e.task_id && e.task_id !== e.project_id ? e.task_id : undefined, question: p.question,
          detail: p.detail ?? "", options: p.options ?? [], recommended: p.recommended ?? 0, requestedAt: now,
        };
        this.s.approvals.push(a);
        if (this.s.project) this.s.project.state = "awaiting";
        if (!a.taskId && !real) move("project", "hq", "checkpoint", []);
        this.milestone({ title: "等你決定", summary: p.question, who: "總部", check: "pending", taskId: a.taskId }, now);
        break;
      }
      case "approval.resolved": {
        if (p.kind === "tool_permission") {
          if (t) {
            if (t.status === "awaiting_approval") { t.status = "running"; t.blockedReason = undefined; }
            log(t, `工具核准：${p.choice_label ?? p.decision ?? ""}`);
          }
          break;
        }
        const a = this.s.approvals.find((x) => x.id === p.approval_id);
        const choice = p.choice ?? (a ? a.options.indexOf(p.choice_label) : -1);
        if (a) { a.resolved = choice >= 0 ? choice : 0; a.resolvedAt = now; }
        if (this.s.project && a && this.s.project.state === "awaiting" && !this.s.approvals.some((x) => x.resolved === undefined)) this.s.project.state = "running";
        const m = this.s.project?.milestones.find((x) => x.check === "pending" && x.title === "等你決定" && x.summary === a?.question);
        if (m && a) { m.check = "passed"; m.title = "你已決定"; m.summary = `${a.question} → ${a.options[a.resolved ?? 0] ?? p.choice_label ?? ""}`; m.at = now; }
        if (a && !a.taskId && !real) move("project", "checkpoint", "queue", []);
        break;
      }
      case "task.completed":
        if (t && p.update) {
          // 同一次完成，結果摘要後來才補上
          if (p.result) log(t, `回報：${p.result}`);
        } else if (t) {
          t.status = "reviewing"; t.finishedAt = now; t.tokens = p.tokens ?? t.tokens; t.cost = p.cost ?? t.cost;
          log(t, "agent 回報完成（尚未驗收）");
          if (p.result) log(t, `回報：${p.result}`);
        }
        break;
      case "agent.stopped":
        if (t) log(t, `agent session 結束 ${e.session_id ?? ""}`);
        break;
      case "artifact.created":
        if (t) { t.artifacts.push(p.name); log(t, `產出：${p.name}`); }
        break;
      case "review.requested":
        if (t) {
          t.status = "reviewing"; t.reviewer = p.reviewer; t.place = "road";
          move(t.kind === "feature" ? "module" : "review", p.from, "qa", [t.id]);
          log(t, `送審：由 ${AGENTS[p.reviewer as AgentId].name} 獨立審查`);
        }
        break;
      case "review.failed":
        if (t) { t.failure = p.reason; t.reviewer = p.reviewer ?? t.reviewer; if (!real) t.place = "qa"; log(t, `審查未通過：${p.reason}`); }
        this.markReviewer(p.reviewer_delegation_id, e.task_id);
        if (this.s.project) this.s.project.revisions++;
        // quiet：同一個審查結論已經有 milestone.recorded，不要再記一筆
        if (!p.quiet) this.milestone({ title: "品檢未通過，退回修正", summary: `${t?.title}：${p.reason}`, who: `審查員（${AGENTS[p.reviewer as AgentId]?.name ?? p.reviewer}）`, check: "failed", taskId: e.task_id, evidence: p.evidence }, now);
        break;
      case "revision.requested":
        if (t) { t.status = "revision"; t.place = "road"; move("revision", "qa", t.agent!, [t.id]); log(t, `退回 ${AGENTS[t.agent!].name}：${p.instructions}`); }
        break;
      case "review.passed":
        if (t) {
          t.accepted = true; t.acceptedAt = now; t.status = "completed"; t.failure = undefined; t.reviewer = p.reviewer ?? t.reviewer;
          if (!real) t.place = "qa";
          log(t, `通過獨立驗收（${AGENTS[p.reviewer as AgentId]?.name ?? p.reviewer}${p.reviewer_delegation_id ? `，${p.reviewer_delegation_id}` : ""}）`);
          const parent = t.parentId ? this.task(t.parentId) : undefined;
          if (!p.quiet) this.milestone({
            title: t.kind === "feature" ? "整合版本通過最終審查" : `完成：${t.title}`, summary: p.summary,
            who: `${t.agent ? AGENTS[t.agent]?.name ?? t.agent : "agent"} 實作，${AGENTS[p.reviewer as AgentId]?.name ?? p.reviewer} 驗收${parent && parent.id !== this.s.project?.id ? `（${parent.title}）` : ""}`,
            check: "passed", evidence: p.evidence, limits: p.limits, taskId: t.id,
          }, now);
        }
        this.markReviewer(p.reviewer_delegation_id, e.task_id);
        break;
      case "milestone.recorded": {
        const ids: string[] = Array.isArray(p.task_ids) ? p.task_ids : [];
        this.milestone({
          title: p.title, summary: p.summary, who: p.actor ?? "總管",
          taskId: e.task_id && e.task_id !== e.project_id ? e.task_id : ids[0], taskIds: ids.length ? ids : undefined,
          check: p.check === "passed" ? "passed" : p.check === "failed" ? "failed" : "info",
          evidence: p.evidence?.length ? p.evidence : undefined,
          limits: [...(p.limits ?? []), ...(p.check === "unverified" ? ["尚未驗證"] : p.check === "partial" ? ["部分驗證"] : [])].filter(Boolean),
        }, now);
        break;
      }
      case "intervention.recorded": {
        // 介入只是「你送出了指令」，不改任務狀態；狀態等後續的真實事件
        const label = INTERVENTION_LABEL[p.action as InterventionKind] ?? p.action;
        const failed = (p.steps ?? []).filter((x: any) => !x.ok).map((x: any) => `${x.step}：${x.error ?? "失敗"}`);
        log(t, `你介入：${label}${p.note ? `「${p.note}」` : ""}${p.ok ? "" : "（沒有送達）"}`);
        this.milestone({
          title: `你介入：${label}${t ? ` ${t.id}` : ""}`, summary: p.note || (p.ok ? "指令已送出，等待 agent 回應" : "指令沒有送達"),
          who: p.actor ?? "你", check: p.ok ? "info" : "failed", taskId: e.task_id ?? undefined, intervention: true,
          limits: failed.length ? failed : undefined,
        }, now);
        break;
      }
      case "artifact.transferred":
        if (t) { t.place = "road"; move("artifact", p.from, p.to, [t.id]); log(t, `成果送往${PLACE_LABEL[p.to as PlaceId]}`); }
        break;
      case "task.failed":
        if (projectScope) {
          if (this.s.project) this.s.project.state = "interrupted";
          this.milestone({ title: "專案失敗", summary: p.reason ?? "", who: "總管", check: "failed" }, now);
        } else if (t) { t.status = "failed"; t.failure = p.reason; log(t, `失敗：${p.reason}`); }
        break;
      case "task.cancelled":
        if (t) { t.status = "cancelled"; t.place = "queue"; log(t, "已取消"); }
        if (this.s.project && this.s.tasks.filter((x) => x.kind === "subtask").every((x) => x.status === "cancelled")) {
          if (this.s.project.state !== "interrupted") this.milestone({ title: "已取消", summary: "你選擇先不要派工，沒有任何任務被執行", who: "你", check: "info" }, now);
          this.s.project.state = "interrupted";
        }
        break;
      case "project.delivered":
        if (this.s.project) {
          this.s.project.state = "delivered"; this.s.project.deliveredAt = now; this.s.project.phase = 7; this.s.project.report = p.report;
          if (p.report) move("delivery", "qa", "delivery", this.s.tasks.filter((x) => x.kind === "subtask").map((x) => x.id));
          this.milestone({ title: "已送達", summary: p.summary || "所有子任務通過驗收，成果已統整回報", who: p.actor ?? "總部", check: "passed", evidence: p.report?.files?.slice(0, 3) ?? p.evidence }, now);
        }
        break;
    }
    this.persist();
  }

  private pushLog(e: OrqyEvent) {
    this.s.events.unshift(e);
    if (this.s.events.length > EVENT_CAP) this.s.events.length = EVENT_CAP;
  }

  /** 真實專案沒有「功能」層級，子任務都掛在以專案命名的一個功能底下，讓任務圖有一列可以放 */
  private ensureFeature(projectId: string, now: number): string {
    if (!this.task(projectId)) {
      this.s.tasks.push({
        id: projectId, projectId, parentId: null, kind: "feature", title: this.s.project?.title ?? projectId, department: "整合部",
        agent: null, deps: [], acceptance: [], input: "", status: "planning", place: "hq", attempts: 0, subagents: [], artifacts: [],
        logs: [], createdAt: now, accepted: false,
      });
    }
    return projectId;
  }

  /** 審查員自己的委派：標成「審查」，不算進交付物的進度分母 */
  private markReviewer(reviewerId: string | undefined, reviewed: string | undefined) {
    const r = reviewerId ? this.task(reviewerId) : undefined;
    if (!r || !reviewed) return;
    r.reviewOf = [...new Set([...(r.reviewOf ?? []), reviewed])];
  }

  private resolveProjectBlock(now: number, how: string) {
    const m = this.s.project?.milestones.find((x) => x.check === "pending" && x.title === "專案受阻");
    if (m) { m.check = "passed"; m.title = "阻塞已解除"; m.summary = `${m.summary} → ${how}`; m.at = now; }
    if (this.s.project && this.s.project.state === "awaiting" && !this.s.approvals.some((x) => x.resolved === undefined)) this.s.project.state = "running";
  }

  private milestone(m: Omit<Milestone, "id" | "at">, at: number) {
    if (!this.s.project) return;
    this.s.project.milestones.push({ id: `ms${++this.seq}`, at, ...m });
  }

  /** 持久化追蹤：專案與里程碑寫進 localStorage，重新整理後仍在「追蹤」頁 */
  persist(final = false) {
    const p = this.s.project;
    if (!p || !this.persistent) return;
    const snap: Project = JSON.parse(JSON.stringify(p));
    snap.rollup = this.s.tasks.filter((t) => t.kind === "subtask").map((t) => ({
      id: t.id, title: t.title, agent: t.agent, status: t.status, accepted: t.accepted, attempts: t.attempts,
    }));
    if (final && snap.state !== "delivered") snap.state = "interrupted";
    const others = this.s.archive.filter((x) => x.id !== p.id);
    this.s.archive = [snap, ...others].slice(0, 20);
    try { localStorage.setItem(ARCHIVE_KEY, JSON.stringify(this.s.archive)); } catch { /* 空間不足時略過 */ }
  }

  clearArchive() {
    if (!this.persistent) return;
    this.s.archive = this.s.project ? this.s.archive.filter((x) => x.id === this.s.project!.id) : [];
    try { localStorage.setItem(ARCHIVE_KEY, JSON.stringify(this.s.archive)); } catch { /* 略過 */ }
    this.notify();
  }
}
