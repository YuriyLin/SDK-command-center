import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Shared } from "../App";
import type { AOConversation, AOSession } from "../cc";
import { cc, harnessColor, harnessLabel, sessionLive, sessionTitle } from "../cc";

/** 右側「作戰室」：總管與 worker 的即時狀態、選取 worker 的即時輸出、額度 */
export default function WarRoom({ s, orchestrator, workers, conv, inspect, setInspect }: {
  s: Shared; orchestrator: AOSession | null; workers: AOSession[]; conv: AOConversation | null;
  inspect: string | null; setInspect: (id: string | null) => void;
}) {
  const [showEnded, setShowEnded] = useState(false);
  const sorted = useMemo(() => {
    const rank = (w: AOSession) => ({ working: 0, waiting: 1, idle: 2, failed: 3, done: 4, ended: 5 }[sessionLive(w).live]);
    return [...workers].sort((a, b) => rank(a) - rank(b) || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  }, [workers]);
  const live = sorted.filter((w) => !["ended", "done"].includes(sessionLive(w).live));
  const ended = sorted.filter((w) => ["ended", "done"].includes(sessionLive(w).live));
  const workingCount = sorted.filter((w) => sessionLive(w).live === "working").length + (orchestrator && sessionLive(orchestrator).live === "working" ? 1 : 0);
  const roleOf = (w: AOSession) => {
    const name = w.displayName || "";
    const r = s.team?.roles.find((x) => name.startsWith(`${x.name}：`) || name.startsWith(`${x.name}:`));
    return r?.name;
  };

  return (
    <aside className="cc-warroom" aria-label="作戰室">
      <div className="cc-row">
        <h2 className="cc-h2">作戰室</h2>
        {workingCount > 0 && <span className="cc-amber small" style={{ marginLeft: "auto" }}>● {workingCount} 個執行中</span>}
      </div>

      <div className="cc-tree">
        {orchestrator ? (
          <Node w={orchestrator} label={s.team?.orchestrator.name ?? "總管"} lead onClick={() => setInspect(null)} selected={!inspect} />
        ) : <div className="cc-muted small">開始對話後，總管會出現在這裡。</div>}
        {(live.length > 0 || ended.length > 0) && (
          <div className="cc-branch">
            {live.map((w) => (
              <Node key={w.id} w={w} label={roleOf(w) ?? harnessLabel(w.harness)} sub={sessionTitle(w)}
                selected={inspect === w.id} onClick={() => setInspect(inspect === w.id ? null : w.id)} />
            ))}
            {ended.length > 0 && (
              <button className="cc-link small" onClick={() => setShowEnded((v) => !v)}>
                {showEnded ? "收起" : `已結束的 worker（${ended.length}）`}
              </button>
            )}
            {showEnded && ended.slice(0, 20).map((w) => (
              <Node key={w.id} w={w} label={roleOf(w) ?? harnessLabel(w.harness)} sub={sessionTitle(w)} dim
                selected={inspect === w.id} onClick={() => setInspect(inspect === w.id ? null : w.id)} />
            ))}
          </div>
        )}
      </div>

      {inspect ? <Inspector id={inspect} s={s} w={workers.find((x) => x.id === inspect)} onClose={() => setInspect(null)} />
        : conv && <Tail conv={conv} title={`${s.team?.orchestrator.name ?? "總管"}的動作`} />}

      <Quota conv={conv} harness={orchestrator?.harness} />
    </aside>
  );
}

function Node({ w, label, sub, lead, dim, selected, onClick }: {
  w: AOSession; label: string; sub?: string; lead?: boolean; dim?: boolean; selected?: boolean; onClick: () => void;
}) {
  const st = sessionLive(w);
  return (
    <button className={`cc-node ${lead ? "lead" : ""} ${st.live} ${selected ? "sel" : ""} ${dim ? "dim" : ""}`} onClick={onClick}
      title={`${sessionTitle(w)}\n${w.branch ?? ""}`}>
      <span className="cc-dot" style={{ background: harnessColor(w.harness) }} />
      <span className="cc-node-main">
        <span className="cc-node-name">{label}<span className="cc-node-h">{harnessLabel(w.harness)}</span></span>
        {sub && sub !== label && <span className="cc-node-sub">{sub}</span>}
      </span>
      <span className={`cc-node-st ${st.live}`}>{st.label}</span>
    </button>
  );
}

function Tail({ conv, title }: { conv: AOConversation; title: string }) {
  const lines = useMemo(() => {
    const acts = conv.activities.slice(-14).map((a) => ({ seq: a.sequence, text: `${a.status === "failed" ? "✗" : a.status === "completed" ? "✓" : "◐"} ${a.summary || a.activityKind}` }));
    const msgs = conv.messages.filter((m) => m.role !== "user").slice(-3).map((m) => ({ seq: m.sequence, text: `› ${m.text.replace(/\s+/g, " ").slice(0, 160)}` }));
    return [...acts, ...msgs].sort((a, b) => a.seq - b.seq).slice(-16);
  }, [conv]);
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => { if (ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [lines]);
  return (
    <div className="cc-term">
      <div className="cc-term-head">{title}</div>
      <pre ref={ref}>{lines.length ? lines.map((l) => l.text).join("\n") : "（還沒有動作）"}</pre>
    </div>
  );
}

function Inspector({ id, s, w, onClose }: { id: string; s: Shared; w?: AOSession; onClose: () => void }) {
  const [conv, setConv] = useState<AOConversation | null>(null);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => cc.conversation(id, { limit: 60 }).then(setConv).catch(() => {}), [id]);
  useEffect(() => { setConv(null); load(); const t = window.setInterval(load, 3000); return () => clearInterval(t); }, [load]);
  const send = async () => {
    if (!msg.trim()) return;
    if (await s.guard(cc.sendTo(id, msg.trim()))) { setMsg(""); load(); }
  };
  return (
    <div className="cc-inspector">
      <div className="cc-row">
        <strong className="cc-clamp1">{w ? sessionTitle(w) : id}</strong>
        <button className="cc-link small" style={{ marginLeft: "auto" }} onClick={onClose}>關閉</button>
      </div>
      {w?.branch && <div className="cc-mono cc-muted small">{w.branch}</div>}
      {w?.prs?.map((p) => p.url && <a key={p.url} className="cc-link small" href={p.url} target="_blank" rel="noreferrer">PR #{p.number} {p.state ?? ""}</a>)}
      {conv ? <Tail conv={conv} title="即時輸出" /> : <div className="cc-muted small">載入中…</div>}
      <div className="cc-row gap8">
        <input className="cc-input" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="直接傳話給這個 worker"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) send(); }} />
        <button className="cc-btn ghost sm" onClick={send} disabled={!msg.trim()}>傳送</button>
      </div>
      <div className="cc-row gap8">
        <button className="cc-btn ghost sm" onClick={() => s.guard(cc.interrupt(id))}>中斷這一輪</button>
        <button className="cc-btn danger sm" onClick={() => { if (confirmKill()) s.guard(cc.kill(id)).then(s.refreshSessions); }}>結束 worker</button>
      </div>
    </div>
  );
}

function confirmKill() {
  return window.confirm("確定要結束這個 worker？它的 worktree 與分支會保留。");
}

function Quota({ conv, harness }: { conv: AOConversation | null; harness?: string }) {
  const rl = conv?.rateLimits;
  const ctx = conv?.usage?.contextWindow ? Math.round(((conv.usage.contextUsed ?? 0) / conv.usage.contextWindow) * 100) : null;
  if (!rl && ctx === null) return null;
  const bar = (label: string, pct: number, hint?: string) => (
    <div className="cc-quota" key={label}>
      <span>{label}</span>
      <span className="cc-bar"><span style={{ width: `${Math.min(100, pct)}%`, background: pct >= 90 ? "var(--cc-bad)" : undefined }} /></span>
      <span className={pct >= 90 ? "cc-bad" : "cc-muted"} title={hint}>{pct >= 100 ? "用完" : `${Math.round(pct)}%`}</span>
    </div>
  );
  return (
    <div className="cc-quotas">
      <div className="cc-label">額度 · {harnessLabel(harness)}</div>
      {rl?.primaryUsedPercent !== undefined && bar(rl.title || "目前時段", rl.primaryUsedPercent,
        rl.primaryResetsInSeconds ? `約 ${Math.ceil(rl.primaryResetsInSeconds / 60)} 分鐘後重置` : undefined)}
      {rl?.secondaryUsedPercent !== undefined && bar("本週", rl.secondaryUsedPercent)}
      {ctx !== null && bar("對話長度", ctx)}
    </div>
  );
}
