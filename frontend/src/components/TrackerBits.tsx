import { useState } from "react";
import type { Decision, Delegation, TrackedTask } from "../cc";
import { DELEGATION_LABEL, cc, harnessColor, harnessLabel } from "../cc";
import { CheckIcon } from "./Icons";

export function DecisionCard({ d, onDone, guard, compact }: {
  d: Decision; onDone: () => void; guard: <T>(p: Promise<T>) => Promise<T | undefined>; compact?: boolean;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const choose = async (i: number) => {
    setBusy(i);
    const r = await guard(cc.resolveDecision(d.id, i, note.trim()));
    setBusy(null);
    if (r) onDone();
  };
  return (
    <section className={`cc-decision ${compact ? "compact" : ""}`} aria-label="需要你決定">
      <div className="cc-decision-head">需要你決定</div>
      <div className="cc-decision-q">{d.question}</div>
      {d.context && <div className="cc-muted small">{d.context}</div>}
      <div className="cc-row wrap gap8">
        {d.options.map((o, i) => (
          <button key={i} className={`cc-btn ${i === (d.recommended ?? 0) ? "light" : "ghost"}`} disabled={busy !== null}
            onClick={() => choose(i)} title={i === d.recommended ? "總管建議的選項" : undefined}>
            {busy === i ? "送出中…" : o}{i === d.recommended && <span className="cc-rec">建議</span>}
          </button>
        ))}
        <button className="cc-btn text" onClick={() => setNoteOpen((v) => !v)}>{noteOpen ? "收起補充" : "加補充說明"}</button>
      </div>
      {noteOpen && (
        <textarea className="cc-input" rows={2} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="補充給總管的說明（選填，會跟你的選擇一起送出）" />
      )}
    </section>
  );
}

export function delegationTone(status: string): "ok" | "run" | "warn" | "bad" | "mute" {
  if (status === "done") return "ok";
  if (status === "running" || status === "queued") return "run";
  if (status === "needs_input" || status === "stuck") return "warn";
  if (status === "failed") return "bad";
  return "mute";
}

export function StatusGlyph({ tone }: { tone: "ok" | "run" | "warn" | "bad" | "mute" | "todo" }) {
  if (tone === "ok") return <span className="cc-glyph ok"><CheckIcon size={11} /></span>;
  if (tone === "run") return <span className="cc-glyph run" />;
  if (tone === "warn") return <span className="cc-glyph warn">!</span>;
  if (tone === "bad") return <span className="cc-glyph bad">×</span>;
  if (tone === "todo") return <span className="cc-glyph todo" />;
  return <span className="cc-glyph mute" />;
}

export function DelegationRow({ d, onOpen }: { d: Delegation; onOpen?: (sessionId: string) => void }) {
  const tone = delegationTone(d.status);
  return (
    <div className={`cc-plan-row ${tone === "run" ? "active" : ""}`}>
      <StatusGlyph tone={tone} />
      <div className="cc-grow">
        <div className="cc-clamp2">{d.brief}</div>
        <div className={`cc-sub ${tone === "run" ? "amber" : ""}`}>
          <span className="cc-dot" style={{ background: harnessColor(d.agent) }} />
          {d.role ? `${d.role} · ` : ""}{harnessLabel(d.agent)} · {DELEGATION_LABEL[d.status] ?? d.status}
        </div>
        {d.result && <div className="cc-result">{d.result}</div>}
      </div>
      {d.session_id && onOpen && (
        <button className="cc-link" onClick={() => onOpen(d.session_id!)}>{tone === "run" ? "即時查看" : "查看"}</button>
      )}
    </div>
  );
}

/** 對話中的「分派計畫」卡片：一筆追蹤任務的委派與里程碑進度 */
export function PlanCard({ t, onOpenSession, onOpenTask }: {
  t: TrackedTask; onOpenSession: (id: string) => void; onOpenTask: (id: string) => void;
}) {
  const total = t.delegations.length;
  const done = t.delegations.filter((d) => d.status === "done").length;
  return (
    <section className="cc-plan" aria-label="分派計畫">
      <div className="cc-plan-head">
        <button className="cc-link strong" onClick={() => onOpenTask(t.id)}>{t.title}</button>
        <span className="cc-muted">{total ? `${done} / ${total} 完成` : "尚未派工"}</span>
        {total > 0 && <span className="cc-bar"><span style={{ width: `${(done / total) * 100}%` }} /></span>}
      </div>
      {t.stage && <div className="cc-plan-stage">目前階段：{t.stage}{t.next_step ? ` · 下一步：${t.next_step}` : ""}</div>}
      {t.delegations.map((d) => <DelegationRow key={d.id} d={d} onOpen={onOpenSession} />)}
    </section>
  );
}
