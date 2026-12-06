// 右側 Inspector：點世界、任務圖、追蹤裡的任何東西，都在這裡看細節。
import type { Actions, AgentId, PlaceId, Task, TaskStatus, Transfer } from "./model";
import { AGENTS, AGENT_IDS, PHASES, PLACE_LABEL, PLACE_ROLE, fmtClock } from "./model";
import type { Selection } from "./Park";
import type { State } from "./store";
import { Agent, I, Src, StatusChip, StatusDot, useSource } from "./ui";
import { featureStatus, knownProgress } from "./views";
import { InterventionPanel } from "./workflow";

type Pick = (x: Selection) => void;

const TRUCK_LABEL: Record<Transfer["kind"], string> = {
  project: "專案貨櫃車", dispatch: "派送車", review: "送審車", revision: "退回車", artifact: "成果運送車", module: "模組運送車", delivery: "交付車",
};

export default function Inspector({ s, sel, onSelect, mock }: { s: State; sel: Selection; onSelect: Pick; mock: Actions }) {
  let body;
  if (!sel) body = <Overview s={s} onSelect={onSelect} />;
  else if (sel.kind === "task" || sel.kind === "worker") {
    const t = s.tasks.find((x) => x.id === (sel.kind === "task" ? sel.id : sel.taskId));
    body = t ? <TaskView s={s} t={t} onSelect={onSelect} mock={mock} sub={sel.kind === "worker" ? sel.subagentId : undefined} /> : <Gone />;
  } else if (sel.kind === "place") body = <PlaceView s={s} id={sel.id} onSelect={onSelect} />;
  else if (sel.kind === "truck") {
    const k = s.transfers.find((x) => x.id === sel.id);
    body = k ? <TruckView s={s} k={k} onSelect={onSelect} /> : <Gone text="這台車已經抵達。貨箱的最新狀態請看任務。" />;
  } else {
    const a = s.approvals.find((x) => x.id === sel.id);
    body = a ? <ApprovalView s={s} id={a.id} mock={mock} onSelect={onSelect} /> : <Gone />;
  }
  return (
    <aside className="oq-inspector" aria-label="詳細資訊">
      {sel && <button className="oq-back" onClick={() => onSelect(null)}><I.back />總覽</button>}
      {body}
    </aside>
  );
}

function Gone({ text = "這個項目已經不在了。" }: { text?: string }) {
  return <p className="oq-quiet">{text}</p>;
}

function Overview({ s, onSelect }: { s: State; onSelect: Pick }) {
  const p = s.project;
  const source = useSource();
  if (!p) {
    return (
      <>
        <h2 className="oq-ins-title">園區總覽</h2>
        <p className="oq-quiet">點園區裡的建築、貨車或工作人員，這裡會顯示它代表的真實系統元件與目前狀態。</p>
        <h3 className="oq-h3">園區裡有什麼</h3>
        <ul className="oq-places">
          {(["hq", "checkpoint", "queue", "claude", "qa", "assembly", "delivery"] as PlaceId[]).map((id) => (
            <li key={id}><button onClick={() => onSelect({ kind: "place", id })}><strong>{id === "claude" ? "五座 agent 工廠" : PLACE_LABEL[id]}</strong><span>{PLACE_ROLE[id]}</span></button></li>
          ))}
        </ul>
      </>
    );
  }
  const subs = s.tasks.filter((t) => t.kind === "subtask");
  const by = (sts: TaskStatus[]) => subs.filter((t) => sts.includes(t.status)).length;
  const deliverables = subs.filter((t) => !t.reviewOf?.length);
  const accepted = deliverables.filter((t) => t.accepted).length;
  const pending = s.approvals.filter((a) => a.resolved === undefined);
  const cost = subs.reduce((n, t) => n + (t.cost ?? 0), 0);
  return (
    <>
      <span className="oq-cli">{p.id}</span>
      <h2 className="oq-ins-title">{p.title}</h2>
      <div className="oq-progress-big">
        <span className="oq-big">{accepted}<small>/{deliverables.length || "—"}</small></span>
        <span className="oq-quiet">子任務通過驗收</span>
      </div>
      <div className="oq-bar-lg"><span style={{ width: `${deliverables.length ? (accepted / deliverables.length) * 100 : 0}%` }} /></div>
      <ul className="oq-counts">
        <li><span className="oq-dot queued" />排隊 {by(["planning", "queued"])}</li>
        <li><span className="oq-dot running" />執行 {by(["dispatching", "running"])}</li>
        <li><span className="oq-dot blocked" />等待 {by(["blocked", "awaiting_approval"])}</li>
        <li><span className="oq-dot review" />審查 {by(["reviewing", "revision"])}</li>
        <li><span className="oq-dot completed" />完成 {accepted}</li>
        <li><span className="oq-dot failed" />失敗 {by(["failed"])}</li>
      </ul>
      <dl className="oq-dl">
        <dt>階段</dt><dd>{PHASES[p.phase - 1]}</dd>
        <dt>退回修正</dt><dd>{p.revisions} 次</dd>
        <dt>花費</dt><dd>{source === "real" && !cost ? <Src kind="unavailable" /> : <>US${cost.toFixed(2)} <Src kind="auto" /></>}</dd>
      </dl>
      {pending.length > 0 && (
        <>
          <h3 className="oq-h3">等你決定</h3>
          {pending.map((a) => <button key={a.id} className="oq-alert-mini" onClick={() => onSelect({ kind: "approval", id: a.id })}><I.wait />{a.question}</button>)}
        </>
      )}
      <h3 className="oq-h3">功能</h3>
      <ul className="oq-tasklist">
        {s.tasks.filter((t) => t.kind === "feature").map((f) => {
          const kp = knownProgress(s, f)!;
          return <li key={f.id}><button onClick={() => onSelect({ kind: "task", id: f.id })}><StatusDot status={featureStatus(s, f)} /><span className="oq-grow">{f.title}</span><span className="oq-cli">{kp.done}/{kp.total}</span></button></li>;
        })}
      </ul>
    </>
  );
}

function TaskView({ s, t, onSelect, mock, sub }: { s: State; t: Task; onSelect: Pick; mock: Actions; sub?: string }) {
  const parent = t.parentId ? s.tasks.find((x) => x.id === t.parentId) : null;
  const kids = s.tasks.filter((x) => x.parentId === t.id);
  const status = t.kind === "feature" ? featureStatus(s, t) : t.status;
  const kp = knownProgress(s, t);
  const approval = s.approvals.find((a) => a.taskId === t.id && a.resolved === undefined);
  const NA = <Src kind="unavailable" />;
  return (
    <>
      <div className="oq-ins-head"><span className="oq-cli">{t.id}</span><StatusChip status={status} /></div>
      <h2 className="oq-ins-title">{t.title}</h2>
      {kp && kp.total > 0 && (
        <div className="oq-kp"><div className="oq-bar-lg"><span style={{ width: `${(kp.done / kp.total) * 100}%` }} /></div><span className="oq-quiet">{kp.label} {kp.done}/{kp.total}</span></div>
      )}
      {t.blockedReason && (t.status === "blocked" || t.status === "awaiting_approval") && <div className="oq-note warn">{t.blockedReason}</div>}
      {t.failure && t.status !== "completed" && <div className="oq-note bad">{t.status === "failed" ? "失敗" : "審查未通過"}：{t.failure}</div>}
      {t.error && <div className="oq-note bad" role="alert">Agent 錯誤：{t.error}</div>}
      {approval && (
        <div className="oq-decision">
          <strong>{approval.question}</strong><span>{approval.detail}</span>
          <div className="oq-choices">{approval.options.map((o, i) => <button key={o} className={`oq-btn sm ${i === approval.recommended ? "primary" : "secondary"}`} onClick={() => mock.resolveApproval(approval.id, i)}>{o}</button>)}</div>
        </div>
      )}
      <dl className="oq-dl">
        <dt>專案</dt><dd>{s.project?.title}</dd>
        {parent && <><dt>父任務</dt><dd><button className="oq-link" onClick={() => onSelect({ kind: "task", id: parent.id })}>{parent.id} {parent.title}</button></dd></>}
        <dt>部門</dt><dd>{t.department}</dd>
        {t.kind === "subtask" && <>
          <dt>Provider</dt><dd><Agent id={t.agent} />{t.role ? <span className="oq-quiet">　Role：{t.role}</span> : null}</dd>
          <dt>模型</dt><dd>{t.model ? <><code>{t.model}</code> <Src kind="auto" /></> : NA}</dd>
          <dt>Session</dt><dd>{t.sessionId ? <code>{t.sessionId}</code> : <span className="oq-quiet">尚未建立</span>}</dd>
          <dt>位置</dt><dd>{t.place === "road" ? "運送中" : PLACE_LABEL[t.place]}</dd>
          <dt>依賴</dt><dd>{t.deps.length ? t.deps.map((d) => { const x = s.tasks.find((y) => y.id === d); return <button key={d} className="oq-dep" onClick={() => onSelect({ kind: "task", id: d })}>{x && <StatusDot status={x.status} />}{d}</button>; }) : "無"}</dd>
          <dt>嘗試</dt><dd>{t.attempts || "—"} 次</dd>
          <dt>審查者</dt><dd>{t.reviewer ? <Agent id={t.reviewer} /> : <span className="oq-quiet">尚未送審</span>}</dd>
          <dt>時間</dt><dd>{t.startedAt !== undefined ? `${fmtClock(t.startedAt)} 開始` : "未開始"}{t.finishedAt !== undefined ? `，${fmtClock(t.finishedAt)} 回報` : ""}</dd>
          <dt>Tokens</dt><dd>{t.tokens ? <>{t.tokens.toLocaleString()} <Src kind="auto" /></> : t.finishedAt ? NA : <span className="oq-quiet">完成後統計</span>}</dd>
          <dt>成本</dt><dd>{t.cost !== undefined ? <>US${t.cost.toFixed(2)} <Src kind="auto" /></> : <span className="oq-quiet">完成後統計</span>}</dd>
        </>}
      </dl>
      {kids.length > 0 && <>
        <h3 className="oq-h3">子任務</h3>
        <ul className="oq-tasklist">{kids.map((k) => <li key={k.id}><button onClick={() => onSelect({ kind: "task", id: k.id })}><StatusDot status={k.status} /><span className="oq-grow">{k.id} {k.title}</span><span className="oq-cli">{k.agent ? AGENTS[k.agent].cli : ""}</span></button></li>)}</ul>
      </>}
      {t.subagents.length > 0 && <>
        <h3 className="oq-h3">子 agent <span className="oq-quiet">{t.agent && AGENTS[t.agent].subagents === "native" ? "CLI 原生" : "由 ORQY 另開 session"}</span></h3>
        <ul className="oq-tasklist">{t.subagents.map((x) => <li key={x.id} className={x.id === sub ? "hl" : ""}><span className="oq-sub"><StatusDot status={x.done ? "completed" : "running"} />{x.name}<span className="oq-quiet">{x.done ? "完成" : "執行中"}</span></span></li>)}</ul>
      </>}
      {t.kind === "subtask" && <InterventionPanel t={t} actions={mock} />}
      {t.kind === "subtask" && <>
        <h3 className="oq-h3">輸入</h3>
        <p className="oq-text">{t.input}</p>
        <h3 className="oq-h3">驗收條件</h3>
        <ul className="oq-ul">{t.acceptance.map((x) => <li key={x}>{x}</li>)}</ul>
        <h3 className="oq-h3">產出</h3>
        {t.artifacts.length ? <ul className="oq-ul">{t.artifacts.map((x) => <li key={x}><code>{x}</code></li>)}</ul> : <p className="oq-quiet">還沒有產出。</p>}
        <h3 className="oq-h3">紀錄</h3>
        <ol className="oq-history">{t.logs.slice(-10).reverse().map((l, i) => <li key={i}><span>{fmtClock(l.at)}</span>{l.text}</li>)}</ol>
      </>}
    </>
  );
}

function PlaceView({ s, id, onSelect }: { s: State; id: PlaceId; onSelect: Pick }) {
  const source = useSource();
  const isAgent = (AGENT_IDS as string[]).includes(id);
  const here = s.tasks.filter((t) => t.kind === "subtask" && (isAgent ? t.agent === id && t.place === id : t.place === id));
  const a = isAgent ? AGENTS[id as AgentId] : null;
  const active = isAgent ? s.tasks.filter((t) => t.agent === id && ["dispatching", "running", "blocked", "awaiting_approval", "revision"].includes(t.status)).length : 0;
  return (
    <>
      <h2 className="oq-ins-title">{PLACE_LABEL[id]}</h2>
      <p className="oq-quiet">{PLACE_ROLE[id]}</p>
      {a && (
        <dl className="oq-dl">
          <dt>CLI</dt><dd><code>{a.cli}</code></dd>
          <dt>連線</dt><dd>{source === "real" ? <><Src kind="real" /> 由 Orchestrator 回報</> : <><Src kind="mock" /> 未連接真實 CLI</>}</dd>
          <dt>模型</dt><dd><code>{a.model}</code></dd>
          <dt>容量</dt><dd>{active}/{a.capacity} 個 session</dd>
          <dt>擅長</dt><dd>{a.strengths.join("、")}</dd>
          <dt>子 agent</dt><dd>{a.subagents === "native" ? "CLI 原生支援" : "由 ORQY 另開 worker session"}</dd>
        </dl>
      )}
      {id === "checkpoint" && s.approvals.length > 0 && (
        <>
          <h3 className="oq-h3">核准紀錄</h3>
          <ul className="oq-tasklist">{s.approvals.map((x) => <li key={x.id}><button onClick={() => onSelect({ kind: "approval", id: x.id })}><StatusDot status={x.resolved === undefined ? "awaiting_approval" : "completed"} /><span className="oq-grow">{x.question}</span></button></li>)}</ul>
        </>
      )}
      <h3 className="oq-h3">這裡的貨箱</h3>
      {here.length ? (
        <ul className="oq-tasklist">{here.map((t) => <li key={t.id}><button onClick={() => onSelect({ kind: "task", id: t.id })}><StatusDot status={t.status} /><span className="oq-grow">{t.id} {t.title}</span></button></li>)}</ul>
      ) : <p className="oq-quiet">目前沒有。</p>}
    </>
  );
}

function TruckView({ s, k, onSelect }: { s: State; k: Transfer; onSelect: Pick }) {
  const cargo = k.cargo.map((id) => s.tasks.find((t) => t.id === id)).filter(Boolean) as Task[];
  return (
    <>
      <h2 className="oq-ins-title">{TRUCK_LABEL[k.kind]}</h2>
      <dl className="oq-dl">
        <dt>路線</dt><dd>{PLACE_LABEL[k.from]} 到 {PLACE_LABEL[k.to]}</dd>
        <dt>出發</dt><dd>{fmtClock(k.t0)}</dd>
      </dl>
      <p className="oq-note">車的位置只是示意。貨箱的狀態以事件為準，不會因為動畫播到哪裡而改變。</p>
      <h3 className="oq-h3">貨物</h3>
      {cargo.length ? <ul className="oq-tasklist">{cargo.map((t) => <li key={t.id}><button onClick={() => onSelect({ kind: "task", id: t.id })}><StatusDot status={t.status} /><span className="oq-grow">{t.id} {t.title}</span></button></li>)}</ul>
        : <p className="oq-quiet">{k.kind === "project" ? "整個專案的需求文件" : "空車"}</p>}
    </>
  );
}

function ApprovalView({ s, id, mock, onSelect }: { s: State; id: string; mock: Actions; onSelect: Pick }) {
  const a = s.approvals.find((x) => x.id === id)!;
  return (
    <>
      <div className="oq-ins-head"><span className="oq-cli">{a.id}</span>{a.resolved === undefined ? <span className="oq-chip blocked"><I.wait />等你決定</span> : <span className="oq-chip completed"><I.check />已決定</span>}</div>
      <h2 className="oq-ins-title">{a.question}</h2>
      <p>{a.detail}</p>
      {a.taskId && <p className="oq-quiet">相關任務：<button className="oq-link" onClick={() => onSelect({ kind: "task", id: a.taskId! })}>{a.taskId}</button></p>}
      {a.resolved === undefined ? (
        <div className="oq-choices">{a.options.map((o, i) => <button key={o} className={`oq-btn ${i === a.recommended ? "primary" : "secondary"}`} onClick={() => mock.resolveApproval(a.id, i)}>{o}{i === a.recommended ? "（建議）" : ""}</button>)}</div>
      ) : <p>你選了「{a.options[a.resolved]}」，{fmtClock(a.resolvedAt ?? 0)}。</p>}
    </>
  );
}
