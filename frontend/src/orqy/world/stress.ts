// 壓力情境：1 秒灌入約 500 個事件。五座工廠同時滿載、同一個任務重試 3 次（品檢退回）、中途斷線重連。
// 測試與畫面上的「壓力測試」按鈕用同一份事件。
import type { AgentId, OrqyEvent } from "../model";
import { AGENTS, AGENT_IDS } from "../model";
import type { Store } from "../store";

export function stressEvents(total = 500, span = 1000, project = "stress"): OrqyEvent[] {
  const evs: Omit<OrqyEvent, "timestamp">[] = [];
  let n = 0;
  const push = (type: OrqyEvent["type"], task: string | undefined, payload: Record<string, any> = {}) =>
    evs.push({ event_id: `${project}-${++n}`, version: 1, type, project_id: project, task_id: task, session_id: task && `s-${task}`, payload });

  push("project.created", undefined, { title: "壓力測試：500 個事件", source: "mock", brief: "五座工廠滿載、重試、斷線重連" });
  push("project.phase_changed", undefined, { phase: 3 });
  const slots: { id: string; agent: AgentId }[] = [];
  for (const a of AGENT_IDS) for (let k = 0; k < AGENTS[a].capacity; k++) slots.push({ id: `${a}-${k}`, agent: a });
  const backlog = AGENT_IDS.map((a, i) => ({ id: `wait-${i}`, agent: a }));
  for (const t of [...slots, ...backlog]) push("task.created", t.id, { kind: "subtask", title: `子任務 ${t.id}`, agent: t.agent, deps: t.id.startsWith("wait") ? [slots[0].id] : [], department: "工程部" });
  for (const t of [...slots, ...backlog]) push("task.queued", t.id);
  // 滿載：每座工廠開滿容量
  for (const t of slots) {
    push("task.assigned", t.id, { agent: t.agent, role: "engineer" });
    push("agent.started", t.id, { place: t.agent });
    push("task.started", t.id, { attempt: 1 });
    if (AGENTS[t.agent].subagents === "native") for (let k = 0; k < 2; k++) push("subagent.spawned", t.id, { subagent_id: `${t.id}-sa${k}`, name: `子 agent ${k + 1}` });
  }
  // 一座工廠的一個任務受阻、一個等核准
  push("task.blocked", "hermes-0", { reason: "等待外部 API 回應" });
  push("task.blocked", "opencode-0", { reason: "要執行 rm -rf build/", approval: true });

  // 同一個任務（codex-0）重試 3 次：完成 → 送審 → 退回 → 修正，第 3 次通過
  const retry = "codex-0";
  for (let attempt = 1; attempt <= 3; attempt++) {
    push("task.completed", retry, {});
    push("review.requested", retry, { from: "codex", reviewer: "claude" });
    if (attempt < 3) {
      push("review.failed", retry, { reviewer: "claude", reason: `第 ${attempt} 次：邊界條件測試失敗`, evidence: ["pytest -k edge"] });
      push("revision.requested", retry, { instructions: "補上邊界條件" });
      push("task.started", retry, { attempt: attempt + 1 });
    } else {
      push("review.passed", retry, { reviewer: "claude", summary: "第 3 次通過", evidence: ["pytest 12 passed"] });
    }
  }
  // 另外兩個任務正常走完：送審、通過、成果送到組裝中心
  for (const id of ["claude-0", "antigravity-0"]) {
    const agent = slots.find((s) => s.id === id)!.agent;
    for (const sa of [0, 1]) if (AGENTS[agent].subagents === "native") push("subagent.completed", id, { subagent_id: `${id}-sa${sa}` });
    push("task.completed", id, {});
    push("review.requested", id, { from: agent, reviewer: agent === "claude" ? "codex" : "claude" });
    push("review.passed", id, { reviewer: agent === "claude" ? "codex" : "claude", summary: "通過", evidence: ["測試通過"] });
    push("artifact.transferred", id, { from: "qa", to: "assembly" });
  }
  // 補滿：agent 的逐行輸出（真實 CLI 的事件大多是這種）
  const live = slots.filter((s) => !["codex-0", "claude-0", "antigravity-0", "hermes-0", "opencode-0"].includes(s.id));
  for (let i = 0; evs.length < total; i++) {
    const t = live[i % live.length];
    push("agent.output", t.id, { line: `[${t.agent}] step ${i}` });
  }
  return evs.map((e, i) => ({ ...e, timestamp: Math.round((i * span) / evs.length) }));
}

/** 畫面上的壓力測試：照時間把事件灌進 Store，中途模擬斷線 600ms，重連後用重疊範圍補齊（含重複事件） */
export class StressRun {
  phase: "idle" | "burst" | "offline" | "resync" | "settling" | "done" = "idle";
  private raf = 0;
  private t0 = 0;
  private applied = 0;
  private offlineAt = 0;
  readonly events = stressEvents();
  private cut = Math.floor(this.events.length * 0.45);

  constructor(private store: Store, private onChange: () => void, private now: () => number = () => performance.now()) {}

  label() {
    return { idle: "", burst: `灌入事件 ${this.applied}/${this.events.length}`, offline: "模擬斷線中…", resync: "重連，補齊事件", settling: "動畫收尾", done: `完成：${this.events.length} 個事件已套用（含斷線重送）` }[this.phase];
  }

  /** 開始（不排程畫面更新；測試用，自己呼叫 step） */
  begin() {
    this.phase = "burst";
    this.t0 = this.now();
    this.applied = 0;
    this.offlineAt = 0;
  }

  start() {
    this.begin();
    const loop = () => { this.step(); if (this.phase !== "done" && this.phase !== "idle") this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  stop() { cancelAnimationFrame(this.raf); this.phase = "idle"; }

  /** 推進一步（測試也直接呼叫） */
  step() {
    const elapsed = this.now() - this.t0;
    const conn = (connected: boolean) => this.store.apply({
      event_id: `stress-conn-${connected ? "up" : "down"}`, version: 1, type: "system.connection", timestamp: elapsed, project_id: "stress", payload: { connected },
    });
    if (this.phase === "burst") {
      const offlineSpan = this.applied >= this.cut ? 600 : 0;
      while (this.applied < this.events.length && this.events[this.applied].timestamp <= elapsed - offlineSpan) {
        if (this.applied === this.cut && this.offlineAt === 0) { this.offlineAt = elapsed; conn(false); this.phase = "offline"; break; }
        this.store.apply(this.events[this.applied++]);
      }
      if (this.applied >= this.events.length) this.phase = "settling";
    } else if (this.phase === "offline") {
      if (elapsed - this.offlineAt >= 600) {
        conn(true);
        this.phase = "resync";
        // 重連：從斷線前 40 個事件開始重送（重複的會被 Store 丟掉）
        for (let i = Math.max(0, this.cut - 40); i < this.cut; i++) this.store.apply(this.events[i]);
        this.phase = "burst";
        this.offlineAt = -1;
      }
    }
    this.store.tick(Math.max(0, elapsed - (this.offlineAt === -1 ? 600 : 0)));
    if (this.phase === "settling" && this.store.s.transfers.length === 0) this.phase = "done";
    this.store.notify();
    this.onChange();
  }
}
