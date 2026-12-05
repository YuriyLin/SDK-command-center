// 參數式建築：占地（w、d）來自版面，樓層、層高、屋頂、主色、裝卸口、倒角來自 kit.json。
// 五座 CLI 工廠共用同一副骨架，只換主色。座標以地塊西北角為原點，X 往東、Z 往南（鏡頭這一側）、Y 往上。
import { useFrame } from "@react-three/fiber";
import { useMemo, useRef } from "react";
import * as THREE from "three";
import type { BuildingKind, Lot } from "../world/layout";
import { kit } from "../world/layout";
import type { PlaceView, Tone } from "../world/project";
import { Static } from "./static";
import { PAL, TONE_COLOR, cyl, glass, hemi, litGlass, mat, prism, rbox, shade, sphere, vault } from "./parts";

type V3 = [number, number, number];

/** 一個帶倒角的方塊零件：p 是中心點 */
export function Part({ p, s, c, r = 0.03, m, shadow = true }: { p: V3; s: V3; c?: string; r?: number; m?: THREE.Material; shadow?: boolean }) {
  return <mesh position={p} geometry={rbox(s[0], s[1], s[2], r)} material={m ?? mat(c ?? PAL.wall)} castShadow={shadow} receiveShadow />;
}

/** 捲門：門框、門片與橫向板條、上方雨遮、兩側防撞墊。face=+1 朝南，-1 朝北 */
function DockDoor({ x, z, face, w = 1.2, h = 0.95, accent }: { x: number; z: number; face: 1 | -1; w?: number; h?: number; accent: string }) {
  const out = face * 0.02;
  return (
    <group position={[x, 0, z]}>
      <Part p={[0, h / 2 + 0.03, out]} s={[w + 0.12, h + 0.08, 0.05]} c={shade(PAL.wallShade, -0.12)} r={0.015} />
      <Part p={[0, h / 2, out * 2]} s={[w, h, 0.04]} c={PAL.door} r={0.01} />
      {[0.22, 0.42, 0.62, 0.82].map((y) => <Part key={y} p={[0, y * h, out * 3]} s={[w - 0.04, 0.018, 0.02]} c="#7D8C98" r={0} shadow={false} />)}
      <Part p={[0, h + 0.13, face * 0.2]} s={[w + 0.3, 0.05, 0.4]} c={shade(accent, -0.18)} r={0.015} />
      {[-1, 1].map((k) => <Part key={k} p={[k * (w / 2 - 0.08), 0.12, face * 0.06]} s={[0.1, 0.16, 0.08]} c="#2B3440" r={0.02} />)}
    </group>
  );
}

/** 建築角落的狀態燈：顏色跟狀態牌一致，執行中與等待時會呼吸 */
export function StatusLight({ p, tone, reduced, h = 0.32 }: { p: V3; tone: Tone; reduced: boolean; h?: number }) {
  const m = useMemo(() => new THREE.MeshStandardMaterial({ color: TONE_COLOR[tone], emissive: TONE_COLOR[tone], emissiveIntensity: tone === "idle" ? 0 : 0.9, roughness: 0.4 }), [tone]);
  const pulse = tone === "running" || tone === "blocked" || tone === "failed";
  useFrame(({ clock }) => { if (pulse && !reduced) m.emissiveIntensity = 0.55 + 0.45 * Math.sin(clock.elapsedTime * 4); });
  return (
    <group position={p} userData={{ live: true }}>
      <mesh geometry={cyl(0.018, 0.022, h, 8)} material={mat(PAL.ink)} position={[0, h / 2, 0]} castShadow />
      <mesh geometry={sphere(0.075, 14)} material={m} position={[0, h + 0.05, 0]} />
    </group>
  );
}

/** 屋頂設備：空調箱與排氣管，讓屋頂不空 */
function RoofKit({ x, z, y }: { x: number; z: number; y: number }) {
  return (
    <group position={[x, y, z]}>
      <Part p={[0, 0.1, 0]} s={[0.42, 0.2, 0.3]} c="#C9C2B8" r={0.03} />
      <mesh geometry={cyl(0.08, 0.08, 0.04, 16)} material={mat("#8E989E")} position={[0, 0.215, 0]} />
      <mesh geometry={cyl(0.035, 0.035, 0.32, 10)} material={mat("#B0A99F")} position={[0.36, 0.16, 0.05]} castShadow />
    </group>
  );
}

export function Building({ place, reduced }: { place: PlaceView; reduced: boolean }) {
  const deps = `${place.accent}|${place.plate.tone}|${place.lit}|${place.barrier}|${place.container?.kind}|${place.lot.w}x${place.lot.d}`;
  return <Static deps={deps}><BuildingParts place={place} reduced={reduced} /></Static>;
}

function BuildingParts({ place, reduced }: { place: PlaceView; reduced: boolean }) {
  const kind = place.lot.kind as BuildingKind;
  switch (kind) {
    case "factory": return <Factory l={place.lot} accent={place.accent} tone={place.plate.tone} reduced={reduced} />;
    case "hq": return <HQ l={place.lot} lit={!!place.lit} tone={place.plate.tone} reduced={reduced} />;
    case "checkpoint": return <Checkpoint l={place.lot} down={place.barrier === "down"} tone={place.plate.tone} reduced={reduced} />;
    case "queue": return <Queue l={place.lot} tone={place.plate.tone} reduced={reduced} />;
    case "qa": return <QA l={place.lot} tone={place.plate.tone} reduced={reduced} />;
    case "assembly": return <Assembly l={place.lot} tone={place.plate.tone} reduced={reduced} busy={place.container?.kind === "merging"} />;
    case "delivery": return <Delivery l={place.lot} tone={place.plate.tone} reduced={reduced} />;
  }
}

/** 共用外殼：基座、牆體、頂部主色飾帶、屋頂板 */
function Shell({ w, d, h, accent, bevel, parapet, wall = PAL.wall }: { w: number; d: number; h: number; accent: string; bevel: number; parapet: number; wall?: string }) {
  return (
    <>
      <Part p={[w / 2, 0.035, d / 2]} s={[w + 0.12, 0.07, d + 0.12]} c={PAL.wallShade} r={0.02} />
      <Part p={[w / 2, h / 2, d / 2]} s={[w, h, d]} c={wall} r={bevel} />
      {parapet > 0 && <Part p={[w / 2, h - parapet / 2 + 0.02, d / 2]} s={[w + 0.05, parapet, d + 0.05]} c={accent} r={0.025} />}
      <Part p={[w / 2, h + 0.03, d / 2]} s={[w - 0.12, 0.04, d - 0.12]} c={shade(PAL.wallShade, -0.05)} r={0.01} shadow={false} />
    </>
  );
}

function Factory({ l, accent, tone, reduced }: { l: Lot; accent: string; tone: Tone; reduced: boolean }) {
  const b = kit.buildings.factory;
  const { w, d } = l, h = b.floors * b.floorHeight;
  const teeth = 3, td = (d - 0.3) / teeth;
  return (
    <>
      <Shell w={w} d={d} h={h} accent={accent} bevel={b.bevel} parapet={b.parapet} />
      {Array.from({ length: teeth }, (_, i) => {
        const z = 0.15 + i * td + td / 2;
        return (
          <group key={i} position={[w / 2, h + 0.05, z]}>
            <mesh geometry={prism(w - 0.5, td, 0.42, "saw")} material={mat(shade(accent, 0.12))} castShadow receiveShadow />
            <mesh geometry={rbox(w - 0.56, 0.34, 0.02, 0)} material={glass()} position={[0, 0.2, td / 2 + 0.005]} />
          </group>
        );
      })}
      <DockDoor x={w / 2} z={d} face={1} accent={accent} />
      <Part p={[0.55, 0.32, d + 0.02]} s={[0.34, 0.62, 0.04]} c={PAL.door} r={0.01} />
      {[0.6, 1.5, 2.4].filter((z) => z + 0.5 < d).map((z) => (
        <Part key={z} p={[w + 0.015, 0.92, z + 0.25]} s={[0.03, 0.34, 0.5]} m={glass()} r={0.008} />
      ))}
      <Part p={[w / 2, h - 0.34, d + 0.025]} s={[1.9, 0.16, 0.03]} c={accent} r={0.01} />
      <StatusLight p={[w - 0.25, h + 0.05, d - 0.25]} tone={tone} reduced={reduced} />
    </>
  );
}

function HQ({ l, lit, tone, reduced }: { l: Lot; lit: boolean; tone: Tone; reduced: boolean }) {
  const b = kit.buildings.hq;
  const { w, d } = l, fh = b.floorHeight, h = b.floors * fh;
  const tw = w * b.tower.w, tdp = d * b.tower.d, th = b.tower.floors * fh;
  const band = lit ? litGlass() : glass();
  const beacon = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => { if (beacon.current && !reduced) beacon.current.scale.setScalar(lit ? 1 + 0.25 * Math.sin(clock.elapsedTime * 5) : 1); });
  return (
    <>
      <Part p={[w / 2, 0.035, d / 2]} s={[w + 0.16, 0.07, d + 0.16]} c={PAL.wallShade} r={0.02} />
      {/* 大廳：玻璃 */}
      <Part p={[w / 2, fh / 2, d / 2]} s={[w - 0.3, fh, d - 0.3]} m={glass()} r={0.02} />
      {[0, 1, 2, 3, 4].map((i) => <Part key={i} p={[0.25 + i * (w - 0.5) / 4, fh / 2, d - 0.12]} s={[0.12, fh, 0.12]} c={PAL.ink} r={0.02} />)}
      {/* 辦公樓層 */}
      <Part p={[w / 2, fh + (h - fh) / 2, d / 2]} s={[w, h - fh, d]} c={PAL.ink} r={b.bevel} />
      {Array.from({ length: b.floors - 1 }, (_, i) => (
        <group key={i}>
          <Part p={[w / 2, fh + i * fh + fh * 0.5, d + 0.01]} s={[w - 0.4, fh * 0.42, 0.03]} m={band} r={0.01} />
          <Part p={[w + 0.01, fh + i * fh + fh * 0.5, d / 2]} s={[0.03, fh * 0.42, d - 0.4]} m={band} r={0.01} />
        </group>
      ))}
      <Part p={[w / 2, h - 0.05, d / 2]} s={[w + 0.06, 0.1, d + 0.06]} c={PAL.teal} r={0.02} />
      {/* 塔樓 */}
      <Part p={[w / 2 + 0.5, h + th / 2, d / 2 - 0.1]} s={[tw, th, tdp]} c={shade(PAL.ink, 0.08)} r={b.bevel} />
      <Part p={[w / 2 + 0.5, h + th * 0.55, d / 2 - 0.1 + tdp / 2 + 0.01]} s={[tw - 0.3, th * 0.4, 0.03]} m={band} r={0.01} />
      <Part p={[w / 2 + 0.5, h + th + 0.04, d / 2 - 0.1]} s={[tw + 0.06, 0.08, tdp + 0.06]} c={PAL.teal} r={0.02} />
      <RoofKit x={0.8} z={0.7} y={h} />
      {/* 入口雨遮 */}
      <Part p={[w / 2, fh * 0.95, d + 0.28]} s={[1.8, 0.06, 0.55]} c={PAL.fog} r={0.02} />
      {[-0.8, 0.8].map((x) => <mesh key={x} geometry={cyl(0.025, 0.025, fh * 0.95, 8)} material={mat(PAL.ink)} position={[w / 2 + x, fh * 0.475, d + 0.5]} castShadow />)}
      {/* 天線與信標 */}
      <mesh geometry={cyl(0.02, 0.03, 0.9, 8)} material={mat(PAL.ink)} position={[w - 0.9, h + 0.45, 0.9]} castShadow />
      <mesh ref={beacon} userData={{ live: true }} geometry={sphere(0.08, 14)} material={mat(lit ? PAL.amber : PAL.teal, { emissive: lit ? "#E8B866" : "#7FB2B4", ei: 0.9 })} position={[w - 0.9, h + 0.95, 0.9]} />
      <StatusLight p={[0.3, h, d - 0.3]} tone={tone} reduced={reduced} />
    </>
  );
}

function Checkpoint({ l, down, tone, reduced }: { l: Lot; down: boolean; tone: Tone; reduced: boolean }) {
  const { w, d, h } = l;
  const arm = useRef<THREE.Group>(null);
  const target = down ? 0 : -Math.PI * 0.44;
  useFrame((_, dt) => {
    if (!arm.current) return;
    const z = arm.current.rotation.z;
    arm.current.rotation.z = reduced ? target : z + (target - z) * Math.min(1, dt * 5);
  });
  const L = 2.3, segs = 6;
  return (
    <>
      <Part p={[w / 2, 0.03, d / 2]} s={[w + 0.2, 0.06, d + 0.2]} c={PAL.wallShade} r={0.02} />
      <Part p={[w / 2, h * 0.28, d / 2]} s={[w, h * 0.56, d]} c={PAL.ink} r={0.04} />
      <Part p={[w / 2, h * 0.72, d / 2]} s={[w - 0.08, h * 0.34, d - 0.08]} m={down ? litGlass() : glass()} r={0.02} />
      <Part p={[w / 2, h + 0.03, d / 2]} s={[w + 0.24, 0.07, d + 0.24]} c={PAL.fog} r={0.025} />
      {/* 柵欄：支柱與可轉動的長臂（有待核准時放下） */}
      <Part p={[0.05, 0.3, 0.2]} s={[0.14, 0.6, 0.14]} c={PAL.ink} r={0.03} />
      <group ref={arm} position={[0.05, 0.6, 0.2]} rotation={[0, 0, target]} userData={{ live: true }}>
        {Array.from({ length: segs }, (_, i) => (
          <Part key={i} p={[-(i + 0.5) * (L / segs) - 0.06, 0, 0]} s={[L / segs, 0.06, 0.06]} c={i % 2 ? PAL.fog : PAL.red} r={0.01} />
        ))}
      </group>
      <StatusLight p={[w - 0.1, h + 0.06, d - 0.1]} tone={tone} reduced={reduced} h={0.22} />
    </>
  );
}

function Queue({ l, tone, reduced }: { l: Lot; tone: Tone; reduced: boolean }) {
  const b = kit.buildings.queue;
  const { w, d } = l, h = b.floors * b.floorHeight;
  const vh = 0.6, wallH = h - vh;
  return (
    <>
      <Part p={[w / 2, 0.035, d / 2]} s={[w + 0.12, 0.07, d + 0.12]} c={PAL.wallShade} r={0.02} />
      <Part p={[w / 2, wallH / 2, d / 2]} s={[w, wallH, d]} c={PAL.wall} r={b.bevel} />
      <group position={[w / 2, wallH, d / 2]} scale={[1, vh / (d / 2), 1]}>
        <mesh geometry={vault(w + 0.1, d + 0.06)} material={mat(PAL.teal)} castShadow receiveShadow />
      </group>
      {[-1, 1].map((k) => <Part key={k} p={[w / 2 + k * (w / 2 + 0.02), wallH + vh * 0.45, d / 2]} s={[0.04, vh * 0.9, d * 0.7]} c={shade(PAL.teal, -0.2)} r={0.01} />)}
      <DockDoor x={1.1} z={d} face={1} accent={PAL.teal} w={1.15} h={1.05} />
      <DockDoor x={2.8} z={d} face={1} accent={PAL.teal} w={1.15} h={1.05} />
      <DockDoor x={w / 2} z={0} face={-1} accent={PAL.teal} w={1.4} h={1.0} />
      <StatusLight p={[w - 0.2, wallH, d - 0.15]} tone={tone} reduced={reduced} />
    </>
  );
}

function QA({ l, tone, reduced }: { l: Lot; tone: Tone; reduced: boolean }) {
  const b = kit.buildings.qa;
  const { w, d } = l, h = b.floors * b.floorHeight;
  const yard = d + 0.35;
  const scan = useMemo(() => new THREE.MeshStandardMaterial({ color: TONE_COLOR[tone === "idle" ? "done" : tone], emissive: TONE_COLOR[tone === "idle" ? "done" : tone], emissiveIntensity: 0.8 }), [tone]);
  useFrame(({ clock }) => { if (!reduced && tone === "review") scan.emissiveIntensity = 0.5 + 0.5 * Math.sin(clock.elapsedTime * 6); });
  return (
    <>
      <Shell w={w} d={d} h={h} accent={PAL.cyan} bevel={b.bevel} parapet={b.parapet} />
      <Part p={[w / 2, 0.95, d + 0.015]} s={[w - 0.6, 0.3, 0.03]} m={glass()} r={0.008} />
      <Part p={[w + 0.015, 0.95, d / 2]} s={[0.03, 0.3, d - 0.6]} m={glass()} r={0.008} />
      <DockDoor x={w / 2} z={0} face={-1} accent={PAL.cyan} />
      <RoofKit x={0.7} z={0.8} y={h} />
      <RoofKit x={2.2} z={1.6} y={h} />
      {/* 品檢輸送帶與掃描門 */}
      <group position={[w / 2, 0, yard + 0.275]}>
        <Part p={[0, 0.17, 0]} s={[w - 0.5, 0.06, 0.55]} c="#7F8C8E" r={0.02} />
        <Part p={[0, 0.205, 0]} s={[w - 0.56, 0.015, 0.45]} c="#3B4650" r={0} shadow={false} />
        {[-1, -0.33, 0.33, 1].map((k) => <Part key={k} p={[k * (w / 2 - 0.4), 0.07, 0]} s={[0.06, 0.14, 0.45]} c="#5E6A70" r={0.01} />)}
        <group position={[0.55, 0, 0]}>
          {[-1, 1].map((k) => <Part key={k} p={[0, 0.42, k * 0.36]} s={[0.1, 0.84, 0.08]} c={PAL.ink} r={0.02} />)}
          <Part p={[0, 0.86, 0]} s={[0.14, 0.1, 0.82]} c={PAL.ink} r={0.02} />
          <mesh userData={{ live: true }} geometry={rbox(0.03, 0.05, 0.66, 0)} material={scan} position={[-0.075, 0.8, 0]} />
        </group>
      </group>
      <StatusLight p={[w - 0.25, h + 0.05, d - 0.25]} tone={tone} reduced={reduced} />
    </>
  );
}

function Assembly({ l, tone, reduced, busy }: { l: Lot; tone: Tone; reduced: boolean; busy: boolean }) {
  const b = kit.buildings.assembly;
  const { w, d } = l, h = b.floors * b.floorHeight;
  const gh = 0.6, wallH = h - gh;
  const yard = d + 0.35;
  const trolley = useRef<THREE.Group>(null);
  useFrame(({ clock }) => { if (trolley.current) trolley.current.position.x = busy && !reduced ? Math.sin(clock.elapsedTime * 0.9) * (w / 2 - 0.9) : 0; });
  return (
    <>
      <Part p={[w / 2, 0.035, d / 2]} s={[w + 0.12, 0.07, d + 0.12]} c={PAL.wallShade} r={0.02} />
      <Part p={[w / 2, wallH / 2, d / 2]} s={[w, wallH, d]} c={PAL.wall} r={b.bevel} />
      <group position={[w / 2, wallH, d / 2]}>
        <mesh geometry={prism(w + 0.12, d + 0.12, gh, "gable")} material={mat(PAL.ink)} castShadow receiveShadow />
      </group>
      <Part p={[w / 2, wallH - 0.06, d / 2]} s={[w + 0.04, 0.12, d + 0.04]} c={PAL.teal} r={0.02} />
      <Part p={[w / 2, 0.85, d + 0.015]} s={[w - 0.5, 0.26, 0.03]} m={glass()} r={0.008} />
      <DockDoor x={w / 2} z={0} face={-1} accent={PAL.ink} w={1.4} h={1.05} />
      {/* 門式起重機橫跨組裝場 */}
      <group position={[w / 2, 0, yard + 0.45]}>
        {[-1, 1].map((k) => (
          <group key={k} position={[k * (w / 2 - 0.2), 0, 0]}>
            <Part p={[0, 1.1, -0.35]} s={[0.08, 2.2, 0.08]} c={PAL.teal} r={0.015} />
            <Part p={[0, 1.1, 0.35]} s={[0.08, 2.2, 0.08]} c={PAL.teal} r={0.015} />
            <Part p={[0, 0.06, 0]} s={[0.14, 0.12, 0.9]} c={shade(PAL.teal, -0.25)} r={0.02} />
          </group>
        ))}
        <Part p={[0, 2.2, -0.35]} s={[w - 0.3, 0.1, 0.08]} c={PAL.teal} r={0.015} />
        <Part p={[0, 2.2, 0.35]} s={[w - 0.3, 0.1, 0.08]} c={PAL.teal} r={0.015} />
        <group ref={trolley} userData={{ live: true }}>
          <Part p={[0, 2.12, 0]} s={[0.36, 0.12, 0.84]} c={PAL.ink} r={0.02} />
          <mesh geometry={cyl(0.008, 0.008, 1.0, 6)} material={mat("#2B3440")} position={[0, 1.6, 0]} />
          <Part p={[0, 1.08, 0]} s={[0.14, 0.06, 0.14]} c={PAL.amber} r={0.01} />
        </group>
      </group>
      <StatusLight p={[w - 0.25, wallH, d - 0.2]} tone={tone} reduced={reduced} />
    </>
  );
}

function Delivery({ l, tone, reduced }: { l: Lot; tone: Tone; reduced: boolean }) {
  const b = kit.buildings.delivery;
  const { w, d } = l, h = b.floors * b.floorHeight;
  const yard = d + 0.35;
  return (
    <>
      <Shell w={w} d={d} h={h} accent={PAL.taupe} bevel={b.bevel} parapet={b.parapet} />
      <DockDoor x={1.7} z={d} face={1} accent={PAL.taupe} w={1.5} h={0.85} />
      <DockDoor x={w / 2} z={0} face={-1} accent={PAL.taupe} />
      <RoofKit x={w - 0.8} z={0.8} y={h} />
      {/* 出貨雨棚 */}
      <Part p={[w / 2, 1.18, yard + 0.62]} s={[w - 0.2, 0.06, 1.5]} c={PAL.fog} r={0.02} />
      <Part p={[w / 2, 1.13, yard + 0.62]} s={[w - 0.3, 0.04, 1.4]} c={shade(PAL.taupe, -0.15)} r={0.01} shadow={false} />
      {[0.25, w - 0.25].flatMap((x) => [x]).map((x) => <mesh key={x} geometry={cyl(0.03, 0.03, 1.16, 8)} material={mat(PAL.ink)} position={[x, 0.58, yard + 1.25]} castShadow />)}
      <StatusLight p={[w - 0.25, h + 0.05, d - 0.25]} tone={tone} reduced={reduced} />
    </>
  );
}

/** 選取時地面上的框 */
export function SelectRing({ l }: { l: Lot }) {
  const pad = 0.22, t = 0.06;
  const W = l.w + pad * 2, D = l.d + pad * 2;
  const m = mat(PAL.teal, { emissive: PAL.teal, ei: 0.4 });
  return (
    <group position={[l.w / 2, 0.02, l.d / 2]}>
      <Part p={[0, 0, -D / 2]} s={[W, 0.02, t]} m={m} r={0} shadow={false} />
      <Part p={[0, 0, D / 2]} s={[W, 0.02, t]} m={m} r={0} shadow={false} />
      <Part p={[-W / 2, 0, 0]} s={[t, 0.02, D]} m={m} r={0} shadow={false} />
      <Part p={[W / 2, 0, 0]} s={[t, 0.02, D]} m={m} r={0} shadow={false} />
    </group>
  );
}

export { hemi };
