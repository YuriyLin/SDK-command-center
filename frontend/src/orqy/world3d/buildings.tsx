import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type * as THREE from "three";
import type { Lot } from "../layout";
import type { State } from "../store";
import { assemblyState, qaTasks, readyQueue } from "../projection";
import { AGENTS } from "../model";
import { Block, Crate, Cyl, PAL, shade, useSignTexture } from "./kit";

interface Common { reduced: boolean }

/** 一座 agent 工廠：鋸齒屋頂、煙囪、捲門、窗戶。有人在做事時窗戶亮、煙囪冒煙。 */
export function Factory({ l, color, active, reduced }: Common & { l: Lot; color: string; active: boolean }) {
  const { x, y, w, d, h } = l;
  const door = x + w / 2;
  const glow = active ? 1.1 : 0.12;
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.wall} />
      <Block at={[x - 0.08, y - 0.08, h]} size={[w + 0.16, d + 0.16, 0.16]} color={color} />
      {[0.35, 1.15, 1.95].map((yy) => (
        <group key={yy}>
          <Block at={[x + 0.25, y + yy, h + 0.16]} size={[w - 0.5, 0.5, 0.12]} color={shade(color, 0.08)} />
          <Block at={[x + 0.25, y + yy + 0.5, h + 0.16]} size={[w - 0.5, 0.06, 0.34]} color={PAL.glass} emissive={PAL.amber} emissiveIntensity={active ? 0.55 : 0.05} cast={false} />
        </group>
      ))}
      <Block at={[door - 0.62, y + d, 0]} size={[1.24, 0.05, 1.0]} color={shade(color, -0.22)} cast={false} />
      {[0.2, 0.4, 0.6, 0.8].map((z) => <Block key={z} at={[door - 0.62, y + d + 0.05, z]} size={[1.24, 0.015, 0.03]} color={PAL.fog} cast={false} />)}
      <Block at={[door - 0.78, y + d, 1.02]} size={[1.56, 0.22, 0.07]} color={shade(color, -0.12)} />
      {[0.5, 1.45, 2.4].map((yy) => (
        <Block key={yy} at={[x + w, y + yy, 0.7]} size={[0.04, 0.5, 0.42]} color={PAL.glass} emissive={PAL.amber} emissiveIntensity={glow} cast={false} />
      ))}
      <Block at={[x + 0.3, y + d, 0.5]} size={[0.7, 0.04, 0.5]} color={PAL.glass} emissive={PAL.amber} emissiveIntensity={glow} cast={false} />
      <Block at={[x + w - 1.0, y + d, 0.5]} size={[0.7, 0.04, 0.5]} color={PAL.glass} emissive={PAL.amber} emissiveIntensity={glow} cast={false} />
      <Cyl at={[x + w - 0.55, y + 0.55, h + 0.16]} r={0.2} h={0.9} color={shade(color, -0.25)} seg={12} />
      <Cyl at={[x + w - 0.55, y + 0.55, h + 1.06]} r={0.24} h={0.1} color={PAL.ink} seg={12} />
      {active && !reduced && <Smoke at={[x + w - 0.55, h + 1.25, y + 0.55]} />}
    </group>
  );
}

function Smoke({ at }: { at: [number, number, number] }) {
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    refs.current.forEach((m, i) => {
      if (!m) return;
      const t = ((clock.elapsedTime * 0.28 + i / 4) % 1);
      m.position.set(Math.sin(t * 5 + i) * 0.08, t * 1.5, 0);
      const s = 0.12 + t * 0.34;
      m.scale.setScalar(s / 0.2);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.5 * (1 - t);
    });
  });
  return (
    <group position={at}>
      {[0, 1, 2, 3].map((i) => (
        <mesh key={i} ref={(m) => { refs.current[i] = m; }}>
          <sphereGeometry args={[0.2, 8, 6]} />
          <meshBasicMaterial color="#F5F2EE" transparent opacity={0.4} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

export function Hq({ l, s, reduced }: Common & { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const st = s.project?.state;
  const planning = st === "planning";
  const beacon = st === "awaiting" ? PAL.amber : planning || st === "running" ? PAL.teal : st === "delivered" ? PAL.green : PAL.cyan;
  const sign = useSignTexture("> _ ORQY");
  const lamp = useRef<THREE.MeshStandardMaterial>(null);
  useFrame(({ clock }) => {
    if (!lamp.current) return;
    const on = st && st !== "delivered";
    lamp.current.emissiveIntensity = on && !reduced ? 0.9 + Math.sin(clock.elapsedTime * 4) * 0.6 : on ? 1.2 : 0.3;
  });
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color="#2A4A66" />
      <Block at={[x + 0.4, y + 0.4, h]} size={[w - 0.8, d - 0.8, 0.9]} color={PAL.ink} />
      <Block at={[x + 0.2, y + 0.2, h + 0.9]} size={[w - 0.4, d - 0.4, 0.14]} color="#16304A" />
      {[0.7, 1.9, 3.3, 4.2].map((xx) => (
        <group key={xx}>
          <Block at={[x + xx, y + d, 0.55]} size={[0.6, 0.05, 0.75]} color={PAL.glass} emissive={planning ? PAL.amber : PAL.cyan} emissiveIntensity={planning ? 1.1 : 0.35} cast={false} />
          <Block at={[x + xx, y + d, 1.65]} size={[0.6, 0.05, 0.75]} color={PAL.glass} emissive={planning ? PAL.amber : PAL.cyan} emissiveIntensity={planning ? 0.9 : 0.3} cast={false} />
        </group>
      ))}
      <Block at={[x + w / 2 - 0.8, y + d, 0]} size={[1.6, 0.05, 1.0]} color="#0B1B2B" cast={false} />
      <Block at={[x + w / 2 - 1.1, y + d, 1.05]} size={[2.2, 0.55, 0.08]} color={PAL.teal} />
      <Block at={[x + w / 2 - 1.1, y + d + 0.1, 0]} size={[0.07, 0.07, 1.05]} color={PAL.fog} />
      <Block at={[x + w / 2 + 1.03, y + d + 0.1, 0]} size={[0.07, 0.07, 1.05]} color={PAL.fog} />
      <mesh position={[x + w / 2, h + 0.45, y + d - 0.38]}>
        <planeGeometry args={[2.4, 0.6]} />
        <meshBasicMaterial map={sign} />
      </mesh>
      <mesh position={[x + w / 2, h + 0.45, y + d - 0.4]} scale={[1.02, 1.1, 1]}>
        <planeGeometry args={[2.4, 0.6]} />
        <meshBasicMaterial color={PAL.ink} />
      </mesh>
      <Cyl at={[x + w - 0.9, y + 0.9, h + 1.04]} r={0.04} h={1.1} color={PAL.ink} seg={6} />
      <mesh position={[x + w - 0.9, h + 2.22, y + 0.9]}>
        <sphereGeometry args={[0.13, 12, 10]} />
        <meshStandardMaterial ref={lamp} color={beacon} emissive={beacon} emissiveIntensity={0.6} />
      </mesh>
      {planning && <Block at={[x + 1.4, y + d + 0.45, 0]} size={[2.2, 0.8, 0.7]} color={PAL.fog} />}
    </group>
  );
}

export function Checkpoint({ l, s, reduced }: Common & { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const arm = useRef<THREE.Group>(null);
  useFrame((_, dt) => {
    if (!arm.current) return;
    const target = pending.length ? 0 : Math.PI / 2.4; // 等待核准時柵欄放下
    arm.current.rotation.z += (target - arm.current.rotation.z) * (reduced ? 1 : Math.min(1, dt * 5));
  });
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.ink} />
      <Block at={[x - 0.06, y - 0.06, h]} size={[w + 0.12, d + 0.12, 0.1]} color={pending.length ? PAL.amber : PAL.teal} />
      <Block at={[x + 0.12, y + d, 0.42]} size={[w - 0.24, 0.03, 0.32]} color={PAL.glass} emissive={pending.length ? PAL.amber : PAL.cyan} emissiveIntensity={pending.length ? 1 : 0.3} cast={false} />
      <group position={[x - 0.1, 0.62, y + 0.22]}>
        <group ref={arm}>
          <mesh position={[-1.15, 0, 0]} castShadow>
            <boxGeometry args={[2.3, 0.09, 0.09]} />
            <meshStandardMaterial color={pending.length ? PAL.amber : PAL.fog} roughness={0.6} />
          </mesh>
          {[-0.45, -1.05, -1.65].map((px) => (
            <mesh key={px} position={[px, 0, 0.001]}>
              <boxGeometry args={[0.2, 0.095, 0.095]} />
              <meshStandardMaterial color={PAL.red} roughness={0.6} />
            </mesh>
          ))}
        </group>
      </group>
      <Block at={[x - 2.3, 6.55, 0]} size={[pending.some((a) => !a.taskId) ? 1.9 : 0, 0.7, 0.65]} color={PAL.fog} />
    </group>
  );
}

export function QueueHouse({ l, s }: { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const { ready, waiting } = readyQueue(s);
  const yard = y + d + 0.3;
  const col = (t: { agent: keyof typeof AGENTS | null }) => (t.agent ? AGENTS[t.agent].color : PAL.teal);
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.wall} />
      <Block at={[x - 0.08, y - 0.08, h]} size={[w + 0.16, d + 0.16, 0.16]} color={PAL.teal} />
      {[0.5, 2.3].map((xx) => <Block key={xx} at={[x + xx, y + d, 0]} size={[1.3, 0.05, 1.15]} color="#A99B8D" cast={false} />)}
      {[1.2, 2.2].map((yy) => <Block key={yy} at={[x + w, y + yy, 0.6]} size={[0.04, 0.55, 0.4]} color={PAL.glass} cast={false} />)}
      {waiting.slice(0, 9).map((t, i) => <Crate key={t.id} at={[x + 0.2 + (i % 3) * 0.55, yard + Math.floor(i / 3) * 0.0, Math.floor(i / 3) * 0.46]} color="#9C928A" />)}
      {ready.slice(0, 9).map((t, i) => <Crate key={t.id} at={[x + 2.4 + (i % 3) * 0.55, yard, Math.floor(i / 3) * 0.46]} color={col(t)} />)}
    </group>
  );
}

export function QaStation({ l, s }: { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const all = qaTasks(s);
  const failed = all.some((t) => t.failure && t.status !== "completed");
  const reviewing = all.some((t) => t.status === "reviewing");
  const lampColor = failed ? PAL.red : reviewing ? PAL.amber : PAL.green;
  const yard = y + d + 0.2;
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.wall} />
      <Block at={[x - 0.08, y - 0.08, h]} size={[w + 0.16, d + 0.16, 0.16]} color={PAL.cyan} />
      <Block at={[x + 0.3, y + d + 0.05, 0]} size={[w - 0.6, 0.62, 0.34]} color="#9BA8AA" />
      {all.slice(0, 4).map((t, i) => (
        <Crate key={t.id} at={[x + 0.45 + i * 0.7, yard + 0.08, 0.34]} size={0.4}
          color={t.agent ? AGENTS[t.agent].color : PAL.teal} tag={t.failure && t.status !== "completed" ? PAL.red : t.accepted ? PAL.green : undefined} />
      ))}
      <mesh position={[x + w - 0.4, h * 0.72, y + d + 0.03]}>
        <sphereGeometry args={[0.15, 12, 10]} />
        <meshStandardMaterial color={lampColor} emissive={lampColor} emissiveIntensity={0.9} />
      </mesh>
      <Block at={[x + 0.3, y + d, 0]} size={[1.0, 0.05, 1.0]} color="#0F243B" cast={false} />
    </group>
  );
}

export function AssemblyHall({ l, s, reduced }: Common & { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const { here, merging, moduleOut } = assemblyState(s);
  const hook = useRef<THREE.Group>(null);
  useFrame(({ clock }) => {
    if (!hook.current) return;
    hook.current.position.x = merging && !reduced ? 1.6 + Math.sin(clock.elapsedTime * 1.2) * 0.9 : 1.6;
  });
  const yard = y + d + 0.3;
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.wall} />
      <Block at={[x - 0.08, y - 0.08, h]} size={[w + 0.16, d + 0.16, 0.16]} color={PAL.ink} />
      {[0.45, w - 0.5].map((xx) => <Block key={xx} at={[x + xx, y + d + 0.1, 0]} size={[0.07, 0.07, 2.4]} color={PAL.teal} />)}
      <Block at={[x + 0.4, y + d + 0.1, 2.4]} size={[w - 0.8, 0.09, 0.09]} color={PAL.teal} />
      <group position={[x, 2.4, y + d + 0.14]}>
        <group ref={hook}>
          <mesh position={[0, -0.45, 0]}><boxGeometry args={[0.03, 0.9, 0.03]} /><meshStandardMaterial color={PAL.ink} /></mesh>
          <mesh position={[0, -0.95, 0]} castShadow><boxGeometry args={[0.28, 0.1, 0.18]} /><meshStandardMaterial color={merging ? PAL.amber : PAL.ink} /></mesh>
        </group>
      </group>
      {!moduleOut && (merging
        ? <Block at={[x + 0.3, yard + 0.1, 0]} size={[2.2, 0.8, 0.7]} color={PAL.fog} />
        : here.slice(0, 9).map((t, i) => (
          <Crate key={t.id} at={[x + 0.3 + (i % 4) * 0.55, yard + 0.1, Math.floor(i / 4) * 0.46]} color={t.agent ? AGENTS[t.agent].color : PAL.teal} tag={PAL.green} />
        )))}
    </group>
  );
}

export function DeliveryDock({ l, s }: { l: Lot; s: State }) {
  const { x, y, w, d, h } = l;
  const delivered = s.project?.state === "delivered" && !s.transfers.some((t) => t.kind === "delivery");
  return (
    <group>
      <Block at={[x, y, 0]} size={[w, d, h]} color={PAL.wall} />
      <Block at={[x - 0.08, y - 0.08, h]} size={[w + 0.16, d + 0.16, 0.16]} color={PAL.taupe} />
      <Block at={[x + 0.8, y + d, 0]} size={[1.7, 0.05, 0.95]} color="#A99B8D" cast={false} />
      <Block at={[x + 0.8, y + d + 0.05, 0.95]} size={[1.7, 0.4, 0.07]} color={PAL.taupe} />
      {delivered && (
        <group>
          <Block at={[x + 0.3, y + d + 0.35, 0]} size={[2.4, 0.8, 0.7]} color={PAL.fog} />
          <Block at={[x + 0.3, y + d + 1.14, 0.3]} size={[2.4, 0.03, 0.12]} color={PAL.green} cast={false} />
        </group>
      )}
    </group>
  );
}
