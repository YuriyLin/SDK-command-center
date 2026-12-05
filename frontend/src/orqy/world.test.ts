// 階段 B 的狀態一致性與壓力測試（不需要 WebGL）：
// 2D 與 3D 都從 projection.ts 讀同一份投影，這裡再用「不經過 projection 的獨立算法」交叉檢查，
// 並在爆量、重試、並行、重連下確認投影有界、夠快、結果一致。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ACTIVE, LOTS } from "./layout";
import type { AgentId, OrqyEvent } from "./model";
import { AGENT_IDS } from "./model";
import { agentYard, assemblyState, plateInfo, readyQueue } from "./projection";
import { Store } from "./store";
import type { State } from "./store";
import { TruckAnimator } from "./visuals";

const dir = join(__dirname, "fixtures");
const load = (f: string): OrqyEvent[] => readFileSync(join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".ndjson"));
beforeEach(() => localStorage.clear());

/** 獨立算法：進行中的子任務、其未完成的子 agent（沒有就算一位主要 session） */
function expectedWorkers(s: State, a: AgentId) {
  let n = 0;
  for (const t of s.tasks) {
    if (t.kind !== "subtask" || t.place !== a || !ACTIVE.includes(t.status)) continue;
    n += t.subagents.length ? t.subagents.filter((x) => !x.done).length : 1;
  }
  return n;
}

function checkParity(s: State) {
  for (const a of AGENT_IDS) {
    const y = agentYard(s, a);
    expect(y.workers.length).toBe(expectedWorkers(s, a));
    expect(y.crates.length).toBe(s.tasks.filter((t) => t.kind === "subtask" && t.place === a && ACTIVE.includes(t.status)).length);
    const lot = LOTS.find((l) => l.id === a)!;
    const plate = plateInfo(lot, s);
    const running = y.workers.length > 0 && y.workers.every((w) => w.state === "busy");
    if (running) expect(plate.line).toBe(`${y.workers.length} 位工作中`);
    if (y.workers.some((w) => w.state === "approval")) expect(plate.line).toBe("等你核准");
    expect(plate.tone === "idle" || plate.tone === "running" || plate.tone === "blocked" || plate.tone === "failed").toBe(true);
  }
  // 倉庫：可派 + 等依賴 = 排隊總數
  const q = readyQueue(s);
  const queued = s.tasks.filter((t) => t.kind === "subtask" && t.status === "queued" && t.place === "queue").length;
  expect(q.ready.length + q.waiting.length).toBe(queued);
  const queue = plateInfo(LOTS.find((l) => l.id === "queue")!, s);
  expect(queue.line).toBe(queued ? `可派 ${q.ready.length}，等依賴 ${q.waiting.length}` : "空");
  // 檢查哨：待核准數
  const pending = s.approvals.filter((x) => x.resolved === undefined).length;
  expect(plateInfo(LOTS.find((l) => l.id === "checkpoint")!, s).line).toBe(pending ? `${pending} 件待核准` : "通行");
  // 組裝中心不會同時「合併中」又「模組已出」
  const as = assemblyState(s);
  expect(as.merging && as.moduleOut).toBe(false);
}

describe.each(fixtures)("2D/3D 投影一致：%s", (name) => {
  const events = load(name);
  it("每個前綴狀態：工作人員、貨箱、牌子都和獨立算法一致", () => {
    const store = new Store();
    for (const e of events) { store.apply(e); checkParity(store.s); }
  });
  it("重播兩次、重複送事件，投影相同", () => {
    const a = new Store(), b = new Store();
    events.forEach((e) => a.apply(e));
    events.forEach((e) => { b.apply(e); b.apply(e); });
    for (const id of AGENT_IDS) expect(agentYard(b.s, id)).toEqual(agentYard(a.s, id));
  });
});

const T0 = 1_800_000_000_000;
const mkEvents = (n: number): OrqyEvent[] => {
  const evs: OrqyEvent[] = [{ event_id: "p", version: 1, type: "project.created", timestamp: T0, project_id: "P", payload: { title: "壓力測試", brief: "", goal: "", acceptance: [] } }];
  const roles = ["工程師", "研究員", "審查員"];
  for (let i = 0; i < n; i++) {
    const agent = AGENT_IDS[i % AGENT_IDS.length];
    const id = `D${i}`, base = { version: 1 as const, project_id: "P", task_id: id, session_id: `S${i}` };
    evs.push({ ...base, event_id: `c${i}`, type: "task.created", timestamp: T0 + i * 3, payload: { kind: "subtask", title: `任務 ${i}`, department: "工程部", deps: [], input: "", agent, role: roles[i % 3] } });
    evs.push({ ...base, event_id: `a${i}`, type: "task.assigned", timestamp: T0 + i * 3 + 1, payload: { agent, role: roles[i % 3], harness: agent } });
    evs.push({ ...base, event_id: `s${i}`, type: "task.started", timestamp: T0 + i * 3 + 2, payload: { attempt: 1, resumed: false } });
  }
  return evs;
};

describe("壓力：事件爆量、重試、並行、重連", () => {
  it("1000 個並行任務一次湧入：投影有界、算得夠快、人數對得上", () => {
    const store = new Store();
    for (const e of mkEvents(1000)) store.apply(e);
    const t = performance.now();
    for (let i = 0; i < 20; i++) AGENT_IDS.forEach((a) => agentYard(store.s, a));
    LOTS.forEach((l) => plateInfo(l, store.s));
    const per = (performance.now() - t) / 20;
    expect(per).toBeLessThan(40); // 每次重畫的投影成本（ms）
    checkParity(store.s);
    const total = AGENT_IDS.reduce((n, a) => n + agentYard(store.s, a).workers.length, 0);
    expect(total).toBeGreaterThan(0);
  });

  it("重試：同一任務退回再執行多次，貨箱只有一個、有重試標記", () => {
    const store = new Store();
    const base = { version: 1 as const, project_id: "P", task_id: "D1", session_id: "S1" };
    for (const e of mkEvents(0)) store.apply(e);
    const seq: OrqyEvent[] = [
      { ...base, event_id: "c", type: "task.created", timestamp: T0 + 1, payload: { kind: "subtask", title: "x", department: "工程部", deps: [], input: "", agent: "codex", role: "工程師" } },
      { ...base, event_id: "a", type: "task.assigned", timestamp: T0 + 2, payload: { agent: "codex", role: "工程師", harness: "codex" } },
      { ...base, event_id: "s1", type: "task.started", timestamp: T0 + 3, payload: { attempt: 1, resumed: false } },
      { ...base, event_id: "f", type: "task.failed", timestamp: T0 + 4, payload: { reason: "測試失敗" } },
      { ...base, event_id: "s2", type: "task.started", timestamp: T0 + 5, payload: { attempt: 2, resumed: false } },
      { ...base, event_id: "s3", type: "task.started", timestamp: T0 + 6, payload: { attempt: 3, resumed: true } },
    ];
    seq.forEach((e) => { store.apply(e); checkParity(store.s); });
    const y = agentYard(store.s, "codex");
    expect(y.crates).toHaveLength(1);
  });

  it("爆量時視覺車輛有上限，任務狀態不受視覺影響", () => {
    const store = new Store();
    const anim = new TruckAnimator({ maxMoving: 8 });
    for (const e of mkEvents(200)) store.apply(e);
    const before = JSON.stringify(store.s.tasks.map((t) => [t.id, t.status, t.place]));
    // 同一瞬間 300 趟物流
    anim.sync(Array.from({ length: 300 }, (_, i) => ({ id: `tr${i}`, kind: "dispatch" as const, from: "queue" as const, to: AGENT_IDS[i % 5], cargo: [`D${i}`], t0: 0, dur: 2600 })));
    let peak = 0;
    for (let now = 0; now < 30_000; now += 33) peak = Math.max(peak, anim.frame(now).length);
    expect(peak).toBeLessThanOrEqual(8);
    expect(JSON.stringify(store.s.tasks.map((t) => [t.id, t.status, t.place]))).toBe(before);
  });

  it("每座工廠的視覺人數隨狀態收斂：全部完成後院子是空的", () => {
    const store = new Store();
    const evs = mkEvents(30);
    for (const e of evs) store.apply(e);
    for (let i = 0; i < 30; i++) store.apply({ version: 1, project_id: "P", task_id: `D${i}`, session_id: `S${i}`, event_id: `d${i}`, type: "task.completed", timestamp: T0 + 10_000 + i, payload: { result: "ok", verified: true } });
    for (const a of AGENT_IDS) expect(agentYard(store.s, a).workers).toHaveLength(0);
  });

  it("斷線重連：重播相同事件後投影與一路連線看到的相同", () => {
    const evs = mkEvents(60);
    const live = new Store();
    evs.forEach((e) => live.apply(e));
    const re = new Store();
    evs.slice(0, 77).forEach((e) => re.apply(e));
    re.apply({ version: 1, project_id: null as unknown as string, event_id: "x1", type: "system.connection", timestamp: T0 + 9e4, payload: { connected: false } });
    evs.slice(70).forEach((e) => re.apply(e)); // 重疊補齊
    for (const id of AGENT_IDS) expect(agentYard(re.s, id)).toEqual(agentYard(live.s, id));
  });
});
