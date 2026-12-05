// 3D 物流車的視覺時間軸。跟任務狀態分開：Store 說「有一批貨要從 A 送到 B」，
// 這裡決定車什麼時候出發、跑多久、同時幾台。事件爆量時排隊而不是全部疊在一起，
// 狀態先到、車後到也不會影響任務狀態；Store 先把 transfer 刪掉，車仍會把這一趟跑完。
import type { PlaceId, Transfer } from "./model";
import { along, ease, route } from "./layout";

export interface VisualTruck {
  id: string; kind: Transfer["kind"]; from: PlaceId; to: PlaceId; cargo: string[];
  f: number; p: [number, number]; axis: "x" | "y"; dir: number;
}

interface Slot { tr: Transfer; dur: number; startAt: number | null; seq: number }

export interface AnimatorOptions { maxMoving?: number; staggerMs?: number; maxQueued?: number; minDur?: number; maxDur?: number }

export class TruckAnimator {
  private slots = new Map<string, Slot>();
  private lastStart = -1e9;
  private seq = 0;
  /** 因為排隊太長而被合併掉的趟數（不顯示車，但畫面上要說出來） */
  dropped = 0;
  readonly opt: Required<AnimatorOptions>;

  constructor(o: AnimatorOptions = {}) {
    this.opt = { maxMoving: 8, staggerMs: 240, maxQueued: 60, minDur: 1800, maxDur: 3200, ...o };
  }

  /** 把 Store 目前的 transfers 併進來。已知的不重複、消失的不砍（讓它跑完）。 */
  sync(transfers: Transfer[]) {
    for (const t of transfers) {
      if (this.slots.has(t.id)) continue;
      const dur = Math.min(this.opt.maxDur, Math.max(this.opt.minDur, t.dur));
      this.slots.set(t.id, { tr: t, dur, startAt: null, seq: this.seq++ });
    }
    const waiting = [...this.slots.values()].filter((x) => x.startAt === null).sort((a, b) => a.seq - b.seq);
    for (let i = 0; waiting.length - i > this.opt.maxQueued; i++) { this.slots.delete(waiting[i].tr.id); this.dropped++; }
  }

  /** 連線重建、換專案時呼叫：直接清掉，不要讓舊趟次在新畫面上跑。 */
  reset() { this.slots.clear(); this.dropped = 0; this.lastStart = -1e9; }

  moving(now: number) { return [...this.slots.values()].filter((x) => x.startAt !== null && now - x.startAt < x.dur).length; }
  waiting() { return [...this.slots.values()].filter((x) => x.startAt === null).length; }

  frame(now: number): VisualTruck[] {
    // 收掉已到達的
    for (const [id, x] of this.slots) if (x.startAt !== null && now - x.startAt >= x.dur) this.slots.delete(id);
    // 依序放行排隊中的車
    const queued = [...this.slots.values()].filter((x) => x.startAt === null).sort((a, b) => a.seq - b.seq);
    let moving = this.moving(now);
    for (const x of queued) {
      if (moving >= this.opt.maxMoving || now - this.lastStart < this.opt.staggerMs) break;
      x.startAt = now; this.lastStart = now; moving++;
      // 排隊越長跑得越快，避免積壓
      if (queued.length > this.opt.maxMoving) x.dur = Math.round(x.dur * 0.65);
    }
    const out: VisualTruck[] = [];
    for (const x of this.slots.values()) {
      if (x.startAt === null) continue;
      const f = ease(Math.min(1, Math.max(0, (now - x.startAt) / x.dur)));
      const a = along(route(x.tr), f);
      out.push({ id: x.tr.id, kind: x.tr.kind, from: x.tr.from, to: x.tr.to, cargo: x.tr.cargo, f, p: a.p, axis: a.axis, dir: a.dir });
    }
    return out;
  }
}
