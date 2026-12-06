// 階段 C：瓶頸辨識、Agent Inspection、人工介入、Workflow Replay。
// 主要用階段 A 在 Yuriy 電腦上錄下的真實事件（real-run.ndjson）驗證，合成資料只用來測新欄位。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyze } from "./bottleneck";
import { deriveSessions } from "./inspect";
import { liveActions } from "./live";
import { MockGenerator } from "./mock";
import type { OrqyEvent } from "./model";
import { Replayer, horizon, normalize, parseNdjson } from "./replay";
import { Store } from "./store";
import { knownProgress } from "./views";

const text = (f: string) => readFileSync(join(__dirname, "fixtures", f), "utf8");
const events = (f: string) => parseNdjson(text(f)).events;
const at = (f: string, n?: number) => { const r = new Replayer(events(f)); r.seek(n ?? r.length); return r; };

beforeEach(() => localStorage.clear());

describe("Agent Inspection：真實錄製", () => {
  const r = at("real-run.ndjson");
  const sessions = deriveSessions(r.store.s);
  const by = (id: string) => sessions.find((x) => x.id === id)!;

  it("列出 5 個 session，包含沒有對應委派的總管 session", () => {
    expect(sessions.map((x) => x.id)).toEqual(["orqy-real-run-1", "orqy-real-run-2", "orqy-real-run-3", "orqy-real-run-4", "orqy-real-run-5"]);
    expect(by("orqy-real-run-1").linked).toBe(false);
    expect(by("orqy-real-run-2").linked).toBe(false);
    expect(by("orqy-real-run-1").provider).toBeNull(); // 不猜
    expect(["orqy-real-run-3", "orqy-real-run-4", "orqy-real-run-5"].map((id) => by(id).provider)).toEqual(["codex", "hermes", "claude"]);
  });

  it("總管第一個 session 的 401 錯誤，以及之後被結束", () => {
    const x = by("orqy-real-run-1");
    expect(x.errors).toHaveLength(1);
    expect(x.errors[0].message).toContain("401");
    expect(x.errors[0].retrying).toBe(true);
    expect(x.state).toBe("stopped");
  });

  it("總管第二個 session 的工具核准都有結果", () => {
    const x = by("orqy-real-run-2");
    expect(x.toolApprovals.length).toBe(3);
    expect(x.toolApprovals.every((a) => a.resolvedAt !== undefined)).toBe(true);
    expect(x.toolApprovals.map((a) => a.choice)).toContain("Always Allow");
  });

  it("worker 回報完只是閒置（AO 沒有結束 session），不當成已結束", () => {
    for (const id of ["orqy-real-run-3", "orqy-real-run-4", "orqy-real-run-5"]) {
      expect(by(id).state).toBe("idle");
      expect(by(id).idleAfterReport).toBe(true);
    }
  });
});

describe("瓶頸辨識：真實錄製", () => {
  const r = at("real-run.ndjson");
  const a = analyze(r.store.s);
  const kinds = (k: string) => a.items.filter((x) => x.kind === k);

  it("交付物回報完成但沒有獨立驗收（審查員自己的委派不算）", () => {
    expect(kinds("review_gap").map((x) => x.taskId).sort()).toEqual(["dlg_7cbb31548d", "dlg_d39ecdcdca"]);
    for (const x of kinds("review_gap")) {
      expect(x.evidence).toHaveLength(1);
      expect(r.store.s.events.find((e) => e.event_id === x.evidence[0])!.type).toBe("task.completed");
    }
  });

  it("總管 session 的 401 列為 agent 錯誤，附證據事件，已結案所以不是正在卡住", () => {
    const e = kinds("agent_error");
    expect(e).toHaveLength(1);
    expect(e[0].sessionId).toBe("orqy-real-run-1");
    expect(e[0].evidence).toEqual(["act:e1777b4f-b59f-4ea5-a369-99402a2aa065"]);
    expect(e[0].detail).toContain("被結束");
  });

  it("專案已送達：沒有正在卡住的項目，也沒有猜出來的依賴瓶頸", () => {
    expect(a.items.filter((x) => x.open)).toEqual([]);
    expect(kinds("dependency")).toEqual([]);
  });

  it("資料缺口：沒有依賴紀錄、審查結論沒綁定、總管 session 沒有委派", () => {
    expect(a.gaps.some((g) => g.includes("depends_on"))).toBe(true);
    expect(a.gaps.some((g) => g.includes("dlg_ce37b4f0b4") && g.includes("reviewer_delegation_id"))).toBe(true);
    expect(a.gaps.some((g) => g.includes("2 個 session"))).toBe(true);
  });

  it("時間分布只用事件時間：三段相加等於建立到送達", () => {
    const s = r.store.s;
    for (const t of a.timings) {
      const task = s.tasks.find((x) => x.id === t.taskId)!;
      if (t.isReview) { expect(t.reviewMs).toBe(0); continue; }
      expect(t.queueMs + t.runMs + t.reviewMs).toBe(s.project!.deliveredAt! - task.createdAt);
    }
    expect(a.timings.find((t) => t.taskId === "dlg_ce37b4f0b4")!.isReview).toBe(true);
  });

  it("進度：真實錄製沒有任何驗收，0 個完成", () => {
    const f = r.store.s.tasks.find((t) => t.kind === "feature")!;
    expect(knownProgress(r.store.s, f)).toMatchObject({ done: 0 });
  });

  it("重播到中途：總管第一個 session 還在 401 重試時，是正在卡住的錯誤", () => {
    const idx = r.events.findIndex((e) => e.type === "agent.error") + 1;
    const mid = at("real-run.ndjson", idx);
    const e = analyze(mid.store.s).items.find((x) => x.kind === "agent_error")!;
    expect(e.open).toBe(true);
    expect(e.severity).toBe("high");
  });
});

describe("依賴與審查綁定：合成資料（真的 Tracker 規則＋真的轉換器）", () => {
  const r = at("stage-c-synthetic.ndjson");
  const s = r.store.s;
  const t = (id: string) => s.tasks.find((x) => x.id === id)!;

  it("依賴進到任務圖", () => {
    expect(t("dlg_c03").deps).toEqual(["dlg_c02"]);
    expect(t("dlg_c04").deps).toEqual(["dlg_c02"]);
  });

  it("獨立審查通過才驗收；審查員的委派標成審查，不算進度分母；里程碑沒有重複", () => {
    expect(t("dlg_c02").accepted).toBe(true);
    expect(t("dlg_c02").reviewer).toBe("claude");
    expect(t("dlg_c03").accepted).toBe(false);
    expect(t("dlg_c03").failure).toBe("缺少錯誤碼表");
    expect(t("dlg_c04").reviewOf).toEqual(["dlg_c02", "dlg_c03"]);
    const f = s.tasks.find((x) => x.kind === "feature")!;
    expect(knownProgress(s, f)).toMatchObject({ done: 1, total: 2 });
    const titles = s.project!.milestones.map((m) => m.title);
    expect(titles.filter((x) => x.startsWith("審查通過"))).toHaveLength(1);
    expect(s.project!.milestones.find((m) => m.title === "審查通過：登入 API")!.taskIds).toEqual(["dlg_c02"]);
  });

  it("介入事件：記在時間軸，不改任務狀態", () => {
    const before = at("stage-c-synthetic.ndjson", r.length - 1).store.s.tasks.find((x) => x.id === "dlg_c03")!.status;
    expect(t("dlg_c03").status).toBe(before);
    const m = s.project!.milestones.find((x) => x.intervention)!;
    expect(m.title).toBe("你介入：重試 dlg_c03");
    expect(m.check).toBe("info");
  });

  it("沒有資料缺口的警告（依賴和審查都有記錄）", () => {
    const a = analyze(s);
    expect(a.gaps.filter((g) => g.includes("depends_on") || g.includes("reviewer_delegation_id"))).toEqual([]);
    expect(a.items.find((x) => x.kind === "review_gap" && x.taskId === "dlg_c02")).toBeUndefined();
    expect(a.items.find((x) => x.kind === "review_gap" && x.taskId === "dlg_c03")).toBeDefined();
  });
});

describe("Workflow Replay", () => {
  const snap = (st: Store) => JSON.parse(JSON.stringify({ ...st.s, clock: 0, transfers: [], archive: [], events: st.s.events.map((e) => e.event_id) }));

  it.each(["real-run.ndjson", "stage-c-synthetic.ndjson", "lifecycle.ndjson"])("%s：跳到第 i 個 = 從頭依序套用到 i；往回拖也一樣", (f) => {
    const evs = normalize(events(f));
    const r = new Replayer(events(f));
    const order = [...Array(evs.length + 1).keys()];
    for (const i of [...order, ...order.reverse(), 3, evs.length, 0, Math.floor(evs.length / 2)]) {
      r.seek(i);
      const ref = new Store({ persist: false });
      evs.slice(0, i).forEach((e) => ref.apply(e));
      ref.tick(horizon(evs, i) + 60_000);
      expect(snap(r.store)).toEqual(snap(ref));
    }
  });

  it("重播不讀也不寫 localStorage", () => {
    localStorage.setItem("orqy_tracking_v1", JSON.stringify([{ id: "X", title: "舊的示範專案" }]));
    const spy = vi.spyOn(localStorage, "setItem");
    const r = at("real-run.ndjson");
    expect(r.store.s.archive).toEqual([]);
    r.seek(0); r.seek(r.length);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("播放：空檔超過 3 秒會壓縮，最後狀態等於全部套用", () => {
    const r = new Replayer(events("real-run.ndjson"));
    r.seek(0);
    r.setSpeed(16);
    r.setPlaying(true);
    let frames = 0;
    while (r.playing && frames < 10_000) { r.advance(100); frames++; }
    expect(r.index).toBe(r.length);
    expect(frames).toBeLessThan(2000); // 真實紀錄跨了好幾個小時，沒有壓縮的話要播很久
    const ref = at("real-run.ndjson");
    expect(r.store.s.project).toEqual(ref.store.s.project);
  });

  it("相對時間以專案建立為 0；壞掉的行會被略過", () => {
    const { events: evs, bad } = parseNdjson(text("real-run.ndjson") + "\nnot json\n{\"x\":1}\n");
    expect(bad).toBe(2);
    expect(normalize(evs).find((e) => e.type === "project.created")!.timestamp).toBe(0);
  });
});

describe("人工介入", () => {
  it("示範模式：停止 → 取消並記錄；重試 → 退回後重新執行（第 2 次）", async () => {
    const store = new Store({ persist: false });
    const mock = new MockGenerator(store);
    mock.start("建立一個支援登入、論文管理與 AI 問答的網站");
    const run = (ms: number) => { for (let i = 0; i < ms / 100; i++) mock.advance(100); };
    run(6000);
    mock.resolveApproval("A-1", 0);
    let target;
    for (let i = 0; i < 600 && !target; i++) { run(100); target = store.s.tasks.find((t) => t.kind === "subtask" && t.status === "running"); }
    expect(target).toBeDefined();
    const id = target!.id;
    const r1 = await mock.intervene({ action: "stop", taskId: id, note: "方向不對" });
    expect(r1.ok).toBe(true);
    expect(store.task(id)!.status).toBe("cancelled");
    const ms = store.s.project!.milestones.filter((m) => m.intervention);
    expect(ms.map((m) => m.title)).toEqual([`你介入：停止 ${id}`]);
    run(20_000);
    expect(store.task(id)!.status).toBe("cancelled"); // 停止後不會自己跑回來
    const r2 = await mock.intervene({ action: "retry", taskId: id });
    expect(r2.ok).toBe(true);
    run(3000);
    expect(store.task(id)!.status).toBe("running");
    expect(store.task(id)!.attempts).toBe(2);
    expect((await mock.intervene({ action: "instruct", taskId: id, note: "" })).ok).toBe(false);
    expect((await mock.intervene({ action: "stop", taskId: "nope" })).ok).toBe(false);
  });

  it("真實模式：送到後端 /api/orqy/intervene，失敗的步驟照實回報", async () => {
    const calls: { url: string; body: any }[] = [];
    const fake = (ok: boolean) => (async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok, steps: [{ step: "結束 worker session", ok }, ...(ok ? [] : [])].map((x) => ok ? x : { ...x, error: "HTTP 404" }) }), { status: 200 });
    }) as typeof fetch;
    const a = liveActions(() => "tok", () => "tt_1", fake(true));
    const r = await a.intervene!({ action: "stop", taskId: "dlg_1", note: "停" });
    expect(calls[0]).toEqual({ url: "/api/orqy/intervene", body: { action: "stop", project_id: "tt_1", task_id: "dlg_1", note: "停" } });
    expect(r.ok).toBe(true);
    const bad = await liveActions(() => "tok", () => "tt_1", fake(false)).intervene!({ action: "stop", taskId: "dlg_1" });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain("HTTP 404");
    const none = await liveActions(() => "tok", () => undefined, fake(true)).intervene!({ action: "retry", taskId: "dlg_1" });
    expect(none.ok).toBe(false);
  });

  it("介入失敗的事件記成失敗的里程碑", () => {
    const st = new Store({ persist: false });
    const base = { version: 1 as const, project_id: "p", session_id: undefined };
    st.apply({ ...base, event_id: "a", type: "project.created", timestamp: 0, payload: { title: "P" } } as OrqyEvent);
    st.apply({ ...base, event_id: "b", type: "task.created", timestamp: 1, task_id: "d1", payload: { kind: "subtask", title: "T", agent: "codex" } } as OrqyEvent);
    st.apply({ ...base, event_id: "c", type: "task.started", timestamp: 2, task_id: "d1", payload: {} } as OrqyEvent);
    st.apply({ ...base, event_id: "d", type: "intervention.recorded", timestamp: 3, task_id: "d1",
      payload: { action: "stop", ok: false, steps: [{ step: "結束 worker session", ok: false, error: "沒有可送達的 session" }] } } as OrqyEvent);
    expect(st.task("d1")!.status).toBe("running");
    const m = st.s.project!.milestones.at(-1)!;
    expect(m.check).toBe("failed");
    expect(m.limits).toEqual(["結束 worker session：沒有可送達的 session"]);
  });
});

describe("真實模式：事件紀錄裡有好幾個專案", () => {
  it("Agent Inspection 與瓶頸只看目前的專案", () => {
    const st = new Store({ persist: false });
    for (const e of normalize(events("real-run.ndjson"))) st.apply(e);
    for (const e of normalize(events("stage-c-synthetic.ndjson"))) st.apply({ ...e, timestamp: e.timestamp + 10_000_000 });
    expect(st.s.project!.id).toBe("tt_c01");
    const ids = deriveSessions(st.s).map((x) => x.id);
    expect(ids.some((x) => x.startsWith("orqy-real-run"))).toBe(false);
    expect(ids).toEqual(["sandbox-1", "sandbox-2", "sandbox-3"]);
    expect(analyze(st.s).items.some((x) => x.sessionId?.startsWith("orqy-real-run"))).toBe(false);
  });
});
