// 中央的四種檢視（物流世界在 Park.tsx）：任務圖、追蹤、開發者、對話。全部讀同一份 State。
import { useEffect, useMemo, useRef, useState } from "react";
import type { Milestone, Project, Task, Actions } from "./model";
import { AGENTS, PHASES, STATUS_LABEL, fmtClock } from "./model";
import type { Selection } from "./Park";
import { LogoMark } from "./Park";
import type { State } from "./store";
import type { RemoteProject } from "./live";
import { Agent, I, Src, StatusChip, StatusDot, tone, useSource } from "./ui";

type Pick = (x: Selection) => void;

/** 已知的完成量（不是推測的百分比）：子 agent 完成數，或子任務驗收數 */
export function knownProgress(s: State, t: Task): { done: number; total: number; label: string } | null {
  if (t.kind === "feature") {
    // 審查員自己的委派是驗收手段，不是交付物，不算進分母
    const kids = s.tasks.filter((x) => x.parentId === t.id && !x.reviewOf?.length);
    return { done: kids.filter((k) => k.accepted).length, total: kids.length, label: "子任務已驗收" };
  }
  if (t.accepted) return { done: 1, total: 1, label: "已驗收" };
  if (t.subagents.length) return { done: t.subagents.filter((x) => x.done).length, total: t.subagents.length, label: "子 agent 完成" };
  return null;
}

export function featureStatus(s: State, f: Task): Task["status"] {
  const kids = s.tasks.filter((x) => x.parentId === f.id);
  if (!kids.length) return f.status;
  if (kids.every((k) => k.status === "cancelled")) return "cancelled";
  if (kids.every((k) => k.accepted)) return "completed";
  for (const st of ["failed", "awaiting_approval", "blocked", "revision", "running", "dispatching", "reviewing"] as const) if (kids.some((k) => k.status === st)) return st;
  return kids.some((k) => k.status === "queued") ? "queued" : "planning";
}

// ---------- 任務圖：列 = 功能（父子階層），欄 = 依賴深度（DAG） ----------
const NH = 66, CG = 30, RG = 8, HEAD = 128;

export function DagView({ s, sel, onSelect }: { s: State; sel: Selection; onSelect: Pick }) {
  const features = s.tasks.filter((t) => t.kind === "feature");
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const box = useRef<HTMLDivElement>(null);
  const [avail, setAvail] = useState(1000);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setAvail(el.clientWidth - 40));
    ro.observe(el);
    return () => ro.disconnect();
  }, [subs.length > 0]);
  const layout = useMemo(() => {
    const level: Record<string, number> = {};
    const lv = (id: string): number => {
      if (level[id] !== undefined) return level[id];
      const t = subs.find((x) => x.id === id);
      level[id] = t && t.deps.length ? 1 + Math.max(...t.deps.map(lv)) : 0;
      return level[id];
    };
    subs.forEach((t) => lv(t.id));
    const cols = Math.max(0, ...Object.values(level)) + 1;
    const NW = Math.max(136, Math.min(220, Math.floor((avail - HEAD - cols * CG) / cols)));
    const pos: Record<string, { x: number; y: number }> = {};
    const rows: { f: Task; y: number; h: number }[] = [];
    let y = 0;
    for (const f of features) {
      const kids = subs.filter((k) => k.parentId === f.id);
      const perCol: Record<number, number> = {};
      for (const k of kids) { const c = level[k.id]; const r = perCol[c] ?? 0; perCol[c] = r + 1; pos[k.id] = { x: HEAD + c * (NW + CG), y: y + r * (NH + RG) }; }
      const h = Math.max(1, ...Object.values(perCol)) * (NH + RG);
      rows.push({ f, y, h });
      y += h + 14;
    }
    return { pos, rows, NW, width: HEAD + cols * (NW + CG), height: y };
    // 結構只在規劃時改變
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.tasks.length, s.project?.id, avail]);
  const NW = layout.NW;

  if (!s.project || !subs.length) {
    return <div className="oq-empty-view"><p>總部拆解需求之後，這裡會畫出任務圖：每一列是一個功能，箭頭是子任務之間的依賴。</p><p className="oq-quiet">不看動畫，也能從這張圖知道每個貨箱卡在哪裡。</p></div>;
  }
  return (
    <div className="oq-dag-scroll" ref={box}>
      <div className="oq-dag" style={{ width: layout.width, height: layout.height }}>
        {layout.rows.map(({ f, y, h }) => {
          const st = featureStatus(s, f);
          const kp = knownProgress(s, f)!;
          const on = sel?.kind === "task" && sel.id === f.id;
          return (
            <button key={f.id} className={`oq-row-head ${on ? "on" : ""}`} style={{ top: y, height: h - RG, width: HEAD - 18 }} onClick={() => onSelect({ kind: "task", id: f.id })}>
              <span className="oq-row-id">{f.id}</span>
              <strong>{f.title}</strong>
              <span className="oq-row-meta"><StatusDot status={st} />{kp.done}/{kp.total} 已驗收</span>
            </button>
          );
        })}
        <svg width={layout.width} height={layout.height} className="oq-dag-edges" aria-hidden="true">
          <defs>
            <marker id="oq-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="#AFA295" /></marker>
            <marker id="oq-arrow-on" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 8 4 0 8z" fill="#5E8E90" /></marker>
          </defs>
          {subs.flatMap((t) => t.deps.map((d) => {
            const a = layout.pos[d], b = layout.pos[t.id];
            if (!a || !b) return null;
            const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x - 2, y2 = b.y + NH / 2;
            const ok = s.tasks.find((x) => x.id === d)?.accepted;
            return <path key={`${d}-${t.id}`} d={`M${x1} ${y1} C${x1 + CG / 1.4} ${y1} ${x2 - CG / 1.4} ${y2} ${x2} ${y2}`} fill="none"
              stroke={ok ? "#5E8E90" : "#C7B9AC"} strokeWidth={ok ? 1.6 : 1.2} strokeDasharray={ok ? undefined : "4 4"} markerEnd={`url(#${ok ? "oq-arrow-on" : "oq-arrow"})`} />;
          }))}
        </svg>
        {subs.map((t) => {
          const p = layout.pos[t.id];
          if (!p) return null;
          const on = sel?.kind === "task" && sel.id === t.id;
          const kp = knownProgress(s, t);
          return (
            <button key={t.id} className={`oq-node ${tone(t.status)} ${on ? "on" : ""}`} style={{ left: p.x, top: p.y, width: NW, height: NH }}
              onClick={() => onSelect({ kind: "task", id: t.id })} aria-label={`${t.id} ${t.title}，${STATUS_LABEL[t.status]}`}>
              <span className="oq-node-meta">
                <span className="oq-node-id"><StatusDot status={t.status} /><b>{t.id}</b></span>
                <span className={`oq-node-st ${tone(t.status)}`}>{STATUS_LABEL[t.status]}{t.attempts > 1 ? `・第${t.attempts}次` : ""}</span>
              </span>
              <span className="oq-node-title">{t.title}</span>
              <span className="oq-cli">{t.agent ? AGENTS[t.agent].cli : "尚未指派"}</span>
              {kp && kp.total > 0 && <span className="oq-node-bar" title={`${kp.label} ${kp.done}/${kp.total}`}><span style={{ width: `${(kp.done / kp.total) * 100}%` }} /></span>}
            </button>
          );
        })}
      </div>
      <p className="oq-quiet oq-dag-note">進度條只來自已知的完成數（子 agent 或驗收），沒有完成數的任務不畫進度條。</p>
    </div>
  );
}

// ---------- 追蹤：像追蹤網購訂單 ----------
type TrackTab = "running" | "awaiting" | "monitoring" | "delegated" | "done";
const TRACK_TABS: [TrackTab, string][] = [["running", "執行中"], ["awaiting", "等你決定"], ["monitoring", "背景監看"], ["delegated", "已委派"], ["done", "已完成"]];
const STEPS = ["已接單", "規劃完成", "製作中", "組裝中", "品檢中", "已送達"];

function orderStep(p: Project) {
  if (p.state === "delivered") return 5;
  if (p.phase >= 5) return 4;
  if (p.phase >= 4) return 3;
  if (p.phase >= 2) return 2;
  if (p.milestones.some((m) => m.title === "規劃完成")) return 1;
  return 0;
}

export interface RemoteTracking {
  projects: RemoteProject[] | null;
  error: string | null;
  load: (projectId: string) => Promise<State>;
  replay: (projectId: string, title: string) => void;
}

export function TrackingView({ s, mock, onSelect, onClear, remote, replaying }: {
  s: State; mock: Actions; onSelect: Pick; onClear: () => void; remote?: RemoteTracking; replaying?: boolean;
}) {
  if (remote) return <RemoteTrackingView s={s} mock={mock} onSelect={onSelect} remote={remote} />;
  const live = s.project;
  const [tab, setTab] = useState<TrackTab>(() =>
    live && live.state !== "delivered" && live.state !== "interrupted" ? (live.state === "awaiting" ? "awaiting" : "running") : live || s.archive.length ? "done" : "running");
  const projects: Project[] = [...(live ? [live] : []), ...(replaying ? [] : s.archive.filter((p) => p.id !== live?.id))];
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const monitoring = s.tasks.filter((t) => t.kind === "subtask" && (t.status === "blocked" || t.status === "reviewing"));
  const delegated = s.tasks.filter((t) => t.kind === "subtask" && ["dispatching", "running", "revision", "awaiting_approval", "blocked"].includes(t.status));
  const active = projects.filter((p) => p.state === "running" || p.state === "planning" || p.state === "awaiting");
  const finished = projects.filter((p) => p.state === "delivered" || p.state === "interrupted");
  const counts: Record<TrackTab, number> = { running: active.length, awaiting: pending.length, monitoring: monitoring.length, delegated: delegated.length, done: finished.length };
  const [openId, setOpenId] = useState<string | null>(null);
  const open = projects.find((p) => p.id === openId) ?? live ?? projects[0];

  return (
    <div className="oq-track">
      <aside className="oq-track-list">
        <div className="oq-track-tabs" role="tablist" aria-label="追蹤分類">
          {TRACK_TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}<span className="oq-count">{counts[k]}</span></button>
          ))}
        </div>
        <ul className="oq-track-items">
          {tab === "running" && active.map((p) => <ProjectItem key={p.id} p={p} on={open?.id === p.id} onOpen={() => setOpenId(p.id)} />)}
          {tab === "done" && finished.map((p) => <ProjectItem key={p.id} p={p} on={open?.id === p.id} onOpen={() => setOpenId(p.id)} />)}
          {tab === "awaiting" && pending.map((a) => (
            <li key={a.id}><button className="oq-track-item" onClick={() => onSelect({ kind: "approval", id: a.id })}>
              <span className="oq-ti-top"><span className="oq-chip blocked"><I.wait />等你決定</span><span className="oq-time">{fmtClock(a.requestedAt)}</span></span>
              <strong>{a.question}</strong>
              <span className="oq-quiet">{a.taskId ? `${a.taskId} 暫停中，決定後繼續` : "決定後才會派工"}</span>
            </button></li>
          ))}
          {tab === "monitoring" && monitoring.map((t) => <TaskItem key={t.id} t={t} note={t.status === "blocked" ? `系統監看中：${t.blockedReason}` : `${t.reviewer ? AGENTS[t.reviewer].name : "審查員"} 審查中，結果出來會更新`} onSelect={onSelect} />)}
          {tab === "delegated" && delegated.map((t) => <TaskItem key={t.id} t={t} note={`${t.department}・${t.subagents.length ? `${t.subagents.filter((x) => x.done).length}/${t.subagents.length} 子 agent 完成` : "單一 session"}`} onSelect={onSelect} />)}
          {counts[tab] === 0 && <li className="oq-quiet oq-track-empty">{EMPTY[tab]}</li>}
        </ul>
        {replaying ? <p className="oq-persist">重播中：只顯示這份事件重建出來的專案，不會寫進追蹤紀錄。</p>
          : <p className="oq-persist">示範的追蹤紀錄存在這個瀏覽器，重新整理後還在。真實專案的紀錄在後端（切到「真實」）。{finished.length > 0 && <> <button className="oq-link" onClick={onClear}>清除已完成的紀錄</button></>}</p>}
      </aside>
      {open ? <OrderDetail p={open} s={s} live={open.id === live?.id} mock={mock} onSelect={onSelect} /> : (
        <div className="oq-empty-view"><p>還沒有任何追蹤中的專案。</p><p className="oq-quiet">交給總部一個需求後，它會像網購訂單一樣出現在這裡：接單、規劃、製作、組裝、品檢、送達，每一站都有紀錄。</p></div>
      )}
    </div>
  );
}
const EMPTY: Record<TrackTab, string> = {
  running: "沒有進行中的專案。", awaiting: "目前沒有事情要你決定。", monitoring: "沒有正在等待外部結果的任務。",
  delegated: "目前沒有派給 agent 的工作。", done: "還沒有完成或中止的專案。",
};

function ProjectItem({ p, on, onOpen }: { p: Project; on: boolean; onOpen: () => void }) {
  const step = orderStep(p);
  const label = p.state === "interrupted" ? "已中止" : p.state === "awaiting" ? "等你決定" : STEPS[step];
  return (
    <li><button className={`oq-track-item ${on ? "on" : ""}`} onClick={onOpen}>
      <span className="oq-ti-top"><span className="oq-cli">{p.id}</span><span className={`oq-chip ${p.state === "delivered" ? "completed" : p.state === "interrupted" ? "cancelled" : p.state === "awaiting" ? "blocked" : "running"}`}>{label}</span></span>
      <strong>{p.title}</strong>
      <span className="oq-mini-steps" aria-hidden="true">{STEPS.map((x, i) => <i key={x} className={i <= step && p.state !== "interrupted" ? "on" : ""} />)}</span>
    </button></li>
  );
}
function TaskItem({ t, note, onSelect }: { t: Task; note: string; onSelect: Pick }) {
  return (
    <li><button className="oq-track-item" onClick={() => onSelect({ kind: "task", id: t.id })}>
      <span className="oq-ti-top"><Agent id={t.agent} /><StatusChip status={t.status} /></span>
      <strong>{t.id} {t.title}</strong>
      <span className="oq-quiet">{note}</span>
    </button></li>
  );
}

function OrderDetail({ p, s, live, mock, onSelect }: { p: Project; s: State; live: boolean; mock: Actions; onSelect: Pick }) {
  const step = orderStep(p);
  const stopped = p.state === "interrupted";
  const rollup = live ? s.tasks.filter((t) => t.kind === "subtask").map((t) => ({ id: t.id, title: t.title, agent: t.agent, status: t.status, accepted: t.accepted, attempts: t.attempts })) : p.rollup ?? [];
  const pending = live ? s.approvals.filter((a) => a.resolved === undefined) : [];
  const accepted = rollup.filter((r) => r.accepted).length;
  const ms = [...p.milestones].reverse();
  return (
    <article className="oq-order">
      <header className="oq-order-head">
        <div>
          <span className="oq-cli">{p.id}</span>
          <h2>{p.title}</h2>
          <p className="oq-quiet">
            {stopped ? "已中止：專案沒有跑完，下面保留中止前的紀錄。" : p.state === "delivered" ? `已送達，耗時 ${fmtClock((p.deliveredAt ?? 0) - p.createdAt)}${p.source === "real" ? "" : "（模擬時間）"}` : p.state === "awaiting" ? "暫停在檢查哨，等你決定後繼續。" : p.source === "real" ? (p.stage ? `目前在「${p.stage}」階段。` : "總管還沒回報階段。") : `目前在「${PHASES[p.phase - 1]}」階段。`}
            {!live && " 這是之前的紀錄。"}
          </p>
        </div>
        <Src kind={p.source === "real" ? "real" : "mock"} />
      </header>

      <ol className={`oq-ship ${stopped ? "stopped" : ""}`} aria-label="配送進度">
        {STEPS.map((x, i) => (
          <li key={x} className={i < step || (i === step && p.state === "delivered") ? "done" : i === step ? "now" : ""}>
            <span className="oq-ship-dot">{i < step || p.state === "delivered" ? <I.check /> : null}</span>
            <span>{x}</span>
          </li>
        ))}
      </ol>

      {pending.length > 0 && (
        <div className="oq-order-ask">
          {pending.map((a) => (
            <div key={a.id} className="oq-decision">
              <strong>{a.question}</strong>
              <span>{a.detail}</span>
              <div className="oq-choices">{a.options.map((o, i) => <button key={o} className={`oq-btn sm ${i === a.recommended ? "primary" : "secondary"}`} onClick={() => mock.resolveApproval(a.id, i)}>{o}</button>)}</div>
            </div>
          ))}
        </div>
      )}

      <div className="oq-order-grid">
        <section className="oq-timeline-wrap">
          <h3>配送紀錄</h3>
          <p className="oq-quiet">只記錄有意義的進展。agent 自己說完成不算，要通過獨立驗收才會打勾。</p>
          <ol className="oq-timeline">
            {ms.map((m) => <MilestoneRow key={m.id} m={m} onSelect={onSelect} />)}
          </ol>
        </section>
        <aside className="oq-order-side">
          <section>
            <h3>訂單內容</h3>
            <dl className="oq-dl">
              <dt>目標</dt><dd>{p.goal}</dd>
              <dt>完成條件</dt><dd><ul className="oq-ul">{p.acceptance.map((x) => <li key={x}>{x}</li>)}</ul></dd>
              <dt>範圍</dt><dd><ul className="oq-ul">{p.scope.map((x) => <li key={x}>{x}</li>)}</ul></dd>
              <dt>預算上限</dt><dd>{p.budgetUsd ? <>US${p.budgetUsd} <Src kind={p.source === "real" ? "real" : "mock"} /></> : <Src kind="unavailable" />}</dd>
              {p.revisions > 0 && <><dt>退回修正</dt><dd>{p.revisions} 次</dd></>}
            </dl>
          </section>
          <section>
            <h3>委派明細 <span className="oq-quiet">{accepted}/{rollup.length} 已驗收</span></h3>
            <ul className="oq-rollup">
              {rollup.map((r) => (
                <li key={r.id}>
                  <button disabled={!live} onClick={() => onSelect({ kind: "task", id: r.id })}>
                    <StatusDot status={r.status} />
                    <span className="oq-grow">{r.id} {r.title}</span>
                    <span className="oq-cli">{r.agent ? AGENTS[r.agent].cli : "—"}</span>
                  </button>
                </li>
              ))}
              {!rollup.length && <li className="oq-quiet">規劃完成後會列出每個子任務。</li>}
            </ul>
          </section>
          {p.report && (
            <section>
              <h3>交付報告</h3>
              <dl className="oq-dl">
                <dt>完成功能</dt><dd><ul className="oq-ul">{p.report.features.map((x) => <li key={x}>{x}</li>)}</ul></dd>
                <dt>測試</dt><dd>{p.report.tests}</dd>
                <dt>已知問題</dt><dd><ul className="oq-ul">{p.report.issues.map((x) => <li key={x}>{x}</li>)}</ul></dd>
                <dt>下一步</dt><dd><ul className="oq-ul">{p.report.next.map((x) => <li key={x}>{x}</li>)}</ul></dd>
              </dl>
            </section>
          )}
        </aside>
      </div>
    </article>
  );
}

function MilestoneRow({ m, onSelect }: { m: Milestone; onSelect: Pick }) {
  const icon = m.check === "passed" ? <I.check /> : m.check === "failed" ? <I.cross /> : m.check === "pending" ? <I.wait /> : <I.dot />;
  return (
    <li className={`oq-ms ${m.check}`}>
      <span className="oq-ms-icon">{icon}</span>
      <div className="oq-ms-body">
        <div className="oq-ms-top"><strong>{m.title}</strong><span className="oq-time">{fmtClock(m.at)}</span></div>
        <p>{m.summary}</p>
        <span className="oq-ms-who">{m.who}{m.taskId && <> ・ <button className="oq-link" onClick={() => onSelect({ kind: "task", id: m.taskId! })}>{m.taskId}</button></>}</span>
        {m.evidence?.length ? <ul className="oq-evidence">{m.evidence.map((e) => <li key={e}>{e}</li>)}</ul> : null}
        {m.limits?.length ? <p className="oq-limits">限制：{m.limits.join("；")}</p> : null}
      </div>
    </li>
  );
}

// ---------- 開發者：session、終端機紀錄、產出、diff ----------
export function DeveloperView({ s, sel, onSelect }: { s: State; sel: Selection; onSelect: Pick }) {
  const source = useSource();
  const sessions = s.tasks.filter((t) => t.sessionId);
  const selId = sel?.kind === "task" ? sel.id : sel?.kind === "worker" ? sel.taskId : null;
  const cur = sessions.find((t) => t.id === selId) ?? sessions.find((t) => t.status === "running") ?? sessions[0];
  const term = useRef<HTMLDivElement>(null);
  useEffect(() => { term.current?.scrollTo({ top: term.current.scrollHeight }); }, [cur?.logs.length, cur?.id]);
  if (!cur) return <div className="oq-empty-view"><p>派工開始後，這裡會列出每個 agent session 的終端機紀錄、產出檔案與 diff。</p></div>;
  const outLines = cur.logs.filter((l) => l.text.startsWith("›")).map((l) => l.text.slice(2));
  return (
    <div className="oq-dev">
      <ul className="oq-sessions" aria-label="Agent sessions">
        {sessions.map((t) => (
          <li key={t.id}><button className={t.id === cur.id ? "on" : ""} onClick={() => onSelect({ kind: "task", id: t.id })}>
            <StatusDot status={t.status} />
            <span className="oq-grow"><span className="oq-cli">{t.sessionId}</span><span className="oq-sess-title">{t.id} {t.title}</span></span>
          </button></li>
        ))}
      </ul>
      <div className="oq-dev-main">
        <div className="oq-term-head">
          <span className="oq-cli">{AGENTS[cur.agent!].cli}</span>
          <span className="oq-term-title">{cur.sessionId}</span>
          <StatusChip status={cur.status} />
          <Src kind="auto" />
        </div>
        <div className="oq-term" ref={term} role="log" aria-label="終端機紀錄">
          {cur.logs.map((l, i) => (
            <div key={i} className={l.text.startsWith("›") ? "out" : "sys"}><span>{fmtClock(l.at)}</span>{l.text}</div>
          ))}
        </div>
        <div className="oq-dev-files">
          <section>
            <h3>產出</h3>
            {cur.artifacts.length ? <ul className="oq-ul">{cur.artifacts.map((a) => <li key={a}><code>{a}</code></li>)}</ul> : <p className="oq-quiet">還沒有產出。</p>}
          </section>
          <section className="oq-grow">
            <h3>Diff <Src kind={source === "real" ? "unavailable" : "mock"} /></h3>
            {source === "real" ? <p className="oq-quiet">Orchestrator 沒有提供逐檔變更事件，要看 diff 請到該 worker 的 worktree 分支。</p> : cur.artifacts.length ? (
              <pre className="oq-diff">{cur.artifacts.map((a) => `diff --git a/${a} b/${a}\n`).join("")}{outLines.map((l) => `+ ${l}\n`).join("")}{"\n示範內容：不是實際檔案的變更"}</pre>
            ) : <p className="oq-quiet">任務回報完成後才會有 diff。</p>}
          </section>
        </div>
      </div>
    </div>
  );
}

// ---------- 對話 ----------
export function ConversationView({ s, mock, onSelect }: { s: State; mock: Actions; onSelect: Pick }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [s.chat.length]);
  if (!s.chat.length) return <div className="oq-empty-view"><p>你只需要跟總部說話。在下方指令列描述需求，總部會回覆計畫、在需要時問你，最後交付報告。</p></div>;
  return (
    <div className="oq-convo">
      <div className="oq-msgs">
        {s.chat.map((m) => {
          if (m.from === "user") return <div key={m.id} className="oq-msg user">{m.text}</div>;
          const a = m.approvalId ? s.approvals.find((x) => x.id === m.approvalId) : null;
          return (
            <div key={m.id} className="oq-msg hq">
              <span className="oq-hq-mark"><LogoMark size={22} /></span>
              <div className="oq-msg-body">
                <div className="oq-msg-meta">總部 <span className="oq-time">{fmtClock(m.at)}</span></div>
                <div>{m.text}</div>
                {m.list && (
                  <ul className="oq-plan">
                    {m.list.map((x) => {
                      const id = x.match(/^T-\d+/)?.[0];
                      const t = id ? s.tasks.find((y) => y.id === id) : null;
                      return <li key={x}>{t ? <button onClick={() => onSelect({ kind: "task", id: t.id })}><StatusDot status={t.status} /><span className="oq-grow">{x}</span></button> : <span className="oq-plan-line">{x}</span>}</li>;
                    })}
                  </ul>
                )}
                {a && (a.resolved === undefined ? (
                  <div className="oq-decision">
                    <strong>{a.question}</strong><span>{a.detail}</span>
                    <div className="oq-choices">{a.options.map((o, i) => <button key={o} className={`oq-btn sm ${i === a.recommended ? "primary" : "secondary"}`} onClick={() => mock.resolveApproval(a.id, i)}>{o}</button>)}</div>
                  </div>
                ) : null)}
              </div>
            </div>
          );
        })}
        <div ref={end} />
      </div>
    </div>
  );
}

// ---------- 真實模式的追蹤：清單來自後端事件紀錄（SQLite），換瀏覽器也還在 ----------
const REMOTE_STATE: Record<RemoteProject["state"], [string, string]> = { running: ["進行中", "running"], delivered: ["已送達", "completed"], failed: ["失敗", "failed"] };

function RemoteTrackingView({ s, mock, onSelect, remote }: { s: State; mock: Actions; onSelect: Pick; remote: RemoteTracking }) {
  const list = remote.projects ?? [];
  const [tab, setTab] = useState<"active" | "done" | "awaiting">("active");
  const [openId, setOpenId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<{ id: string; st: State } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const liveId = s.project?.id;
  const active = list.filter((p) => p.state === "running");
  const done = list.filter((p) => p.state !== "running");
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const openP = list.find((p) => p.project_id === openId) ?? list.find((p) => p.project_id === liveId) ?? list[0];
  const isLive = !!openP && openP.project_id === liveId;
  useEffect(() => {
    if (!openP || isLive || loaded?.id === openP.project_id) return;
    let stop = false;
    setErr(null);
    remote.load(openP.project_id).then((st) => { if (!stop) setLoaded({ id: openP.project_id, st }); }).catch((e) => { if (!stop) setErr(String(e?.message ?? e)); });
    return () => { stop = true; };
  }, [openP?.project_id, isLive]);
  const detailState = isLive ? s : loaded?.id === openP?.project_id ? loaded.st : null;
  const items = tab === "active" ? active : done;
  return (
    <div className="oq-track">
      <aside className="oq-track-list">
        <div className="oq-track-tabs" role="tablist" aria-label="追蹤分類">
          <button role="tab" aria-selected={tab === "active"} onClick={() => setTab("active")}>進行中<span className="oq-count">{active.length}</span></button>
          <button role="tab" aria-selected={tab === "awaiting"} onClick={() => setTab("awaiting")}>等你決定<span className="oq-count">{pending.length}</span></button>
          <button role="tab" aria-selected={tab === "done"} onClick={() => setTab("done")}>已結束<span className="oq-count">{done.length}</span></button>
        </div>
        <ul className="oq-track-items">
          {tab !== "awaiting" && items.map((p) => (
            <li key={p.project_id}><button className={`oq-track-item ${openP?.project_id === p.project_id ? "on" : ""}`} onClick={() => setOpenId(p.project_id)}>
              <span className="oq-ti-top"><span className="oq-cli">{p.project_id}</span><span className={`oq-chip ${REMOTE_STATE[p.state][1]}`}>{REMOTE_STATE[p.state][0]}</span></span>
              <strong>{p.title}</strong>
              <span className="oq-quiet">{p.accepted}/{p.subtasks} 子任務已驗收・{p.events} 個事件{p.project_id === liveId ? "・畫面上的專案" : ""}</span>
            </button></li>
          ))}
          {tab === "awaiting" && pending.map((a) => (
            <li key={a.id}><button className="oq-track-item" onClick={() => onSelect({ kind: "approval", id: a.id })}>
              <span className="oq-ti-top"><span className="oq-chip blocked"><I.wait />等你決定</span><span className="oq-time">{fmtClock(a.requestedAt)}</span></span>
              <strong>{a.question}</strong>
            </button></li>
          ))}
          {tab !== "awaiting" && !items.length && <li className="oq-quiet oq-track-empty">{remote.projects === null ? "讀取中…" : tab === "active" ? "沒有進行中的真實專案。" : "還沒有結束的真實專案。"}</li>}
          {tab === "awaiting" && !pending.length && <li className="oq-quiet oq-track-empty">目前沒有事情要你決定。</li>}
        </ul>
        <p className="oq-persist">{remote.error ? <span className="oq-bad">讀不到後端的專案清單：{remote.error}</span> : "真實專案的追蹤紀錄存在後端的事件紀錄（SQLite），換瀏覽器、清掉快取都還在。"}</p>
      </aside>
      {openP ? (
        detailState?.project ? (
          <div className="oq-remote-detail">
            <div className="oq-remote-bar">
              {!isLive && <span className="oq-quiet">這是從後端事件重建的紀錄。</span>}
              <span className="oq-grow" />
              <button className="oq-btn sm secondary" onClick={() => remote.replay(openP.project_id, openP.title)}><I.history />重播這個專案</button>
            </div>
            <OrderDetail p={detailState.project} s={detailState} live mock={mock} onSelect={isLive ? onSelect : () => { /* 舊專案的任務不在畫面上 */ }} />
          </div>
        ) : <div className="oq-empty-view"><p>{err ? `讀不到這個專案的事件：${err}` : "正在從後端讀取事件…"}</p></div>
      ) : (
        <div className="oq-empty-view"><p>後端還沒有任何真實專案。</p><p className="oq-quiet">在「對話」頁跟總管說明需求，總管用 track_task_create 建立任務後，就會出現在這裡。</p></div>
      )}
    </div>
  );
}
