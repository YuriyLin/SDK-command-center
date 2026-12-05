// 階段 B 驗收測試：
// 1. 同一份真實事件檔，2D（SVG）與 3D（Three.js）實際畫出來的實體完全相同
// 2. 加入第 6、7 個 Provider，原有建築座標不變
// 3. 壓力：1 秒 500 個事件、重試 3 次、五座工廠滿載、中途斷線重連，動畫層與目標狀態保持一致，最後狀態正確
// 4. 沒有 WebGL 時自動顯示 SVG 園區
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { create } from "@react-three/test-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import type { Object3D } from "three";
import { beforeEach, describe, expect, it } from "vitest";
import { MockGenerator, SAMPLE_PROMPTS } from "./mock";
import type { OrqyEvent } from "./model";
import Park from "./Park";
import { Store } from "./store";
import WorldStage from "./WorldStage";
import { LayoutStore, allocate, buildLayout } from "./world/layout";
import type { WorldView } from "./world/project";
import { projectWorld, providersIn, signature } from "./world/project";
import { StressRun, stressEvents } from "./world/stress";
import { Director, MAX_LEGS, pointAt, smoothPath } from "./world3d/director";
import WorldContent from "./world3d/WorldContent";

const fresh = () => { localStorage.clear(); return new Store(); };
const load = (f: string): OrqyEvent[] => {
  const evs = readFileSync(join(__dirname, "fixtures", f), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return evs.map((e: OrqyEvent) => ({ ...e, timestamp: e.timestamp - evs[0].timestamp }));
};

beforeEach(() => localStorage.clear());

// ---------- 兩個渲染層實際畫出的實體 ----------
function keys2D(world: WorldView): string[] {
  const html = renderToStaticMarkup(<Park world={world} sel={null} onSelect={() => {}} reduced={false} />);
  return [...html.matchAll(/data-oq="([^"]*)"/g)].map((m) => m[1].replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/&quot;/g, '"')).sort();
}
async function keys3D(world: WorldView): Promise<string[]> {
  const r = await create(<WorldContent world={world} sel={null} onSelect={() => {}} reduced={false} director={new Director()} />);
  const out: string[] = [];
  (r.scene.instance as Object3D).traverse((o) => { if (o.userData?.oq) out.push(o.userData.oq); });
  await r.unmount();
  return out.sort();
}

/** 每套用一個事件就拍一張世界快照；時鐘推到事件後 900ms，讓運送中的車也被比到 */
function snapshots(events: OrqyEvent[], every = 1): WorldView[] {
  const store = fresh();
  const layouts = new LayoutStore(null);
  const out: WorldView[] = [];
  events.forEach((e, i) => {
    store.apply(e);
    if (i % every && i !== events.length - 1) return;
    store.tick(e.timestamp + 900);
    out.push(projectWorld(store.s, layouts.ensure(providersIn(store.s))));
  });
  return out;
}

describe("2D 與 3D 投影一致（同一份事件，兩邊畫出相同的實體）", () => {
  for (const f of ["real-run.ndjson", "lifecycle.ndjson"]) {
    it(`真實事件檔 ${f}：每一個事件之後都相同`, async () => {
      const worlds = snapshots(load(f));
      expect(worlds.length).toBeGreaterThan(10);
      for (const w of worlds) {
        const two = keys2D(w), three = await keys3D(w);
        expect(three).toEqual(two);
        expect(two).toEqual(signature(w));
      }
    }, 60000);
  }

  it("示範模式整趟（含核准、退回修正、組裝、交付）：取樣比對都相同，且真的比到了車、工作人員、貨箱", async () => {
    const store = fresh();
    const mock = new MockGenerator(store);
    mock.command(SAMPLE_PROMPTS[0]);
    const layouts = new LayoutStore(null);
    const seen = new Set<string>();
    for (let step = 0; step < 4000 && mock.running; step++) {
      for (const a of store.s.approvals) if (a.resolved === undefined) mock.resolveApproval(a.id, a.recommended);
      mock.advance(100);
      if (step % 15) continue;
      const w = projectWorld(store.s, layouts.ensure(providersIn(store.s)));
      const two = keys2D(w);
      expect(await keys3D(w)).toEqual(two);
      for (const k of two) seen.add(k.split(":")[0]);
    }
    expect(store.s.project?.state).toBe("delivered");
    for (const kind of ["place", "crate", "worker", "vehicle", "container", "barrier"]) expect(seen).toContain(kind);
  }, 120000);

  it("壓力事件（500 個）：最後狀態兩邊相同", async () => {
    const worlds = snapshots(stressEvents(), 50);
    for (const w of worlds) expect(await keys3D(w)).toEqual(keys2D(w));
  }, 60000);
});

describe("穩定版面", () => {
  const coords = (l: ReturnType<typeof buildLayout>) => Object.fromEntries(l.lots.map((x) => [x.id, [x.x, x.y, x.w, x.d, x.h]]));

  it("內建五座工廠的位置跟 Stage 1 相同", () => {
    const l = new LayoutStore(null).layout;
    expect(l.lots.filter((x) => x.kind === "factory").map((x) => [x.id, x.x])).toEqual([
      ["claude", 0.5], ["codex", 5.3], ["antigravity", 10.1], ["hermes", 14.9], ["opencode", 19.7],
    ]);
  });

  it("加入第 6、7 個 Provider 後，原有建築座標完全不變，新地塊往外加、不重疊", () => {
    const ls = new LayoutStore(null);
    const before = coords(ls.layout);
    const after6 = ls.ensure(["claude", "gemini-cli"]);
    const after7 = ls.ensure(["aider"]);
    for (const [id, c] of Object.entries(before)) {
      expect(coords(after6)[id]).toEqual(c);
      expect(coords(after7)[id]).toEqual(c);
    }
    const lots = after7.lots;
    const g = lots.find((x) => x.id === "gemini-cli")!, a = lots.find((x) => x.id === "aider")!;
    const maxOld = Math.max(...Object.values(before).map((c) => c[0] + c[2]));
    expect(g.x).toBeGreaterThan(maxOld - 1e-9 - 4.8); // 第 6 個接在第 5 個後面
    expect(a.x).toBeGreaterThan(g.x);
    for (const p of lots) for (const q of lots) {
      if (p === q) continue;
      const overlap = p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.d && q.y < p.y + p.d;
      expect(overlap, `${p.id} 與 ${q.id} 重疊`).toBe(false);
    }
    expect(after7.extent.x1).toBeGreaterThan(a.x + a.w);
  });

  it("地塊分配存下來：重新整理（重建）後一樣；新 provider 的出現順序不影響舊的", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const a = new LayoutStore(storage);
    a.ensure(["p6"]); a.ensure(["p7"]);
    const b = new LayoutStore(storage);
    expect(coords(b.layout)).toEqual(coords(a.layout));
    expect(allocate(["p8", "p6"], b.slots).p6).toBe(b.slots.p6);
  });

  it("新 provider 的任務會出現在新工廠，2D 與 3D 一樣", async () => {
    const store = fresh();
    const ev = (n: number, type: OrqyEvent["type"], task: string | undefined, payload = {}): OrqyEvent => ({ event_id: `np${n}`, version: 1, type, timestamp: n * 10, project_id: "np", task_id: task, payload });
    [ev(0, "project.created", undefined, { title: "新 provider" }), ev(1, "task.created", "x1", { kind: "subtask", title: "x", agent: "gemini-cli" }),
      ev(2, "task.started", "x1", { attempt: 1, place: "gemini-cli" })].forEach((e) => store.apply(e));
    const w = projectWorld(store.s, new LayoutStore(null).ensure(providersIn(store.s)));
    const keys = keys2D(w);
    expect(keys).toContain("place:gemini-cli:running:1 位工作中");
    expect(await keys3D(w)).toEqual(keys);
  });
});

describe("動畫層：目標狀態分離與壓力", () => {
  const view = (s: Store) => JSON.parse(JSON.stringify({ ...s.s, clock: 0, events: s.s.events.length, transfers: [], archive: [], connection: null }));

  it("1 秒灌入 500 個事件、五座工廠滿載、重試 3 次、中途斷線 600ms 重連：每一幀動畫都對得上目標，最後狀態正確", () => {
    const events = stressEvents();
    expect(events.length).toBe(500);
    expect(events[events.length - 1].timestamp).toBeLessThanOrEqual(1000);

    const store = fresh();
    let now = 0;
    const run = new StressRun(store, () => {}, () => now);
    const director = new Director();
    const layouts = new LayoutStore(null);
    let frames = 0, maxVehicles = 0, busiest = 0, worst = 0;
    run.begin();
    while (run.phase !== "done" && now < 20000) {
      now += 16;
      run.step();
      if (store.s.connection.connected === true && frames > 0 && run.phase === "burst" && now > 1000 && now < 1100) director.snap();
      const t = performance.now();
      const w = projectWorld(store.s, layouts.ensure(providersIn(store.s)));
      director.sync(w, false);
      director.frame(w, 16, false);
      worst = Math.max(worst, performance.now() - t);
      frames++;
      // 動畫層的車 = 目標狀態的車，一台不多、一台不少
      expect([...director.tracks.keys()].sort()).toEqual(w.vehicles.map((v) => v.key).sort());
      for (const tr of director.tracks.values()) {
        expect(tr.legs.length).toBeLessThanOrEqual(MAX_LEGS);
        expect(Number.isFinite(tr.x) && Number.isFinite(tr.y) && Number.isFinite(tr.heading)).toBe(true);
        if (!tr.legs.length) {
          // 沒有銜接段時，車一定在自己的路線上
          const path = smoothPath(tr.v.path);
          const d = Math.min(...Array.from({ length: 101 }, (_, i) => { const p = pointAt(path, i / 100).p; return Math.hypot(p[0] - tr.x, p[1] - tr.y); }));
          expect(d).toBeLessThan(0.35);
        }
      }
      // 一個貨箱同時只在一台車上
      const cargo = w.vehicles.flatMap((v) => v.cargo);
      expect(new Set(cargo).size).toBe(cargo.length);
      maxVehicles = Math.max(maxVehicles, w.vehicles.length);
      busiest = Math.max(busiest, w.places.filter((p) => p.lot.kind === "factory" && p.plate.tone !== "idle").length);
    }
    expect(run.phase).toBe("done");
    expect(maxVehicles).toBeGreaterThan(1);
    expect(busiest).toBe(5); // 五座工廠同時有工作
    expect(worst).toBeLessThan(50); // 投影＋動畫一幀的最壞時間（毫秒）

    // 最後狀態 = 照順序乾淨地套一次
    const straight = fresh();
    for (const e of events) straight.apply(e);
    straight.tick(1e9); store.tick(1e9);
    const a = view(store), b = view(straight);
    expect(a.tasks).toEqual(b.tasks);
    expect(a.approvals).toEqual(b.approvals);
    expect(a.project.milestones.map((m: { title: string }) => m.title)).toEqual(b.project.milestones.map((m: { title: string }) => m.title));
    const retry = store.task("codex-0")!;
    expect(retry.attempts).toBe(3);
    expect(retry.accepted).toBe(true);
    expect(store.s.project!.revisions).toBe(2);
    // 動畫收尾後沒有殘留的車
    expect(director.tracks.size).toBe(0);
  });

  it("重連、重新整理：動畫層直接跳到目標，不補播", () => {
    const store = fresh();
    for (const e of stressEvents()) store.apply(e);
    store.s.clock = 0; store.tick(800);
    const w = projectWorld(store.s, new LayoutStore(null).layout);
    expect(w.vehicles.length).toBeGreaterThan(0);
    const d = new Director(); // 新的 Director = 重新整理
    d.sync(w, false);
    for (const tr of d.tracks.values()) expect(tr.legs.length).toBe(0);
    const v = w.vehicles[0];
    const tr = d.tracks.get(v.key)!;
    expect(tr.shown).toBeGreaterThan(0); // 直接在路線中途，不從頭開
  });

  it("減少動態：車停在路線中點，跟 2D 一樣", () => {
    const store = fresh();
    for (const e of stressEvents()) store.apply(e);
    store.s.clock = 0; store.tick(700);
    const w = projectWorld(store.s, new LayoutStore(null).layout);
    const d = new Director();
    d.sync(w, true);
    d.frame(w, 16, true);
    for (const tr of d.tracks.values()) {
      const mid = pointAt(smoothPath(tr.v.path), 0.5).p;
      expect(Math.hypot(mid[0] - tr.x, mid[1] - tr.y)).toBeLessThan(1e-6);
    }
  });

  it("同一個貨箱接連換車（品檢退回又送審）：新車從舊位置接過去，排隊不超過 3 段", () => {
    const store = fresh();
    const ev = (n: number, type: OrqyEvent["type"], payload: Record<string, unknown> = {}): OrqyEvent => ({ event_id: `h${n}`, version: 1, type, timestamp: n * 40, project_id: "h", task_id: n ? "k" : undefined, payload });
    store.apply(ev(0, "project.created", { title: "接力" }));
    store.apply(ev(1, "task.created", { kind: "subtask", title: "k", agent: "codex" }));
    store.apply(ev(2, "task.queued"));
    store.apply(ev(3, "task.assigned", { agent: "codex" }));
    const layout = new LayoutStore(null).layout;
    const d = new Director();
    store.tick(200); let w = projectWorld(store.s, layout); d.sync(w, false); d.frame(w, 16, false);
    let n = 4;
    for (let i = 0; i < 6; i++) {
      store.apply(ev(n++, "review.requested", { from: "codex", reviewer: "claude" }));
      store.apply(ev(n++, "revision.requested", { instructions: "再改" }));
      store.tick(n * 40);
      w = projectWorld(store.s, layout);
      d.sync(w, false);
      d.frame(w, 16, false);
      const mine = [...d.tracks.values()].filter((tr) => tr.v.cargo.includes("k"));
      expect(mine.length).toBe(1);
      for (const tr of mine) expect(tr.legs.length).toBeLessThanOrEqual(MAX_LEGS);
    }
    expect(d.stats.legs + d.stats.dropped).toBeGreaterThan(0);
  });
});

describe("備援：沒有 WebGL", () => {
  it("沒有 WebGL 時顯示 SVG 園區與說明，3D 按鈕停用", () => {
    const store = fresh();
    for (const e of load("real-run.ndjson")) store.apply(e);
    const html = renderToStaticMarkup(<WorldStage s={store.s} sel={null} onSelect={() => {}} reduced={false} webgl={false} />);
    expect(html).toContain("oq-park");
    expect(html).toContain("沒有 WebGL");
    expect(html).toMatch(/<button aria-pressed="false" disabled="" title="沒有 WebGL">3D<\/button>/);
    // 2D 備援畫出的實體跟投影一致（功能不缺）
    expect([...html.matchAll(/data-oq="/g)].length).toBe(signature(projectWorld(store.s, new LayoutStore(null).ensure(providersIn(store.s)))).length);
  });

  it("有 WebGL 時先顯示載入中（3D 程式延遲載入），不會先載入 Three.js", () => {
    const store = fresh();
    const html = renderToStaticMarkup(<WorldStage s={store.s} sel={null} onSelect={() => {}} reduced={false} webgl={true} />);
    expect(html).toContain("載入 3D 場景");
    expect(html).not.toContain("oq-park\"");
  });
});
