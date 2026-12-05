// 3D 場景本體（不含 Canvas 與 DOM 覆蓋層），所以可以用 @react-three/test-renderer 在 Node 裡渲染並比對。
// 每個實體的 userData.oq 跟 2D 的 data-oq 是同一組鍵。
import type { ThreeEvent } from "@react-three/fiber";
import { useFrame } from "@react-three/fiber";
import { useMemo } from "react";
import type { PlaceId } from "../model";
import { kit } from "../world/layout";
import type { PlaceView, Selection, WorldView } from "../world/project";
import { plateKey, samePick, vehicleKey } from "../world/project";
import { Building, SelectRing } from "./buildings";
import type { Director } from "./director";
import type { LabelHub } from "./labels";
import { Ground } from "./ground";
import { BigCrate, Crate, Truck, Worker } from "./props";
import { PAL } from "./parts";

const CR = kit.props.crate;

export interface ContentProps {
  world: WorldView;
  sel: Selection;
  onSelect: (x: Selection) => void;
  reduced: boolean;
  director: Director;
  /** HTML 狀態牌的錨點登記處（測試環境沒有 DOM，不傳） */
  labels?: LabelHub;
  /** 動畫推進後要求重畫（frameloop="demand" 時用） */
  onFrame?: (dt: number) => void;
}

export default function WorldContent({ world, sel, onSelect, reduced, director, labels, onFrame }: ContentProps) {
  // 目標狀態改變時，動畫層先對齊（新增、移除車輛），再由每一幀推進
  useMemo(() => director.sync(world, reduced), [world, reduced, director]);
  useFrame((_, dt) => { director.frame(world, Math.min(100, dt * 1000), reduced); onFrame?.(dt); });

  const pick = (x: Selection) => (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (e.delta > 5) return; // 拖曳平移，不算點選
    onSelect(x);
  };

  return (
    <group>
      <Ground layout={world.layout} />
      {world.places.map((p) => <Place key={p.id} p={p} sel={sel} pick={pick} reduced={reduced} labels={labels} />)}
      {world.vehicles.map((v) => {
        const t = director.tracks.get(v.key);
        if (!t) return null;
        const id: Selection = { kind: "truck", id: v.id };
        return (
          <Truck key={v.key} track={t} okey={vehicleKey(v)} selected={samePick(sel, id)} onPick={pick(id)} getTrack={() => director.tracks.get(v.key)}
            badge={labels && v.cargo.length > 1 ? <group position={[0, 1.15, 0]} ref={labels.anchor(v.key)} /> : undefined} />
        );
      })}
    </group>
  );
}

function Place({ p, sel, pick, reduced, labels }: { p: PlaceView; sel: Selection; pick: (x: Selection) => (e: ThreeEvent<MouseEvent>) => void; reduced: boolean; labels?: LabelHub }) {
  const l = p.lot;
  const yard = l.d + 0.35, s = CR.size, half = s / 2;
  const placeSel: Selection = { kind: "place", id: p.id as PlaceId };
  const selected = samePick(sel, placeSel);
  const row = (x0: number, y0: number, list: PlaceView["crates"], zBase = 0) =>
    list.map((c, i) => {
      const col = i % 3, layer = Math.floor(i / 3);
      return <Crate key={c.key} c={c} p={[x0 + col * 0.55 + half, zBase + layer * 0.45, y0 + half]} onPick={c.taskId ? pick({ kind: "task", id: c.taskId }) : undefined} />;
    });
  const worker = (wk: PlaceView["workers"][number], x: number, z: number) => {
    const id: Selection = { kind: "worker", taskId: wk.taskId, subagentId: wk.subagentId };
    return <Worker key={wk.key} wk={wk} p={[x, 0, z]} reduced={reduced} selected={samePick(sel, id)} onPick={pick(id)} />;
  };

  let yardItems: React.ReactNode = null;
  if (l.kind === "factory") {
    yardItems = (
      <>
        {p.crates.map((c) => <Crate key={c.key} c={c} p={[0.35 + c.index * 1.75 + half, 0, l.d + 0.95 + half]} onPick={pick({ kind: "task", id: c.taskId! })} />)}
        {p.workers.map((wk) => worker(wk, 0.4 + (wk.index % 5) * 0.68, l.d + 0.45 + (wk.index >= 5 ? 0.5 : 0)))}
      </>
    );
  } else if (p.id === "queue") {
    yardItems = <>{row(0.15, yard, p.crates.filter((c) => c.group === "waiting"))}{row(2.35, yard, p.crates.filter((c) => c.group === "ready"))}</>;
  } else if (p.id === "qa") {
    yardItems = <>{p.crates.map((c, i) => <Crate key={c.key} c={c} p={[0.45 + i * 0.75 + half, 0.21, yard + 0.05 + half]} onPick={c.taskId ? pick({ kind: "task", id: c.taskId }) : undefined} />)}</>;
  } else if (p.id === "assembly") {
    yardItems = (
      <>
        {p.container ? <BigCrate okey={p.container.key} p={[0.3 + CR.bigW / 2, 0, yard + CR.bigD / 2]} /> : row(0.3, yard, p.crates)}
        {p.workers.map((wk, i) => worker(wk, 2.9 + i * 0.55, yard + 0.5))}
      </>
    );
  } else if (p.id === "hq" && p.container) {
    yardItems = <BigCrate okey={p.container.key} p={[1.4 + CR.bigW / 2, 0, yard + CR.bigD / 2]} />;
  } else if (p.id === "delivery" && p.container) {
    yardItems = <BigCrate okey={p.container.key} p={[0.3 + 1.3, 0, yard + CR.bigD / 2]} w={2.6} stripe={PAL.green} />;
  } else if (p.id === "checkpoint" && p.container) {
    yardItems = <BigCrate okey={p.container.key} p={[-2.3 + 0.95, 0, 6.55 - l.y + 0.35]} w={1.9} />;
  }

  const plateY = l.h + (p.id === "hq" ? 1.55 : p.id === "checkpoint" ? 0.35 : l.kind === "factory" ? 1.15 : 0.95);
  return (
    <group position={[l.x, 0, l.y]}>
      <group onClick={pick(placeSel)}
        onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = "pointer"; }}
        onPointerOut={() => { document.body.style.cursor = ""; }}>
        <Building place={p} reduced={reduced} />
      </group>
      {selected && <SelectRing l={l} />}
      {p.barrier && <group userData={{ oq: `barrier:${p.barrier}` }} />}
      {yardItems}
      <group position={p.id === "checkpoint" ? [-1.5, 0.25, -0.75] : [l.w / 2, plateY, l.d / 2]} userData={{ oq: plateKey(p) }} ref={labels?.anchor(`plate:${p.id}`)} />
    </group>
  );
}

export const toneDot = (t: PlaceView["plate"]["tone"]) => (t === "done" ? "completed" : t === "idle" ? "idle" : t);
