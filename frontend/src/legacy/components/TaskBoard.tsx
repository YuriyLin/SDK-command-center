import { useMemo, useState } from "react";
import type { Agent, Task, TaskStatus } from "../../api";
import { FINISHED } from "../../api";
import { STATUS_LABEL, agentColor, duration, relTime, useNow } from "../../util";

interface Props {
  tasks: Task[];
  agents: Agent[];
  activity: Record<string, string>;
  selectedId: string | null;
  onSelect: (id: string) => void;
}

type Filter = "all" | "active" | "done" | "failed";
const FILTERS: { key: Filter; label: string; match: (s: TaskStatus) => boolean }[] = [
  { key: "all", label: "全部", match: () => true },
  { key: "active", label: "進行中", match: (s) => !FINISHED.includes(s) },
  { key: "done", label: "完成", match: (s) => s === "completed" },
  { key: "failed", label: "失敗／取消", match: (s) => s === "failed" || s === "cancelled" },
];

export default function TaskBoard({ tasks, agents, activity, selectedId, onSelect }: Props) {
  const [filter, setFilter] = useState<Filter>("all");
  const [agentFilter, setAgentFilter] = useState<string>("");
  const anyRunning = tasks.some((t) => !FINISHED.includes(t.status));
  const now = useNow(anyRunning);

  const labelOf = (name: string) => agents.find((a) => a.name === name)?.label ?? (name === "script" ? "腳本" : name);

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, active: 0, done: 0, failed: 0 };
    for (const t of tasks) for (const f of FILTERS) if (f.match(t.status)) c[f.key]++;
    return c;
  }, [tasks]);

  const shown = tasks.filter(
    (t) => FILTERS.find((f) => f.key === filter)!.match(t.status) && (!agentFilter || t.agent === agentFilter),
  );
  const agentNames = Array.from(new Set(tasks.map((t) => t.agent)));

  return (
    <section className="panel board">
      <div className="board-head">
        <h2 className="panel-title">任務</h2>
        <div className="filters">
          {FILTERS.map((f) => (
            <button key={f.key} className={filter === f.key ? "on" : ""} onClick={() => setFilter(f.key)}>
              {f.label} <span className="count">{counts[f.key]}</span>
            </button>
          ))}
        </div>
        {agentNames.length > 1 && (
          <select className="input small" value={agentFilter} onChange={(e) => setAgentFilter(e.target.value)}>
            <option value="">所有 agent</option>
            {agentNames.map((n) => <option key={n} value={n}>{labelOf(n)}</option>)}
          </select>
        )}
      </div>

      {shown.length === 0 ? (
        <div className="empty">
          {tasks.length === 0 ? (
            <>
              <div className="empty-mark">◎</div>
              <p>還沒有任務。從左邊選一個 agent、寫下要做的事，按「派工」。</p>
            </>
          ) : (
            <p>這個篩選條件下沒有任務。</p>
          )}
        </div>
      ) : (
        <ul className="task-list">
          {shown.map((t) => (
            <li key={t.id}>
              <button
                className={`task-card status-${t.status} ${selectedId === t.id ? "selected" : ""}`}
                style={{ "--c": agentColor(t.agent) } as React.CSSProperties}
                onClick={() => onSelect(t.id)}
              >
                <div className="task-top">
                  <span className="agent-tag"><span className="dot" />{labelOf(t.agent)}</span>
                  {t.orchestrate && <span className="followup-tag boss">總管</span>}
                  {t.orchestrator_id && <span className="followup-tag">子任務</span>}
                  {t.parent_id && <span className="followup-tag">追問</span>}
                  <span className={`status-badge s-${t.status}`}>
                    {t.status === "running" && <span className="pulse" />}
                    {STATUS_LABEL[t.status]}
                  </span>
                </div>
                <div className="task-title">{t.title}</div>
                <div className="task-activity mono">
                  {t.status === "failed"
                    ? (t.error ?? "失敗")
                    : FINISHED.includes(t.status)
                      ? (t.result?.trim().split("\n")[0].slice(0, 140) || activity[t.id] || "　")
                      : (activity[t.id] ?? "等待回應…")}
                </div>
                <div className="task-meta">
                  <span>{relTime(t.created_at, now)}</span>
                  <span>⏱ {duration(t.started_at, t.finished_at, now)}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
