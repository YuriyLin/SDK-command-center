import { describe, expect, it } from "vitest";
import type { Transfer } from "./model";
import { TruckAnimator } from "./visuals";

const tr = (i: number, over: Partial<Transfer> = {}): Transfer => ({ id: `t${i}`, kind: "dispatch", from: "queue", to: "codex", cargo: [`T-${i}`], t0: 0, dur: 2600, ...over });

describe("TruckAnimator（視覺與任務狀態分開）", () => {
  it("爆量：同時行駛的車有上限，其餘排隊，最後全部跑完", () => {
    const a = new TruckAnimator({ maxMoving: 6 });
    a.sync(Array.from({ length: 40 }, (_, i) => tr(i)));
    let peak = 0, now = 0, shown = new Set<string>();
    for (; now < 120_000 && (a.waiting() > 0 || a.moving(now) > 0); now += 50) {
      const f = a.frame(now);
      peak = Math.max(peak, f.length);
      f.forEach((t) => shown.add(t.id));
    }
    expect(peak).toBeLessThanOrEqual(6);
    expect(shown.size).toBe(40);
    expect(a.waiting()).toBe(0);
  });

  it("Store 先把 transfer 刪掉，車仍然跑完這一趟", () => {
    const a = new TruckAnimator();
    a.sync([tr(1)]);
    a.frame(0);
    a.sync([]); // 狀態已經沒有這一趟
    const mid = a.frame(1000);
    expect(mid).toHaveLength(1);
    expect(mid[0].f).toBeGreaterThan(0);
    expect(a.frame(10_000)).toHaveLength(0);
  });

  it("重複同步同一趟不會多出車", () => {
    const a = new TruckAnimator();
    for (let i = 0; i < 5; i++) { a.sync([tr(1), tr(2)]); a.frame(i * 10); }
    expect(a.frame(60).length).toBeLessThanOrEqual(2);
  });

  it("重試：同一個貨箱連續退回再派出，兩趟都會出現", () => {
    const a = new TruckAnimator();
    a.sync([tr(1, { kind: "review", from: "codex", to: "qa" })]);
    a.frame(0);
    a.sync([tr(2, { kind: "revision", from: "qa", to: "codex", cargo: ["T-1"] }), tr(3, { cargo: ["T-1"] })]);
    const ids = new Set<string>();
    for (let t = 0; t < 12_000; t += 100) a.frame(t).forEach((x) => ids.add(x.id));
    expect(ids).toEqual(new Set(["t1", "t2", "t3"]));
  });

  it("並行：多台車路線不同時位置各自獨立", () => {
    const a = new TruckAnimator({ staggerMs: 0 });
    a.sync([tr(1, { to: "codex" }), tr(2, { to: "hermes" })]);
    a.frame(0);
    const f = a.frame(1000);
    expect(f.length).toBe(2);
    expect(f[0].p).not.toEqual(f[1].p);
  });

  it("排隊過長時合併，並且記數（不無限堆積）", () => {
    const a = new TruckAnimator({ maxQueued: 10 });
    a.sync(Array.from({ length: 500 }, (_, i) => tr(i)));
    expect(a.waiting()).toBeLessThanOrEqual(10);
    expect(a.dropped).toBeGreaterThanOrEqual(490);
  });

  it("重連 reset 會清掉舊車", () => {
    const a = new TruckAnimator();
    a.sync([tr(1)]); a.frame(0);
    a.reset();
    expect(a.frame(100)).toHaveLength(0);
  });
});
