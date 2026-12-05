import { useCallback, useEffect, useState } from "react";
import type { Shared } from "../App";
import { go } from "../App";
import type { TimelineEvent, TrackedTask, View } from "../cc";
import { DELEGATION_LABEL, STATE_LABEL, VIEW_LABEL, ago, cc, harnessColor, harnessLabel, when } from "../cc";
import { BackIcon, CheckIcon } from "../components/Icons";
import { DecisionCard, delegationTone } from "../components/TrackerBits";

const TABS: Exclude<View, "all">[] = ["running", "awaiting", "monitoring", "delegated", "done"];

export default function TasksPage({ s, taskId }: { s: Shared; taskId?: string }) {
  const [view, setView] = useState<View>("running");
  const [list, setList] = useState<TrackedTask[] | null>(null);
  const [task, setTask] = useState<TrackedTask | null>(null);

  const loadList = useCallback(() => { cc.tasks(view).then(setList).catch(() => setList([])); }, [view]);
  useEffect(() => { loadList(); }, [loadList, s.trackerTick]);

  // 預設打開第一個（優先等你決定的）
  useEffect(() => {
    if (!taskId && list?.length) go({ page: "tasks", task: list[0].id });
  }, [taskId, list]);

  const loadTask = useCallback(() => {
    if (!taskId) { setTask(null); return; }
    cc.task(taskId).then(setTask).catch(() => setTask(null));
  }, [taskId]);
  useEffect(() => { loadTask(); }, [loadTask, s.trackerTick]);

  return (
    <div className="cc-layout">
      <section className="cc-tasklist" aria-label="任務列表">
        <div className="cc-row gap8">
          <a href="#/chat" className="cc-back"><BackIcon />對話</a>
          <h1 className="cc-h1">任務</h1>
          <span className="cc-muted small" style={{ marginLeft: "auto" }}>跟聊天紀錄分開保存</span>
        </div>
        <div role="tablist" className="cc-tabs">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={view === t} className={view === t ? "on" : ""} onClick={() => setView(t)}>
              {VIEW_LABEL[t]}{" "}
              <span className={(t === "awaiting" || t === "running") && s.counts?.[t] ? "cc-amber" : ""}>{s.counts?.[t] ?? ""}</span>
            </button>
          ))}
          <button role="tab" aria-selected={view === "all"} className={view === "all" ? "on" : ""} onClick={() => setView("all")}>全部</button>
        </div>
        <div className="cc-cards">
          {list === null && <div className="cc-muted small">載入中…</div>}
          {list?.length === 0 && (
            <div className="cc-muted small pad">
              {view === "awaiting" ? "目前沒有需要你決定的事。" : "這裡還沒有任務。跟總管交代多步驟的工作時，它會自動建立任務並記錄里程碑。"}
            </div>
          )}
          {list?.map((t) => <TaskCard key={t.id} t={t} on={t.id === taskId} />)}
        </div>
      </section>

      {task ? <TaskDetail s={s} t={task} reload={() => { loadTask(); loadList(); }} /> : (
        <main className="cc-main cc-empty"><div className="cc-muted">選一個任務查看進度。</div></main>
      )}
      {task && <TaskSide t={task} s={s} reload={loadTask} />}
    </div>
  );
}

function stateBadge(t: TrackedTask) {
  if (t.views.includes("awaiting")) return { label: "等你決定", cls: "amber boxed" };
  if (t.state === "active") return { label: "執行中", cls: "gold" };
  if (t.state === "done") return { label: "已完成", cls: "ok" };
  if (t.state === "failed") return { label: "失敗", cls: "bad" };
  return { label: STATE_LABEL[t.state], cls: "" };
}

function TaskCard({ t, on }: { t: TrackedTask; on: boolean }) {
  const b = stateBadge(t);
  const total = t.delegations.length;
  const done = t.delegations.filter((d) => d.status === "done").length;
  const working = t.delegations.filter((d) => delegationTone(d.status) === "run").length;
  return (
    <a href={`#/tasks/${t.id}`} className={`cc-tcard ${on ? "on" : ""} ${b.cls.includes("amber") ? "attn" : ""}`}>
      <span className="cc-row gap8"><span className="cc-tcard-title">{t.title}</span><span className={`cc-badge ${b.cls}`}>{b.label}</span></span>
      <span className="cc-tcard-goal">{t.goal}</span>
      <span className="cc-row gap10 cc-muted small">
        {total > 0 && <span className="cc-bar grow"><span style={{ width: `${(done / total) * 100}%` }} /></span>}
        <span>
          {t.stage ? `${t.stage} · ` : ""}
          {working ? `${working} 個 agent 工作中 · ` : ""}
          {ago(t.updated_at)}更新
        </span>
      </span>
    </a>
  );
}

function TaskDetail({ s, t, reload }: { s: Shared; t: TrackedTask; reload: () => void }) {
  const pending = t.decisions.filter((d) => d.status === "pending");
  const [note, setNote] = useState("");
  const addNote = async () => {
    if (!note.trim()) return;
    if (await s.guard(cc.note(t.id, note.trim()))) { setNote(""); reload(); }
  };
  const timeline = (t.timeline ?? []).filter((e) => !["stage"].includes(e.type));
  return (
    <main className="cc-main cc-detail">
      <header className="cc-detail-head">
        <div className="cc-row gap10 wrap cc-muted small">
          <span className="cc-row gap6"><span className="cc-dot" style={{ background: harnessColor(s.team?.orchestrator.harness) }} />負責：{s.team?.orchestrator.name ?? "總管"}</span>
          <span>·</span><span>建立於 {when(t.created_at)}</span><span>·</span><span>最後更新 {when(t.updated_at)}</span>
          {t.orchestrator_session_id && <a className="cc-link" style={{ marginLeft: "auto" }} href={`#/chat/${t.orchestrator_session_id}`}>開啟相關對話 →</a>}
        </div>
        <h2 className="cc-title">{t.title}</h2>
        <div className="cc-grid2">
          <div className="cc-box"><div className="cc-label">目標</div>{t.goal}</div>
          <div className="cc-box"><div className="cc-label">完成條件</div>
            {t.done_criteria.length ? <ul className="cc-ul">{t.done_criteria.map((c, i) => <li key={i}>{c}</li>)}</ul> : <span className="cc-muted">未定義</span>}
          </div>
        </div>
        {(t.stage || t.next_step) && (
          <div className="cc-stage"><span className="cc-label">目前階段</span>{t.stage || "—"}{t.next_step && <><span className="cc-label">下一步</span>{t.next_step}</>}</div>
        )}
        {t.result_summary && <div className={`cc-box ${t.state === "done" ? "okbox" : "badbox"}`}><div className="cc-label">結果</div>{t.result_summary}</div>}
      </header>

      {pending.map((d) => <DecisionCard key={d.id} d={d} guard={s.guard} onDone={reload} />)}

      <section aria-label="進度時間軸">
        <h3 className="cc-h3">進度時間軸</h3>
        <ol className="cc-timeline">
          {timeline.map((e, i) => <TimelineItem key={e.seq} e={e} last={i === timeline.length - 1 && t.state !== "active"} />)}
          {t.state === "active" && (
            <li className="cc-tl next">
              <span className="cc-tl-rail"><span className="cc-tl-dot next" /></span>
              <div className="cc-tl-body"><span className="cc-amber strong">{t.next_step || "進行中"}</span>
                <span className="cc-muted small">{pending.length ? "等你決定" : t.delegations.some((d) => delegationTone(d.status) === "run") ? "agent 工作中" : ""}</span></div>
            </li>
          )}
        </ol>
        <div className="cc-row gap8 mt12">
          <input className="cc-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="加一則備註到時間軸"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) addNote(); }} />
          <button className="cc-btn ghost sm" onClick={addNote} disabled={!note.trim()}>加入</button>
          {["done", "failed", "cancelled"].includes(t.state) && (
            <button className="cc-btn ghost sm" onClick={async () => {
              const reason = window.prompt("為什麼要重新開啟？");
              if (reason && (await s.guard(cc.reopen(t.id, reason)))) reload();
            }}>重新開啟</button>
          )}
        </div>
      </section>
    </main>
  );
}

const TYPE_TEXT: Record<string, string> = {
  created: "建立任務", decision_requested: "請你決定", decision_resolved: "已決定", blocker_opened: "遇到阻礙",
  blocker_cleared: "阻礙解除", delegated: "委派", delegation_updated: "委派更新", state_changed: "狀態變更",
  completed: "任務完成", failed: "任務失敗", reopened: "重新開啟", note: "備註",
};

function tone(e: TimelineEvent): "ok" | "warn" | "bad" | "info" | "amber" {
  if (e.type === "milestone") return e.check === "passed" ? "ok" : e.check === "failed" ? "bad" : e.check === "partial" ? "warn" : "info";
  if (e.type === "completed" || e.type === "blocker_cleared" || e.type === "decision_resolved") return "ok";
  if (e.type === "failed" || e.type === "blocker_opened") return "bad";
  if (e.type === "decision_requested") return "amber";
  return "info";
}

const CHECK_LABEL: Record<string, string> = { passed: "已驗收", partial: "部分完成", failed: "未通過", unverified: "待驗證" };

function TimelineItem({ e, last }: { e: TimelineEvent; last: boolean }) {
  const tn = tone(e);
  return (
    <li className={`cc-tl ${e.type}`}>
      <span className="cc-tl-rail">
        <span className={`cc-tl-dot ${tn}`}>{tn === "ok" && <CheckIcon size={11} />}{tn === "bad" && "!"}</span>
        {!last && <span className="cc-tl-line" />}
      </span>
      <div className="cc-tl-body">
        <div className="cc-row gap10 wrap baseline">
          <span className="strong">{e.type === "milestone" ? e.title : `${TYPE_TEXT[e.type] ?? e.type}${e.title ? `：${e.title}` : ""}`}</span>
          {e.type === "milestone" && e.check && <span className={`cc-check ${e.check}`}>{CHECK_LABEL[e.check]}</span>}
          <span className="cc-muted small">{e.actor ? `${e.actor} · ` : ""}{when(e.ts)}</span>
        </div>
        {e.summary && <div className="cc-tl-sum">{e.summary}</div>}
        {e.findings && e.findings.length > 0 && <ul className="cc-ul small">{e.findings.map((f, i) => <li key={i}>{f}</li>)}</ul>}
        {e.limits && e.limits.length > 0 && <div className="cc-limit">限制：{e.limits.join("；")}</div>}
        {e.note && <div className="cc-muted small">補充：{e.note}</div>}
        {e.evidence && e.evidence.length > 0 && (
          <div className="cc-row gap6 wrap mt6">
            {e.evidence.map((x, i) => /^https?:\/\//.test(x)
              ? <a key={i} className="cc-tag" href={x} target="_blank" rel="noreferrer">{shortEvidence(x)}</a>
              : <span key={i} className="cc-tag" title={x}>{shortEvidence(x)}</span>)}
          </div>
        )}
      </div>
    </li>
  );
}

function shortEvidence(x: string) {
  if (/^https?:\/\//.test(x)) {
    const pr = /\/pull\/(\d+)/.exec(x);
    if (pr) return `PR #${pr[1]}`;
    try { return new URL(x).hostname; } catch { return x; }
  }
  return x.length > 48 ? `…${x.slice(-46)}` : x;
}

function TaskSide({ t, s, reload }: { t: TrackedTask; s: Shared; reload: () => void }) {
  const open = t.blockers.filter((b) => b.status === "open");
  return (
    <aside className="cc-taskside" aria-label="委派與阻礙">
      <section>
        <h3 className="cc-h3">已委派的工作</h3>
        {t.delegations.length === 0 && <div className="cc-muted small">還沒有委派。</div>}
        {t.delegations.map((d) => {
          const tn = delegationTone(d.status);
          return (
            <a key={d.id} className="cc-dlg" href={t.orchestrator_session_id ? `#/chat/${t.orchestrator_session_id}` : undefined} title={d.brief}>
              <span className="cc-dot" style={{ background: harnessColor(d.agent) }} />
              <span className="cc-grow cc-clamp1">{d.role ? `${d.role}：` : ""}{d.brief}</span>
              <span className={`small ${tn === "run" ? "cc-amber" : tn === "ok" ? "cc-ok" : tn === "warn" ? "cc-warn" : tn === "bad" ? "cc-bad" : "cc-muted"}`}>
                {DELEGATION_LABEL[d.status] ?? d.status}
              </span>
            </a>
          );
        })}
        {t.delegations.length > 0 && <div className="cc-muted small">{harnessSummary(t)}</div>}
      </section>
      <section>
        <h3 className="cc-h3">阻礙</h3>
        {open.length === 0 && <div className="cc-muted small">沒有。</div>}
        {open.map((b) => (
          <div key={b.id} className="cc-blocker">
            <div>{b.description}</div>
            {b.needs && <div className="small">需要：{b.needs}</div>}
            <button className="cc-link small" onClick={async () => {
              const r = window.prompt("怎麼解決的？（會記到時間軸）");
              if (r !== null && (await s.guard(cc.clearBlocker(b.id, r)))) reload();
            }}>標記為已解除</button>
          </div>
        ))}
      </section>
      {t.scope && (
        <section>
          <h3 className="cc-h3">工作範圍</h3>
          <div className="cc-muted small prewrap">{t.scope}</div>
        </section>
      )}
      <section className="mt-auto">
        <h3 className="cc-h3">紀錄</h3>
        <div className="cc-muted small">
          {t.timeline?.filter((e) => e.type === "milestone").length ?? 0} 個里程碑，{t.milestones_passed ?? 0} 個已驗收 ·
          任務編號 <span className="cc-mono">{t.id}</span>
        </div>
      </section>
    </aside>
  );
}

function harnessSummary(t: TrackedTask) {
  const by: Record<string, number> = {};
  for (const d of t.delegations) by[harnessLabel(d.agent)] = (by[harnessLabel(d.agent)] ?? 0) + 1;
  return Object.entries(by).map(([k, v]) => `${k} ×${v}`).join("、");
}
