import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Route, Shared } from "../App";
import { go } from "../App";
import type { AOActivity, AOConversation, AOMessage, AOSession, TrackedTask } from "../cc";
import { ago, cc, harnessColor, harnessLabel, sessionLive, sessionTitle } from "../cc";
import { BoltIcon, ChevronIcon, PlusIcon, SendIcon, StopIcon, TasksIcon, TeamIcon, ToolIcon } from "../components/Icons";
import Markdown from "../components/Markdown";
import { DecisionCard, PlanCard } from "../components/TrackerBits";
import WarRoom from "../components/WarRoom";

type Item = { type: "msg"; m: AOMessage } | { type: "acts"; acts: AOActivity[] };

function buildItems(conv: AOConversation | null): Item[] {
  if (!conv) return [];
  const all: ({ seq: number } & ({ m: AOMessage } | { a: AOActivity }))[] = [
    ...conv.messages.map((m) => ({ seq: m.sequence, m })),
    ...conv.activities.map((a) => ({ seq: a.sequence, a })),
  ].sort((x, y) => x.seq - y.seq);
  const items: Item[] = [];
  for (const x of all) {
    if ("m" in x) {
      if (!x.m.text?.trim() && !x.m.streaming) continue;
      items.push({ type: "msg", m: x.m });
    } else {
      const last = items[items.length - 1];
      if (last?.type === "acts") last.acts.push(x.a);
      else items.push({ type: "acts", acts: [x.a] });
    }
  }
  return items;
}

function turnRunning(conv: AOConversation | null): boolean {
  if (!conv) return false;
  if (conv.messages.some((m) => m.streaming)) return true;
  const last = conv.turns[conv.turns.length - 1];
  return !!last && !last.completedAt && !last.errorMessage && !["completed", "failed", "interrupted", "cancelled"].includes(last.state);
}

export default function ChatPage({ s, sessionId }: { s: Shared; sessionId?: string }) {
  const orchestrators = useMemo(
    () => s.sessions.filter((x) => x.kind === "orchestrator")
      .sort((a, b) => (b.lastInteractionAt || b.createdAt || "").localeCompare(a.lastInteractionAt || a.createdAt || "")),
    [s.sessions],
  );
  const workers = useMemo(() => s.sessions.filter((x) => x.kind !== "orchestrator"), [s.sessions]);
  const current = orchestrators.find((o) => o.id === sessionId) ?? null;

  // 沒指定對話時，自動打開最近一個仍在執行的總管
  useEffect(() => {
    if (!sessionId && orchestrators.length) {
      const active = orchestrators.find((o) => !o.isTerminated);
      if (active) go({ page: "chat", session: active.id });
    }
  }, [sessionId, orchestrators]);

  const [conv, setConv] = useState<AOConversation | null>(null);
  const [tracked, setTracked] = useState<TrackedTask[]>([]);
  const [inspect, setInspect] = useState<string | null>(null);

  const loadConv = useCallback(async () => {
    if (!sessionId) { setConv(null); return; }
    try { setConv(await cc.conversation(sessionId, { limit: 200 })); } catch { /* 輪詢失敗就下次再試 */ }
  }, [sessionId]);
  useEffect(() => { setConv(null); loadConv(); }, [loadConv]);

  const running = turnRunning(conv);
  useEffect(() => {
    if (!sessionId) return;
    const t = window.setInterval(loadConv, running ? 1500 : 6000);
    return () => clearInterval(t);
  }, [sessionId, running, loadConv]);
  useEffect(() => { if (s.lastAoSession === sessionId) loadConv(); }, [s.aoTick, s.lastAoSession, sessionId, loadConv]);

  const loadTracked = useCallback(async () => {
    if (!sessionId) { setTracked([]); return; }
    const all = await cc.tasks("all").catch(() => [] as TrackedTask[]);
    const mine = all.filter((t) => t.orchestrator_session_id === sessionId);
    const full = await Promise.all(mine.slice(0, 3).map((t) => cc.task(t.id).catch(() => t)));
    setTracked(full);
  }, [sessionId]);
  useEffect(() => { loadTracked(); }, [loadTracked, s.trackerTick]);

  const items = useMemo(() => buildItems(conv), [conv]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, conv?.latestSequence, tracked]);

  const [sending, setSending] = useState(false);
  const send = async (text: string) => {
    if (!s.project) return false;
    setSending(true);
    try {
      let sid = current && !current.isTerminated ? current.id : null;
      if (!sid) {
        const r = await s.guard(cc.chatStart(s.project.id, !!current?.isTerminated));
        if (!r) return false;
        sid = r.session.id;
        s.refreshSessions();
        go({ page: "chat", session: sid });
      }
      const ok = await s.guard(cc.chatSend(sid, text));
      stick.current = true;
      setTimeout(loadConv, 300);
      return !!ok;
    } finally { setSending(false); }
  };
  const newChat = async () => {
    if (!s.project) return;
    const r = await s.guard(cc.chatStart(s.project.id, true));
    if (r) { s.refreshSessions(); go({ page: "chat", session: r.session.id }); }
  };

  const daemonOk = s.status?.daemon.ok;
  const pending = tracked.flatMap((t) => t.decisions.filter((d) => d.status === "pending"));

  return (
    <div className="cc-layout">
      <Sidebar s={s} orchestrators={orchestrators} current={sessionId} onNew={newChat} />
      <main className="cc-main">
        <header className="cc-header">
          <h1>{current ? sessionTitle(current) : "新對話"}</h1>
          {s.project && <span className="cc-mono cc-muted">{s.project.path}</span>}
          <EngineBadge s={s} />
        </header>

        {!daemonOk ? <EngineOffline s={s} /> : !s.project ? <NoProject /> : (
          <>
            <div className="cc-thread" ref={scroller}
              onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
              <div className="cc-thread-inner">
                {!sessionId && <Welcome onPick={(t) => send(t)} team={s.team} />}
                {conv?.hasMoreBefore && <div className="cc-muted small center">（更早的訊息請到 Orchestrator 查看）</div>}
                {items.map((it, i) => it.type === "msg"
                  ? <Message key={it.m.id} m={it.m} harness={current?.harness} name={s.team?.orchestrator.name ?? "總管"} workers={workers} />
                  : <Activities key={`a${i}-${it.acts[0].id}`} acts={it.acts} live={running && i === items.length - 1} />)}
                {running && items[items.length - 1]?.type !== "acts" && <Typing />}
                {tracked.filter((t) => t.state !== "done").map((t) => (
                  <PlanCard key={t.id} t={t} onOpenSession={setInspect} onOpenTask={(id) => go({ page: "tasks", task: id } as Route)} />
                ))}
                {pending.map((d) => <DecisionCard key={d.id} d={d} guard={s.guard} onDone={() => { loadTracked(); setTimeout(loadConv, 500); }} />)}
              </div>
            </div>
            <Composer s={s} disabled={sending} running={running} onSend={send}
              onStop={() => sessionId && s.guard(cc.interrupt(sessionId)).then(loadConv)} />
          </>
        )}
      </main>
      <WarRoom s={s} orchestrator={current} workers={workers} conv={conv} inspect={inspect} setInspect={setInspect} />
    </div>
  );
}

function Sidebar({ s, orchestrators, current, onNew }: {
  s: Shared; orchestrators: AOSession[]; current?: string; onNew: () => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n" && e.shiftKey) { e.preventDefault(); onNew(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onNew]);
  const today = new Date().toDateString();
  const isToday = (o: AOSession) => new Date(o.lastInteractionAt || o.createdAt || 0).toDateString() === today;
  const groups: [string, AOSession[]][] = [["今天", orchestrators.filter(isToday)], ["更早", orchestrators.filter((o) => !isToday(o))]];
  const enabledRoles = s.team?.roles.filter((r) => r.enabled).length ?? 0;
  return (
    <nav className="cc-sidebar" aria-label="對話">
      <div className="cc-brand"><span className="cc-logo" />指揮中心</div>
      {s.projects.length > 1 && (
        <select className="cc-select" value={s.project?.id ?? ""} onChange={(e) => s.setProject(e.target.value)} aria-label="專案">
          {s.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      )}
      {s.projects.length === 1 && <div className="cc-project">{s.project?.name}</div>}
      <button className="cc-newchat" onClick={onNew} disabled={!s.project}>
        <PlusIcon />新對話<span className="cc-kbd">Ctrl ⇧ N</span>
      </button>
      <div className="cc-convs">
        {groups.map(([label, list]) => list.length > 0 && (
          <div key={label} className="cc-conv-group">
            <div className="cc-label">{label}</div>
            {list.map((o) => {
              const st = sessionLive(o);
              return (
                <a key={o.id} href={`#/chat/${o.id}`} className={`cc-conv ${current === o.id ? "on" : ""}`}>
                  <span className="cc-conv-title">{sessionTitle(o)}</span>
                  <span className={`cc-conv-sub ${st.live === "working" ? "amber" : st.live === "waiting" ? "warn" : ""}`}>
                    {st.live === "working" ? "● " : ""}{st.label} · {ago(o.lastInteractionAt || o.updatedAt || o.createdAt)}
                  </span>
                </a>
              );
            })}
          </div>
        ))}
        {orchestrators.length === 0 && s.project && <div className="cc-muted small pad">還沒有對話。直接在右邊輸入，總管就會開始工作。</div>}
      </div>
      <div className="cc-sidefoot">
        <a href="#/team" className="cc-navlink"><TeamIcon />團隊<span className="cc-navmeta">{enabledRoles} 個角色</span></a>
        <a href="#/tasks" className="cc-navlink"><TasksIcon />任務
          <span className={`cc-navmeta ${s.counts?.awaiting ? "amber" : ""}`}>
            {s.counts?.awaiting ? `${s.counts.awaiting} 待決定` : s.counts?.running ? `${s.counts.running} 執行中` : ""}
          </span>
        </a>
        <a href="#/legacy" className="cc-navlink"><BoltIcon />直接派工<span className="cc-navmeta">舊版</span></a>
      </div>
    </nav>
  );
}

function EngineBadge({ s }: { s: Shared }) {
  const ok = s.status?.daemon.ok && s.status.events.connected && s.live;
  const label = !s.status?.daemon.ok ? "引擎未啟動" : !s.live ? "後端重新連線中" : !s.status.events.connected ? "事件串流重連中" : "引擎已連線";
  return <span className="cc-engine"><span className={`cc-dot ${ok ? "ok" : "bad"}`} />{label}</span>;
}

function EngineOffline({ s }: { s: Shared }) {
  return (
    <div className="cc-empty">
      <div className="cc-empty-card">
        <h2>Orchestrator 引擎還沒啟動</h2>
        <p>指揮中心靠 Orchestrator.inc 來執行總管與 worker。請先開啟 Orchestrator 桌面版，或在 PowerShell 執行：</p>
        <pre className="cc-code">&amp; "$env:LOCALAPPDATA\Programs\agent-orchestrator\resources\daemon\ao.exe" daemon</pre>
        <p className="cc-muted small">啟動後這裡會自動連上。{s.status?.daemon.error && <><br />（{s.status.daemon.error}）</>}</p>
      </div>
    </div>
  );
}

function NoProject() {
  return (
    <div className="cc-empty"><div className="cc-empty-card">
      <h2>還沒有專案</h2>
      <p>在 Orchestrator 裡加入一個 Git repo 當專案（桌面版或 <code>ao project add &lt;路徑&gt;</code>），這裡就會出現。</p>
    </div></div>
  );
}

const SUGGESTIONS = [
  "幫我看一下這個專案的結構，列出三個最值得改善的地方",
  "找出測試沒有覆蓋到的重要功能，補上測試",
  "研究一下這個專案用到的套件有沒有需要升級的",
];

function Welcome({ onPick, team }: { onPick: (t: string) => void; team: Shared["team"] }) {
  return (
    <div className="cc-welcome">
      <div className="cc-avatar big">總</div>
      <h2>今天想完成什麼？</h2>
      <p className="cc-muted">你只要跟{team?.orchestrator.name ?? "總管"}說目標。它會拆解工作、派給合適的角色並行處理，把進度記在「任務」裡。</p>
      <div className="cc-suggest">
        {SUGGESTIONS.map((t) => <button key={t} className="cc-chip" onClick={() => onPick(t)}>{t}</button>)}
      </div>
    </div>
  );
}

function Message({ m, harness, name, workers }: { m: AOMessage; harness?: string; name: string; workers: AOSession[] }) {
  const isUser = m.role === "user" && (m.authoredByUser ?? true) && !m.senderSessionId;
  if (isUser) {
    if (m.text.startsWith("[決定]")) return <div className="cc-decided">{m.text}</div>;
    return <div className="cc-bubble">{m.text}</div>;
  }
  if (m.senderSessionId || (m.role === "user" && m.authoredByUser === false)) {
    const w = workers.find((x) => x.id === m.senderSessionId);
    return (
      <div className="cc-report">
        <span className="cc-report-who"><span className="cc-dot" style={{ background: harnessColor(w?.harness) }} />
          {m.senderDisplayName || (w ? sessionTitle(w) : "worker")} 回報</span>
        <Markdown text={m.text} />
      </div>
    );
  }
  if (m.role === "system") return <div className="cc-muted small center">{m.text}</div>;
  return (
    <div className="cc-turn">
      <span className="cc-avatar">總</span>
      <div className="cc-turn-body">
        <div className="cc-who">{name} · {harnessLabel(harness)}</div>
        <Markdown text={m.text} />
        {m.streaming && <span className="cc-caret" />}
      </div>
    </div>
  );
}

function Activities({ acts, live }: { acts: AOActivity[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const last = acts[acts.length - 1];
  return (
    <div className="cc-acts">
      <button className="cc-acts-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <ChevronIcon open={open} />
        {live ? <span className="cc-spin" /> : <ToolIcon />}
        <span>{acts.length} 個動作</span>
        {!open && <span className="cc-acts-last">{last.summary}</span>}
      </button>
      {open && (
        <ul className="cc-acts-list">
          {acts.map((a) => (
            <li key={a.id}><span className={`cc-act-st ${a.status}`} />{a.summary || a.activityKind}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Typing() {
  return <div className="cc-typing"><span /><span /><span /></div>;
}

function Composer({ s, disabled, running, onSend, onStop }: {
  s: Shared; disabled: boolean; running: boolean; onSend: (t: string) => Promise<boolean>; onStop: () => void;
}) {
  const [text, setText] = useState("");
  const [role, setRole] = useState("");
  const roles = s.team?.roles.filter((r) => r.enabled) ?? [];
  const submit = async () => {
    const body = text.trim();
    if (!body || disabled) return;
    const r = roles.find((x) => x.id === role);
    const msg = r ? `（請交給「${r.name}」處理）\n${body}` : body;
    if (await onSend(msg)) setText("");
  };
  const approval: Record<string, string> = {
    default: "每步需要核准", "accept-edits": "可改檔", auto: "自動", "bypass-permissions": "完全放行",
  };
  return (
    <div className="cc-composer-wrap">
      <div className="cc-composer">
        <label htmlFor="composer" className="cc-sr">給總管的訊息</label>
        <textarea id="composer" rows={2} value={text} placeholder="跟總管說你想完成什麼…（Enter 送出，Shift+Enter 換行）"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
        <div className="cc-row gap8 wrap">
          <select className="cc-pill" value={role} onChange={(e) => setRole(e.target.value)} aria-label="分派方式">
            <option value="">自動分派</option>
            {roles.map((r) => <option key={r.id} value={r.id}>指定：{r.name}</option>)}
          </select>
          <a className="cc-pill" href="#/team" title="在「團隊」頁調整總管的權限">
            權限：{approval[s.team?.orchestrator.approval ?? "default"] ?? s.team?.orchestrator.approval}
          </a>
          {running && <button className="cc-btn ghost sm" onClick={onStop}><StopIcon />停止這一輪</button>}
          <button className="cc-btn primary send" onClick={submit} disabled={disabled || !text.trim()}>
            {disabled ? "送出中…" : <>送出<SendIcon /></>}
          </button>
        </div>
      </div>
    </div>
  );
}
