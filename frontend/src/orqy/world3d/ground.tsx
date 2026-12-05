// 園區地面：底座、道路與標線、人行道、通往工廠的支線、樹與路燈。樹、路燈與標線用 InstancedMesh，一種只算一次 draw call。
import { useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { Layout } from "../world/layout";
import { Part } from "./buildings";
import { PAL, cyl, ico, mat, plane, shade } from "./parts";

function Instances({ geo, material, items, shadow = true }: { geo: THREE.BufferGeometry; material: THREE.Material; items: { p: [number, number, number]; s?: [number, number, number]; r?: number }[]; shadow?: boolean }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  useLayoutEffect(() => {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    items.forEach((it, i) => {
      q.setFromEuler(e.set(0, it.r ?? 0, 0));
      m.compose(new THREE.Vector3(...it.p), q, new THREE.Vector3(...(it.s ?? [1, 1, 1])));
      ref.current!.setMatrixAt(i, m);
    });
    ref.current!.instanceMatrix.needsUpdate = true;
    ref.current!.computeBoundingSphere();
  }, [items]);
  return <instancedMesh ref={ref} args={[geo, material, items.length]} castShadow={shadow} receiveShadow />;
}

/** 可重現的亂數：同一個版面每次長出同樣的樹 */
function rng(seed: number) { return () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }; }

export function Ground({ layout }: { layout: Layout }) {
  const { x0, x1, y0, y1 } = layout.extent;
  const W = x1 - x0, D = y1 - y0 + 0.4;
  const cx = x0 + W / 2, cz = y0 + D / 2;
  const back = layout.lots.filter((l) => l.row === "back");
  const front = layout.lots.filter((l) => l.row === "front");

  const deco = useMemo(() => {
    const r = rng(7);
    const trees: { p: [number, number, number]; s: [number, number, number]; r: number }[] = [];
    // 工廠之間的綠帶
    const sorted = [...back].sort((a, b) => a.x - b.x);
    for (let i = 0; i < sorted.length - 1; i++) {
      const gx = (sorted[i].x + sorted[i].w + sorted[i + 1].x) / 2;
      for (const z of [0.9, 2.2, 3.5]) trees.push({ p: [gx + (r() - 0.5) * 0.25, 0, z + (r() - 0.5) * 0.3], s: [1, 0.85 + r() * 0.35, 1].map((v) => v * (0.85 + r() * 0.3)) as [number, number, number], r: r() * 6 });
    }
    // 園區西側入口兩旁、北緣
    for (const z of [4.6, 8.6, 9.8, 11.0, 12.2]) trees.push({ p: [x0 + 0.45, 0, z], s: [0.9, 0.9, 0.9], r: r() * 6 });
    for (let x = x0 + 1; x < x1 - 0.5; x += 1.6 + r() * 0.8) trees.push({ p: [x, 0, y0 + 0.2 + r() * 0.15], s: [0.75, 0.7 + r() * 0.3, 0.75], r: r() * 6 });
    const lamps: { p: [number, number, number] }[] = [];
    for (let x = x0 + 1.4; x < x1 - 0.5; x += 3.2) { lamps.push({ p: [x, 0, layout.roadY0 - 0.12] }); lamps.push({ p: [x + 1.6, 0, layout.roadY1 + 0.12] }); }
    const dashes: { p: [number, number, number] }[] = [];
    for (let x = x0 + 0.6; x < x1 - 0.4; x += 0.9) dashes.push({ p: [x, 0.016, (layout.roadY0 + layout.roadY1) / 2] });
    return { trees, lamps, dashes };
  }, [back, x0, x1, y0, layout.roadY0, layout.roadY1]);

  const canopy = useMemo(() => ico(0.32, 1), []);
  const head = useMemo(() => new THREE.CylinderGeometry(0.07, 0.05, 0.05, 12), []);
  const dash = useMemo(() => new THREE.BoxGeometry(0.45, 0.004, 0.06), []);
  const roadW = layout.roadY1 - layout.roadY0;
  return (
    <group>
      {/* 底座：帶倒角的厚板，邊緣顏色較深 */}
      <Part p={[cx, -0.2, cz]} s={[W, 0.4, D]} c={PAL.groundEdge} r={0.12} />
      <mesh geometry={plane(W - 0.16, D - 0.16)} material={mat(PAL.ground, { rough: 0.95 })} position={[cx, 0.002, cz]} receiveShadow />
      {/* 主幹道與路緣 */}
      <mesh geometry={plane(W - 0.2, roadW)} material={mat(PAL.road, { rough: 0.9 })} position={[cx, 0.008, (layout.roadY0 + layout.roadY1) / 2]} receiveShadow />
      {[layout.roadY0, layout.roadY1].map((z) => <Part key={z} p={[cx, 0.02, z]} s={[W - 0.2, 0.04, 0.08]} c={shade(PAL.ground, 0.25)} r={0.01} shadow={false} />)}
      <Instances geo={dash} material={mat(PAL.roadLine, { rough: 0.6 })} items={deco.dashes} shadow={false} />
      {/* 支線：工廠裝卸口到主幹道 */}
      {back.map((l) => (
        <mesh key={l.id} geometry={plane(1.1, layout.roadY0 - (l.y + l.d))} material={mat(PAL.sidewalk, { rough: 0.95 })} position={[l.x + l.w / 2, 0.006, (l.y + l.d + layout.roadY0) / 2]} receiveShadow />
      ))}
      {/* 南側建築前的人行道，與後方作業場 */}
      <mesh geometry={plane(W - 0.2, 0.62)} material={mat(PAL.sidewalk, { rough: 0.95 })} position={[cx, 0.006, layout.roadY1 + 0.33]} receiveShadow />
      {front.filter((l) => l.id !== "checkpoint").map((l) => (
        <mesh key={l.id} geometry={plane(l.w + 0.3, 1.75)} material={mat(shade(PAL.sidewalk, 0.18), { rough: 0.95 })} position={[l.x + l.w / 2, 0.005, l.y + l.d + 1.05]} receiveShadow />
      ))}
      {/* 樹：樹幹＋低多邊形樹冠 */}
      <Instances geo={cyl(0.04, 0.055, 0.32, 6)} material={mat(PAL.trunk)} items={deco.trees.map((t) => ({ ...t, p: [t.p[0], 0.16 * t.s[1], t.p[2]] as [number, number, number] }))} />
      <Instances geo={canopy} material={mat(PAL.tree, { rough: 0.9 })} items={deco.trees.map((t) => ({ ...t, p: [t.p[0], 0.5 * t.s[1], t.p[2]] as [number, number, number] }))} />
      {/* 路燈 */}
      <Instances geo={cyl(0.016, 0.022, 0.62, 6)} material={mat("#7D8890")} items={deco.lamps.map((l) => ({ p: [l.p[0], 0.31, l.p[2]] as [number, number, number] }))} />
      <Instances geo={head} material={mat(PAL.fog, { emissive: "#F4E4C4", ei: 0.45 })} items={deco.lamps.map((l) => ({ p: [l.p[0], 0.64, l.p[2]] as [number, number, number] }))} />
      {/* 入口標示 */}
      <Part p={[x0 + 0.25, 0.35, layout.roadY0 - 0.1]} s={[0.12, 0.7, 0.12]} c={PAL.ink} r={0.03} />
      <Part p={[x0 + 0.25, 0.35, layout.roadY1 + 0.1]} s={[0.12, 0.7, 0.12]} c={PAL.ink} r={0.03} />
      <Part p={[x0 + 0.25, 0.74, (layout.roadY0 + layout.roadY1) / 2]} s={[0.1, 0.1, roadW + 0.3]} c={PAL.teal} r={0.03} />
    </group>
  );
}
