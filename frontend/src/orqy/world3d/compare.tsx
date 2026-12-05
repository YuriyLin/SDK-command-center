// 開發用比較頁（不進正式打包）：左邊是 Three.js 程式化建模，右邊是 tools/blender/orqy_kit.py 用同一份 kit.json 產生的 .glb。
// 開啟：npm run dev 後到 /kit-compare.html
import { Canvas, useThree } from "@react-three/fiber";
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import glbUrl from "../../../../tools/blender/out/orqy_kit.glb?url";
import { Store } from "../store";
import { LayoutStore } from "../world/layout";
import { projectWorld } from "../world/project";
import { Director } from "./director";
import WorldContent from "./WorldContent";

const DIR = new THREE.Vector3(1, 1.08, 1).normalize();

function Cam() {
  const { camera, size } = useThree();
  useEffect(() => {
    const c = camera as THREE.OrthographicCamera;
    const t = new THREE.Vector3(12, 0, 6.5);
    c.position.copy(t).addScaledVector(DIR, 60);
    c.lookAt(t);
    c.zoom = size.width / 27;
    c.updateProjectionMatrix();
  }, [camera, size]);
  return null;
}

function Lights() {
  return (
    <>
      <hemisphereLight args={["#FBF7F1", "#B9AB9D", 1.15]} />
      <ambientLight intensity={0.25} />
      <directionalLight position={[-2, 26, 16]} intensity={2.1} color="#FFF4E6" castShadow shadow-mapSize={[2048, 2048]} shadow-normalBias={0.03}
        shadow-camera-left={-16} shadow-camera-right={16} shadow-camera-top={16} shadow-camera-bottom={-16} />
    </>
  );
}

function Glb() {
  const [scene, setScene] = useState<THREE.Group | null>(null);
  useEffect(() => { new GLTFLoader().load(glbUrl, (g) => { g.scene.traverse((o) => { o.castShadow = true; o.receiveShadow = true; }); setScene(g.scene); }); }, []);
  return scene ? <primitive object={scene} /> : null;
}

function Pane({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
      <div style={{ padding: "12px 16px" }}><b style={{ color: "#0F243B" }}>{title}</b><div style={{ fontSize: 12, color: "#66788A" }}>{note}</div></div>
      <div style={{ flex: 1 }}>
        <Canvas orthographic shadows camera={{ near: 0.1, far: 200 }} onCreated={({ gl }) => { gl.toneMapping = THREE.ACESFilmicToneMapping; }}>
          <color attach="background" args={["#EEE9E2"]} />
          <Cam /><Lights />
          {children}
        </Canvas>
      </div>
    </div>
  );
}

function App() {
  const world = useMemo(() => projectWorld(new Store().s, new LayoutStore(null).layout), []);
  const director = useMemo(() => new Director(), []);
  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <Pane title="Three.js 程式化建模（正式使用）" note="world3d/buildings.tsx，讀 kit.json，執行時產生，不需下載素材">
        <WorldContent world={world} sel={null} onSelect={() => {}} reduced director={director} />
      </Pane>
      <Pane title="Blender Python 產生的 .glb（比較用）" note="tools/blender/orqy_kit.py，讀同一份 kit.json，Bevel 修改器倒角">
        <Glb />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[11.6, 0, 6.6]} receiveShadow><planeGeometry args={[25.6, 14]} /><meshStandardMaterial color="#E7E1D8" /></mesh>
      </Pane>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
