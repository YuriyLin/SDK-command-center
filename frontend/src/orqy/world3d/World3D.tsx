// 3D 物流世界（React Three Fiber）。只讀 State，不會碰 agent 的執行；
// 沒有 WebGL、載入失敗或執行中出錯時，OrqyApp 會自動退回 SVG 世界。
import { Component, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Canvas } from "@react-three/fiber";
import * as THREE from "three";
import type { Selection } from "../Park";
import type { State } from "../store";
import { LOTS } from "../layout";
import { plateInfo } from "../projection";
import { Scene } from "./Scene";
import type { SceneStats } from "./Scene";
import "./world3d.css";

class Boundary extends Component<{ onFail: (e: Error) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: Error) { this.props.onFail(e); }
  render() { return this.state.failed ? null : this.props.children; }
}

/** ?debug 時顯示的效能面板：fps、draw call、三角形數 */
function PerfHud() {
  const [t, setT] = useState("");
  useEffect(() => {
    let n = 0, t0 = performance.now(), raf = 0;
    const loop = () => {
      n++;
      const now = performance.now();
      if (now - t0 >= 1000) {
        const gl = (window as unknown as { __oq3?: THREE.WebGLRenderer }).__oq3;
        setT(`${n} fps · ${gl?.info.render.calls ?? "?"} calls · ${((gl?.info.render.triangles ?? 0) / 1000).toFixed(1)}k tris`);
        n = 0; t0 = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div className="oq3-perf" data-testid="perf">{t}</div>;
}

export default function World3D({ s, sel, onSelect, reduced, onFail }: {
  s: State; sel: Selection; onSelect: (x: Selection) => void; reduced: boolean; onFail: (why: string) => void;
}) {
  const labels = useRef(new Map<string, HTMLElement>());
  const [stats, setStats] = useState<SceneStats>({ trucks: 0, waiting: 0, dropped: 0 });
  return (
    <div className="oq-park-wrap oq3-wrap" data-testid="world3d">
      <Boundary onFail={(e) => onFail(e.message)}>
        <Canvas shadows={{ type: THREE.PCFShadowMap }} dpr={[1, 2]} gl={{ antialias: true, powerPreference: "high-performance" }}
          frameloop="always" onPointerMissed={() => onSelect(null)}
          onCreated={({ gl }) => { gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.05; (window as unknown as { __oq3?: unknown }).__oq3 = gl; }}
          aria-label="3D 物流園區：指揮總部、任務倉庫、檢查哨、五座 agent 工廠、品質檢驗站、組裝中心與成品交付站">
          <Scene s={s} sel={sel} onSelect={onSelect} reduced={reduced} onStats={setStats} labels={labels} />
        </Canvas>
      </Boundary>
      <div className="oq3-labels" aria-hidden="true">
        {LOTS.map((l) => {
          const { title, line, tone, mono } = plateInfo(l, s);
          return (
            <div key={l.id} className="oq3-plate" style={{ visibility: "hidden" }}
              ref={(el) => { if (el) labels.current.set(l.id, el); else labels.current.delete(l.id); }}>
              <div className={`oq3-plate-in ${mono ? "mono" : ""}`}>
                <div className="oq3-title">{title}</div>
                <div className="oq3-line"><i className={`oq-tone ${tone}`} />{line}</div>
              </div>
            </div>
          );
        })}
      </div>
      {new URLSearchParams(location.search).has("debug") && <PerfHud />}
      {(stats.waiting > 0 || stats.dropped > 0) && (
        <div className="oq3-queue" role="status">
          還有 {stats.waiting} 趟排隊中{stats.dropped ? `，另有 ${stats.dropped} 趟已合併` : ""}（任務狀態不受影響）
        </div>
      )}
    </div>
  );
}
