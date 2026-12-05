import "./orqy.css";
import { getToken } from "../api";
import type { JSX } from "react";
import { Suspense, lazy, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Inspector from "./Inspector";
import { MockGenerator, SAMPLE_PROMPTS } from "./mock";
import type { EventType } from "./model";
import type { Actions } from "./model";
import { AGENTS, PHASES, fmtClock } from "./model";
import type { Selection } from "./Park";
import Park, { LogoMark } from "./Park";
import type { State } from "./store";
import { Store } from "./store";
import { LiveSource, liveActions } from "./live";
import type { LiveStatus } from "./live";
import { I, SourceCtx, describe } from "./ui";
import { ConversationView, DagView, DeveloperView, TrackingView } from "./views";
import { hasWebGL } from "./world3d/webgl";

// 3D 世界另外成一包，沒開 3D 的人不用下載 three.js
const World3D = lazy(() => import("./world3d/World3D"));
const WORLD_KEY = "orqy_world_v1";

// 單一事件來源：Mock Event Generator → Store → 所有檢視。換成真實後端時只換掉 generator。
const store = new Store();
const mock = new MockGenerator(store);
// ?debug：把 store 交給主控台與自動化測試（壓力測試用）
if (typeof window !== "undefined" && new URLSearchParams(location.search).has("debug")) (window as unknown as { __orqy?: unknown }).__orqy = { store, mock };
const token = () => getToken();
const liveSrc = new LiveSource(store, token);
const liveAct = liveActions(token);

function useStore() {
  const [, setN] = useState(0);
  useEffect(() => store.subscribe(() => setN((n) => (n + 1) % 1e9)), []);
  return store.s;
}

function useReducedMotion(): [boolean, (v: boolean) => void] {
  const mq = typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  const sys = useSyncExternalStore(
    (cb) => { mq?.addEventListener("change", cb); return () => mq?.removeEventListener("change", cb); },
    () => !!mq?.matches,
  );
  const [override, setOverride] = useState<boolean | null>(null);
  return [override ?? sys, setOverride];
}

type View = "world" | "graph" | "track" | "dev" | "chat";
const VIEWS: [View, string][] = [["world", "物流世界"], ["graph", "任務圖"], ["track", "追蹤"], ["dev", "開發者"], ["chat", "對話"]];

export default function OrqyApp() {
  const s = useStore();
  const [sel, setSel] = useState<Selection>(null);
  const [view, setView] = useState<View>("world");
  const [reduced, setReduced] = useReducedMotion();
  const [toast, setToast] = useState<string | null>(null);
  const [want3d, setWant3d] = useState(() => { try { return localStorage.getItem(WORLD_KEY) !== "2d"; } catch { return true; } });
  const [fail3d, setFail3d] = useState<string | null>(() => (hasWebGL() ? null : "這台裝置不支援 WebGL"));
  const use3d = want3d && !fail3d;
  const pick3d = (on: boolean) => { setWant3d(on); if (on) setFail3d(hasWebGL() ? null : "這台裝置不支援 WebGL"); try { localStorage.setItem(WORLD_KEY, on ? "3d" : "2d"); } catch { /* ignore */ } };
  const [mode, setMode] = useState<"demo" | "live">("demo");
  const [, setLiveTick] = useState(0);
  useEffect(() => { liveSrc.onStatus(() => setLiveTick((n) => n + 1)); }, []);
  const [dockOpen, setDockOpen] = useState(true);
  // 事件區在世界與任務圖預設展開；其他檢視需要空間，預設收起
  useEffect(() => { setDockOpen(view === "world" || view === "graph"); }, [view]);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  useEffect(() => {
    let raf = 0, last = performance.now();
    const loop = (t: number) => {
      if (modeRef.current === "live") { liveSrc.advance(); store.notify(); } else mock.advance(Math.min(100, t - last));
      last = t; raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => { if (!toast) return; const id = setTimeout(() => setToast(null), 5000); return () => clearTimeout(id); }, [toast]);

  const switchMode = async (m: "demo" | "live") => {
    if (m === mode) return;
    setSel(null);
    if (m === "live") {
      if (!(await liveSrc.probe())) { setToast(`無法連到 ORQY 後端：${liveSrc.error ?? "未知原因"}。真實模式需要在本機啟動後端並登入。`); return; }
      mock.reset();
      setMode("live");
      liveSrc.start();
    } else {
      liveSrc.stop();
      mock.reset();
      setMode("demo");
    }
  };

  const p = s.project;
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const live = mode === "demo" && mock.running;
  const actions: Actions = mode === "live" ? liveAct : mock;

  const run = (text: string) => {
    const q = text.trim();
    if (!q) return;
    const wasIdle = !mock.running;
    const reply = mock.command(q);
    if (reply) {
      store.say("user", q);
      store.say("hq", reply);
      store.notify();
      setToast(reply);
    } else if (wasIdle && mock.running) setSel(null);
  };

  return (
    <SourceCtx.Provider value={mode === "live" ? "real" : "mock"}>
    <div className="oq">
      <Rail view={view} setView={setView} />
      <main className="oq-main">
        <header className="oq-top">
          <div className="oq-top-title">
            <h1>{p?.title ?? "物流園區"}</h1>
            {mode === "demo" ? (
              <span className="oq-demo" title="所有車輛、工作人員、事件與數字都由瀏覽器內的 Mock Event Generator 產生，沒有呼叫任何 CLI、沒有讀寫任何檔案">
                示範模式：模擬事件，未連接任何 CLI
              </span>
            ) : <LiveBadge status={liveSrc.status} lastSeq={liveSrc.lastSeq} error={liveSrc.error} />}
          </div>
          <div className="oq-controls">
            <div className="oq-seg" role="group" aria-label="事件來源">
              <button aria-pressed={mode === "demo"} onClick={() => switchMode("demo")}>示範</button>
              <button aria-pressed={mode === "live"} onClick={() => switchMode("live")}>真實</button>
            </div>
            {mode === "demo" ? (
              <>
                <button className="oq-btn secondary" disabled={!live} onClick={() => mock.setPaused(!mock.paused)}>
                  {mock.paused && live ? <><I.play />繼續</> : <><I.pause />暫停</>}
                </button>
                <button className="oq-btn ghost" disabled={!p} onClick={() => { mock.reset(); setSel(null); }}>重設</button>
                <div className="oq-seg" role="group" aria-label="模擬速度">
                  {[1, 2, 4].map((v) => <button key={v} aria-pressed={mock.speed === v} onClick={() => mock.setSpeed(v)}>{v}×</button>)}
                </div>
              </>
            ) : (
              <button className="oq-btn ghost" onClick={() => { store.reset(); setSel(null); liveSrc.stop(); liveSrc.start(); }} title="清掉畫面，從第一個事件重播，用來確認狀態可以完整重建">重新同步</button>
            )}
            <label className="oq-toggle"><input type="checkbox" checked={reduced} onChange={(e) => setReduced(e.target.checked)} />減少動態</label>
            <span className="oq-clock" aria-label={mode === "demo" ? "模擬時間" : "距離第一個事件"}>{fmtClock(s.clock)}</span>
          </div>
        </header>

        <div className="oq-sub">
          <div className="oq-views" role="tablist" aria-label="檢視">
            {VIEWS.map(([k, l]) => (
              <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}>
                {l}{k === "track" && pending.length > 0 && <span className="oq-badge">{pending.length}</span>}
              </button>
            ))}
          </div>
          {p?.source === "real" ? <span className="oq-stage-name">{p.stage ? `階段：${p.stage}` : "階段：總管尚未回報"}</span> : <Phases phase={p?.phase ?? 0} revisions={p?.revisions ?? 0} delivered={p?.state === "delivered"} />}
        </div>

        {pending.length > 0 && (
          <button className="oq-alert" onClick={() => setSel({ kind: "approval", id: pending[0].id })}>
            <I.wait /><span className="oq-grow">總部在檢查哨等你決定：{pending[0].question}</span><span className="oq-alert-go">查看並決定</span>
          </button>
        )}

        <section className="oq-view" aria-label={VIEWS.find((v) => v[0] === view)![1]}>
          {view === "world" && (
            <div className="oq-world">
              {use3d
                ? <Suspense fallback={<Park s={s} sel={sel} onSelect={setSel} reduced={reduced} />}>
                    <World3D s={s} sel={sel} onSelect={setSel} reduced={reduced} onFail={(why) => setFail3d(why)} />
                  </Suspense>
                : <Park s={s} sel={sel} onSelect={setSel} reduced={reduced} />}
              <div className="oq-world-switch" role="group" aria-label="世界檢視">
                <button aria-pressed={!use3d} onClick={() => pick3d(false)}>2D</button>
                <button aria-pressed={use3d} onClick={() => pick3d(true)}>3D</button>
              </div>
              {want3d && fail3d && <div className="oq-world-note" role="status">3D 無法使用，已改用 2D：{fail3d}</div>}
              {!p && mode === "demo" && <StartCard onStart={(t) => run(t)} />}
              {!p && mode === "live" && <LiveEmpty status={liveSrc.status} />}
              <Legend />
            </div>
          )}
          {view === "graph" && <DagView s={s} sel={sel} onSelect={setSel} />}
          {view === "track" && <TrackingView s={s} mock={actions} onSelect={setSel} onClear={() => store.clearArchive()} />}
          {view === "dev" && <DeveloperView s={s} sel={sel} onSelect={setSel} />}
          {view === "chat" && <ConversationView s={s} mock={actions} onSelect={setSel} />}
        </section>

        <Dock s={s} onSelect={setSel} open={dockOpen} setOpen={setDockOpen} />
        <CommandBar onRun={run} running={live} toast={toast} onToast={() => setToast(null)} disabled={mode === "live"} />
      </main>
      <Inspector s={s} sel={sel} onSelect={setSel} mock={actions} />
    </div>
    </SourceCtx.Provider>
  );
}

// ---------- 左側導覽：規格的八個入口。還沒做的標成後續階段，不假裝能用 ----------
function Rail({ view, setView }: { view: View; setView: (v: View) => void }) {
  const items: { label: string; icon: () => JSX.Element; go?: View; later?: string }[] = [
    { label: "指揮中心", icon: I.command, go: "chat" },
    { label: "專案", icon: I.project, go: "track" },
    { label: "物流世界", icon: I.world, go: "world" },
    { label: "Agents", icon: I.agents, go: "dev" },
    { label: "工作流程", icon: I.flow, later: "Stage 3" },
    { label: "知識庫", icon: I.book, later: "Stage 4" },
    { label: "歷史", icon: I.history, later: "Stage 2" },
    { label: "設定", icon: I.settings, later: "Stage 2" },
  ];
  return (
    <nav className="oq-rail" aria-label="主要導覽">
      <span className="oq-rail-logo" aria-label="ORQY"><LogoMark size={34} /></span>
      {items.map((it) => (
        <button key={it.label} className={it.go === view ? "on" : ""} disabled={!!it.later} title={it.later ? `${it.later} 才會開放` : undefined}
          aria-current={it.go === view ? "page" : undefined} onClick={() => it.go && setView(it.go)}>
          <it.icon /><span>{it.label}</span>
        </button>
      ))}
    </nav>
  );
}

function Phases({ phase, revisions, delivered }: { phase: number; revisions: number; delivered: boolean }) {
  return (
    <ol className="oq-phases" aria-label="專案階段">
      {PHASES.map((x, i) => {
        const n = i + 1;
        const st = delivered || n < phase ? "done" : n === phase ? "now" : "";
        const fix = n === 6 && revisions > 0;
        return <li key={x} className={`${st} ${fix ? "fix" : ""}`} aria-current={n === phase ? "step" : undefined}>
          <span>{x}</span>{fix && <em title={`退回修正 ${revisions} 次`}>{revisions}</em>}
        </li>;
      })}
    </ol>
  );
}

function StartCard({ onStart }: { onStart: (t: string) => void }) {
  return (
    <div className="oq-start">
      <h2>交給總部一個需求</h2>
      <p>總部會把它拆成子任務，派車送到五座 agent 工廠，經過品檢與組裝後交付給你。</p>
      <button className="oq-btn primary" onClick={() => onStart(SAMPLE_PROMPTS[0])}><I.play />用範例需求開始</button>
      <p className="oq-quiet">範例：「{SAMPLE_PROMPTS[0]}」。示範模式使用固定劇本，你在下方輸入的需求只會當成專案名稱。</p>
    </div>
  );
}

function Legend() {
  const items: [string, string][] = [["queued", "排隊"], ["running", "執行"], ["blocked", "等待"], ["review", "審查"], ["completed", "完成"], ["failed", "失敗"]];
  return (
    <ul className="oq-legend" aria-label="狀態顏色">
      {items.map(([st, l]) => <li key={st}><span className={`oq-dot ${st}`} />{l}</li>)}
      <li className="oq-legend-sep">拖曳平移，滾輪縮放</li>
    </ul>
  );
}

// ---------- 底部：事件紀錄與對應真實後端 ----------
function Dock({ s, onSelect, open, setOpen }: { s: State; onSelect: (x: Selection) => void; open: boolean; setOpen: (v: boolean) => void }) {
  const [tab, setTab] = useState<"events" | "map">("events");
  const [verbose, setVerbose] = useState(false);
  const list = s.events.filter((e) => verbose || (e.type !== "agent.output" && e.type !== "agent.started" && e.type !== "agent.stopped")).slice(0, 200);
  return (
    <section className={`oq-dock ${open ? "open" : ""}`} aria-label="事件">
      <div className="oq-dock-bar">
        <div className="oq-dock-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "events"} onClick={() => { setTab("events"); setOpen(true); }}>事件紀錄<span className="oq-count">{s.events.length}</span></button>
          <button role="tab" aria-selected={tab === "map"} onClick={() => { setTab("map"); setOpen(true); }}>對應真實後端</button>
        </div>
        <span className="oq-grow" />
        {tab === "events" && open && <label className="oq-toggle"><input type="checkbox" checked={verbose} onChange={(e) => setVerbose(e.target.checked)} />顯示 agent 輸出</label>}
        <button className="oq-btn ghost sm" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "收起" : "展開"}<I.chevron up={!open} /></button>
      </div>
      {open && (
        <div className="oq-dock-body">
          {tab === "events" ? (
            list.length ? (
              <ol className="oq-events">
                {list.map((e) => {
                  const d = describe(e);
                  return (
                    <li key={e.event_id} className={d.tone ?? ""}>
                      <span className="oq-time">{fmtClock(e.timestamp)}</span>
                      <code className="oq-ev-type">{e.type}</code>
                      <button className="oq-ev-text" onClick={() => onSelect(e.task_id ? { kind: "task", id: e.task_id } : null)}>{d.text}</button>
                    </li>
                  );
                })}
              </ol>
            ) : <p className="oq-quiet">開始之後，每個事件都會出現在這裡。畫面上會動的東西，一定能在這裡找到對應的事件。</p>
          ) : <Mapping />}
        </div>
      )}
    </section>
  );
}

const MAPPING: [EventType[], string, string, "real" | "partial"][] = [
  [["project.created"], "總管開始一個長任務", "POST /api/chat/start；總管呼叫 track_task_create", "real"],
  [["task.created", "task.decomposed"], "總管拆解後登記每個子任務", "track_delegation（每個子任務一筆）→ tracker_item", "real"],
  [["task.queued"], "已登記、還沒有 worker session", "delegation status = queued", "real"],
  [["approval.requested", "approval.resolved"], "要你決定的事與你的回覆", "track_decision_request；POST /api/tracker/decisions/{id}/resolve 會把「[決定]」送回總管", "real"],
  [["task.assigned", "agent.started"], "派給某個 CLI，開一個 worker session", "POST /api/ao/workers（ao spawn --harness）→ AO session_created", "real"],
  [["task.started", "task.blocked"], "worker 在跑、卡住或等輸入", "AO session_updated 的 activity = active、blocked、waiting_input；ao report stuck、needs_input", "real"],
  [["agent.output"], "worker 的輸出", "GET /api/ao/sessions/{id}/conversation", "real"],
  [["subagent.spawned", "subagent.completed"], "子 agent", "ORQY 另開的子 worker：POST /api/v1/sessions 帶 parentSessionId。Claude、Codex 內建的子 agent，AO 看不到", "partial"],
  [["task.completed", "agent.stopped"], "worker 說做完了（不等於驗收）", "ao report done；session isTerminated", "real"],
  [["review.requested", "review.passed", "review.failed"], "另一個角色審查並附證據", "reviewer 角色的 worker；track_milestone check = passed 或 failed，附 evidence", "real"],
  [["revision.requested"], "退回給原本的 worker", "POST /api/ao/sessions/{id}/send", "real"],
  [["artifact.created", "artifact.transferred"], "產出檔案與合併", "worker 的 worktree 分支；AO 沒有逐檔事件，需要讀 git", "partial"],
  [["project.delivered"], "全部驗收後結案", "track_task_complete（要摘要與證據，且沒有未解決的阻礙與決定）", "real"],
];

function Mapping() {
  return (
    <div className="oq-mapping">
      <p className="oq-quiet">
        前端只吃事件，不直接呼叫任何 CLI。接上真實後端時，把 Mock Event Generator 換成一個轉接器：讀 <code>/ws/live</code>（AO 的 SSE 事件與任務追蹤事件），轉成同樣格式的 ORQY 事件。
        重複的 event_id 會被丟掉，斷線後從最後的序號重播。車子的位置只是示意，任務狀態只看事件。
      </p>
      <table>
        <thead><tr><th>ORQY 事件</th><th>代表的事</th><th>真實來源（目前的後端）</th><th>取得</th></tr></thead>
        <tbody>
          {MAPPING.map(([evs, what, src, ok]) => (
            <tr key={evs[0]}>
              <td>{evs.map((e) => <code key={e}>{e}</code>)}</td>
              <td>{what}</td>
              <td>{src}</td>
              <td><span className={`oq-src ${ok}`}>{ok === "real" ? "可以" : "部分"}</span></td>
            </tr>
          ))}
          <tr><td><code>tokens</code><code>cost</code></td><td>用量與花費</td><td>AO conversation 的 usage，要看各 CLI 有沒有回報</td><td><span className="oq-src partial">部分</span></td></tr>
        </tbody>
      </table>
    </div>
  );
}

// ---------- 底部指令列 ----------
function CommandBar({ onRun, running, toast, onToast, disabled }: { onRun: (t: string) => void; running: boolean; toast: string | null; onToast: () => void; disabled?: boolean }) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  const hints = running ? ["進度", `${AGENTS.codex.cli} 在做什麼`] : [];
  const submit = (t: string) => { onRun(t); setText(""); };
  return (
    <form className="oq-cmd" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
      {toast && <button type="button" className="oq-toast" onClick={onToast}><LogoMark size={18} />{toast}</button>}
      <span className="oq-cmd-mark"><LogoMark size={20} /></span>
      <input ref={ref} value={text} onChange={(e) => setText(e.target.value)} aria-label="給總部的指令" disabled={disabled}
        placeholder={disabled ? "真實模式的指令還沒接上總管。要下需求，請到「對話」頁跟總管說" : running ? "問總部，例如「進度」或「codex 在做什麼」" : "描述你想完成的事，按 Enter 開始模擬"} />
      {hints.map((h) => <button key={h} type="button" className="oq-hint" onClick={() => submit(h)}>{h}</button>)}
      <button className="oq-btn primary" disabled={disabled || !text.trim()}><I.send />{running ? "送出" : "開始"}</button>
    </form>
  );
}

function LiveBadge({ status, lastSeq, error }: { status: LiveStatus; lastSeq: number; error: string | null }) {
  const text: Record<LiveStatus, string> = {
    idle: "真實模式：未連線", connecting: "真實模式：連線中", syncing: "真實模式：補齊事件中", live: `真實事件：已同步（序號 ${lastSeq}）`,
    offline: `真實模式：已斷線，自動重連中${error ? `（${error}）` : ""}`, unavailable: `真實模式：無法連線${error ? `（${error}）` : ""}`,
  };
  return <span className={`oq-live ${status}`} role="status">{text[status]}</span>;
}

function LiveEmpty({ status }: { status: LiveStatus }) {
  return (
    <div className="oq-start">
      <h2>{status === "live" ? "還沒有任何真實任務" : "正在連線"}</h2>
      <p>真實模式只顯示後端實際收到的事件，不會自己編造。請到「對話」頁跟總管說明需求，總管開始追蹤任務後，園區就會出現第一個專案。</p>
      <p className="oq-quiet">事件來源是 Orchestrator 的即時事件與任務追蹤。拿不到的資料會標「無法取得」。</p>
    </div>
  );
}
