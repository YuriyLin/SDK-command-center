// 事件儲存與投影：所有畫面狀態都由事件流 reduce 出來（Single Source of Truth 在「後端」，
// 這裡的後端是 Mock Event Generator；換成真實的 /ws/live 時，這個檔案不用改）。

import type { AgentId, Approval, ChatMsg, Milestone, OrqyEvent, PlaceId, Project, Task, Transfer } from "./model";
import { AGENTS, PLACE_LABEL } from "./model";

const ARCHIVE_KEY = "orqy_tracking_v1";

export interface State {
  clock: number;
  project: Project | null;
  tasks: Task[];
  approvals: Approval[];
  transfers: Transfer[];
  events: OrqyEvent[]; // 新的在前
  chat: ChatMsg[];
  archive: Project[]; // 持久化追蹤：之前跑過的專案
}

const empty = (archive: Project[]): State => ({
  clock: 0, project: null, tasks: [], approvals: [], transfers: [], events: [], chat: [], archive,
});

function loadArchive(): Project[] {
  try { return JSON.parse(localStorage.getItem(ARCHIVE_KEY) || "[]"); } catch { return []; }
}

const TRAVEL: Record<Transfer["kind"], number> = {
  project: 2600, dispatch: 2800, review: 2600, revision: 2600, artifact: 2400, module: 2400, delivery: 2600,
};

export class Store {
  s: State = empty(loadArchive());
  private seen = new Set<string>();
  private listeners = new Set<() => void>();
  private seq = 0;

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  notify() { for (const l of this.listeners) l(); }

  reset() {
    this.persist(true);
    this.s = empty(this.s.archive);
    this.seen.clear();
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
    this.s.events.unshift(e);
    if (this.s.events.length > 600) this.s.events.length = 600;
    const p = e.payload;
    const t = e.task_id ? this.task(e.task_id) : undefined;
    const now = e.timestamp;
    const log = (task: Task | undefined, text: string) => task?.logs.push({ at: now, text });
    const move = (kind: Transfer["kind"], from: PlaceId, to: PlaceId, cargo: string[]) =>
      this.s.transfers.push({ id: `tr-${e.event_id}`, kind, from, to, cargo, t0: now, dur: TRAVEL[kind] });

    switch (e.type) {
      case "project.created":
        this.s.project = {
          id: e.project_id, title: p.title, brief: p.brief, goal: p.goal, acceptance: p.acceptance, scope: p.scope,
          budgetUsd: p.budget_usd, phase: 1, revisions: 0, createdAt: now, state: "planning", milestones: [],
        };
        move("project", "entrance", "hq", []);
        this.milestone({ title: "已接單", summary: p.brief, who: "你", check: "info" }, now);
        break;
      case "project.phase_changed":
        if (this.s.project) this.s.project.phase = p.phase;
        break;
      case "task.created":
        this.s.tasks.push({
          id: e.task_id!, projectId: e.project_id, parentId: p.parent_id ?? null, kind: p.kind, title: p.title,
          department: p.department, agent: p.agent ?? null, deps: p.deps ?? [], acceptance: p.acceptance ?? [],
          input: p.input ?? "", status: "planning", place: "hq", attempts: 0, subagents: [], artifacts: [],
          logs: [{ at: now, text: "建立任務" }], createdAt: now, accepted: false,
        });
        break;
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
          t.status = "dispatching"; t.agent = p.agent; t.model = p.model; t.sessionId = e.session_id;
          log(t, `指派給 ${AGENTS[p.agent as AgentId].name}（${p.reason}）`);
          if (p.from && p.from !== p.to) { t.place = "road"; move("dispatch", p.from, p.to, [t.id]); } else t.place = p.to;
        }
        break;
      case "agent.started":
        if (t) { t.place = p.place ?? t.agent!; log(t, `agent session 啟動 ${e.session_id}`); }
        break;
      case "task.started":
        if (t) {
          t.status = "running"; t.attempts = p.attempt ?? t.attempts; t.startedAt ??= now; t.blockedReason = undefined;
          if (p.place) t.place = p.place; else if (t.place === "road") t.place = t.agent!;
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
        if (t) {
          t.status = p.approval ? "awaiting_approval" : "blocked";
          t.blockedReason = p.reason;
          log(t, `${p.approval ? "等待核准" : "受阻"}：${p.reason}`);
        }
        break;
      case "approval.requested":
        this.s.approvals.push({
          id: p.approval_id, taskId: e.task_id, question: p.question, detail: p.detail, options: p.options,
          recommended: p.recommended ?? 0, requestedAt: now,
        });
        if (this.s.project && !e.task_id) this.s.project.state = "awaiting";
        if (this.s.project && e.task_id) this.s.project.state = "awaiting";
        if (!e.task_id) move("project", "hq", "checkpoint", []);
        this.milestone({ title: "等你決定", summary: p.question, who: "總部", check: "pending", taskId: e.task_id }, now);
        break;
      case "approval.resolved": {
        const a = this.s.approvals.find((x) => x.id === p.approval_id);
        if (a) { a.resolved = p.choice; a.resolvedAt = now; }
        if (this.s.project && a && this.s.project.state === "awaiting" && !this.s.approvals.some((x) => x.resolved === undefined)) this.s.project.state = "running";
        const m = this.s.project?.milestones.find((x) => x.check === "pending" && x.title === "等你決定" && x.summary === a?.question);
        if (m && a) { m.check = "passed"; m.title = "你已決定"; m.summary = `${a.question} → ${a.options[p.choice]}`; m.at = now; }
        if (a && !a.taskId) move("project", "checkpoint", "queue", []);
        break;
      }
      case "task.completed":
        if (t) {
          t.status = "reviewing"; t.finishedAt = now; t.tokens = p.tokens; t.cost = p.cost;
          log(t, "agent 回報完成（尚未驗收）");
        }
        break;
      case "agent.stopped":
        if (t) log(t, `agent session 結束 ${e.session_id}`);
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
        if (t) { t.failure = p.reason; t.place = "qa"; log(t, `審查未通過：${p.reason}`); }
        if (this.s.project) this.s.project.revisions++;
        this.milestone({ title: "品檢未通過，退回修正", summary: `${t?.title}：${p.reason}`, who: `審查員（${AGENTS[p.reviewer as AgentId]?.name}）`, check: "failed", taskId: e.task_id, evidence: p.evidence }, now);
        break;
      case "revision.requested":
        if (t) { t.status = "revision"; t.place = "road"; move("revision", "qa", t.agent!, [t.id]); log(t, `退回 ${AGENTS[t.agent!].name}：${p.instructions}`); }
        break;
      case "review.passed":
        if (t) {
          t.accepted = true; t.status = "completed"; t.failure = undefined; t.place = "qa";
          log(t, "通過獨立驗收");
          const parent = t.parentId ? this.task(t.parentId) : undefined;
          this.milestone({
            title: t.kind === "feature" ? "整合版本通過最終審查" : `完成：${t.title}`, summary: p.summary,
            who: `${AGENTS[t.agent!].name} 實作，${AGENTS[p.reviewer as AgentId].name} 驗收${parent ? `（${parent.title}）` : ""}`,
            check: "passed", evidence: p.evidence, limits: p.limits, taskId: t.id,
          }, now);
        }
        break;
      case "artifact.transferred":
        if (t) { t.place = "road"; move("artifact", p.from, p.to, [t.id]); log(t, `成果送往${PLACE_LABEL[p.to as PlaceId]}`); }
        break;
      case "task.failed":
        if (t) { t.status = "failed"; t.failure = p.reason; log(t, `失敗：${p.reason}`); }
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
          move("delivery", "qa", "delivery", this.s.tasks.filter((x) => x.kind === "subtask").map((x) => x.id));
          this.milestone({ title: "已送達", summary: "所有子任務通過驗收，成果已統整回報", who: "總部", check: "passed", evidence: p.report?.files?.slice(0, 3) }, now);
        }
        break;
    }
    this.persist();
  }

  private milestone(m: Omit<Milestone, "id" | "at">, at: number) {
    if (!this.s.project) return;
    this.s.project.milestones.push({ id: `ms${++this.seq}`, at, ...m });
  }

  /** 持久化追蹤：專案與里程碑寫進 localStorage，重新整理後仍在「追蹤」頁 */
  persist(final = false) {
    const p = this.s.project;
    if (!p) return;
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
    this.s.archive = this.s.project ? this.s.archive.filter((x) => x.id === this.s.project!.id) : [];
    try { localStorage.setItem(ARCHIVE_KEY, JSON.stringify(this.s.archive)); } catch { /* 略過 */ }
    this.notify();
  }
}
