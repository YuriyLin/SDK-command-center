import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MapControls, OrthographicCamera } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { BACK_D, BACK_Y, LOTS, along, route } from "../layout";
import type { Lot } from "../layout";
import type { AgentId } from "../model";
import { AGENTS } from "../model";
import { agentYard } from "../projection";
import type { State } from "../store";
import type { Selection } from "../Park";
import { TruckAnimator } from "../visuals";
import type { VisualTruck } from "../visuals";
import { AssemblyHall, Checkpoint, DeliveryDock, Factory, Hq, QaStation, QueueHouse } from "./buildings";
import { Block, Crate, Hit, PAL, Person, Ring, TruckModel, useSignTexture } from "./kit";

export interface SceneStats { trucks: number; waiting: number; dropped: number }

const CX = 11.6, CZ = 6.4;

export function Scene({ s, sel, onSelect, reduced, onStats, labels }: {
  s: State; sel: Selection; onSelect: (x: Selection) => void; reduced: boolean; onStats?: (x: SceneStats) => void;
  labels: React.RefObject<Map<string, HTMLElement>>;
}) {
  const isSel = (x: Selection) => JSON.stringify(sel) === JSON.stringify(x);
  return (
    <>
      <color attach="background" args={["#EEE9E1"]} />
      <fog attach="fog" args={["#EEE9E1", 46, 96]} />
      <Lights />
      <Camera />
      <Ground />
      <Details />
      {LOTS.map((l) => (
        <Hit key={l.id} onPick={() => onSelect({ kind: "place", id: l.id })} label={l.id}>
          <Building l={l} s={s} reduced={reduced} />
          {isSel({ kind: "place", id: l.id }) && <Ring cx={l.x + l.w / 2} cy={l.y + l.d / 2} r={Math.max(l.w, l.d) * 0.72} />}
        </Hit>
      ))}
      {LOTS.filter((l) => l.row === "back").map((l) => (
        <Yard key={`y${l.id}`} l={l} s={s} reduced={reduced} isSel={isSel} onSelect={onSelect} />
      ))}
      <Trucks s={s} reduced={reduced} isSel={isSel} onSelect={onSelect} onStats={onStats} />
      <LabelProjector labels={labels} />
    </>
  );
}

function Building({ l, s, reduced }: { l: Lot; s: State; reduced: boolean }) {
  if (l.row === "back") {
    const a = l.id as AgentId;
    const active = s.tasks.some((t) => t.kind === "subtask" && t.place === a && ["running", "blocked", "awaiting_approval"].includes(t.status));
    return <Factory l={l} color={AGENTS[a].color} active={active} reduced={reduced} />;
  }
  switch (l.id) {
    case "hq": return <Hq l={l} s={s} reduced={reduced} />;
    case "checkpoint": return <Checkpoint l={l} s={s} reduced={reduced} />;
    case "queue": return <QueueHouse l={l} s={s} />;
    case "qa": return <QaStation l={l} s={s} />;
    case "assembly": return <AssemblyHall l={l} s={s} reduced={reduced} />;
    default: return <DeliveryDock l={l} s={s} />;
  }
}

// ---------- 光線與相機 ----------
function Lights() {
  return (
    <>
      <hemisphereLight args={["#FFF8EE", "#B9AB9D", 0.85]} />
      <directionalLight position={[28, 34, 20]} intensity={1.7} color="#FFF3E2" castShadow
        shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.03}
        shadow-camera-left={-22} shadow-camera-right={22} shadow-camera-top={22} shadow-camera-bottom={-22}
        shadow-camera-near={1} shadow-camera-far={90} />
      <directionalLight position={[-18, 14, -10]} intensity={0.35} color="#CFE0E8" />
    </>
  );
}

/** 等角視角：和 2D 同方向（螢幕右 = x − y）。滑鼠左鍵平移、滾輪縮放，不給旋轉，避免迷路。 */
function Camera() {
  const { size } = useThree();
  const zoom = Math.min(size.width / 29, size.height / 19.5);
  return (
    <>
      <OrthographicCamera makeDefault position={[CX + 40, 36, CZ + 40]} zoom={zoom} near={-200} far={400}
        onUpdate={(c) => { c.lookAt(CX, 0, CZ); }} />
      <MapControls target={[CX, 0, CZ]} enableRotate={false} screenSpacePanning minZoom={zoom * 0.7} maxZoom={zoom * 3.2} zoomSpeed={0.8} dampingFactor={0.12} makeDefault />
    </>
  );
}

// ---------- 地面與場景細節 ----------
function Ground() {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[CX, -0.4, CZ]} receiveShadow>
        <planeGeometry args={[220, 220]} />
        <meshStandardMaterial color="#DDD5CA" roughness={1} />
      </mesh>
      <Block at={[-1.2, -0.4, -0.37]} size={[25.6, 13.6, 0.35]} color="#B9AB9D" receive />
      <Block at={[-1.2, -0.4, -0.02]} size={[25.6, 13.6, 0.02]} color={PAL.ground} cast={false} />
      <Block at={[-1.2, 5.4, 0]} size={[25.6, 2.2, 0.012]} color={PAL.road} cast={false} />
      {LOTS.filter((l) => l.row === "back").map((l) => (
        <Block key={l.id} at={[l.x + l.w / 2 - 0.55, BACK_Y + BACK_D, 0]} size={[1.1, 5.4 - BACK_Y - BACK_D, 0.012]} color={PAL.road} cast={false} />
      ))}
      <Dashes />
    </group>
  );
}

function Dashes() {
  const ref = useRef<THREE.InstancedMesh>(null);
  const n = 22;
  useLayoutEffect(() => {
    const m = ref.current; if (!m) return;
    const o = new THREE.Object3D();
    for (let i = 0; i < n; i++) { o.position.set(-0.6 + i * 1.12, 0.03, 6.5); o.rotation.set(-Math.PI / 2, 0, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix); }
    m.instanceMatrix.needsUpdate = true;
  }, []);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, n]}>
      <planeGeometry args={[0.6, 0.08]} />
      <meshBasicMaterial color={PAL.fog} />
    </instancedMesh>
  );
}

/** 圍籬、路燈、樹：全部用 instancing，幾個 draw call 就畫完 */
function Details() {
  const posts = useRef<THREE.InstancedMesh>(null);
  const trunks = useRef<THREE.InstancedMesh>(null);
  const crowns = useRef<THREE.InstancedMesh>(null);
  const lamps = useRef<THREE.InstancedMesh>(null);
  const fence = useMemo(() => {
    const out: [number, number][] = [];
    for (let x = -1.2; x <= 24.4; x += 1.6) { out.push([x, -0.4]); }
    for (let y = -0.4; y <= 13.2; y += 1.6) { out.push([-1.2, y]); out.push([24.4, y]); }
    return out;
  }, []);
  const trees = useMemo(() => {
    const out: [number, number, number][] = [];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 22; i++) {
      const side = i % 2 === 0 ? 0 : 2; // 只種在遠側（左、後），不擋住朝向鏡頭的建築
      const t = rnd();
      const off = 2 + rnd() * 5;
      const [x, y] = side === 0 ? [-3 - off + 2, -2 + t * 17] : [-3 + t * 30, -2.5 - off + 2];
      out.push([x, y, 0.8 + rnd() * 0.7]);
    }
    return out;
  }, []);
  const lampXs = [1.2, 5.2, 9.2, 13.2, 17.2, 21.2];
  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    posts.current && fence.forEach(([x, y], i) => { o.position.set(x, 0.22, y); o.scale.set(1, 1, 1); o.rotation.set(0, 0, 0); o.updateMatrix(); posts.current!.setMatrixAt(i, o.matrix); });
    trees.forEach(([x, y, k], i) => {
      o.rotation.set(0, 0, 0);
      o.position.set(x, 0.25 * k, y); o.scale.set(k, k, k); o.updateMatrix(); trunks.current?.setMatrixAt(i, o.matrix);
      o.position.set(x, 1.1 * k + 0.25, y); o.updateMatrix(); crowns.current?.setMatrixAt(i, o.matrix);
    });
    lampXs.forEach((x, i) => { o.position.set(x, 0.9, 7.55); o.scale.set(1, 1, 1); o.updateMatrix(); lamps.current?.setMatrixAt(i, o.matrix); });
    [posts, trunks, crowns, lamps].forEach((r) => { if (r.current) r.current.instanceMatrix.needsUpdate = true; });
  }, [fence, trees]);
  return (
    <group>
      <instancedMesh ref={posts} args={[undefined, undefined, fence.length]} castShadow>
        <boxGeometry args={[0.08, 0.44, 0.08]} /><meshStandardMaterial color="#A99B8D" roughness={0.9} />
      </instancedMesh>
      <instancedMesh ref={trunks} args={[undefined, undefined, trees.length]} castShadow>
        <cylinderGeometry args={[0.07, 0.1, 0.5, 6]} /><meshStandardMaterial color="#8C7B6B" roughness={1} />
      </instancedMesh>
      <instancedMesh ref={crowns} args={[undefined, undefined, trees.length]} castShadow>
        <coneGeometry args={[0.55, 1.5, 7]} /><meshStandardMaterial color="#7E9C88" roughness={0.95} flatShading />
      </instancedMesh>
      <instancedMesh ref={lamps} args={[undefined, undefined, lampXs.length]} castShadow>
        <cylinderGeometry args={[0.03, 0.04, 1.8, 6]} /><meshStandardMaterial color={PAL.ink} roughness={0.6} />
      </instancedMesh>
      {lampXs.map((x) => (
        <mesh key={x} position={[x, 1.85, 7.55]}>
          <sphereGeometry args={[0.1, 8, 6]} />
          <meshStandardMaterial color={PAL.fog} emissive="#FFE9B8" emissiveIntensity={0.7} />
        </mesh>
      ))}
    </group>
  );
}

// ---------- 工廠院子：貨箱與工作人員 ----------
function Yard({ l, s, reduced, isSel, onSelect }: { l: Lot; s: State; reduced: boolean; isSel: (x: Selection) => boolean; onSelect: (x: Selection) => void }) {
  const a = l.id as AgentId;
  const { crates, workers, color } = agentYard(s, a);
  const baseY = l.y + l.d + 0.5;
  // 畫面上的上限：爆量時只畫前幾個，剩下的用數字標示（任務狀態與 2D、追蹤頁照實顯示全部）
  const MAXC = 4, MAXW = 6;
  const extraC = Math.max(0, crates.length - MAXC), extraW = Math.max(0, workers.length - MAXW);
  return (
    <group>
      {(extraC > 0 || extraW > 0) && <CountTag at={[l.x + l.w - 0.2, baseY + 1.35]} text={`+${extraW || extraC}`} />}
      {crates.slice(0, MAXC).map((c, i) => (
        <Hit key={c.taskId} onPick={() => onSelect({ kind: "task", id: c.taskId })} label={`貨箱 ${c.taskId}`}>
          <Crate at={[l.x + 0.4 + i * 0.85, baseY + 0.55, 0]} color={color} retry={c.retry} />
          {isSel({ kind: "task", id: c.taskId }) && <Ring cx={l.x + 0.63 + i * 0.85} cy={baseY + 0.78} r={0.42} />}
        </Hit>
      ))}
      {workers.slice(0, MAXW).map((w, i) => {
        const pick: Selection = { kind: "worker", taskId: w.taskId, subagentId: w.subagentId };
        return (
          <Worker key={`${w.taskId}-${w.subagentId ?? "main"}`} x={l.x + 0.4 + (i % 5) * 0.68} y={baseY - 0.05 + (i >= 5 ? 0.5 : 0)}
            color={color} state={w.state} phase={i} reduced={reduced} selected={isSel(pick)} onPick={() => onSelect(pick)} />
        );
      })}
    </group>
  );
}

function CountTag({ at, text }: { at: [number, number]; text: string }) {
  const tex = useSignTexture(text, PAL.ink, PAL.fog, "600 64px Inter, sans-serif");
  return (
    <mesh position={[at[0], 0.7, at[1]]} rotation={[0, Math.PI / 4, 0]}>
      <planeGeometry args={[0.7, 0.2]} />
      <meshBasicMaterial map={tex} />
    </mesh>
  );
}

function Worker({ x, y, color, state, phase, reduced, selected, onPick }: {
  x: number; y: number; color: string; state: "busy" | "blocked" | "approval"; phase: number; reduced: boolean; selected: boolean; onPick: () => void;
}) {
  const bob = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!bob.current) return;
    bob.current.position.y = state === "busy" && !reduced ? Math.abs(Math.sin(clock.elapsedTime * 5 + phase)) * 0.07 : 0;
  });
  return (
    <Hit position={[x, 0, y]} onPick={onPick} label="工作人員">
      <Person color={color} state={state} bob={bob} />
      {selected && <Ring cx={0} cy={0} r={0.3} />}
    </Hit>
  );
}

// ---------- 物流車 ----------
function Trucks({ s, reduced, isSel, onSelect, onStats }: {
  s: State; reduced: boolean; isSel: (x: Selection) => boolean; onSelect: (x: Selection) => void; onStats?: (x: SceneStats) => void;
}) {
  const anim = useRef(new TruckAnimator());
  const frame = useRef(new Map<string, VisualTruck>());
  const latest = useRef(s);
  latest.current = s;
  const [ids, setIds] = useState<string[]>([]);
  const sig = useRef("");

  useEffect(() => { anim.current.reset(); frame.current.clear(); sig.current = ""; setIds([]); }, [s.project?.id, s.connection.connected]);

  useFrame(() => {
    const st = latest.current;
    const now = performance.now();
    let list: VisualTruck[];
    if (reduced) {
      // 減少動態：不跑動畫，車停在路線中點
      list = st.transfers.slice(0, 12).map((k) => {
        const a = along(route(k), 0.5);
        return { id: k.id, kind: k.kind, from: k.from, to: k.to, cargo: k.cargo, f: 0.5, p: a.p, axis: a.axis, dir: a.dir };
      });
    } else {
      anim.current.sync(st.transfers);
      list = anim.current.frame(now);
    }
    frame.current = new Map(list.map((v) => [v.id, v]));
    const next = list.map((v) => v.id).join("|");
    if (next !== sig.current) {
      sig.current = next; setIds(list.map((v) => v.id));
      onStats?.({ trucks: list.length, waiting: anim.current.waiting(), dropped: anim.current.dropped });
    }
  });
  return <>{ids.map((id) => <TruckView key={id} id={id} s={s} frame={frame} isSel={isSel} onSelect={onSelect} />)}</>;
}

function TruckView({ id, s, frame, isSel, onSelect }: { id: string; s: State; frame: React.RefObject<Map<string, VisualTruck>>; isSel: (x: Selection) => boolean; onSelect: (x: Selection) => void }) {
  const g = useRef<THREE.Group>(null);
  const v0 = frame.current.get(id);
  useFrame(({ clock }) => {
    const v = frame.current.get(id);
    if (!g.current || !v) return;
    g.current.position.set(v.p[0], 0.0 + Math.sin(clock.elapsedTime * 14 + v.f * 20) * 0.008, v.p[1]);
    // 車頭朝 +x（行進 x 方向）或 +z（地面 y 方向）；dir 為 ±1
    g.current.rotation.y = v.axis === "x" ? (v.dir > 0 ? 0 : Math.PI) : (v.dir > 0 ? -Math.PI / 2 : Math.PI / 2);
  });
  if (!v0) return null;
  const big = ["project", "delivery", "module"].includes(v0.kind);
  const t0 = s.tasks.find((t) => t.id === v0.cargo[0]);
  const stripe = big ? PAL.teal : t0?.agent ? AGENTS[t0.agent].color : PAL.teal;
  const pick: Selection = { kind: "truck", id };
  return (
    <group ref={g}>
      <Hit onPick={() => onSelect(pick)} label="物流車">
        <TruckModel big={big} stripe={stripe} revision={v0.kind === "revision"} />
        {v0.cargo.slice(0, 3).map((c, i) => (
          <Block key={c} at={[-0.62 + i * 0.2, -0.12, 0.85 + (big ? 0.15 : 0)]} size={[0.16, 0.24, 0.16]} color={PAL.taupe} />
        ))}
      </Hit>
      {isSel(pick) && <Ring cx={0} cy={0} r={0.95} />}
    </group>
  );
}

// ---------- 建築牌子：DOM 疊在畫面上，位置每個畫格由相機投影出來（字清楚，內容和 2D 同一份 plateInfo） ----------
export const plateTop = (l: Lot) => l.h + (l.id === "hq" ? 1.9 : l.id === "checkpoint" ? 0.2 : l.row === "back" ? 1.7 : 0.7);

export function LabelProjector({ labels }: { labels: React.RefObject<Map<string, HTMLElement>> }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    for (const l of LOTS) {
      const el = labels.current.get(l.id);
      if (!el) continue;
      v.set(l.x + l.w / 2 + (l.id === "checkpoint" ? -1.3 : 0), plateTop(l), l.y + l.d / 2 + (l.id === "checkpoint" ? 1.2 : 0)).project(camera);
      const x = (v.x * 0.5 + 0.5) * size.width, y = (-v.y * 0.5 + 0.5) * size.height;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
      el.style.visibility = "visible";
    }
  });
  return null;
}
