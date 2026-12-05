// 穩定版面：地塊分配一旦決定就存下來。新的 Provider 只會往外（往東）加地塊，原有建築座標永遠不變。
// 2D（SVG）與 3D（Three.js）讀同一份版面，Blender 腳本讀同一份 kit.json。
import kit from "./kit.json";
import { AGENT_IDS } from "../model";

export type CoreId = "queue" | "checkpoint" | "hq" | "qa" | "assembly" | "delivery";
export interface Lot { id: string; x: number; y: number; w: number; d: number; h: number; row: "back" | "front"; kind: BuildingKind; slot?: number }
export type BuildingKind = keyof typeof kit.buildings;

const L = kit.layout;
const LAYOUT_KEY = "orqy_layout_v1";

export const heightOf = (kind: BuildingKind) => {
  const b = kit.buildings[kind];
  return +(b.floors * b.floorHeight).toFixed(3);
};

/** 地塊分配：provider → 槽位。已有的槽位永遠不改；新的 provider 拿下一個空槽位 */
export function allocate(providers: string[], saved: Record<string, number> = {}): Record<string, number> {
  const out: Record<string, number> = { ...saved };
  const used = new Set(Object.values(out));
  // 五個內建 provider 先拿自己的預設槽位（如果還空著），維持跟 Stage 1 相同的位置
  for (const id of providers) {
    if (id in out) continue;
    const def = (AGENT_IDS as string[]).indexOf(id);
    if (def >= 0 && !used.has(def)) { out[id] = def; used.add(def); }
  }
  for (const id of providers) {
    if (id in out) continue;
    let slot = 0;
    while (used.has(slot)) slot++;
    out[id] = slot; used.add(slot);
  }
  return out;
}

export interface Layout {
  lots: Lot[];
  slots: Record<string, number>;
  /** 園區範圍（x 軸往東延伸） */
  extent: { x0: number; x1: number; y0: number; y1: number };
  laneR: number; laneL: number; roadY0: number; roadY1: number;
}

export function buildLayout(slots: Record<string, number>): Layout {
  const P = L.providerRow;
  const providerLots: Lot[] = Object.entries(slots)
    .sort((a, b) => a[1] - b[1])
    .map(([id, slot]) => ({ id, slot, x: +(P.x0 + slot * P.pitch).toFixed(3), y: P.y, w: P.w, d: P.d, h: heightOf("factory"), row: "back", kind: "factory" }));
  const core: Lot[] = (Object.entries(L.lots) as [CoreId, { x: number; y: number; w: number; d: number }][])
    .map(([id, l]) => ({ id, ...l, h: heightOf(id), row: "front", kind: id }));
  const lots = [...providerLots, ...core];
  const x1 = Math.max(24.4, ...lots.map((l) => l.x + l.w + 0.6));
  return { lots, slots, extent: { x0: -1.2, x1, y0: -0.4, y1: 13.2 }, laneR: L.laneRight, laneL: L.laneLeft, roadY0: L.roadY0, roadY1: L.roadY1 };
}

/** 從 localStorage 讀出已分配的槽位，補上新的 provider 後寫回去 */
export class LayoutStore {
  slots: Record<string, number>;
  private cache: Layout;
  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null = typeof localStorage !== "undefined" ? localStorage : null) {
    let saved: Record<string, number> = {};
    try { saved = JSON.parse(this.storage?.getItem(LAYOUT_KEY) || "{}"); } catch { /* 壞掉的紀錄就從頭分配 */ }
    this.slots = allocate(AGENT_IDS, saved);
    this.cache = buildLayout(this.slots);
    this.save();
  }
  /** 確保這些 provider 都有地塊；有新的才會改變版面（只會往外加） */
  ensure(providers: Iterable<string>): Layout {
    const list = [...providers].filter((p) => !(p in this.slots));
    if (list.length) {
      this.slots = allocate(list, this.slots);
      this.cache = buildLayout(this.slots);
      this.save();
    }
    return this.cache;
  }
  get layout() { return this.cache; }
  private save() { try { this.storage?.setItem(LAYOUT_KEY, JSON.stringify(this.slots)); } catch { /* 略過 */ } }
}

export const lotOf = (layout: Layout, id: string) => layout.lots.find((l) => l.id === id);

export function dock(layout: Layout, id: string): [number, number] {
  if (id === "entrance") return L.entrance as [number, number];
  const l = lotOf(layout, id);
  if (!l) return L.entrance as [number, number];
  if (id === "checkpoint") return [l.x + l.w / 2, 7.45];
  return l.row === "back" ? [l.x + l.w / 2, l.y + l.d + 0.9] : [l.x + l.w / 2, L.frontDockY];
}

/** 車輛路線：出發地裝卸口 → 主幹道（往東走右車道、往西走左車道）→ 目的地裝卸口 */
export function route(layout: Layout, from: string, to: string): [number, number][] {
  const a = dock(layout, from), b = dock(layout, to);
  const lane = b[0] >= a[0] ? layout.laneR : layout.laneL;
  return [a, [a[0], lane], [b[0], lane], b];
}

export function providerColor(id: string, slot = 0): string {
  const c = (kit.providerColors as Record<string, string | string[]>)[id];
  if (typeof c === "string") return c;
  const extra = kit.providerColors._extra;
  return extra[Math.abs(slot - 5) % extra.length];
}

export { kit };
