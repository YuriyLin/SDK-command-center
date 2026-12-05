// 等角物流園區（純 SVG）。是 3D 物流世界的正式備援：無 WebGL 時自動顯示。
// 畫什麼由 world/project.ts 的世界投影決定（跟 3D 共用），這裡只負責 2D 的畫法。
// 每個實體都帶 data-oq，自動測試用它跟 3D 場景比對。
import type { KeyboardEvent, PointerEvent as RPointerEvent, WheelEvent } from "react";
import { useRef, useState } from "react";
import type { Lot } from "./world/layout";
import type { CrateView, PlaceView, Selection, VehicleView, WorkerView, WorldView } from "./world/project";
import { plateKey, progressOf, samePick, vehicleKey } from "./world/project";

export type { Selection } from "./world/project";

const C = 22, S = 12.7, H = 24;
export const iso = (x: number, y: number, z = 0): [number, number] => [(x - y) * C, (x + y) * S - z * H];
const pts = (list: [number, number, number][]) => list.map(([x, y, z]) => iso(x, y, z).join(",")).join(" ");

const INK = "#0F243B", TEAL = "#5E8E90", CYAN = "#8FA7AE", TAUPE = "#C7B9AC", FOG = "#F5F2EE";
const AMBER = "#B7883A", RED = "#A9544E", GREEN = "#5E8A6B";
const TAG = { red: RED, green: GREEN } as const;

function shade(hex: string, k: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map(f).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export function Box({ x, y, z = 0, w, d, h, top, side, front, stroke = "#0F243B22" }: {
  x: number; y: number; z?: number; w: number; d: number; h: number; top: string; side?: string; front?: string; stroke?: string;
}) {
  return (
    <g strokeWidth={0.75} stroke={stroke} strokeLinejoin="round">
      <polygon points={pts([[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]])} fill={side ?? shade(top, -0.18)} />
      <polygon points={pts([[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]])} fill={front ?? shade(top, -0.08)} />
      <polygon points={pts([[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]])} fill={top} />
    </g>
  );
}

function along(path: [number, number][], f: number) {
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
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

// ---------- 主元件 ----------
export default function Park({ world, sel, onSelect, reduced }: { world: WorldView; sel: Selection; onSelect: (x: Selection) => void; reduced: boolean }) {
  const [view, setView] = useState({ k: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const { layout, places, vehicles, clock } = world;
  const ex = layout.extent;

  const corners = [iso(ex.x0 + 0.4, 0, 0), iso(ex.x1, 0, 0), iso(0, ex.y1, 0), iso(ex.x1, ex.y1, 0), iso(0, 0, 4)];
  const minX = Math.min(...corners.map((c) => c[0])) - 16, maxX = Math.max(...corners.map((c) => c[0])) + 16;
  const minY = Math.min(...corners.map((c) => c[1])) - 40, maxY = Math.max(...corners.map((c) => c[1])) + 24;
  const vw = maxX - minX, vh = maxY - minY;

  const scaleOf = () => (svgRef.current ? vw / svgRef.current.getBoundingClientRect().width : 1);
  const onWheel = (e: WheelEvent) => {
    const k = Math.min(2.6, Math.max(0.8, view.k * (e.deltaY < 0 ? 1.12 : 0.89)));
    setView((v) => ({ ...v, k }));
  };
  const onDown = (e: RPointerEvent) => { drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }; };
  const onMove = (e: RPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) d.moved = true;
    if (d.moved) { const f = scaleOf() / view.k; setView((v) => ({ ...v, x: d.vx + dx * f, y: d.vy + dy * f })); }
  };
  const onUp = () => { setTimeout(() => { drag.current = null; }, 0); };

  const press = (x: Selection) => ({
    onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); if (!drag.current?.moved) onSelect(x); },
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(x); } },
    tabIndex: 0, role: "button" as const,
  });
  const isSel = (x: Selection) => samePick(sel, x);

  const trucks = vehicles.map((v) => {
    const f = reduced ? 0.5 : ease(progressOf(v, clock));
    return { v, ...along(v.path, f) };
  }).sort((a, b) => a.p[0] + a.p[1] - (b.p[0] + b.p[1]));
  const cx = minX + vw / 2, cy = minY + vh / 2;
  const back = places.filter((p) => p.lot.row === "back");
  const front = places.filter((p) => p.lot.row === "front");
  const W = ex.x1 - ex.x0;

  return (
    <div className="oq-park-wrap">
      <svg ref={svgRef} className="oq-park" viewBox={`${minX} ${minY} ${vw} ${vh}`} role="group"
        aria-label="物流園區：指揮總部、任務倉庫、檢查哨、agent 工廠、品質檢驗站、組裝中心與成品交付站"
        onClick={() => { if (!drag.current?.moved) onSelect(null); }} onWheel={onWheel}
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp}>
        <g transform={`translate(${cx + view.x} ${cy + view.y}) scale(${view.k}) translate(${-cx} ${-cy})`}>
          <Box x={ex.x0} y={ex.y0} w={W} d={ex.y1 - ex.y0 + 0.4} h={0.35} z={-0.35} top="#ECE7E0" side="#B9AB9D" front="#CFC3B6" stroke="#0F243B14" />
          <polygon points={pts([[ex.x0, layout.roadY0, 0], [ex.x1, layout.roadY0, 0], [ex.x1, layout.roadY1, 0], [ex.x0, layout.roadY1, 0]])} fill="#D6CEC4" />
          <polyline points={pts([[ex.x0 + 0.2, 6.5, 0], [ex.x1 - 0.2, 6.5, 0]])} fill="none" stroke={FOG} strokeWidth={1.4} strokeDasharray="7 7" />
          {back.map(({ lot: l }) => (
            <polygon key={l.id} points={pts([[l.x + l.w / 2 - 0.55, l.y + l.d, 0], [l.x + l.w / 2 + 0.55, l.y + l.d, 0], [l.x + l.w / 2 + 0.55, layout.roadY0, 0], [l.x + l.w / 2 - 0.55, layout.roadY0, 0]])} fill="#DED7CE" />
          ))}
          {trucks.map(({ v }) => (
            <polyline key={`r${v.id}`} points={v.path.map(([x, y]) => iso(x, y, 0).join(",")).join(" ")} fill="none"
              stroke={isSel({ kind: "truck", id: v.id }) ? INK : v.revision ? RED : TEAL}
              strokeOpacity={isSel({ kind: "truck", id: v.id }) ? 0.7 : 0.26} strokeWidth={2}
              strokeDasharray={reduced ? "4 4" : undefined} strokeLinecap="round" strokeLinejoin="round" />
          ))}

          {back.map((p) => (
            <g key={p.id} className={`oq-lot ${isSel({ kind: "place", id: p.id as never }) ? "sel" : ""}`} {...press({ kind: "place", id: p.id as never })}
              aria-label={`${p.label}，${p.activeCount} 個任務進行中`}>
              <Factory l={p.lot} color={p.accent} />
            </g>
          ))}
          {back.map((p) => <FactoryYard key={`y${p.id}`} p={p} reduced={reduced} sel={sel} press={press} />)}

          {trucks.map(({ v, p, axis, dir }) => (
            <g key={v.id} data-oq={vehicleKey(v)} className={`oq-truck ${isSel({ kind: "truck", id: v.id }) ? "sel" : ""}`} {...press({ kind: "truck", id: v.id })}
              aria-label={`物流車：${v.cargo.length ? `${v.cargo.length} 個貨箱` : "專案貨櫃"}，${v.from}到${v.to}`}>
              <TruckShape x={p[0]} y={p[1]} axis={axis} dir={dir} big={v.big} stripe={v.stripe} revision={v.revision} />
              {v.cargo.length > 1 && <Badge xy={iso(p[0], p[1], 1.7)} text={`${v.cargo.length}`} />}
            </g>
          ))}

          {front.map((p) => (
            <g key={p.id} className={`oq-lot ${isSel({ kind: "place", id: p.id as never }) ? "sel" : ""}`} {...press({ kind: "place", id: p.id as never })}
              aria-label={`${p.label}：${p.role}`}>
              <FrontBuilding p={p} reduced={reduced} press={press} sel={sel} />
            </g>
          ))}
          {places.map((p) => <Plate key={`p${p.id}`} p={p} />)}
        </g>
      </svg>
      <div className="oq-zoom" role="group" aria-label="縮放">
        <button onClick={() => setView((v) => ({ ...v, k: Math.min(2.6, v.k * 1.2) }))} aria-label="放大">+</button>
        <button onClick={() => setView((v) => ({ ...v, k: Math.max(0.8, v.k / 1.2) }))} aria-label="縮小">−</button>
        <button onClick={() => setView({ k: 1, x: 0, y: 0 })} className="wide">重設視角</button>
      </div>
    </div>
  );
}

// ---------- 建築 ----------
function Factory({ l, color }: { l: Lot; color: string }) {
  const { x, y, w, d, h } = l;
  const door = x + w / 2;
  return (
    <>
      <Box x={x} y={y} w={w} d={d} h={h} top={FOG} side="#DCD3C8" front="#E9E3DB" />
      <Box x={x - 0.1} y={y - 0.1} z={h} w={w + 0.2} d={d + 0.2} h={0.18} top={color} side={shade(color, -0.25)} front={shade(color, -0.12)} />
      {[0.5, 1.5, 2.5].map((yy) => (
        <Box key={yy} x={x + 0.3} y={y + yy} z={h + 0.18} w={w - 0.6} d={0.45} h={0.22} top={shade(color, 0.15)} side={shade(color, -0.3)} front={CYAN} />
      ))}
      <polygon points={pts([[door - 0.6, y + d, 0], [door + 0.6, y + d, 0], [door + 0.6, y + d, 0.95], [door - 0.6, y + d, 0.95]])} fill={shade(color, -0.3)} opacity={0.85} />
      {[0.25, 0.45, 0.65].map((z) => <polyline key={z} points={pts([[door - 0.6, y + d, z], [door + 0.6, y + d, z]])} stroke={FOG} strokeOpacity={0.35} strokeWidth={0.8} />)}
      {[0.6, 1.5, 2.4].map((yy) => (
        <polygon key={yy} points={pts([[x + w, y + yy, 0.75], [x + w, y + yy + 0.5, 0.75], [x + w, y + yy + 0.5, 1.1], [x + w, y + yy, 1.1]])} fill={CYAN} opacity={0.55} />
      ))}
    </>
  );
}

function Worker({ x, y, color, state, reduced, selected }: { x: number; y: number; color: string; state: "busy" | "blocked" | "approval"; reduced: boolean; selected?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      {selected && <ellipse cx={0} cy={0} rx={8} ry={3.6} fill="none" stroke={INK} strokeWidth={1.4} />}
      <ellipse cx={0} cy={0} rx={5} ry={2.2} fill={INK} opacity={0.12} />
      <g className={state === "busy" && !reduced ? "oq-bob" : undefined}>
        <rect x={-3.2} y={-13} width={6.4} height={9} rx={3} fill={color} />
        <rect x={-2.6} y={-5} width={2} height={5} rx={1} fill={INK} />
        <rect x={0.6} y={-5} width={2} height={5} rx={1} fill={INK} />
        <circle cx={0} cy={-16.5} r={3.4} fill="#E9D9C9" />
        <path d="M-3.6 -17.2 a3.6 3.6 0 0 1 7.2 0 z" fill={INK} />
      </g>
      {state !== "busy" && (
        <g transform="translate(5 -27)">
          <rect x={-1} y={-9} width={14} height={12} rx={4} fill={state === "approval" ? AMBER : RED} />
          <text x={6} y={0.5} textAnchor="middle" fontSize={9} fontWeight={700} fill={FOG} fontFamily="Inter">{state === "approval" ? "?" : "!"}</text>
        </g>
      )}
    </g>
  );
}

function Crate({ x, y, color, tag, size = 0.42 }: { x: number; y: number; color: string; tag?: string; size?: number }) {
  const s = size;
  const p = (dx: number, dy: number, dz: number) => { const [a, b] = iso(dx, dy, dz); return `${x + a},${y + b}`; };
  return (
    <g stroke="#0F243B33" strokeWidth={0.6}>
      <polygon points={[p(s, 0, 0), p(s, s, 0), p(s, s, s), p(s, 0, s)].join(" ")} fill={shade(TAUPE, -0.2)} />
      <polygon points={[p(0, s, 0), p(s, s, 0), p(s, s, s), p(0, s, s)].join(" ")} fill={shade(TAUPE, -0.08)} />
      <polygon points={[p(0, 0, s), p(s, 0, s), p(s, s, s), p(0, s, s)].join(" ")} fill={TAUPE} />
      <polyline points={[p(0, s / 2, s), p(s, s / 2, s)].join(" ")} stroke={color} strokeWidth={1.6} />
      {tag && <polygon points={[p(s * 0.15, s, s * 0.35), p(s * 0.55, s, s * 0.35), p(s * 0.55, s, s * 0.75), p(s * 0.15, s, s * 0.75)].join(" ")} fill={tag} stroke="none" />}
    </g>
  );
}


function TruckShape({ x, y, axis, dir, big, stripe, revision }: { x: number; y: number; axis: "x" | "y"; dir: number; big?: boolean; stripe: string; revision?: boolean }) {
  const len = big ? 1.7 : 1.15, wid = 0.62, cargoH = big ? 0.75 : 0.62, cab = 0.38;
  const L = (o: number) => (axis === "x" ? [x - len / 2 + o, y - wid / 2] : [x - wid / 2, y - len / 2 + o]) as [number, number];
  const [cx, cy] = L(dir > 0 ? 0 : cab), [kx, ky] = L(dir > 0 ? len - cab : 0);
  const cw = axis === "x" ? len - cab : wid, cd = axis === "x" ? wid : len - cab;
  const kw = axis === "x" ? cab : wid, kd = axis === "x" ? wid : cab;
  const [wx, wy] = iso(x, y, 0);
  return (
    <g>
      <ellipse cx={wx} cy={wy + 2} rx={big ? 20 : 15} ry={6} fill={INK} opacity={0.1} />
      <Box x={kx} y={ky} z={0.12} w={kw} d={kd} h={0.42} top={INK} side="#1D3A55" front="#24435F" />
      <Box x={cx} y={cy} z={0.12} w={cw} d={cd} h={cargoH} top={FOG} side={TAUPE} front="#DCD2C7" />
      {axis === "x"
        ? <polyline points={pts([[cx, cy + cd, 0.12 + cargoH * 0.55], [cx + cw, cy + cd, 0.12 + cargoH * 0.55]])} stroke={revision ? RED : stripe} strokeWidth={2.4} />
        : <polyline points={pts([[cx + cw, cy, 0.12 + cargoH * 0.55], [cx + cw, cy + cd, 0.12 + cargoH * 0.55]])} stroke={revision ? RED : stripe} strokeWidth={2.4} />}
      {[0.22, len - 0.25].map((o) => {
        const [ox, oy] = axis === "x" ? [x - len / 2 + o, y + wid / 2] : [x + wid / 2, y - len / 2 + o];
        const [px, py] = iso(ox, oy, 0.1);
        return <circle key={o} cx={px} cy={py} r={2.6} fill={INK} />;
      })}
    </g>
  );
}

const txt = ([x, y]: [number, number]) => ({ x, y, textAnchor: "middle" as const, dominantBaseline: "middle" as const });
const skew = ([x, y]: [number, number], deg: number) => `translate(${x} ${y}) skewY(${deg}) translate(${-x} ${-y})`;

type Press = (x: Selection) => object;

function FactoryYard({ p, reduced, sel, press }: { p: PlaceView; reduced: boolean; sel: Selection; press: Press }) {
  const l = p.lot;
  const baseY = l.y + l.d + 0.5;
  return (
    <>
      {p.crates.map((c) => {
        const [cx, cy] = iso(l.x + 0.35 + c.index * 1.75, baseY + 0.45, 0);
        return (
          <g key={c.key} data-oq={c.key} {...press({ kind: "task", id: c.taskId! })} className="oq-hit" aria-label={`貨箱 ${c.taskId}`}>
            <Crate x={cx} y={cy} color={c.color} tag={c.tag && TAG[c.tag]} />
          </g>
        );
      })}
      {p.workers.map((wk) => {
        const i = wk.index;
        const [px, py] = iso(l.x + 0.4 + (i % 5) * 0.68, baseY - 0.05 + (i >= 5 ? 0.5 : 0), 0);
        return <WorkerG key={wk.key} wk={wk} x={px} y={py} reduced={reduced} sel={sel} press={press} />;
      })}
    </>
  );
}

function WorkerG({ wk, x, y, reduced, sel, press }: { wk: WorkerView; x: number; y: number; reduced: boolean; sel: Selection; press: Press }) {
  const pick: Selection = { kind: "worker", taskId: wk.taskId, subagentId: wk.subagentId };
  return (
    <g data-oq={wk.key} {...press(pick)} className="oq-hit" aria-label={`工作人員：${wk.name}（${wk.taskId}）`}>
      <Worker x={x} y={y} color={wk.color} state={wk.state} reduced={reduced} selected={samePick(sel, pick)} />
    </g>
  );
}

function CrateRow({ x0, y0, list }: { x0: number; y0: number; list: CrateView[] }) {
  return (
    <>
      {list.map((c, i) => {
        const col = i % 3, layer = Math.floor(i / 3);
        const [x, y] = iso(x0 + col * 0.55, y0, layer * 0.45);
        return <g key={c.key} data-oq={c.key}><Crate x={x} y={y} color={c.color} tag={c.tag && TAG[c.tag]} /></g>;
      })}
    </>
  );
}

function BigBox({ x, y, w, stripe }: { x: number; y: number; w: number; stripe?: string }) {
  return (
    <>
      <Box x={x} y={y} w={w} d={0.9} h={0.8} top={FOG} side={TAUPE} front="#DCD2C7" />
      {stripe && <polyline points={pts([[x, y + 0.9, 0.45], [x + w, y + 0.9, 0.45]])} stroke={stripe} strokeWidth={2.4} />}
    </>
  );
}

function FrontBuilding({ p, reduced, press, sel }: { p: PlaceView; reduced: boolean; press: Press; sel: Selection }) {
  const { x, y, w, d, h } = p.lot;
  const yard = y + d + 0.35;
  const box = p.container ? <g data-oq={p.container.key} /> : null;
  if (p.id === "hq") {
    const planning = !!p.lit;
    const sign = iso(x + w / 2, y + d, h * 0.66);
    return (
      <>
        <Box x={x} y={y} w={w} d={d} h={h} top="#E9E3DB" side="#1D3A55" front="#24435F" />
        <Box x={x + 0.4} y={y + 0.4} z={h} w={w - 0.8} d={d - 0.8} h={0.5} top={INK} side="#16304A" front="#1B3853" />
        <g transform={skew(sign, 30)}>
          <rect x={sign[0] - 30} y={sign[1] - 9} width={60} height={18} rx={3} fill={INK} stroke={TEAL} strokeWidth={0.8} />
          <text {...txt(sign)} fontFamily="JetBrains Mono" fontSize={10.5} fontWeight={500} fill={CYAN}>&gt;_ ORQY</text>
        </g>
        {[0.8, 1.8, 3.4, 4.4].map((xx) => (
          <polygon key={xx} points={pts([[x + xx, y + d, 0.5], [x + xx + 0.55, y + d, 0.5], [x + xx + 0.55, y + d, 1.05], [x + xx, y + d, 1.05]])}
            fill={planning ? "#E8C98F" : CYAN} opacity={planning ? 0.95 : 0.5} className={planning && !reduced ? "oq-glow" : undefined} />
        ))}
        <polyline points={pts([[x + w - 1, y + 1, h + 0.5], [x + w - 1, y + 1, h + 1.4]])} stroke={INK} strokeWidth={1.2} />
        <circle cx={iso(x + w - 1, y + 1, h + 1.45)[0]} cy={iso(x + w - 1, y + 1, h + 1.45)[1]} r={2.4} fill={planning ? AMBER : TEAL} className={planning && !reduced ? "oq-glow" : undefined} />
        {p.container && <>{box}<BigBox x={x + 1.4} y={yard} w={2.4} /></>}
      </>
    );
  }
  if (p.id === "checkpoint") {
    const down = p.barrier === "down";
    const [bx, by] = iso(x + 0.1, y + 0.2, 0.6);
    const [ex, ey] = iso(x - 2.4, y + 0.2, 0.6);
    return (
      <>
        <g data-oq={`barrier:${p.barrier}`} />
        <Box x={x} y={y} w={w} d={d} h={h} top={INK} side="#1D3A55" front={down ? "#E8C98F" : "#24435F"} />
        <line x1={bx} y1={by} x2={down ? ex : bx - 4} y2={down ? ey : by - 28} stroke={down ? AMBER : CYAN} strokeWidth={3} strokeLinecap="round" />
        {p.container && <>{box}<Box x={x - 2.3} y={6.55} w={1.9} d={0.7} h={0.65} top={FOG} side={TAUPE} front="#DCD2C7" /></>}
      </>
    );
  }
  if (p.id === "queue") {
    return (
      <>
        <Box x={x} y={y} w={w} d={d} h={h} top={FOG} side="#D6CCC0" front="#E6DFD6" />
        <Box x={x - 0.1} y={y - 0.1} z={h} w={w + 0.2} d={d + 0.2} h={0.16} top={TEAL} side={shade(TEAL, -0.25)} front={shade(TEAL, -0.12)} />
        {[0.5, 2.2].map((xx) => <polygon key={xx} points={pts([[x + xx, y + d, 0], [x + xx + 1.2, y + d, 0], [x + xx + 1.2, y + d, 1.1], [x + xx, y + d, 1.1]])} fill="#B9AB9D" />)}
        <CrateRow x0={x + 0.15} y0={yard} list={p.crates.filter((c) => c.group === "waiting")} />
        <CrateRow x0={x + 2.35} y0={yard} list={p.crates.filter((c) => c.group === "ready")} />
      </>
    );
  }
  if (p.id === "qa") {
    const tone = p.plate.tone;
    return (
      <>
        <Box x={x} y={y} w={w} d={d} h={h} top={FOG} side="#D6CCC0" front="#E6DFD6" />
        <Box x={x - 0.1} y={y - 0.1} z={h} w={w + 0.2} d={d + 0.2} h={0.16} top={CYAN} side={shade(CYAN, -0.25)} front={shade(CYAN, -0.12)} />
        <Box x={x + 0.25} y={yard} w={w - 0.5} d={0.55} h={0.22} top="#9BA8AA" side="#7F8C8E" front="#8D9A9C" />
        {p.crates.map((c, i) => {
          const [cx, cy] = iso(x + 0.45 + i * 0.75, yard + 0.05, 0.22);
          return <g key={c.key} data-oq={c.key} {...(c.taskId ? press({ kind: "task", id: c.taskId }) : {})}><Crate x={cx} y={cy} color={c.color} tag={c.tag && TAG[c.tag]} /></g>;
        })}
        <circle cx={iso(x + w - 0.4, y + d, h * 0.7)[0]} cy={iso(x + w - 0.4, y + d, h * 0.7)[1]} r={3.2} fill={tone === "failed" ? RED : tone === "review" ? AMBER : GREEN} />
      </>
    );
  }
  if (p.id === "assembly") {
    return (
      <>
        <Box x={x} y={y} w={w} d={d} h={h} top={FOG} side="#D6CCC0" front="#E6DFD6" />
        <Box x={x - 0.1} y={y - 0.1} z={h} w={w + 0.2} d={d + 0.2} h={0.16} top={INK} side="#16304A" front="#1B3853" />
        <polyline points={pts([[x + w - 0.4, y + d + 0.2, 0], [x + w - 0.4, y + d + 0.2, 2.2], [x + 0.6, y + d + 0.2, 2.2]])} fill="none" stroke={TEAL} strokeWidth={2} />
        {p.container ? <>{box}<BigBox x={x + 0.3} y={yard} w={2.4} /></> : <CrateRow x0={x + 0.3} y0={yard} list={p.crates} />}
        {p.workers.map((wk, i) => {
          const [px, py] = iso(x + 2.9 + i * 0.55, yard + 0.5, 0);
          return <WorkerG key={wk.key} wk={wk} x={px} y={py} reduced={reduced} sel={sel} press={press} />;
        })}
      </>
    );
  }
  return (
    <>
      <Box x={x} y={y} w={w} d={d} h={h} top={FOG} side="#D6CCC0" front="#E6DFD6" />
      <Box x={x - 0.1} y={y - 0.1} z={h} w={w + 0.2} d={d + 0.2} h={0.16} top={TAUPE} side={shade(TAUPE, -0.25)} front={shade(TAUPE, -0.12)} />
      <polygon points={pts([[x + 0.9, y + d, 0], [x + 2.5, y + d, 0], [x + 2.5, y + d, 0.9], [x + 0.9, y + d, 0.9]])} fill="#B9AB9D" />
      {p.container && <>{box}<BigBox x={x + 0.3} y={yard} w={2.6} stripe={GREEN} /></>}
    </>
  );
}

function Badge({ xy, text }: { xy: [number, number]; text: string }) {
  return (
    <g transform={`translate(${xy[0]} ${xy[1]})`}>
      <rect x={-8} y={-8} width={16} height={14} rx={7} fill={INK} />
      <text x={0} y={0} textAnchor="middle" dominantBaseline="middle" fontSize={9} fontWeight={600} fill={FOG} fontFamily="Inter">{text}</text>
    </g>
  );
}

function Plate({ p }: { p: PlaceView }) {
  const l: Lot = p.lot;
  const [px, py] = iso(l.x + l.w / 2, l.y + l.d / 2, l.h + (l.id === "hq" ? 1.7 : l.id === "checkpoint" ? 1.2 : 0.95));
  const { title, line, tone, mono } = p.plate;
  const width = Math.max(62, (mono ? title.length * 7.4 : title.length * 12) + 22, line.length * 10.5 + 30);
  return (
    <g transform={`translate(${px} ${py - 18})`} pointerEvents="none" data-oq={plateKey(p)}>
      <line x1={0} y1={14} x2={0} y2={22} stroke={INK} strokeOpacity={0.25} />
      <rect x={-width / 2} y={-18} width={width} height={33} rx={7} fill={FOG} stroke="#0F243B26" />
      <text x={0} y={-5} textAnchor="middle" fontSize={10.5} fontWeight={600} fill={INK} fontFamily={mono ? "JetBrains Mono" : "Inter, 'Noto Sans TC'"}>{title}</text>
      <circle cx={-width / 2 + 10} cy={7.5} r={3} className={`oq-tone ${tone}`} />
      <text x={-width / 2 + 18} y={8} fontSize={10} fill="#3C5163" dominantBaseline="middle" fontFamily="Inter, 'Noto Sans TC'">{line}</text>
    </g>
  );
}

export type { VehicleView };

/** ORQY 標誌：堆疊貨箱的箱型物流車，車頭有 >_ */
export function LogoMark({ size = 32 }: { size?: number }) {
  const line = "#0F243B";
  const blocks: [number, number, number, string][] = [[0, 0, 0, TAUPE], [0, 1, 0, TEAL], [0, 0, 1, FOG], [0, 1, 1, TAUPE]];
  const c = [iso(-0.2, -0.2, 0), iso(2.4, -0.2, 0), iso(-0.2, 2.2, 0), iso(2.4, 2.2, 0), iso(0, 0, 2.3)];
  const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
  const vb = `${Math.min(...xs) - 4} ${Math.min(...ys) - 4} ${Math.max(...xs) - Math.min(...xs) + 8} ${Math.max(...ys) - Math.min(...ys) + 8}`;
  return (
    <svg width={size} height={size} viewBox={vb} aria-hidden="true">
      {blocks.map(([x, y, z, col], i) => <Box key={i} x={x} y={y} z={z * 0.95 + 0.15} w={1.3} d={0.95} h={0.95} top={col} stroke={line} />)}
      <Box x={1.35} y={0} z={0.15} w={0.85} d={1.9} h={1.25} top={INK} side="#1D3A55" front="#24435F" stroke={line} />
      {[[0.35, 1.9], [1.75, 1.9]].map(([x, y]) => { const [px, py] = iso(x, y, 0.1); return <circle key={x} cx={px} cy={py} r={7} fill={INK} stroke={FOG} strokeWidth={2.5} />; })}
    </svg>
  );
}

