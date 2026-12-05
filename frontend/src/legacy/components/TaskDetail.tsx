import { useEffect, useMemo, useRef, useState } from "react";
import type { Agent, Task, TaskEvent } from "../../api";
import { FINISHED, downloadFile } from "../../api";
import { PERMISSION_LABEL, STATUS_LABEL, agentColor, clock, duration, fmtValue, useNow } from "../../util";

interface Props {
  task: Task | null;
  allTasks: Task[];
  events: TaskEvent[] | undefined;
  agents: Agent[];
  onCancel: (id: string) => Promise<void>;
  onFollowUp: (id: string, prompt: string) => Promise<void>;
  onSelect: (id: string) => void;
  onError: (msg: string) => void;
}

type Block =
  | { kind: "message"; text: string; ts: number; streaming?: boolean }
  | { kind: "thought"; text: string; ts: number }
  | { kind: "tool"; name: string; input: unknown; output?: unknown; isError?: boolean; ts: number }
  | { kind: "file"; path: string; ts: number }
  | { kind: "log"; stream: string; text: string; ts: number }
  | { kind: "lifecycle"; text: string; ts: number; tone?: "ok" | "bad" };

/** 把原始事件整理成時間軸區塊：連續的文字片段合併、工具呼叫和結果配對 */
function toBlocks(events: TaskEvent[]): Block[] {
  const out: Block[] = [];
  for (const e of events) {
    const d = e.data;
    const last = out[out.length - 1];
    switch (e.type) {
      case "message_delta":
        if (last?.kind === "message" && last.streaming) last.text += d.text ?? "";
        else out.push({ kind: "message", text: d.text ?? "", ts: e.ts, streaming: true });
        break;
      case "message":
        out.push({ kind: "message", text: d.text ?? "", ts: e.ts });
        break;
      case "thought":
        out.push({ kind: "thought", text: fmtValue(d.text), ts: e.ts });
        break;
      case "tool_call":
        out.push({ kind: "tool", name: d.name ?? "工具", input: d.input, ts: e.ts });
        break;
      case "tool_result": {
        const open = [...out].reverse().find((b) => b.kind === "tool" && b.output === undefined) as
          | Extract<Block, { kind: "tool" }>
          | undefined;
        if (open) { open.output = d.output ?? ""; open.isError = d.is_error; }
        else out.push({ kind: "tool", name: "結果", input: undefined, output: d.output, isError: d.is_error, ts: e.ts });
        break;
      }
      case "file_change":
        out.push({ kind: "file", path: d.path, ts: e.ts });
        break;
      case "log":
        out.push({ kind: "log", stream: d.stream ?? "", text: fmtValue(d.text), ts: e.ts });
        break;
      case "started":
        out.push({ kind: "lifecycle", text: "開始執行", ts: e.ts });
        break;
      case "completed":
        out.push({ kind: "lifecycle", text: "完成", ts: e.ts, tone: "ok" });
        break;
      case "failed":
        out.push({ kind: "lifecycle", text: `失敗：${d.error ?? ""}`, ts: e.ts, tone: "bad" });
        break;
      case "cancelled":
        out.push({ kind: "lifecycle", text: "已取消", ts: e.ts, tone: "bad" });
        break;
      default:
        break;
    }
  }
  return out;
}

export default function TaskDetail({ task, allTasks, events, agents, onCancel, onFollowUp, onSelect, onError }: Props) {
  const [tab, setTab] = useState<"timeline" | "result" | "files">("timeline");
  const [showLogs, setShowLogs] = useState(false);
  const [follow, setFollow] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const timelineRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);

  const running = !!task && !FINISHED.includes(task.status);
  const now = useNow(running);
  const blocks = useMemo(() => toBlocks(events ?? []), [events]);
  const visible = showLogs ? blocks : blocks.filter((b) => b.kind !== "log");
  const artifacts = useMemo(() => {
    const m = new Map<string, { path: string; size: number; new: boolean }>();
    for (const e of events ?? []) if (e.type === "artifact") m.set(e.data.path, e.data as any);
    return [...m.values()];
  }, [events]);
  const agent = agents.find((a) => a.name === task?.agent);
  const children = useMemo(
    () => (task?.orchestrate ? allTasks.filter((t) => t.orchestrator_id === task.id).reverse() : []),
    [allTasks, task?.id, task?.orchestrate],
  );
  const labelOf = (name: string) => agents.find((a) => a.name === name)?.label ?? name;

  // 切換任務時回到時間軸；完成時自動切到結果
  useEffect(() => { setTab("timeline"); setFollow(""); stickToBottom.current = true; }, [task?.id]);
  const prevStatus = useRef(task?.status);
  useEffect(() => {
    if (task && prevStatus.current && !FINISHED.includes(prevStatus.current) && task.status === "completed" && task.result) {
      setTab("result");
    }
    prevStatus.current = task?.status;
  }, [task?.status, task?.result, task]);

  // 有新事件時自動捲到底（除非使用者往上捲了）
  useEffect(() => {
    const el = timelineRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [visible.length, tab]);

  if (!task) {
    return (
      <section className="panel detail empty-detail">
        <div className="empty">
          <div className="empty-mark">⌁</div>
          <p>點選一個任務，在這裡看即時進度和產出。</p>
        </div>
      </section>
    );
  }

  const canFollow = FINISHED.includes(task.status) && !!task.session_id && agent?.supports_resume;

  const doCancel = async () => { setBusy(true); try { await onCancel(task.id); } finally { setBusy(false); } };
  const doFollow = async () => {
    if (!follow.trim()) return;
    setBusy(true);
    try { await onFollowUp(task.id, follow.trim()); setFollow(""); } finally { setBusy(false); }
  };
  const copyResult = async () => {
    await navigator.clipboard.writeText(task.result ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section className="panel detail" style={{ "--c": agentColor(task.agent) } as React.CSSProperties}>
      <header className="detail-head">
        <div className="detail-title-row">
          <span className="agent-tag"><span className="dot" />{agent?.label ?? task.agent}</span>
          <span className={`status-badge s-${task.status}`}>
            {running && <span className="pulse" />}
            {STATUS_LABEL[task.status]}
          </span>
          <span className="spacer" />
          {running && <button className="ghost danger" disabled={busy} onClick={doCancel}>停止</button>}
        </div>
        <h3 className="detail-title">{task.title}</h3>
        <dl className="detail-meta">
          <div><dt>耗時</dt><dd>{duration(task.started_at, task.finished_at, now)}</dd></div>
          <div><dt>權限</dt><dd>{PERMISSION_LABEL[task.permission]?.label ?? task.permission}</dd></div>
          <div className="wide"><dt>資料夾</dt><dd className="mono" title={task.workdir}>{task.workdir}</dd></div>
          {task.session_id && <div className="wide"><dt>Session</dt><dd className="mono">{task.session_id}</dd></div>}
          {task.orchestrator_id && (
            <div><dt>總管</dt><dd><button className="link" onClick={() => onSelect(task.orchestrator_id!)}>回到總管任務</button></dd></div>
          )}
          {task.parent_id && (
            <div><dt>追問自</dt><dd><button className="link" onClick={() => onSelect(task.parent_id!)}>上一個任務</button></dd></div>
          )}
        </dl>
        {task.orchestrate && (
          <div className="children">
            <div className="children-head">子任務 <span className="count">{children.length}</span></div>
            {children.length === 0 ? (
              <p className="hint">{running ? "總管還沒派出子任務…" : "這次沒有派出子任務。"}</p>
            ) : (
              <ul>
                {children.map((c) => (
                  <li key={c.id}>
                    <button className="child-row" style={{ "--c": agentColor(c.agent) } as React.CSSProperties} onClick={() => onSelect(c.id)}>
                      <span className="agent-tag"><span className="dot" />{labelOf(c.agent)}</span>
                      <span className="child-title">{c.title}</span>
                      <span className={`status-badge s-${c.status}`}>
                        {!FINISHED.includes(c.status) && <span className="pulse" />}
                        {STATUS_LABEL[c.status]}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <details className="prompt-box">
          <summary>派工內容</summary>
          <pre>{task.prompt}</pre>
        </details>
      </header>

      <nav className="tabs">
        <button className={tab === "timeline" ? "on" : ""} onClick={() => setTab("timeline")}>進度</button>
        <button className={tab === "result" ? "on" : ""} onClick={() => setTab("result")}>
          結果{task.result ? "" : " —"}
        </button>
        <button className={tab === "files" ? "on" : ""} onClick={() => setTab("files")}>
          產出檔案 <span className="count">{artifacts.length}</span>
        </button>
        <span className="spacer" />
        {tab === "timeline" && (
          <label className="toggle">
            <input type="checkbox" checked={showLogs} onChange={(e) => setShowLogs(e.target.checked)} />
            原始紀錄
          </label>
        )}
      </nav>

      <div
        className="detail-body"
        ref={timelineRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {tab === "timeline" && (
          events === undefined ? <p className="hint pad">載入中…</p> :
          visible.length === 0 ? <p className="hint pad">{running ? "等待 agent 回應…" : "沒有事件"}</p> :
          <ol className="timeline">
            {visible.map((b, i) => <TimelineItem key={i} b={b} />)}
            {running && <li className="tl-item waiting"><span className="pulse" /> 執行中…</li>}
          </ol>
        )}

        {tab === "result" && (
          <div className="result">
            {task.error && <div className="error-box">{task.error}</div>}
            {task.result ? (
              <>
                <div className="result-actions">
                  <button className="ghost" onClick={copyResult}>{copied ? "已複製" : "複製"}</button>
                </div>
                <pre className="result-text">{task.result}</pre>
              </>
            ) : (
              <p className="hint pad">{running ? "任務完成後會在這裡顯示結果。" : "沒有文字結果。"}</p>
            )}
          </div>
        )}

        {tab === "files" && (
          artifacts.length === 0 ? (
            <p className="hint pad">{running ? "任務結束後會列出新增或修改的檔案。" : "這個任務沒有新增或修改檔案。"}</p>
          ) : (
            <ul className="file-list">
              {artifacts.map((a) => (
                <li key={a.path}>
                  <span className={`file-tag ${a.new ? "new" : "mod"}`}>{a.new ? "新增" : "修改"}</span>
                  <span className="mono file-path">{a.path}</span>
                  <span className="hint">{formatSize(a.size)}</span>
                  <button className="ghost" onClick={() => downloadFile(task.id, a.path, true).catch((e) => onError(e.message))}>開啟</button>
                  <button className="ghost" onClick={() => downloadFile(task.id, a.path).catch((e) => onError(e.message))}>下載</button>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      {canFollow && (
        <footer className="followup">
          <textarea
            className="prompt small"
            placeholder={`在同一個對話裡追問 ${agent?.label ?? ""}…`}
            value={follow}
            onChange={(e) => setFollow(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) doFollow(); }}
            rows={2}
          />
          <button className="primary" disabled={busy || !follow.trim()} onClick={doFollow}>追問</button>
        </footer>
      )}
    </section>
  );
}

function TimelineItem({ b }: { b: Block }) {
  const [open, setOpen] = useState(false);
  switch (b.kind) {
    case "message":
      return <li className="tl-item msg"><time>{clock(b.ts)}</time><div className="msg-text">{b.text}</div></li>;
    case "thought":
      return <li className="tl-item thought"><time>{clock(b.ts)}</time><div>💭 {b.text}</div></li>;
    case "tool":
      return (
        <li className={`tl-item tool ${b.isError ? "err" : ""}`}>
          <time>{clock(b.ts)}</time>
          <div className="tool-box">
            <button className="tool-head" onClick={() => setOpen(!open)}>
              <span className="tool-icon">{b.output === undefined ? "◌" : b.isError ? "✕" : "✓"}</span>
              <span className="mono">{b.name}</span>
              <span className="tool-preview mono">{oneLine(b.input)}</span>
              <span className="chev">{open ? "▾" : "▸"}</span>
            </button>
            {open && (
              <div className="tool-body">
                {b.input !== undefined && <><div className="tool-label">輸入</div><pre>{fmtValue(b.input)}</pre></>}
                {b.output !== undefined && <><div className="tool-label">輸出</div><pre>{fmtValue(b.output)}</pre></>}
              </div>
            )}
          </div>
        </li>
      );
    case "file":
      return <li className="tl-item file"><time>{clock(b.ts)}</time><div>📄 修改 <span className="mono">{b.path}</span></div></li>;
    case "log":
      return <li className={`tl-item log ${b.stream}`}><time>{clock(b.ts)}</time><pre>{b.text}</pre></li>;
    case "lifecycle":
      return <li className={`tl-item life ${b.tone ?? ""}`}><time>{clock(b.ts)}</time><div>{b.text}</div></li>;
  }
}

function oneLine(v: unknown): string {
  const s = fmtValue(v).replace(/\s+/g, " ");
  return s.length > 90 ? s.slice(0, 90) + "…" : s;
}

function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
