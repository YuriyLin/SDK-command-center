// 園區版面與路線：2D（Park.tsx）與 3D（world3d/）共用同一份座標，兩邊的位置不會各算各的。
import type { PlaceId, Transfer } from "./model";
import { AGENT_IDS } from "./model";

export interface Lot { id: PlaceId; x: number; y: number; w: number; d: number; h: number; row: "back" | "front" }
export const BACK_Y = 0.5, BACK_D = 3, LANE_R = 6.0, LANE_L = 7.0, FRONT_Y = 8.3;
export const LOTS: Lot[] = [
  ...AGENT_IDS.map((id, i) => ({ id, x: 0.5 + i * 4.8, y: BACK_Y, w: 3.6, d: BACK_D, h: 1.5, row: "back" as const })),
  { id: "queue", x: 0.4, y: FRONT_Y, w: 4.2, d: 3.2, h: 1.7, row: "front" },
  { id: "checkpoint", x: 5.0, y: 7.9, w: 0.9, d: 0.9, h: 0.9, row: "front" },
  { id: "hq", x: 6.4, y: FRONT_Y, w: 5.4, d: 3.4, h: 2.7, row: "front" },
  { id: "qa", x: 12.4, y: FRONT_Y, w: 3.4, d: 3.0, h: 1.5, row: "front" },
  { id: "assembly", x: 16.4, y: FRONT_Y, w: 3.6, d: 3.0, h: 1.9, row: "front" },
  { id: "delivery", x: 20.6, y: FRONT_Y, w: 3.2, d: 3.0, h: 1.3, row: "front" },
];
export const lot = (id: PlaceId) => LOTS.find((l) => l.id === id);
export function dock(id: PlaceId): [number, number] {
  if (id === "entrance") return [-0.8, 6.5];
  const l = lot(id)!;
  if (id === "checkpoint") return [l.x + l.w / 2, 7.45];
  return l.row === "back" ? [l.x + l.w / 2, BACK_Y + BACK_D + 0.9] : [l.x + l.w / 2, 7.65];
}
export function route(k: Transfer): [number, number][] {
  const a = dock(k.from), b = dock(k.to);
  const lane = b[0] >= a[0] ? LANE_R : LANE_L;
  return [a, [a[0], lane], [b[0], lane], b];
}
export function along(path: [number, number][], f: number) {
  const segs = path.slice(1).map((q, i) => ({ a: path[i], b: q, len: Math.hypot(q[0] - path[i][0], q[1] - path[i][1]) }));
  const total = segs.reduce((n, s) => n + s.len, 0) || 1;
  let dist = f * total;
  for (const s of segs) {
    if (dist <= s.len || s === segs[segs.length - 1]) {
      const t = s.len ? Math.min(1, dist / s.len) : 1;
      const axis: "x" | "y" = Math.abs(s.b[0] - s.a[0]) >= Math.abs(s.b[1] - s.a[1]) ? "x" : "y";
      const dir = axis === "x" ? Math.sign(s.b[0] - s.a[0]) || 1 : Math.sign(s.b[1] - s.a[1]) || 1;
      return { p: [s.a[0] + (s.b[0] - s.a[0]) * t, s.a[1] + (s.b[1] - s.a[1]) * t] as [number, number], axis, dir };
    }
    dist -= s.len;
  }
  return { p: path[path.length - 1], axis: "x" as const, dir: 1 };
}
export const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export const ACTIVE = ["running", "blocked", "awaiting_approval"];
