// 契約測試：後端轉換器產生的真實事件格式（fixtures/*.ndjson），餵給前端 Store。
// 重點：重複、重播、斷線重連、狀態恢復、突發、重試，結果都必須和「照順序套一次」完全相同。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { OrqyEvent } from "./model";
import { LiveSource } from "./live";
import { Store } from "./store";

const dir = join(__dirname, "fixtures");
const load = (f: string): (OrqyEvent & { seq: number })[] =>
  readFileSync(join(dir, f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".ndjson"));
const rel = (evs: OrqyEvent[]) => evs.map((e) => ({ ...e, timestamp: e.timestamp - evs[0].timestamp }));

/** 比較用的狀態：不含 clock（隨播放變動）與 events（顯示用的記錄） */
const view = (s: Store) => JSON.parse(JSON.stringify({ ...s.s, clock: 0, events: s.s.events.length, transfers: [], archive: [] }));
const fresh = () => { localStorage.clear(); return new Store(); };
const applyAll = (store: Store, evs: OrqyEvent[]) => { for (const e of evs) store.apply(e); return store; };

beforeEach(() => localStorage.clear());

/** 完整事件，以及到「第二個專案開始」之前的事件（fixture 結尾會換專案，換專案後前一個專案的任務就收進追蹤紀錄了） */
const variants = (events: OrqyEvent[]): [string, OrqyEvent[]][] => {
  const second = events.findIndex((e, i) => e.type === "project.created" && i > 0 && e.project_id !== events.find((x) => x.type === "project.created")!.project_id);
  return second > 0 ? [["全部事件", events], ["第一個專案", events.slice(0, second)]] : [["全部事件", events]];
};

describe.each(fixtures)("真實事件重播：%s", (name) => {
  const all = rel(load(name));

  describe.each(variants(all))("%s", (_label, events) => {
    const straight = view(applyAll(fresh(), events));

    it("套用後狀態合理", () => {
      const s = applyAll(fresh(), events).s;
      expect(s.project).not.toBeNull();
      for (const t of s.tasks) expect(["planning", "queued", "dispatching", "running", "blocked", "awaiting_approval", "reviewing", "revision", "completed", "failed", "cancelled"]).toContain(t.status);
    });

    it("每個事件都送兩次（重送、重連補齊）結果相同", () => {
      expect(view(applyAll(fresh(), events.flatMap((e) => [e, e])))).toEqual(straight);
    });

    it("從中途斷線，用重疊的範圍補齊，結果相同", () => {
      for (const cut of [2, Math.floor(events.length / 2), events.length - 1]) {
        const store = applyAll(fresh(), events.slice(0, cut));
        applyAll(store, events.slice(Math.max(0, cut - 3)));
        expect(view(store)).toEqual(straight);
      }
    });

    it("重新整理後從頭重播（記憶體清空），結果相同", () => {
      expect(view(applyAll(fresh(), events))).toEqual(straight);
    });

    it("任何一個前綴的狀態，和即時看到那一刻的狀態相同（Workflow Replay）", () => {
      for (let n = 1; n <= events.length; n++) {
        const live = fresh();
        events.slice(0, n).forEach((e) => live.apply(e));
        const replay = applyAll(fresh(), events.slice(0, n));
        expect(view(replay)).toEqual(view(live));
      }
    });
  });
});

describe("lifecycle fixture 的具體內容", () => {
  const events = rel(load("lifecycle.ndjson"));
  const first = variants(events)[1][1]; // 第一個專案結束時的狀態

  it("委派變成任務，Provider 與 Role 分開記錄", () => {
    const s = applyAll(fresh(), first).s;
    const d2 = s.tasks.find((t) => t.id === "d2")!;
    expect(d2.agent).toBe("codex");
    expect(d2.role).toBe("engineer");
    expect(d2.department).toBe("工程部");
    expect(s.tasks.find((t) => t.id === "d1")!.role).toBe("researcher");
  });

  it("agent 回報完成不等於驗收；失敗留在失敗", () => {
    const s = applyAll(fresh(), first).s;
    const d1 = s.tasks.find((t) => t.id === "d1")!;
    expect(d1.status).toBe("reviewing");
    expect(d1.accepted).toBe(false);
    expect(s.tasks.find((t) => t.id === "d2")!.status).toBe("failed");
  });

  it("第二個專案開始時，第一個專案收進追蹤紀錄且保持已送達", () => {
    const s = applyAll(fresh(), events).s;
    expect(s.project!.id).toBe("t2");
    const first = s.archive.find((p) => p.id === "t1")!;
    expect(first.state).toBe("delivered");
    expect(first.source).toBe("real");
    expect(first.milestones.map((m) => m.title)).toContain("已送達");
    expect(first.rollup?.length).toBe(2);
  });

  it("決定事項：待決定、已決定、里程碑跟著更新", () => {
    const upTo = (title: string) => events.slice(0, events.findIndex((e) => e.type === title) + 1);
    const asked = applyAll(fresh(), upTo("approval.requested")).s;
    expect(asked.approvals[0].resolved).toBeUndefined();
    expect(asked.project!.state).toBe("awaiting");
    const done = applyAll(fresh(), upTo("approval.resolved")).s;
    expect(done.approvals[0].resolved).toBe(0);
    expect(done.project!.milestones.some((m) => m.title === "你已決定")).toBe(true);
  });

  it("專案層級的阻塞變成里程碑，解除後標成已解除", () => {
    const p = applyAll(fresh(), events).s.archive.find((x) => x.id === "t1")!;
    expect(p.milestones.some((m) => m.title === "阻塞已解除")).toBe(true);
    expect(p.milestones.some((m) => m.title === "專案受阻")).toBe(false);
  });

  it("未驗證的里程碑不會被當成通過", () => {
    const p = applyAll(fresh(), events).s.archive.find((x) => x.id === "t1")!;
    const draft = p.milestones.find((m) => m.title === "後端草稿")!;
    expect(draft.check).toBe("info");
    expect(draft.limits).toContain("尚未驗證");
    expect(p.milestones.find((m) => m.title === "研究完成")!.check).toBe("passed");
  });

  it("連線中斷與恢復有記錄，目前狀態是已連線", () => {
    const store = applyAll(fresh(), events);
    expect(store.s.connection.connected).toBe(true);
    expect(store.s.events.filter((e) => e.type === "system.connection").length).toBe(3);
  });

  it("沒有模擬資料：真實專案的預算與 token 都是空的", () => {
    const p = applyAll(fresh(), events).s.archive.find((x) => x.id === "t1")!;
    expect(p.budgetUsd).toBe(0);
    for (const t of applyAll(fresh(), first).s.tasks) { expect(t.tokens).toBeUndefined(); expect(t.cost).toBeUndefined(); }
  });
});

describe("real-run fixture（真實 CLI 執行）的具體內容", () => {
  const events = rel(load("real-run.ndjson"));

  it("部門依角色分開，三個子任務都有回報結果", () => {
    const s = applyAll(fresh(), events).s;
    const subs = s.tasks.filter((t) => t.kind === "subtask");
    expect(Object.fromEntries(subs.map((t) => [t.role, t.department]))).toEqual({ 工程師: "工程部", 研究員: "研究部", 審查員: "品質部" });
    for (const t of subs) {
      expect(t.status).toBe("reviewing"); // agent 回報完成，不等於驗收
      expect(t.logs.some((l) => l.text.startsWith("回報："))).toBe(true);
    }
  });

  it("provider 401 變成紅色的 Agent 錯誤里程碑；工具核准不會變成要你決定的事項", () => {
    const s = applyAll(fresh(), events).s;
    const err = s.project!.milestones.find((m) => m.title === "Agent 錯誤")!;
    expect(err.check).toBe("failed");
    expect(err.summary).toContain("401");
    expect(s.approvals).toEqual([]);
    expect(s.project!.state).toBe("delivered");
  });
});

describe("突發、並行、重試", () => {
  const ev = (n: number, type: OrqyEvent["type"], task: string | undefined, payload: Record<string, any> = {}): OrqyEvent => ({
    event_id: `x${n}`, version: 1, type, timestamp: n * 10, project_id: "pp", task_id: task, session_id: task && `s-${task}`, payload,
  });

  it("1 秒內灌入 500 個事件：不漏、不重、順序正確", () => {
    const evs: OrqyEvent[] = [ev(0, "project.created", undefined, { title: "壓力測試" })];
    for (let i = 0; i < 10; i++) {
      evs.push(ev(evs.length, "task.created", `k${i}`, { kind: "subtask", title: `任務 ${i}`, agent: "codex", deps: [] }));
      evs.push(ev(evs.length, "task.assigned", `k${i}`, { agent: i % 2 ? "codex" : "claude", role: "engineer" }));
    }
    for (let i = 0; evs.length < 500; i++) evs.push(ev(evs.length, "agent.output", `k${i % 10}`, { line: `輸出 ${i}` }));
    const t0 = performance.now();
    const store = applyAll(fresh(), evs);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(store.s.tasks.filter((t) => t.kind === "subtask").length).toBe(10);
    const logs = store.s.tasks.find((t) => t.id === "k0")!.logs.filter((l) => l.text.startsWith("›")).length;
    expect(logs).toBe(Math.ceil((500 - 21) / 10));
    expect(store.s.events.length).toBeLessThanOrEqual(600);
  });

  it("同一個任務重試 3 次：用同一個 ID，嘗試次數遞增，最後完成", () => {
    const evs = [
      ev(0, "project.created", undefined, { title: "重試" }),
      ev(1, "task.created", "r1", { kind: "subtask", title: "不穩的任務", agent: "codex", deps: [] }),
      ev(2, "task.assigned", "r1", { agent: "codex" }),
      ev(3, "task.started", "r1", { attempt: 1 }), ev(4, "task.failed", "r1", { reason: "逾時" }),
      ev(5, "task.started", "r1", { attempt: 2 }), ev(6, "task.failed", "r1", { reason: "逾時" }),
      ev(7, "task.started", "r1", { attempt: 3 }), ev(8, "task.completed", "r1", {}),
    ];
    const s = applyAll(fresh(), evs).s;
    const t = s.tasks.find((x) => x.id === "r1")!;
    expect(s.tasks.filter((x) => x.id === "r1").length).toBe(1);
    expect(t.attempts).toBe(3);
    expect(t.status).toBe("reviewing");
    expect(t.logs.filter((l) => l.text.startsWith("失敗")).length).toBe(2);
  });

  it("並行：同一個 Provider 同時多個任務，各自狀態獨立", () => {
    const evs: OrqyEvent[] = [ev(0, "project.created", undefined, { title: "並行" })];
    for (const id of ["a", "b", "c"]) {
      evs.push(ev(evs.length, "task.created", id, { kind: "subtask", title: id, agent: "codex", deps: [] }));
      evs.push(ev(evs.length, "task.assigned", id, { agent: "codex" }));
      evs.push(ev(evs.length, "task.started", id, { attempt: 1 }));
    }
    evs.push(ev(evs.length, "task.blocked", "b", { reason: "等輸入" }));
    evs.push(ev(evs.length, "task.completed", "c", {}));
    const by = Object.fromEntries(applyAll(fresh(), evs).s.tasks.filter((t) => t.kind === "subtask").map((t) => [t.id, t.status]));
    expect(by).toEqual({ a: "running", b: "blocked", c: "reviewing" });
  });

  it("事件先到、任務還不存在（亂序）：不會丟例外，之後補上任務也不會壞", () => {
    const store = fresh();
    expect(() => store.apply(ev(1, "task.started", "ghost", { attempt: 1 }))).not.toThrow();
    store.apply(ev(0, "project.created", undefined, { title: "亂序" }));
    expect(store.s.tasks.length).toBe(0);
  });
});

describe("LiveSource：序號、缺口、重連", () => {
  const msg = (seq: number, e: OrqyEvent) => ({ kind: "orqy_event" as const, seq, event: e });
  const evs = rel(load("lifecycle.ndjson"));

  it("依序套用並記住最後的 seq；重複的 seq 被丟掉", () => {
    const live = new LiveSource(fresh(), () => "tok", () => "ws://x");
    for (const e of evs.slice(0, 5)) live.handle(msg(e.seq, e));
    live.handle(msg(evs[2].seq, evs[2]));
    expect(live.lastSeq).toBe(evs[4].seq);
  });

  it("中間漏了事件時不套用，等重連從最後連續的 seq 補齊", () => {
    const store = fresh();
    const live = new LiveSource(store, () => "tok", () => "ws://x");
    live.handle(msg(evs[0].seq, evs[0]));
    live.handle(msg(evs[3].seq, evs[3])); // 缺 2、3
    expect(live.lastSeq).toBe(evs[0].seq);
    expect(store.s.events.length).toBe(1);
  });

  it("orqy_sync 之後狀態是 live", () => {
    const live = new LiveSource(fresh(), () => "tok", () => "ws://x");
    live.handle({ kind: "orqy_sync", last_seq: 0 });
    expect(live.status).toBe("live");
  });

  it("後端不通或 token 錯時，probe 回報原因，不進入真實模式", async () => {
    const live = new LiveSource(fresh(), () => "bad", () => "ws://x");
    const f = (async () => new Response("no", { status: 401 })) as typeof fetch;
    expect(await live.probe(f)).toBe(false);
    expect(live.error).toContain("token");
    expect(live.status).toBe("unavailable");
    const html = (async () => new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    expect(await live.probe(html)).toBe(false);
    const ok = (async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    expect(await live.probe(ok)).toBe(true);
  });
});
