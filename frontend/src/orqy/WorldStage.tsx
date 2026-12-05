// 物流世界的舞台：2D／3D 切換。3D 程式延遲載入；沒有 WebGL 或 3D 出錯時自動回到 SVG 園區，功能不缺。
import type { ErrorInfo, ReactNode } from "react";
import { Component, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import Park from "./Park";
import type { Store, State } from "./store";
import { LayoutStore } from "./world/layout";
import type { Selection } from "./world/project";
import { projectWorld, providersIn } from "./world/project";
import { StressRun } from "./world/stress";

const Scene3D = lazy(() => import("./world3d/Scene3D"));
const VIEW_KEY = "orqy_world_view";

export function hasWebGL(): boolean {
  if (typeof document === "undefined") return false;
  if (typeof location !== "undefined" && /[?&]nowebgl\b/.test(location.search)) return false;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch { return false; }
}

class Guard extends Component<{ onError: (e: Error) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(e: Error, info: ErrorInfo) { console.error("[ORQY 3D]", e, info.componentStack); this.props.onError(e); }
  render() { return this.state.failed ? null : this.props.children; }
}

export const layoutStore = new LayoutStore();

export default function WorldStage({ s, sel, onSelect, reduced, canStress, onStress, store, webgl }: {
  s: State; sel: Selection; onSelect: (x: Selection) => void; reduced: boolean;
  canStress?: boolean; onStress?: () => void; store?: Store; webgl?: boolean;
}) {
  const supported = useMemo(() => webgl ?? hasWebGL(), [webgl]);
  const [want, setWant] = useState<"3d" | "2d">(() => {
    try { return (localStorage.getItem(VIEW_KEY) as "3d" | "2d") || "3d"; } catch { return "3d"; }
  });
  const [failed, setFailed] = useState<string | null>(null);
  const [fps, setFps] = useState(() => typeof location !== "undefined" && /[?&]fps\b/.test(location.search));
  const [stress, setStress] = useState<StressRun | null>(null);
  const [, setTick] = useState(0);
  const mode = supported && !failed ? want : "2d";
  const choose = (m: "3d" | "2d") => { setWant(m); setFailed(null); try { localStorage.setItem(VIEW_KEY, m); } catch { /* 略過 */ } };

  // 版面：新的 provider 只往外加地塊
  const layout = layoutStore.ensure(providersIn(s));
  const world = projectWorld(s, layout);

  // 動畫層要跳到目標的時機：重設（專案變了或事件被清空）、斷線重連
  const epochRef = useRef({ n: 0, project: null as string | null, events: 0, conn: null as boolean | null });
  const e = epochRef.current;
  const pid = s.project?.id ?? null;
  if (pid !== e.project || s.events.length < e.events || (s.connection.connected === true && e.conn === false)) e.n++;
  e.project = pid; e.events = s.events.length; e.conn = s.connection.connected;

  useEffect(() => () => stress?.stop(), [stress]);
  const runStress = () => {
    if (!store) return;
    stress?.stop();
    onStress?.();
    const r = new StressRun(store, () => setTick((n) => n + 1));
    setStress(r);
    setFps(true);
    r.start();
  };

  const note = !supported ? "此裝置或瀏覽器沒有 WebGL，已改用 2D 園區，功能相同。"
    : failed ? `3D 場景發生錯誤，已改用 2D 園區（${failed}）。` : null;

  return (
    <div className="oq-stage">
      {mode === "3d" ? (
        <Guard onError={(err) => setFailed(err.message || "未知錯誤")}>
          <Suspense fallback={<div className="oq-3d-loading" role="status">載入 3D 場景…</div>}>
            <Scene3D world={world} sel={sel} onSelect={onSelect} reduced={reduced} epoch={e.n} showFps={fps} />
          </Suspense>
        </Guard>
      ) : <Park world={world} sel={sel} onSelect={onSelect} reduced={reduced} />}
      <div className="oq-stage-tools">
        <div className="oq-seg" role="group" aria-label="2D 或 3D">
          <button aria-pressed={mode === "2d"} onClick={() => choose("2d")}>2D</button>
          <button aria-pressed={mode === "3d"} disabled={!supported} title={supported ? undefined : "沒有 WebGL"} onClick={() => choose("3d")}>3D</button>
        </div>
        {mode === "3d" && <button className="oq-chip" aria-pressed={fps} onClick={() => setFps(!fps)}>效能</button>}
        {canStress && store && <button className="oq-chip" onClick={runStress} title="1 秒灌入 500 個事件：五座工廠滿載、同一任務重試 3 次、中途斷線重連">壓力測試</button>}
        {stress && stress.phase !== "idle" && <span className="oq-chip info" role="status">{stress.label()}</span>}
      </div>
      {note && <p className="oq-stage-note" role="status">{note}</p>}
    </div>
  );
}
