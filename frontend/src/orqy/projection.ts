// 從 State 投影出「世界裡每樣東西長什麼樣」。2D（Park.tsx）與 3D（world3d/）都讀這裡，
// 所以兩邊的牌子文字、工作人員數、貨箱數一定一致（有測試檢查）。
import type { AgentId, PlaceId, Task } from "./model";
import { AGENTS, PLACE_LABEL } from "./model";
import type { State } from "./store";
import type { Lot } from "./layout";
import { ACTIVE } from "./layout";

export type Tone = "idle" | "running" | "blocked" | "failed" | "queued" | "review" | "done";

export function plateInfo(l: Lot, s: State): { title: string; line: string; tone: Tone; mono: boolean } {
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const here = subs.filter((t) => t.place === l.id);
  let title = PLACE_LABEL[l.id];
  let line = "";
  let tone = "idle";
  const mono = l.id in AGENTS;
  if (mono) {
    const a = l.id as AgentId;
    title = AGENTS[a].cli;
    const active = here.filter((t) => ACTIVE.includes(t.status));
    const workers = active.reduce((n, t) => n + (t.subagents.length ? t.subagents.filter((x) => !x.done).length : 1), 0);
    const done = subs.filter((t) => t.agent === a && t.accepted).length;
    if (active.some((t) => t.status === "awaiting_approval")) { line = "等你核准"; tone = "blocked"; }
    else if (active.some((t) => t.status === "blocked")) { line = "受阻"; tone = "failed"; }
    else if (active.length) { line = `${workers} 位工作中`; tone = "running"; }
    else line = done ? `已驗收 ${done}` : "閒置";
  } else if (l.id === "hq") {
    title = "指揮總部";
    const st = s.project?.state;
    line = st === "planning" ? "規劃中" : st === "awaiting" ? "等你決定" : st === "running" ? "調度中" : st === "delivered" ? "已交付" : "待命";
    tone = st === "planning" || st === "running" ? "running" : st === "awaiting" ? "blocked" : st === "delivered" ? "done" : "idle";
  } else if (l.id === "checkpoint") {
    const n = s.approvals.filter((a) => a.resolved === undefined).length;
    line = n ? `${n} 件待核准` : "通行";
    tone = n ? "blocked" : "idle";
  } else if (l.id === "queue") {
    title = "任務倉庫";
    const q = here.filter((t) => t.status === "queued");
    const ready = q.filter((t) => t.deps.every((d) => s.tasks.find((x) => x.id === d)?.accepted)).length;
    line = q.length ? `可派 ${ready}，等依賴 ${q.length - ready}` : "空";
    tone = q.length ? "queued" : "idle";
  } else if (l.id === "qa") {
    const all = s.tasks.filter((t) => t.place === "qa");
    const f = all.some((t) => t.failure && t.status !== "completed");
    const r = all.filter((t) => t.status === "reviewing").length;
    line = f ? "未通過，退回" : r ? `審查 ${r} 箱` : "空";
    tone = f ? "failed" : r ? "review" : "idle";
  } else if (l.id === "assembly") {
    const integ = s.tasks.find((t) => t.id === "T-501");
    const merging = integ && ACTIVE.includes(integ.status) && integ.place === "assembly";
    const total = Math.max(0, subs.length - 1);
    line = merging ? "合併中" : integ?.accepted ? "已完成" : `已到 ${here.length} / ${total}`;
    tone = merging ? "running" : integ?.accepted ? "done" : here.length ? "queued" : "idle";
  } else if (l.id === "delivery") {
    line = s.project?.state === "delivered" ? "已送達" : "等待成品";
    tone = s.project?.state === "delivered" ? "done" : "idle";
  }
  return { title, line, tone: tone as Tone, mono };
}

export type WorkerState = "busy" | "blocked" | "approval";
export interface YardWorker { taskId: string; subagentId?: string; name: string; state: WorkerState }
export interface YardCrate { taskId: string; retry: boolean }

/** 一座 agent 工廠院子裡的貨箱與工作人員（一個進行中任務一個貨箱；子 agent 各一位，沒有就一位主要 session） */
export function agentYard(s: State, id: AgentId): { crates: YardCrate[]; workers: YardWorker[]; color: string } {
  const tasks = s.tasks.filter((t) => t.kind === "subtask" && t.place === id && ACTIVE.includes(t.status));
  const crates: YardCrate[] = [];
  const workers: YardWorker[] = [];
  for (const t of tasks) {
    crates.push({ taskId: t.id, retry: t.attempts > 1 });
    const waiting = t.status !== "running";
    const state: WorkerState = waiting ? (t.status === "awaiting_approval" ? "approval" : "blocked") : "busy";
    const live = t.subagents.length ? t.subagents.filter((sa) => !sa.done) : [{ id: "main", name: "主要 session" }];
    for (const w of live) workers.push({ taskId: t.id, subagentId: w.id === "main" ? undefined : w.id, name: w.name, state });
  }
  return { crates, workers, color: AGENTS[id].color };
}

export function readyQueue(s: State): { ready: Task[]; waiting: Task[] } {
  const queued = s.tasks.filter((t) => t.kind === "subtask" && t.status === "queued" && t.place === "queue");
  const ready = queued.filter((t) => t.deps.every((d) => s.tasks.find((x) => x.id === d)?.accepted));
  return { ready, waiting: queued.filter((t) => !ready.includes(t)) };
}

export function assemblyState(s: State) {
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const integ = s.tasks.find((t) => t.id === "T-501");
  const merging = !!integ && ACTIVE.includes(integ.status) && integ.place === "assembly";
  const moduleOut = !!integ && (integ.accepted || integ.place !== "assembly") && !["queued", "planning", "dispatching"].includes(integ.status);
  return { here: subs.filter((t) => t.place === "assembly"), merging, moduleOut, integ };
}

export const qaTasks = (s: State) => s.tasks.filter((t) => t.place === "qa" && (t.kind === "subtask" || t.id === "T-501"));
export const placeLabel = (id: PlaceId) => PLACE_LABEL[id];
