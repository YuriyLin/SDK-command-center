// 3D 物流世界（延遲載入）：Canvas、燈光、等角鏡頭、聚焦單棟、效能顯示。
// 背景分頁停止渲染；回到前景時動畫層直接跳到目標狀態。減少動態時只在狀態改變時重畫。
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { Layout } from "../world/layout";
import { lotOf } from "../world/layout";
import type { Selection, WorldView } from "../world/project";
import { Director } from "./director";
import { LabelHub, LabelProjector } from "./labels";
import WorldContent, { toneDot } from "./WorldContent";

export interface Scene3DProps {
  world: WorldView;
  sel: Selection;
  onSelect: (x: Selection) => void;
  reduced: boolean;
  /** 每次改變就讓動畫層跳到目標（重連、重新整理、重設） */
  epoch: number;
  showFps: boolean;
}

const DIR = new THREE.Vector3(1, 1.08, 1.0).normalize(); // 等角：從東南上方看
const DIST = 60;

interface Goal { target: THREE.Vector3; zoom: number }

function bounds(layout: Layout) {
  const { x0, x1, y0, y1 } = layout.extent;
  return { x0, x1, z0: y0, z1: y1 + 0.4, h: 2.6 };
}

/** 算出能把整個園區放進畫面的 zoom（正交鏡頭：可視寬度 = 畫面像素 / zoom） */
function fitZoom(layout: Layout, w: number, h: number, cam: THREE.OrthographicCamera) {
  const b = bounds(layout);
  const center = new THREE.Vector3((b.x0 + b.x1) / 2, 0, (b.z0 + b.z1) / 2);
  const m = new THREE.Matrix4().lookAt(center.clone().add(DIR), center, cam.up);
  const inv = m.clone().invert();
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const x of [b.x0, b.x1]) for (const z of [b.z0, b.z1]) for (const y of [0, b.h]) {
    const p = new THREE.Vector3(x, y, z).sub(center).applyMatrix4(inv);
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  return { zoom: Math.min(w / (maxX - minX), h / (maxY - minY)) * 0.98, center };
}

function CameraRig({ layout, focus, overviewNonce, zoomNonce, reduced }: { layout: Layout; focus: string | null; overviewNonce: number; zoomNonce: { n: number; k: number }; reduced: boolean }) {
  const { camera, size, gl, invalidate } = useThree();
  const cam = camera as THREE.OrthographicCamera;
  const goal = useRef<Goal | null>(null);
  const cur = useRef<Goal | null>(null);
  const fit = useRef(1);

  // 總覽：把整個園區放進畫面
  useEffect(() => {
    const f = fitZoom(layout, size.width, size.height, cam);
    fit.current = f.zoom;
    goal.current = { target: f.center, zoom: f.zoom };
    if (!cur.current) cur.current = { target: f.center.clone(), zoom: f.zoom };
    invalidate();
  }, [layout, size.width, size.height, overviewNonce, cam, invalidate]);

  // 聚焦單棟
  useEffect(() => {
    if (!focus) return;
    const l = lotOf(layout, focus);
    if (!l) return;
    goal.current = { target: new THREE.Vector3(l.x + l.w / 2, l.h * 0.35, l.y + l.d / 2 + 0.6), zoom: fit.current * (l.kind === "checkpoint" ? 3.2 : 2.4) };
    invalidate();
  }, [focus, layout, invalidate]);

  useEffect(() => {
    if (!zoomNonce.n || !goal.current) return;
    goal.current.zoom = THREE.MathUtils.clamp(goal.current.zoom * zoomNonce.k, fit.current * 0.7, fit.current * 4.5);
    invalidate();
  }, [zoomNonce, invalidate]);

  // 拖曳平移、滾輪縮放
  useEffect(() => {
    const el = gl.domElement;
    let drag: { x: number; y: number; t: THREE.Vector3 } | null = null;
    const right = new THREE.Vector3(), up = new THREE.Vector3();
    const down = (e: PointerEvent) => { if (cur.current) drag = { x: e.clientX, y: e.clientY, t: cur.current.target.clone() }; };
    const move = (e: PointerEvent) => {
      if (!drag || !cur.current || !goal.current) return;
      camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
      const z = cur.current.zoom;
      const t = drag.t.clone().addScaledVector(right, -(e.clientX - drag.x) / z).addScaledVector(up, (e.clientY - drag.y) / z);
      goal.current.target.copy(t); cur.current.target.copy(t);
      invalidate();
    };
    const upH = () => { drag = null; };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!goal.current) return;
      goal.current.zoom = THREE.MathUtils.clamp(goal.current.zoom * (e.deltaY < 0 ? 1.12 : 0.89), fit.current * 0.7, fit.current * 4.5);
      invalidate();
    };
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", upH);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => { el.removeEventListener("pointerdown", down); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", upH); el.removeEventListener("wheel", wheel); };
  }, [gl, camera, invalidate]);

  useFrame((_, dt) => {
    const g = goal.current, c = cur.current;
    if (!g || !c) return;
    const k = reduced ? 1 : 1 - Math.exp(-dt * 7);
    c.target.lerp(g.target, k);
    c.zoom += (g.zoom - c.zoom) * k;
    cam.position.copy(c.target).addScaledVector(DIR, DIST);
    cam.lookAt(c.target);
    if (Math.abs(cam.zoom - c.zoom) > 1e-4) { cam.zoom = c.zoom; cam.updateProjectionMatrix(); }
    if (c.target.distanceTo(g.target) > 0.002 || Math.abs(g.zoom - c.zoom) > 0.01) invalidate();
  });
  return null;
}

function Lights({ layout }: { layout: Layout }) {
  const { x0, x1, y0, y1 } = layout.extent;
  const cx = (x0 + x1) / 2, cz = (y0 + y1) / 2, half = Math.max(x1 - x0, y1 - y0) / 2 + 2;
  const light = useRef<THREE.DirectionalLight>(null);
  useEffect(() => {
    const l = light.current;
    if (!l) return;
    l.target.position.set(cx, 0, cz);
    l.target.updateMatrixWorld();
    const c = l.shadow.camera;
    c.left = -half; c.right = half; c.top = half; c.bottom = -half; c.near = 1; c.far = 80;
    c.updateProjectionMatrix();
  }, [cx, cz, half]);
  return (
    <>
      <hemisphereLight args={["#FBF7F1", "#B9AB9D", 1.15]} />
      <ambientLight intensity={0.25} />
      <directionalLight ref={light} position={[cx - 14, 26, cz + 10]} intensity={2.1} color="#FFF4E6" castShadow
        shadow-mapSize={[2048, 2048]} shadow-bias={-0.0004} shadow-normalBias={0.02} shadow-radius={3} />
      <directionalLight position={[cx + 20, 12, cz + 24]} intensity={0.35} color="#DCE6EA" />
    </>
  );
}

function FpsProbe({ out }: { out: React.RefObject<HTMLSpanElement | null> }) {
  const acc = useRef({ n: 0, t: 0, worst: 0 });
  const { gl } = useThree();
  useFrame((_, dt) => {
    const a = acc.current;
    a.n++; a.t += dt; a.worst = Math.max(a.worst, dt);
    if (a.t >= 0.5) {
      if (out.current) out.current.textContent = `${Math.round(a.n / a.t)} fps · 最慢 ${Math.round(a.worst * 1000)} ms · ${gl.info.render.calls} draw calls · ${Math.round(gl.info.render.triangles / 1000)}k 三角形`;
      a.n = 0; a.t = 0; a.worst = 0;
    }
  });
  return null;
}

function useHidden() {
  const [hidden, setHidden] = useState(typeof document !== "undefined" && document.hidden);
  useEffect(() => {
    const f = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
  return hidden;
}

export default function Scene3D({ world, sel, onSelect, reduced, epoch, showFps }: Scene3DProps) {
  const director = useMemo(() => new Director(), []);
  const hub = useMemo(() => new LabelHub(), []);
  const hidden = useHidden();
  const fpsRef = useRef<HTMLSpanElement>(null);
  const [overview, setOverview] = useState(0);
  const [zoom, setZoom] = useState({ n: 0, k: 1 });
  const focus = sel?.kind === "place" ? sel.id : null;
  const [lastFocus, setLastFocus] = useState<string | null>(null);
  if (focus !== lastFocus) setLastFocus(focus);

  // 重連、重新整理、重設、背景分頁回來：動畫層直接跳到目標
  useEffect(() => { director.snap(); }, [epoch, director]);
  useEffect(() => { if (!hidden) director.snap(); }, [hidden, director]);

  const frameloop = hidden ? "never" : reduced && !showFps ? "demand" : "always";
  return (
    <div className="oq-park-wrap oq-3d">
      <Canvas orthographic shadows dpr={[1, 2]} frameloop={frameloop}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        camera={{ position: [40, 40, 40], zoom: 30, near: 0.1, far: 200 }}
        onCreated={({ gl }) => { gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.05; }}
        onPointerMissed={(e) => { if ((e as MouseEvent).button === 0) onSelect(null); }}
        aria-label="3D 物流園區">
        <color attach="background" args={["#EEE9E2"]} />
        <fog attach="fog" args={["#EEE9E2", 70, 120]} />
        <Lights layout={world.layout} />
        <CameraRig layout={world.layout} focus={focus} overviewNonce={overview} zoomNonce={zoom} reduced={reduced} />
        <WorldContent world={world} sel={sel} onSelect={onSelect} reduced={reduced} director={director} labels={hub} />
        <LabelProjector hub={hub} />
        {showFps && <FpsProbe out={fpsRef} />}
      </Canvas>
      <div className="oq-labels" aria-hidden="true">
        {world.places.map((p) => (
          <div key={p.id} ref={hub.el(`plate:${p.id}`)} className={`oq-plate3d ${sel?.kind === "place" && sel.id === p.id ? "sel" : ""}`}>
            <b className={p.plate.mono ? "mono" : ""}>{p.plate.title}</b>
            <span><i className={`oq-dot ${toneDot(p.plate.tone)}`} />{p.plate.line}</span>
          </div>
        ))}
        {world.vehicles.filter((v) => v.cargo.length > 1).map((v) => <span key={v.key} ref={hub.el(v.key)} className="oq-badge3d">{v.cargo.length}</span>)}
      </div>
      {showFps && <span className="oq-fps" ref={fpsRef}>量測中…</span>}
      <div className="oq-zoom" role="group" aria-label="鏡頭">
        <button onClick={() => setZoom((z) => ({ n: z.n + 1, k: 1.25 }))} aria-label="放大">+</button>
        <button onClick={() => setZoom((z) => ({ n: z.n + 1, k: 0.8 }))} aria-label="縮小">−</button>
        <button onClick={() => { setOverview((n) => n + 1); if (sel?.kind === "place") onSelect(null); }} className="wide">總覽</button>
      </div>
    </div>
  );
}
