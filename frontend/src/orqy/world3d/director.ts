// 動畫層：只決定「車子現在畫在哪裡」，不碰任務狀態。
// 目標狀態（哪些車在路上、各自走到第幾成）由世界投影＋時鐘決定；這裡把畫面平滑地追上目標：
// - 突發合併：同路線同時出發的運送在投影層已合併成一台車
// - 同一個貨箱換了下一趟（例如品檢退回又送審），新車從舊車的位置接過去，最多排 3 段，超過直接跳到目標
// - 重連、重新整理、背景分頁回來、落後太多：直接跳到目標，不補播
// - 減少動態：車輛停在路線中點，跟 2D 一致
import type { VehicleView, WorldView } from "../world/project";
import { progressOf } from "../world/project";

export const MAX_LEGS = 3;
const SNAP_GAP = 0.35; // 落後超過這麼多（路線比例）就直接跳
const LEG_MS = 260; // 一段銜接動畫的時間（毫秒，會依排隊長度壓縮）

export interface Leg { from: [number, number]; to: [number, number]; t: number; dur: number }
export interface Track {
  key: string;
  v: VehicleView;
  shown: number; // 目前畫出的路線比例（0–1，已套用緩動）
  legs: Leg[]; // 開上路線之前要先走完的銜接段
  x: number; y: number; heading: number; wheel: number;
}

export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export function pointAt(path: [number, number][], f: number): { p: [number, number]; dir: [number, number] } {
  const segs = path.slice(1).map((q, i) => ({ a: path[i], b: q, len: Math.hypot(q[0] - path[i][0], q[1] - path[i][1]) }));
  const total = segs.reduce((n, s) => n + s.len, 0) || 1;
  let dist = Math.min(1, Math.max(0, f)) * total;
  for (const s of segs) {
    if (dist <= s.len || s === segs[segs.length - 1]) {
      const t = s.len ? Math.min(1, dist / s.len) : 1;
      const dir: [number, number] = s.len ? [(s.b[0] - s.a[0]) / s.len, (s.b[1] - s.a[1]) / s.len] : [1, 0];
      return { p: [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t], dir };
    }
    dist -= s.len;
  }
  return { p: path[path.length - 1], dir: [1, 0] };
}

/** 轉角換成小半徑的弧（二次貝茲取樣），車輛轉彎是弧線而不是折線 */
const smoothCache = new WeakMap<[number, number][], [number, number][]>();
export function smoothPath(path: [number, number][], radius = 0.45): [number, number][] {
  const hit = smoothCache.get(path);
  if (hit) return hit;
  const out: [number, number][] = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const a = path[i - 1], q = path[i], b = path[i + 1];
    const la = Math.hypot(q[0] - a[0], q[1] - a[1]), lb = Math.hypot(b[0] - q[0], b[1] - q[1]);
    const r = Math.min(radius, la / 2, lb / 2);
    if (r < 1e-3) { out.push(q); continue; }
    const p0: [number, number] = [q[0] - ((q[0] - a[0]) / la) * r, q[1] - ((q[1] - a[1]) / la) * r];
    const p2: [number, number] = [q[0] + ((b[0] - q[0]) / lb) * r, q[1] + ((b[1] - q[1]) / lb) * r];
    for (let k = 0; k <= 6; k++) {
      const t = k / 6, u = 1 - t;
      out.push([u * u * p0[0] + 2 * u * t * q[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * q[1] + t * t * p2[1]]);
    }
  }
  out.push(path[path.length - 1]);
  smoothCache.set(path, out);
  return out;
}
function rounded(path: [number, number][], f: number) { return pointAt(smoothPath(path), f); }

export class Director {
  tracks = new Map<string, Track>();
  /** 下一次同步時直接跳到目標（重連、重新整理、背景分頁回來） */
  private snapNext = true;
  private lastClock = 0;
  stats = { snaps: 0, merges: 0, legs: 0, dropped: 0 };

  snap() { this.snapNext = true; }

  /** 跟目標狀態對齊：新增、移除車輛。每次世界改變或每一幀都可以呼叫 */
  sync(world: WorldView, reduced: boolean) {
    const clock = world.clock;
    if (clock < this.lastClock - 1) this.snapNext = true; // 時鐘倒退：重設或重播
    this.lastClock = clock;
    const snap = this.snapNext || reduced;
    const next = new Map<string, Track>();
    const gone = [...this.tracks.values()].filter((t) => !world.vehicles.some((v) => v.key === t.key));
    for (const v of world.vehicles) {
      const old = this.tracks.get(v.key);
      const target = reduced ? 0.5 : ease(progressOf(v, clock));
      if (old) { old.v = v; if (snap) { old.shown = target; old.legs = []; } next.set(v.key, old); continue; }
      const start = pointAt(v.path, snap ? target : 0);
      const tr: Track = { key: v.key, v, shown: snap ? target : 0, legs: [], x: start.p[0], y: start.p[1], heading: Math.atan2(start.dir[1], start.dir[0]), wheel: 0 };
      if (!snap && target > SNAP_GAP) { tr.shown = target; this.stats.snaps++; }
      // 同一個貨箱上一趟還沒畫完就換車：從舊位置接過來，排隊最多 3 段
      const prev = gone.find((g) => g.v.cargo.some((c) => v.cargo.includes(c)));
      if (prev && !snap && tr.shown < SNAP_GAP) {
        const legs = [...prev.legs, { from: [prev.x, prev.y] as [number, number], to: v.path[0], t: 0, dur: LEG_MS }];
        if (legs.length > MAX_LEGS) { this.stats.dropped++; tr.legs = []; tr.shown = target; }
        else { tr.legs = legs; tr.x = prev.x; tr.y = prev.y; tr.heading = prev.heading; this.stats.legs++; }
      }
      next.set(v.key, tr);
    }
    this.tracks = next;
    if (this.snapNext) { this.snapNext = false; this.stats.snaps++; }
    if (reduced || snap) for (const t of this.tracks.values()) this.place(t);
  }

  /** 每一幀：往目標推進（指數緩動），算出位置、車頭方向與車輪轉角 */
  frame(world: WorldView, dtMs: number, reduced: boolean) {
    for (const t of this.tracks.values()) {
      const target = reduced ? 0.5 : ease(progressOf(t.v, world.clock));
      const px = t.x, py = t.y;
      if (t.legs.length) {
        const leg = t.legs[0];
        leg.t += dtMs * Math.max(1, t.legs.length); // 排越多走越快
        const k = Math.min(1, leg.t / leg.dur);
        t.x = leg.from[0] + (leg.to[0] - leg.from[0]) * ease(k);
        t.y = leg.from[1] + (leg.to[1] - leg.from[1]) * ease(k);
        if (k >= 1) t.legs.shift();
        if (target - t.shown > SNAP_GAP) { t.legs = []; t.shown = target; this.stats.snaps++; this.place(t); }
      } else {
        if (target - t.shown > SNAP_GAP || target < t.shown - 0.02) { t.shown = target; this.stats.snaps++; }
        else t.shown += (target - t.shown) * (1 - Math.exp(-dtMs / 90));
        this.place(t);
      }
      const moved = Math.hypot(t.x - px, t.y - py);
      if (moved > 1e-4) {
        const want = Math.atan2(t.y - py, t.x - px);
        let d = want - t.heading;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        t.heading += d * Math.min(1, dtMs / 70);
        t.wheel += moved / 0.13;
      }
    }
  }

  private place(t: Track) {
    const r = rounded(t.v.path, t.shown);
    t.x = r.p[0]; t.y = r.p[1];
    t.heading = Math.atan2(r.dir[1], r.dir[0]);
  }
}
