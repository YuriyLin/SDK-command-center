// 共用的幾何與材質：同樣參數只建一次。全部是程式化建模，不用任何貼圖。
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { kit } from "../world/layout";
import type { Tone } from "../world/project";

export const PAL = kit.palette;

const geos = new Map<string, THREE.BufferGeometry>();
const cached = <T extends THREE.BufferGeometry>(key: string, make: () => T): T => {
  let g = geos.get(key) as T | undefined;
  if (!g) { g = make(); geos.set(key, g); }
  return g;
};
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** 帶倒角的方塊（倒角半徑不會超過最短邊的一半） */
export function rbox(w: number, h: number, d: number, r = 0.04) {
  const rr = Math.min(r, w / 2 - 1e-3, h / 2 - 1e-3, d / 2 - 1e-3);
  if (rr <= 0.018) return cached(`b:${r3(w)}:${r3(h)}:${r3(d)}`, () => new THREE.BoxGeometry(w, h, d));
  return cached(`rb:${r3(w)}:${r3(h)}:${r3(d)}:${r3(rr)}`, () => new RoundedBoxGeometry(w, h, d, 2, rr));
}

/** 三角柱（鋸齒屋頂、山牆屋頂）：截面在 YZ 平面，沿 X 延伸，底面中心在原點 */
export function prism(len: number, depth: number, height: number, kind: "saw" | "gable") {
  return cached(`pr:${kind}:${r3(len)}:${r3(depth)}:${r3(height)}`, () => {
    const s = new THREE.Shape();
    if (kind === "saw") { s.moveTo(0, 0); s.lineTo(depth, 0); s.lineTo(0, height); s.closePath(); } // 垂直面朝 +Z（鏡頭這一側）
    else { s.moveTo(0, 0); s.lineTo(depth, 0); s.lineTo(depth / 2, height); s.closePath(); }
    const g = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false });
    // 截面 (x,y) → (z,y)，擠出方向 z → x
    g.rotateY(Math.PI / 2);
    g.translate(-len / 2, 0, depth / 2);
    g.computeVertexNormals();
    return g;
  });
}

/** 半圓拱頂，沿 X 延伸，底面中心在原點，高度可壓扁 */
export function vault(len: number, depth: number) {
  return cached(`va:${r3(len)}:${r3(depth)}`, () => {
    const g = new THREE.CylinderGeometry(depth / 2, depth / 2, len, 28, 1, false, -Math.PI / 2, Math.PI);
    g.rotateZ(Math.PI / 2);
    return g;
  });
}

export const cyl = (rt: number, rb: number, h: number, seg = 16) => cached(`cy:${r3(rt)}:${r3(rb)}:${r3(h)}:${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg));
export const sphere = (r: number, seg = 16) => cached(`sp:${r3(r)}:${seg}`, () => new THREE.SphereGeometry(r, seg, Math.max(8, seg * 0.75)));
export const capsule = (r: number, len: number) => cached(`ca:${r3(r)}:${r3(len)}`, () => new THREE.CapsuleGeometry(r, len, 4, 12));
export const hemi = (r: number) => cached(`he:${r3(r)}`, () => new THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2));
export const octa = (r: number) => cached(`oc:${r3(r)}`, () => new THREE.OctahedronGeometry(r, 0));
export const ico = (r: number, detail = 0) => cached(`ic:${r3(r)}:${detail}`, () => new THREE.IcosahedronGeometry(r, detail));
export const plane = (w: number, d: number) => cached(`pl:${r3(w)}:${r3(d)}`, () => { const g = new THREE.PlaneGeometry(w, d); g.rotateX(-Math.PI / 2); return g; });

const mats = new Map<string, THREE.Material>();
export interface MatOpts { rough?: number; metal?: number; emissive?: string; ei?: number; opacity?: number }
/** 共用品牌色材質：同色同參數只建一次 */
export function mat(color: string, o: MatOpts = {}): THREE.MeshStandardMaterial {
  const key = `${color}|${o.rough ?? 0.82}|${o.metal ?? 0}|${o.emissive ?? ""}|${o.ei ?? 0}|${o.opacity ?? 1}`;
  let m = mats.get(key) as THREE.MeshStandardMaterial | undefined;
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color, roughness: o.rough ?? 0.82, metalness: o.metal ?? 0,
      emissive: o.emissive ?? "#000000", emissiveIntensity: o.ei ?? 0,
      transparent: (o.opacity ?? 1) < 1, opacity: o.opacity ?? 1,
    });
    mats.set(key, m);
  }
  return m;
}
export const glass = () => mat(PAL.glass, { rough: 0.22, metal: 0.25, emissive: "#B9D0D4", ei: 0.18 });
export const litGlass = () => mat("#E8C98F", { rough: 0.3, emissive: "#E8B866", ei: 0.75 });

export function shade(hex: string, k: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k)));
  return `#${[(n >> 16) & 255, (n >> 8) & 255, n & 255].map(f).map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

export const TONE_COLOR: Record<Tone, string> = {
  idle: "#B8B1A8", running: "#4F8385", blocked: PAL.amber, queued: "#9A8A7A", review: PAL.review, done: PAL.green, failed: PAL.red,
};
