// 世界投影：把 Store 的狀態（任務、核准、運送）轉成「畫面上該出現什麼」。
// 2D（SVG）與 3D（Three.js）都只畫這裡算出來的東西，所以兩邊的狀態一定一致；
// 自動測試會把兩邊實際畫出來的實體拿來比對。位置與動畫不在這裡，由各自的渲染層決定。
import type { PlaceId, Task, Transfer } from "../model";
import { AGENTS, PLACE_LABEL, PLACE_ROLE } from "../model";
import type { State } from "../store";
import type { Layout, Lot } from "./layout";
import { kit, providerColor, route } from "./layout";

export type Selection =
  | { kind: "place"; id: PlaceId }
  | { kind: "task"; id: string }
  | { kind: "truck"; id: string }
  | { kind: "worker"; taskId: string; subagentId?: string }
  | { kind: "approval"; id: string }
  | null;

export type Tone = "idle" | "running" | "blocked" | "queued" | "review" | "done" | "failed";
export const ACTIVE = ["running", "blocked", "awaiting_approval"];
export const INTEGRATION_ID = "T-501";
const P = kit.palette;

export interface CrateView { key: string; taskId?: string; color: string; tag?: "red" | "green"; group: "task" | "waiting" | "ready" | "qa" | "assembly"; index: number }
export interface WorkerView { key: string; taskId: string; subagentId?: string; name: string; color: string; state: "busy" | "blocked" | "approval"; index: number; place: string }
export interface ContainerView { key: string; kind: "planning" | "plan-waiting" | "merging" | "delivered" }
export interface PlaceView {
  id: string;
  lot: Lot;
  label: string;
  role: string;
  /** 建築主色：工廠是 provider 色，其他依 kit.json */
  accent: string;
  plate: { title: string; line: string; tone: Tone; mono: boolean };
  crates: CrateView[];
  workers: WorkerView[];
  container?: ContainerView;
  /** 總部規劃中：窗戶與天線燈亮起 */
  lit?: boolean;
  /** 檢查哨柵欄：有待核准時放下 */
  barrier?: "down" | "up";
  activeCount: number;
}
export interface VehicleView {
  key: string;
  id: string;
  kind: Transfer["kind"];
  from: PlaceId;
  to: PlaceId;
  cargo: string[];
  t0: number;
  end: number;
  big: boolean;
  stripe: string;
  revision: boolean;
  path: [number, number][];
}
export interface WorldView { places: PlaceView[]; vehicles: VehicleView[]; layout: Layout; clock: number }

const known = (id: string): id is keyof typeof AGENTS => id in AGENTS;
export const colorOfProvider = (layout: Layout, id: string | null | undefined) =>
  !id ? P.teal : known(id) ? AGENTS[id].color : providerColor(id, layout.slots[id] ?? 0);
const labelOf = (id: string) => (PLACE_LABEL as Record<string, string>)[id] ?? `${id} 工廠`;
const roleOf = (id: string) => (PLACE_ROLE as Record<string, string>)[id] ?? "Agent Provider 與執行環境";

/** 每個貨箱只出現在最新的一趟運送；同一條路線、同時在路上的運送合併成一台車（突發合併） */
export function vehiclesOf(s: State, layout: Layout): VehicleView[] {
  const latest = new Map<string, Transfer>();
  s.transfers.forEach((t) => { for (const c of t.cargo) { const prev = latest.get(c); if (!prev || prev.t0 <= t.t0) latest.set(c, t); } });
  const groups = new Map<string, { t: Transfer; cargo: string[]; t0: number; end: number }>();
  for (const t of s.transfers) {
    const cargo = t.cargo.filter((c) => latest.get(c) === t);
    if (t.cargo.length && !cargo.length) continue; // 整趟都被後來的運送取代
    const k = `${t.kind}|${t.from}|${t.to}`;
    const g = groups.get(k);
    if (g) { g.cargo.push(...cargo); g.t0 = Math.min(g.t0, t.t0); g.end = Math.max(g.end, t.t0 + t.dur); }
    else groups.set(k, { t, cargo: [...cargo], t0: t.t0, end: t.t0 + t.dur });
  }
  return [...groups.values()].map(({ t, cargo, t0, end }) => {
    const big = ["project", "delivery", "module"].includes(t.kind);
    const first = cargo.length ? s.tasks.find((x) => x.id === cargo[0]) : undefined;
    return {
      key: `vehicle:${t.id}`, id: t.id, kind: t.kind, from: t.from, to: t.to, cargo, t0, end, big,
      stripe: big ? P.teal : colorOfProvider(layout, first?.agent), revision: t.kind === "revision", path: route(layout, t.from, t.to),
    };
  });
}

export const progressOf = (v: Pick<VehicleView, "t0" | "end">, clock: number) =>
  Math.min(1, Math.max(0, (clock - v.t0) / Math.max(1, v.end - v.t0)));

export function projectWorld(s: State, layout: Layout): WorldView {
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const at = (id: string) => subs.filter((t) => t.place === id);
  const color = (t: Task) => colorOfProvider(layout, t.agent);
  const accepted = (id: string) => s.tasks.find((x) => x.id === id)?.accepted;
  const integ = s.tasks.find((t) => t.id === INTEGRATION_ID);
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const vehicles = vehiclesOf(s, layout);

  const places = layout.lots.map((lot): PlaceView => {
    const id = lot.id;
    const base: PlaceView = {
      id, lot, label: labelOf(id), role: roleOf(id), accent: P.teal, crates: [], workers: [], activeCount: 0,
      plate: { title: labelOf(id), line: "", tone: "idle", mono: false },
    };
    const crate = (group: CrateView["group"], t: Task | undefined, index: number, c: string, tag?: CrateView["tag"]): CrateView =>
      ({ key: `crate:${id}:${group}:${t?.id ?? index}:${tag ?? "-"}`, taskId: t?.id, color: c, tag, group, index });

    if (lot.kind === "factory") {
      base.accent = colorOfProvider(layout, id);
      const here = at(id);
      const active = here.filter((t) => ACTIVE.includes(t.status));
      let slot = 0;
      active.forEach((t, ti) => {
        base.crates.push(crate("task", t, ti, base.accent, t.attempts > 1 ? "red" : undefined));
        const state = t.status === "running" ? "busy" : t.status === "awaiting_approval" ? "approval" : "blocked";
        const crew = t.subagents.length ? t.subagents.filter((sa) => !sa.done) : [{ id: "main", name: "主要 session", done: false }];
        for (const wk of crew) {
          const sub = wk.id === "main" ? undefined : wk.id;
          base.workers.push({ key: `worker:${t.id}:${sub ?? "main"}:${state}`, taskId: t.id, subagentId: sub, name: wk.name, color: base.accent, state, index: slot++, place: id });
        }
      });
      base.activeCount = active.length;
      const done = subs.filter((t) => t.agent === id && t.accepted).length;
      const workers = base.workers.length;
      base.plate = {
        title: known(id) ? AGENTS[id].cli : id, mono: true,
        ...(active.some((t) => t.status === "awaiting_approval") ? { line: "等你核准", tone: "blocked" as Tone }
          : active.some((t) => t.status === "blocked") ? { line: "受阻", tone: "failed" as Tone }
          : active.length ? { line: `${workers} 位工作中`, tone: "running" as Tone }
          : { line: done ? `已驗收 ${done}` : "閒置", tone: "idle" as Tone }),
      };
      return base;
    }

    switch (id) {
      case "hq": {
        const st = s.project?.state;
        base.accent = P.ink;
        base.lit = st === "planning";
        if (base.lit) base.container = { key: "container:hq:planning", kind: "planning" };
        base.plate = {
          title: "指揮總部", mono: false,
          line: st === "planning" ? "規劃中" : st === "awaiting" ? "等你決定" : st === "running" ? "調度中" : st === "delivered" ? "已交付" : "待命",
          tone: st === "planning" || st === "running" ? "running" : st === "awaiting" ? "blocked" : st === "delivered" ? "done" : "idle",
        };
        break;
      }
      case "checkpoint": {
        base.accent = P.ink;
        base.barrier = pending.length ? "down" : "up";
        if (pending.some((a) => !a.taskId)) base.container = { key: "container:checkpoint:plan-waiting", kind: "plan-waiting" };
        base.plate = { title: "檢查哨", mono: false, line: pending.length ? `${pending.length} 件待核准` : "通行", tone: pending.length ? "blocked" : "idle" };
        break;
      }
      case "queue": {
        base.accent = P.teal;
        const queued = at("queue").filter((t) => t.status === "queued");
        const ready = queued.filter((t) => t.deps.every(accepted));
        const waiting = queued.filter((t) => !ready.includes(t));
        waiting.slice(0, 9).forEach((t, i) => base.crates.push(crate("waiting", t, i, P.groundEdge)));
        ready.slice(0, 9).forEach((t, i) => base.crates.push(crate("ready", t, i, color(t))));
        base.plate = { title: "任務倉庫", mono: false, line: queued.length ? `可派 ${ready.length}，等依賴 ${queued.length - ready.length}` : "空", tone: queued.length ? "queued" : "idle" };
        break;
      }
      case "qa": {
        base.accent = P.cyan;
        const all = s.tasks.filter((t) => t.place === "qa" && (t.kind === "subtask" || t.id === INTEGRATION_ID));
        const failed = all.some((t) => t.failure && t.status !== "completed");
        const reviewing = all.filter((t) => t.status === "reviewing").length;
        all.slice(0, 4).forEach((t, i) => base.crates.push(crate("qa", t, i, color(t), t.failure && t.status !== "completed" ? "red" : t.accepted ? "green" : undefined)));
        base.plate = { title: "品質檢驗站", mono: false, line: failed ? "未通過，退回" : reviewing ? `審查 ${reviewing} 箱` : "空", tone: failed ? "failed" : reviewing ? "review" : "idle" };
        break;
      }
      case "assembly": {
        base.accent = P.ink;
        const here = at("assembly");
        const merging = !!integ && ACTIVE.includes(integ.status) && integ.place === "assembly";
        const moduleOut = !!integ && (integ.accepted || integ.place !== "assembly") && !["queued", "planning", "dispatching"].includes(integ.status);
        if (merging) {
          base.container = { key: "container:assembly:merging", kind: "merging" };
          integ!.subagents.filter((sa) => !sa.done).forEach((sa, i) =>
            base.workers.push({ key: `worker:${integ!.id}:${sa.id}:busy`, taskId: integ!.id, subagentId: sa.id, name: sa.name, color: AGENTS.claude.color, state: "busy", index: i, place: id }));
        } else if (!moduleOut) {
          here.slice(0, 9).forEach((t, i) => base.crates.push(crate("assembly", t, i, color(t), "green")));
        }
        const total = Math.max(0, subs.length - 1);
        base.plate = {
          title: "組裝中心", mono: false,
          line: merging ? "合併中" : integ?.accepted ? "已完成" : `已到 ${here.length} / ${total}`,
          tone: merging ? "running" : integ?.accepted ? "done" : here.length ? "queued" : "idle",
        };
        break;
      }
      case "delivery": {
        base.accent = P.taupe;
        const delivered = s.project?.state === "delivered" && !vehicles.some((v) => v.kind === "delivery");
        if (delivered) base.container = { key: "container:delivery:delivered", kind: "delivered" };
        base.plate = { title: "成品交付站", mono: false, line: s.project?.state === "delivered" ? "已送達" : "等待成品", tone: s.project?.state === "delivered" ? "done" : "idle" };
        break;
      }
    }
    return base;
  });
  return { places, vehicles, layout, clock: s.clock };
}

/** 一個世界應該畫出的所有實體（語意層級，不含座標）。兩個渲染層各自畫完後拿來比對 */
export function signature(w: WorldView): string[] {
  const out: string[] = [];
  for (const p of w.places) {
    out.push(plateKey(p));
    for (const c of p.crates) out.push(c.key);
    for (const k of p.workers) out.push(k.key);
    if (p.container) out.push(p.container.key);
    if (p.barrier) out.push(`barrier:${p.barrier}`);
  }
  for (const v of w.vehicles) out.push(vehicleKey(v));
  return out.sort();
}
export const plateKey = (p: PlaceView) => `place:${p.id}:${p.plate.tone}:${p.plate.line}`;
export const vehicleKey = (v: VehicleView) => `${v.key}:${v.kind}:${v.from}>${v.to}:${v.cargo.join(",")}`;

export function samePick(a: Selection, b: Selection) { return JSON.stringify(a) === JSON.stringify(b); }

/** 世界裡出現過的所有 provider（內建五個 + 任務裡出現的新 provider） */
export function providersIn(s: State): string[] {
  const set = new Set<string>();
  for (const t of s.tasks) if (t.agent) set.add(t.agent);
  return [...set];
}
