// 會動的東西：貨箱、工作人員、派送車。只有程序動畫（擺動、搬箱、車輪、緩動轉彎），沒有骨架或物理。
import type { ThreeEvent } from "@react-three/fiber";
import { useFrame } from "@react-three/fiber";
import type { ReactNode } from "react";
import { useRef } from "react";
import * as THREE from "three";
import { kit } from "../world/layout";
import type { CrateView, WorkerView } from "../world/project";
import type { Track } from "./director";
import { Part } from "./buildings";
import { PAL, capsule, cyl, hemi, mat, octa, rbox, sphere } from "./parts";

const CR = kit.props.crate, WK = kit.props.worker, TR = kit.props.truck;
const TAG = { red: PAL.red, green: PAL.green } as const;

export type PickFn = (e: ThreeEvent<MouseEvent>) => void;

/** 小貨箱：倒角木箱、頂面一條 provider 色的封箱帶；退回過的掛紅標籤，驗收過的掛綠標籤 */
export function Crate({ c, p, onPick }: { c: Pick<CrateView, "key" | "color" | "tag">; p: [number, number, number]; onPick?: PickFn }) {
  const s = CR.size;
  return (
    <group position={p} userData={{ oq: c.key }} onClick={onPick}>
      <mesh geometry={rbox(s, s, s, 0.035)} material={mat(PAL.taupe)} position={[0, s / 2, 0]} castShadow receiveShadow />
      <mesh geometry={rbox(0.07, 0.012, s + 0.005, 0)} material={mat(c.color)} position={[0, s + 0.003, 0]} />
      <mesh geometry={rbox(0.07, s * 0.6, 0.012, 0)} material={mat(c.color)} position={[0, s * 0.62, s / 2 + 0.003]} />
      {c.tag && <mesh geometry={rbox(0.14, 0.11, 0.012, 0)} material={mat(TAG[c.tag])} position={[-s * 0.24, s * 0.55, s / 2 + 0.006]} />}
    </group>
  );
}

/** 大貨櫃（專案、合併中的模組、交付成品） */
export function BigCrate({ okey, p, w = CR.bigW, stripe }: { okey: string; p: [number, number, number]; w?: number; stripe?: string }) {
  return (
    <group position={p} userData={{ oq: okey }}>
      <Part p={[0, CR.bigH / 2, 0]} s={[w, CR.bigH, CR.bigD]} c={PAL.fog} r={0.04} />
      {[-0.42, -0.14, 0.14, 0.42].map((k) => <Part key={k} p={[k * w, CR.bigH / 2, CR.bigD / 2 + 0.01]} s={[0.04, CR.bigH - 0.08, 0.02]} c={PAL.taupe} r={0} shadow={false} />)}
      {stripe && <Part p={[0, CR.bigH * 0.56, CR.bigD / 2 + 0.02]} s={[w - 0.04, 0.07, 0.02]} c={stripe} r={0} shadow={false} />}
    </group>
  );
}

/** 工作人員：安全帽、背心是 provider 色。工作中來回搬箱；受阻或等核准時停下，頭上有標記 */
export function Worker({ wk, p, reduced, selected, onPick }: { wk: WorkerView; p: [number, number, number]; reduced: boolean; selected: boolean; onPick?: PickFn }) {
  const root = useRef<THREE.Group>(null), legL = useRef<THREE.Mesh>(null), legR = useRef<THREE.Mesh>(null), box = useRef<THREE.Mesh>(null), mark = useRef<THREE.Mesh>(null);
  const phase = wk.index * 1.7;
  const busy = wk.state === "busy";
  useFrame(({ clock }) => {
    const t = clock.elapsedTime + phase;
    if (!root.current) return;
    if (busy && !reduced) {
      // 來回走一小段：去程搬著箱子，回程空手
      const cyc = (t * 0.45) % 2, out = cyc < 1, k = out ? cyc : 2 - cyc;
      const sm = k * k * (3 - 2 * k);
      root.current.position.x = p[0] + (sm - 0.5) * 0.36;
      root.current.rotation.y = out ? Math.PI / 2 : -Math.PI / 2;
      const swing = Math.sin(t * 9) * 0.5;
      if (legL.current) legL.current.rotation.x = swing;
      if (legR.current) legR.current.rotation.x = -swing;
      root.current.position.y = p[1] + Math.abs(Math.sin(t * 9)) * 0.015;
      if (box.current) box.current.visible = out;
    } else {
      root.current.position.set(p[0], p[1], p[2]);
      root.current.rotation.y = 0.5;
      if (legL.current) legL.current.rotation.x = 0;
      if (legR.current) legR.current.rotation.x = 0;
      root.current.rotation.z = reduced ? 0 : Math.sin(t * 1.6) * 0.04;
      if (box.current) box.current.visible = false;
    }
    if (mark.current) { mark.current.position.y = WK.height + 0.28 + (reduced ? 0 : Math.sin(t * 3) * 0.04); mark.current.rotation.y = t * 1.5; }
  });
  const h = WK.height, r = WK.radius;
  return (
    <group ref={root} position={p} userData={{ oq: wk.key }} onClick={onPick}>
      <mesh geometry={cyl(0.16, 0.16, 0.01, 20)} material={mat(PAL.ink, { opacity: selected ? 0.6 : 0.12 })} position={[0, 0.006, 0]} />
      <mesh ref={legL} geometry={capsule(0.035, 0.16)} material={mat(PAL.ink)} position={[-0.045, 0.12, 0]} castShadow />
      <mesh ref={legR} geometry={capsule(0.035, 0.16)} material={mat(PAL.ink)} position={[0.045, 0.12, 0]} castShadow />
      <mesh geometry={capsule(r, h * 0.3)} material={mat(wk.color)} position={[0, h * 0.5, 0]} castShadow />
      <mesh geometry={sphere(0.075, 14)} material={mat("#E9D9C9")} position={[0, h * 0.86, 0]} castShadow />
      <mesh geometry={hemi(0.085)} material={mat(PAL.fog)} position={[0, h * 0.89, 0]} />
      <mesh ref={box} geometry={rbox(0.16, 0.13, 0.14, 0.015)} material={mat(PAL.taupe)} position={[0, h * 0.5, 0.15]} castShadow visible={false} />
      {!busy && <mesh ref={mark} geometry={octa(0.07)} material={mat(wk.state === "approval" ? PAL.amber : PAL.red, { emissive: wk.state === "approval" ? PAL.amber : PAL.red, ei: 0.5 })} position={[0, h + 0.28, 0]} />}
    </group>
  );
}

/** 派送車：車頭（午夜藍）、貨箱（霧白、側面一條 provider 色）、四輪。位置與方向由動畫層每幀寫入 */
export function Truck({ track, okey, selected, onPick, getTrack, badge }: { track: Track; okey: string; selected: boolean; onPick?: PickFn; getTrack: () => Track | undefined; badge?: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  const wheels = useRef<THREE.Group>(null);
  const v = track.v;
  const len = v.big ? TR.bigLen : TR.len, wid = TR.width, ch = v.big ? TR.bigCargoH : TR.cargoH, cab = TR.cab, wr = TR.wheel;
  const stripe = v.revision ? PAL.red : v.stripe;
  useFrame(() => {
    const t = getTrack();
    if (!t || !g.current) return;
    g.current.position.set(t.x, 0, t.y);
    g.current.rotation.y = -t.heading;
    if (wheels.current) for (const w of wheels.current.children) w.rotation.y = -t.wheel;
  });
  const cargoLen = len - cab - 0.04;
  return (
    <group ref={g} position={[track.x, 0, track.y]} rotation={[0, -track.heading, 0]} userData={{ oq: okey }} onClick={onPick}>
      <mesh geometry={rbox(len + 0.16, 0.01, wid + 0.14, 0)} material={mat(PAL.ink, { opacity: selected ? 0.45 : 0.1 })} position={[0, 0.006, 0]} />
      {/* 底盤 */}
      <Part p={[0, wr + 0.02, 0]} s={[len, 0.06, wid - 0.06]} c="#2B3440" r={0.015} />
      {/* 貨箱 */}
      <Part p={[-len / 2 + cargoLen / 2, wr + 0.05 + ch / 2, 0]} s={[cargoLen, ch, wid]} c={PAL.fog} r={0.035} />
      <Part p={[-len / 2 + cargoLen / 2, wr + 0.05 + ch * 0.55, wid / 2 + 0.003]} s={[cargoLen - 0.06, 0.07, 0.01]} c={stripe} r={0} shadow={false} />
      <Part p={[-len / 2 + cargoLen / 2, wr + 0.05 + ch * 0.55, -wid / 2 - 0.003]} s={[cargoLen - 0.06, 0.07, 0.01]} c={stripe} r={0} shadow={false} />
      {/* 車頭與擋風玻璃 */}
      <Part p={[len / 2 - cab / 2, wr + 0.05 + 0.21, 0]} s={[cab, 0.42, wid - 0.02]} c={PAL.ink} r={0.05} />
      <Part p={[len / 2 - 0.012, wr + 0.05 + 0.28, 0]} s={[0.02, 0.16, wid - 0.12]} c="#9DB6BC" r={0} shadow={false} />
      <group ref={wheels}>
        {[-len / 2 + 0.22, len / 2 - 0.2].flatMap((x) => [-1, 1].map((k) => (
          <mesh key={`${x}${k}`} geometry={cyl(wr, wr, 0.08, 14)} material={mat("#1E2830")} position={[x, wr, k * (wid / 2 - 0.02)]} rotation={[Math.PI / 2, 0, 0]} castShadow />
        )))}
      </group>
      {badge}
    </group>
  );
}
