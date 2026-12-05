// 階段 C：工作流管理的畫面。瓶頸（工作流）、Agent Inspection、人工介入、重播控制列。
import { useEffect, useMemo, useState } from "react";
import type { Actions, InterventionKind, OrqyEvent, Task } from "./model";
import { AGENTS, INTERVENTION_LABEL, fmtClock } from "./model";
import type { Selection } from "./Park";
import type { State } from "./store";
import type { Analysis, Bottleneck } from "./bottleneck";
import { KIND_LABEL, analyze, fmtDur } from "./bottleneck";
import type { SessionInfo } from "./inspect";
import { SESSION_STATE_LABEL, deriveSessions } from "./inspect";
import type { Replayer, ReplaySource } from "./replay";
import { Agent, I, Src, StatusChip, describe, useSource } from "./ui";

type Pick = (x: Selection) => void;

// ---------- 人工介入（Inspector 與 Agents 頁共用） ----------
export function InterventionPanel({ t, actions }: { t: Task; actions: Actions }) {
  const source = useSource();
  const [mode, setMode] = useState<InterventionKind | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  useEffect(() => { setMode(null); setNote(""); setResult(null); }, [t.id]);
  if (t.kind !== "subtask") return null;
  if (!actions.intervene) return <p className="oq-quiet oq-iv-off">重播中只能看，不能介入過去的事件。</p>;
  const finished = t.accepted || t.status === "completed";
  const canStop = !finished && t.status !== "cancelled" && t.status !== "failed";
  const canRetry = !finished && ["running", "blocked", "failed", "cancelled", "reviewing", "awaiting_approval"].includes(t.status);
  const canInstruct = !!t.sessionId && !finished && t.status !== "cancelled";
  const send = async () => {
    if (!mode || !actions.intervene) return;
    setBusy(true);
    const r = await actions.intervene({ action: mode, taskId: t.id, note: note.trim() });
    setBusy(false);
    setResult(r);
    if (r.ok) { setMode(null); setNote(""); }
  };
  return (
    <section className="oq-iv" aria-label="人工介入">
      <h3 className="oq-h3">人工介入 {source === "real" ? <span className="oq-src real">會送到真實 CLI</span> : <Src kind="mock" />}</h3>
      <div className="oq-iv-btns">
        <button className="oq-btn sm secondary" disabled={!canRetry || busy} onClick={() => setMode("retry")} aria-pressed={mode === "retry"}>重試</button>
        <button className="oq-btn sm secondary" disabled={!canStop || busy} onClick={() => setMode("stop")} aria-pressed={mode === "stop"}>停止</button>
        <button className="oq-btn sm secondary" disabled={!canInstruct || busy} onClick={() => setMode("instruct")} aria-pressed={mode === "instruct"}>補充指示</button>
      </div>
      {finished && <p className="oq-quiet">已通過驗收，不需要介入。</p>}
      {mode && (
        <div className={`oq-iv-form ${mode === "stop" ? "danger" : ""}`}>
          <p>
            {mode === "stop" && (source === "real" ? `會結束 worker session ${t.sessionId ?? "（未知）"}，並告訴總管。結束後無法恢復，只能重試。` : "停止這個子任務。依賴它的子任務會停在倉庫。")}
            {mode === "retry" && (source === "real" ? "會請總管重新派一個 worker。原本的 session 不會被結束（要結束請按停止）。" : "退回重做，從頭再跑一次。")}
            {mode === "instruct" && "這段話會直接傳給正在做這個子任務的 worker。"}
          </p>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label="說明"
            placeholder={mode === "instruct" ? "例如：記得補上錯誤處理的測試" : "原因或補充（可留空）"} />
          <div className="oq-iv-btns">
            <button className={`oq-btn sm ${mode === "stop" ? "danger" : "primary"}`} disabled={busy || (mode === "instruct" && !note.trim())} onClick={send}>
              {busy ? "送出中…" : mode === "stop" ? "確定停止" : `送出${INTERVENTION_LABEL[mode]}`}
            </button>
            <button className="oq-btn sm ghost" onClick={() => setMode(null)} disabled={busy}>取消</button>
          </div>
        </div>
      )}
      {result && <p className={`oq-note ${result.ok ? "" : "bad"}`} role="status">{result.message}</p>}
      <p className="oq-quiet oq-iv-hint">介入只會送出指令並記錄在時間軸，任務狀態等 agent 真的回應後才會變。</p>
    </section>
  );
}

// ---------- 工作流：瓶頸、時間分布、資料缺口、介入紀錄 ----------
export function FlowView({ s, onSelect }: { s: State; onSelect: Pick }) {
  const sessions = useMemo(() => deriveSessions(s), [s, s.events.length, s.clock]);
  const a = useMemo(() => analyze(s, sessions), [s, sessions, s.events.length, Math.floor(s.clock / 1000)]);
  if (!s.project) return <div className="oq-empty-view"><p>有專案之後，這裡會列出時間卡在哪裡：等你決定、等核准、受阻、錯誤、等驗收、等依賴、工廠滿載。</p><p className="oq-quiet">每一項都會附上證據事件，資料不夠時會直接說無法判斷。</p></div>;
  const open = a.items.filter((x) => x.open);
  const past = a.items.filter((x) => !x.open);
  const interventions = s.project.milestones.filter((m) => m.intervention).reverse();
  return (
    <div className="oq-flow">
      <div className="oq-flow-main">
        <section>
          <header className="oq-flow-head">
            <h2>瓶頸</h2>
            <span className="oq-quiet">{s.project.state === "delivered" ? "專案已結案，以下是回顧" : open.length ? `${open.length} 個正在卡住` : "目前沒有卡住的地方"}</span>
          </header>
          {open.length > 0 && <ul className="oq-bn-list">{open.map((b) => <BottleneckCard key={b.id} b={b} s={s} onSelect={onSelect} />)}</ul>}
          {past.length > 0 && <>
            <h3 className="oq-h3">{open.length ? "已經過去，但值得知道" : "回顧"}</h3>
            <ul className="oq-bn-list past">{past.map((b) => <BottleneckCard key={b.id} b={b} s={s} onSelect={onSelect} />)}</ul>
          </>}
          {!a.items.length && <p className="oq-quiet">沒有找到瓶頸。</p>}
        </section>
        <TimeBreakdown a={a} onSelect={onSelect} />
      </div>
      <aside className="oq-flow-side">
        <section>
          <h3 className="oq-h3">資料缺口</h3>
          {a.gaps.length ? <ul className="oq-gaps">{a.gaps.map((g) => <li key={g}>{g}</li>)}</ul> : <p className="oq-quiet">沒有發現缺口。</p>}
        </section>
        <section>
          <h3 className="oq-h3">介入紀錄</h3>
          {interventions.length ? (
            <ol className="oq-history">{interventions.map((m) => (
              <li key={m.id} className={m.check === "failed" ? "bad" : ""}><span>{fmtClock(m.at)}</span>
                {m.taskId ? <button className="oq-link" onClick={() => onSelect({ kind: "task", id: m.taskId! })}>{m.title}</button> : m.title}
                {m.summary && <> ・ {m.summary}</>}{m.limits?.length ? <em> ・ {m.limits.join("；")}</em> : null}
              </li>
            ))}</ol>
          ) : <p className="oq-quiet">還沒有介入。在任務的詳細資訊裡可以重試、停止或補充指示。</p>}
        </section>
      </aside>
    </div>
  );
}

function BottleneckCard({ b, s, onSelect }: { b: Bottleneck; s: State; onSelect: Pick }) {
  const [show, setShow] = useState(false);
  const evs = b.evidence.map((id) => s.events.find((e) => e.event_id === id)).filter(Boolean) as OrqyEvent[];
  return (
    <li className={`oq-bn ${b.severity} ${b.open ? "open" : ""}`}>
      <div className="oq-bn-top">
        <span className={`oq-bn-kind ${b.kind}`}>{KIND_LABEL[b.kind]}</span>
        {b.waitedMs !== undefined && b.waitedMs > 0 && <span className="oq-time">{b.open ? "已卡 " : "卡了 "}{fmtDur(b.waitedMs)}</span>}
      </div>
      <strong>{b.title}</strong>
      <p>{b.detail}</p>
      <div className="oq-bn-foot">
        {b.taskId && <button className="oq-link" onClick={() => onSelect({ kind: "task", id: b.taskId! })}>查看 {b.taskId}</button>}
        {b.kind === "human_decision" && b.open && <button className="oq-link" onClick={() => { const a = s.approvals.find((x) => `dec:${x.id}` === b.id); if (a) onSelect({ kind: "approval", id: a.id }); }}>去決定</button>}
        <button className="oq-link" onClick={() => setShow(!show)} aria-expanded={show}>證據 {b.evidence.length} 個事件</button>
      </div>
      {show && (
        <ul className="oq-bn-ev">
          {evs.map((e) => <li key={e.event_id}><span className="oq-time">{fmtClock(e.timestamp)}</span><code>{e.type}</code>{describe(e).text}</li>)}
          {evs.length < b.evidence.length && <li className="oq-quiet">有 {b.evidence.length - evs.length} 個事件已經不在畫面保留的範圍內，請用重播查看。</li>}
          {!b.evidence.length && <li className="oq-quiet">這一項是從目前狀態推出來的（沒有單一事件）。</li>}
        </ul>
      )}
    </li>
  );
}

function TimeBreakdown({ a, onSelect }: { a: Analysis; onSelect: Pick }) {
  const rows = a.timings;
  if (!rows.length) return null;
  const max = Math.max(1, ...rows.map((r) => r.queueMs + r.runMs + r.reviewMs));
  const total = a.totals.queueMs + a.totals.runMs + a.totals.reviewMs || 1;
  const pct = (x: number) => `${Math.round((x / total) * 100)}%`;
  return (
    <section className="oq-tb">
      <header className="oq-flow-head">
        <h2>時間花在哪</h2>
        <span className="oq-quiet">排隊 {pct(a.totals.queueMs)}・執行 {pct(a.totals.runMs)}・等驗收 {pct(a.totals.reviewMs)}</span>
      </header>
      <ul className="oq-tb-legend" aria-hidden="true">
        <li><i className="q" />排隊（建立到開始）</li><li><i className="r" />執行（開始到回報）</li><li><i className="v" />等驗收（回報到通過驗收）</li><li><i className="g" />斜紋：還在累積</li>
      </ul>
      <ul className="oq-tb-rows">
        {rows.map((r) => (
          <li key={r.taskId}>
            <button onClick={() => onSelect({ kind: "task", id: r.taskId })} title={r.title}>
              <span className="oq-tb-name"><b>{r.taskId}</b><span>{r.title}</span></span>
              <span className="oq-tb-bar" role="img" aria-label={`排隊 ${fmtDur(r.queueMs)}，執行 ${fmtDur(r.runMs)}，等驗收 ${r.isReview ? "不適用" : fmtDur(r.reviewMs)}`}>
                <i className={`q ${r.growing === "queue" ? "grow" : ""}`} style={{ width: `${(r.queueMs / max) * 100}%` }} />
                <i className={`r ${r.growing === "run" ? "grow" : ""}`} style={{ width: `${(r.runMs / max) * 100}%` }} />
                <i className={`v ${r.growing === "review" ? "grow" : ""}`} style={{ width: `${(r.reviewMs / max) * 100}%` }} />
              </span>
              <span className="oq-tb-num">{fmtDur(r.queueMs + r.runMs + r.reviewMs)}{r.isReview && <em>審查</em>}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="oq-quiet">只用事件的時間計算。審查員自己的委派沒有「等驗收」這一段。</p>
    </section>
  );
}

// ---------- Agent Inspection ----------
export function AgentsView({ s, sel, onSelect, actions, loadConversation }: {
  s: State; sel: Selection; onSelect: Pick; actions: Actions;
  loadConversation?: (sessionId: string) => Promise<{ role: string; text: string }[]>;
}) {
  const sessions = useMemo(() => deriveSessions(s), [s, s.events.length]);
  const [cur, setCur] = useState<string | null>(null);
  const selTask = sel?.kind === "task" ? sel.id : sel?.kind === "worker" ? sel.taskId : null;
  useEffect(() => { const x = selTask && sessions.find((y) => y.taskId === selTask); if (x) setCur(x.id); }, [selTask, sessions]);
  const x = sessions.find((y) => y.id === cur) ?? sessions[0];
  if (!x) return <div className="oq-empty-view"><p>agent session 開始之後，這裡會列出每一個 session：誰、在做哪個子任務、狀態、錯誤、工具核准，以及它的事件時間軸。</p></div>;
  return (
    <div className="oq-dev oq-agents">
      <ul className="oq-sessions" aria-label="Agent sessions">
        {sessions.map((y) => (
          <li key={y.id}><button className={y.id === x.id ? "on" : ""} onClick={() => { setCur(y.id); if (y.taskId) onSelect({ kind: "task", id: y.taskId }); }}>
            <span className={`oq-dot ${STATE_TONE[y.state]}`} aria-hidden="true" />
            <span className="oq-grow">
              <span className="oq-cli">{y.id}</span>
              <span className="oq-sess-title">{y.linked ? `${y.taskId} ${y.taskTitle}` : "沒有對應的委派"}</span>
              <span className="oq-sess-meta">{y.provider ? AGENTS[y.provider]?.name ?? y.provider : "—"}・{SESSION_STATE_LABEL[y.state]}{y.errors.length ? `・${y.errors.length} 個錯誤` : ""}</span>
            </span>
          </button></li>
        ))}
      </ul>
      <SessionDetail key={x.id} x={x} s={s} onSelect={onSelect} actions={actions} loadConversation={loadConversation} />
    </div>
  );
}
const STATE_TONE: Record<SessionInfo["state"], string> = { running: "running", waiting: "blocked", error: "failed", idle: "queued", stopped: "cancelled" };

function SessionDetail({ x, s, onSelect, actions, loadConversation }: {
  x: SessionInfo; s: State; onSelect: Pick; actions: Actions; loadConversation?: (sid: string) => Promise<{ role: string; text: string }[]>;
}) {
  const t = x.taskId ? s.tasks.find((y) => y.id === x.taskId) : undefined;
  const [conv, setConv] = useState<{ role: string; text: string }[] | null>(null);
  const [convErr, setConvErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    if (!loadConversation) return;
    setLoading(true); setConvErr(null);
    try { setConv(await loadConversation(x.id)); } catch (e) { setConvErr(e instanceof Error ? e.message : String(e)); }
    setLoading(false);
  };
  const end = x.stoppedAt ?? s.clock;
  return (
    <div className="oq-dev-main oq-agent-detail">
      <header className="oq-term-head">
        <span className="oq-cli">{x.provider ? AGENTS[x.provider]?.cli ?? x.provider : "?"}</span>
        <span className="oq-term-title">{x.id}</span>
        <span className={`oq-chip ${STATE_TONE[x.state]}`}>{SESSION_STATE_LABEL[x.state]}</span>
        <Src kind="auto" />
      </header>
      <div className="oq-agent-body">
        <div className="oq-agent-cols">
          <dl className="oq-dl">
            <dt>Provider</dt><dd>{x.provider ? <Agent id={x.provider} /> : <span className="oq-quiet">不知道（沒有委派連到這個 session）</span>}</dd>
            <dt>角色</dt><dd>{x.role || <span className="oq-quiet">—</span>}</dd>
            <dt>子任務</dt><dd>{t ? <button className="oq-link" onClick={() => onSelect({ kind: "task", id: t.id })}>{t.id} {t.title}</button> : <span className="oq-quiet">沒有對應的委派。可能是總管，也可能是手動開的 session，ORQY 不猜。</span>}</dd>
            {t && <><dt>任務狀態</dt><dd><StatusChip status={t.status} />{t.accepted ? <span className="oq-quiet">　已驗收</span> : null}</dd></>}
            <dt>狀態說明</dt><dd>{x.stateNote}</dd>
            <dt>時間</dt><dd>{fmtClock(x.startedAt ?? x.firstAt)} 開始{x.stoppedAt !== undefined ? `，${fmtClock(x.stoppedAt)} 結束` : ""}（{fmtDur(end - (x.startedAt ?? x.firstAt))}）</dd>
            <dt>最後活動</dt><dd>{fmtClock(x.lastAt)}</dd>
          </dl>
          <div>
            <h3 className="oq-h3">錯誤 <span className="oq-quiet">{x.errors.length}</span></h3>
            {x.errors.length ? <ol className="oq-history">{x.errors.map((e) => <li key={e.eventId} className="bad"><span>{fmtClock(e.at)}</span>{e.message}{e.retrying ? "（重試中）" : ""}</li>)}</ol> : <p className="oq-quiet">沒有錯誤事件。</p>}
            <h3 className="oq-h3">工具核准 <span className="oq-quiet">{x.toolApprovals.length}</span></h3>
            {x.toolApprovals.length ? <ol className="oq-history">{x.toolApprovals.map((a) => (
              <li key={a.id} className={a.resolvedAt === undefined ? "warn" : ""}><span>{fmtClock(a.requestedAt)}</span><code>{a.question}</code>{a.resolvedAt === undefined ? " ・ 等你在 Agent Orchestrator 核准" : ` ・ ${a.choice ?? "已處理"}`}</li>
            ))}</ol> : <p className="oq-quiet">沒有工具核准事件。</p>}
          </div>
        </div>
        {t && <InterventionPanel t={t} actions={actions} />}
        <h3 className="oq-h3">這個 session 的事件 <span className="oq-quiet">{x.events.length}</span></h3>
        <ol className="oq-events oq-agent-events">
          {x.events.map((e) => { const d = describe(e); return <li key={e.event_id} className={d.tone ?? ""}><span className="oq-time">{fmtClock(e.timestamp)}</span><code className="oq-ev-type">{e.type}</code><span className="oq-ev-text">{d.text}</span></li>; })}
        </ol>
        <h3 className="oq-h3">對話紀錄</h3>
        {loadConversation ? (
          <>
            <button className="oq-btn sm secondary" onClick={load} disabled={loading}>{loading ? "讀取中…" : conv ? "重新讀取" : "從 Agent Orchestrator 讀取"}</button>
            {convErr && <p className="oq-note bad">讀不到：{convErr}</p>}
            {conv && (conv.length ? <ol className="oq-conv">{conv.map((m, i) => <li key={i}><b>{m.role}</b><pre>{m.text.length > 1500 ? m.text.slice(0, 1500) + "…" : m.text}</pre></li>)}</ol> : <p className="oq-quiet">沒有訊息。</p>)}
          </>
        ) : <p className="oq-quiet">{useSourceLabel()}</p>}
      </div>
    </div>
  );
}
function useSourceLabel() {
  const src = useSource();
  return src === "real" ? "重播的錄製資料沒有對話紀錄；要看完整對話請切到真實模式。" : "示範模式沒有對話紀錄，事件時間軸就是全部。";
}

// ---------- 重播控制列 ----------
export function ReplayBar({ r, sources, sourceId, onSource, onUpload, error }: {
  r: Replayer | null; sources: ReplaySource[]; sourceId: string; onSource: (id: string) => void; onUpload: (f: File) => void; error: string | null;
}) {
  const cur = sources.find((x) => x.id === sourceId);
  const marks = useMemo(() => r?.marks() ?? [], [r]);
  return (
    <div className="oq-replay">
      <div className="oq-replay-row">
        <label className="oq-replay-src">
          <span className="oq-quiet">資料</span>
          <select value={sourceId} onChange={(e) => onSource(e.target.value)} aria-label="重播的資料來源">
            {sources.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </label>
        <label className="oq-btn sm ghost oq-upload">上傳 .ndjson<input type="file" accept=".ndjson,.jsonl,.json,application/x-ndjson" onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ""; }} /></label>
        {cur && <span className={`oq-src ${cur.kind === "synthetic" ? "mock" : "real"}`}>{cur.kind === "real-recording" ? "真實錄製" : cur.kind === "synthetic" ? "合成測試資料" : cur.kind === "backend" ? "後端紀錄" : "上傳檔案"}</span>}
        <span className="oq-quiet oq-grow oq-replay-note">{error ?? cur?.note}</span>
      </div>
      {r && r.length > 0 && (
        <div className="oq-replay-row">
          <button className="oq-btn sm secondary" onClick={() => r.step(-1)} disabled={r.index === 0} aria-label="上一個事件">‹</button>
          <button className="oq-btn sm primary" onClick={() => r.setPlaying(!r.playing)}>{r.playing ? <><I.pause />暫停</> : <><I.play />播放</>}</button>
          <button className="oq-btn sm secondary" onClick={() => r.step(1)} disabled={r.index >= r.length} aria-label="下一個事件">›</button>
          <div className="oq-seg" role="group" aria-label="重播速度">
            {[1, 4, 16].map((v) => <button key={v} aria-pressed={r.speed === v} onClick={() => r.setSpeed(v)}>{v}×</button>)}
          </div>
          <div className="oq-scrub">
            <input type="range" min={0} max={r.length} value={r.index} onChange={(e) => { r.playing = false; r.seek(Number(e.target.value)); }} aria-label="時間軸（事件序號）" />
            <div className="oq-scrub-marks" aria-hidden="true">
              {marks.map((m) => <i key={m.index} className={m.event.type.replace(".", "-")} style={{ left: `${(m.index / r.length) * 100}%` }} title={describe(m.event).text} />)}
            </div>
          </div>
          <span className="oq-time">{r.index}/{r.length}</span>
        </div>
      )}
      {r?.current && <p className="oq-replay-now"><span className="oq-time">{fmtClock(r.current.timestamp)}</span><code>{r.current.type}</code>{describe(r.current).text}</p>}
      {r && marks.length > 0 && (
        <div className="oq-replay-jumps" role="list" aria-label="關鍵事件">
          {marks.map((m) => (
            <button role="listitem" key={m.index} className={r.index === m.index ? "on" : ""} onClick={() => { r.playing = false; r.seek(m.index); }} title={describe(m.event).text}>
              {JUMP_LABEL[m.event.type] ?? m.event.type}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
const JUMP_LABEL: Record<string, string> = {
  "project.created": "接單", "approval.requested": "等核准", "task.failed": "失敗", "agent.error": "錯誤", "review.passed": "驗收",
  "review.failed": "退回", "milestone.recorded": "里程碑", "intervention.recorded": "介入", "project.delivered": "送達",
};

