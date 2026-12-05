import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Agent, McpServer, Script, Task, TaskCreate, TaskEvent } from "../api";
import { ApiError, FINISHED, api, clearToken, connectEvents, getToken, setToken } from "../api";
import Dispatch from "./components/Dispatch";
import TaskBoard from "./components/TaskBoard";
import TaskDetail from "./components/TaskDetail";
import { agentColor, fmtValue } from "../util";

/** 從一個事件產生看板上「最新動態」那一行文字 */
function activityLine(e: TaskEvent): string | null {
  const d = e.data;
  switch (e.type) {
    case "message":
    case "message_delta":
      return (d.text ?? "").trim().split("\n").pop()?.slice(0, 140) || null;
    case "tool_call":
      return `▸ ${d.name ?? "工具"} ${fmtValue(d.input).replace(/\s+/g, " ").slice(0, 100)}`;
    case "thought":
      return `💭 ${fmtValue(d.text).replace(/\s+/g, " ").slice(0, 120)}`;
    case "file_change":
      return `📄 ${d.path}`;
    case "started":
      return "開始執行…";
    default:
      return null;
  }
}

export default function LegacyApp() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [scripts, setScripts] = useState<Script[]>([]);
  const [mcp, setMcp] = useState<McpServer[]>([]);
  const [tasks, setTasks] = useState<Record<string, Task>>({});
  const [events, setEvents] = useState<Record<string, TaskEvent[]>>({});
  const [activity, setActivity] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const loadedEvents = useRef<Set<string>>(new Set());
  const deltaBuf = useRef<Record<string, string>>({});

  const showError = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 6000);
  }, []);

  const guard = useCallback(
    async <T,>(p: Promise<T>): Promise<T | undefined> => {
      try {
        return await p;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) { clearToken(); setAuthed(false); return; }
        showError(e instanceof Error ? e.message : String(e));
      }
    },
    [showError],
  );

  const upsertTask = useCallback((t: Task) => setTasks((prev) => ({ ...prev, [t.id]: t })), []);

  const refreshAll = useCallback(async () => {
    const [a, s, m, ts] = await Promise.all([api.agents(), api.scripts(), api.mcp(), api.tasks()]);
    setAgents(a); setScripts(s); setMcp(m);
    setTasks(Object.fromEntries(ts.map((t) => [t.id, t])));
  }, []);

  // 第一次載入：測試 token
  useEffect(() => {
    refreshAll().then(() => setAuthed(true)).catch((e) => {
      if (e instanceof ApiError && e.status === 401) setAuthed(false);
      else { setAuthed(true); showError(`連不到後端：${e.message}`); }
    });
  }, [refreshAll, showError]);

  // 載入選取任務的完整事件
  const loadEvents = useCallback(async (id: string) => {
    const evs = await guard(api.events(id));
    if (!evs) return;
    loadedEvents.current.add(id);
    setEvents((prev) => {
      // 合併 WebSocket 先送到的事件
      const live = prev[id] ?? [];
      const seen = new Set(evs.map((e) => e.seq));
      return { ...prev, [id]: [...evs, ...live.filter((e) => !seen.has(e.seq))] };
    });
  }, [guard]);

  useEffect(() => { if (selectedId && !loadedEvents.current.has(selectedId)) loadEvents(selectedId); }, [selectedId, loadEvents]);

  // WebSocket 即時事件
  useEffect(() => {
    if (!authed) return;
    return connectEvents(
      (e) => {
        if (loadedEvents.current.has(e.task_id)) {
          setEvents((prev) => {
            const list = prev[e.task_id] ?? [];
            if (e.seq != null && list.some((x) => x.seq === e.seq)) return prev;
            return { ...prev, [e.task_id]: [...list, e] };
          });
        }
        // 看板最新動態：串流片段先累積成一行
        if (e.type === "message_delta") {
          const buf = (deltaBuf.current[e.task_id] ?? "") + (e.data.text ?? "");
          deltaBuf.current[e.task_id] = buf.slice(-400);
          const line = buf.trim().split("\n").pop()?.slice(-140);
          if (line) setActivity((p) => ({ ...p, [e.task_id]: line }));
        } else {
          if (e.type !== "log") deltaBuf.current[e.task_id] = "";
          const line = activityLine(e);
          if (line) setActivity((p) => ({ ...p, [e.task_id]: line }));
        }
        // 狀態變化時重新抓任務
        if (["queued", "started", "session", "completed", "failed", "cancelled"].includes(e.type)) {
          api.task(e.task_id).then(upsertTask).catch(() => {});
        }
      },
      (ok) => {
        setConnected(ok);
        if (ok) refreshAll().catch(() => {});
      },
    );
  }, [authed, upsertTask, refreshAll]);

  const sortedTasks = useMemo(() => Object.values(tasks).sort((a, b) => b.created_at - a.created_at), [tasks]);
  const selected = selectedId ? tasks[selectedId] ?? null : null;
  const runningCount = sortedTasks.filter((t) => !FINISHED.includes(t.status)).length;

  const dispatch = async (body: TaskCreate) => {
    const t = await guard(api.create(body));
    if (t) { upsertTask(t); setSelectedId(t.id); loadedEvents.current.add(t.id); }
  };
  const runScript = async (name: string) => {
    const t = await guard(api.runScript(name));
    if (t) { upsertTask(t); setSelectedId(t.id); loadedEvents.current.add(t.id); }
  };
  const cancel = async (id: string) => { const t = await guard(api.cancel(id)); if (t) upsertTask(t); };
  const followUp = async (id: string, prompt: string) => {
    const t = await guard(api.followUp(id, prompt));
    if (t) { upsertTask(t); setSelectedId(t.id); loadedEvents.current.add(t.id); }
  };

  if (authed === null) return <div className="boot">連線中…</div>;
  if (!authed) return <Login onDone={() => { setAuthed(null); refreshAll().then(() => setAuthed(true)).catch(() => setAuthed(false)); }} />;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" />
          <span className="brand-name">指揮中心</span>
          <span className="brand-sub">SDK Command Center</span>
        </div>
        <div className="fleet">
          {agents.map((a) => (
            <span
              key={a.name}
              className={`fleet-chip ${a.health.ok ? "ok" : "down"}`}
              style={{ "--c": agentColor(a.name) } as React.CSSProperties}
              title={a.health.ok ? `${a.health.version ?? ""}\n${a.health.path ?? ""}` : a.health.detail}
            >
              <span className="dot" />{a.label}
            </span>
          ))}
        </div>
        <div className="topbar-right">
          <span className="running-count">{runningCount > 0 ? `${runningCount} 個任務執行中` : "待命中"}</span>
          <span className={`conn ${connected ? "on" : ""}`} title={connected ? "即時連線中" : "重新連線中…"}>
            {connected ? "● 即時" : "○ 離線"}
          </span>
          <button className="ghost small" onClick={() => guard(refreshAll())}>重新整理</button>
        </div>
      </header>

      <main className="grid">
        <Dispatch agents={agents} scripts={scripts} mcp={mcp} onDispatch={dispatch} onRunScript={runScript} />
        <TaskBoard tasks={sortedTasks} agents={agents} activity={activity} selectedId={selectedId} onSelect={setSelectedId} />
        <TaskDetail
          task={selected}
          allTasks={sortedTasks}
          events={selectedId ? events[selectedId] : undefined}
          agents={agents}
          onCancel={cancel}
          onFollowUp={followUp}
          onSelect={setSelectedId}
          onError={showError}
        />
      </main>

      {toast && <div className="toast" role="alert" onClick={() => setToast(null)}>{toast}</div>}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState(getToken());
  return (
    <div className="login">
      <form
        className="login-card"
        onSubmit={(e) => { e.preventDefault(); setToken(value.trim()); onDone(); }}
      >
        <div className="brand"><span className="brand-mark" /><span className="brand-name">指揮中心</span></div>
        <p>請輸入 <code>.env</code> 裡的 <code>CC_TOKEN</code>。只會存在這個瀏覽器。</p>
        <input className="input mono" type="password" autoFocus value={value} onChange={(e) => setValue(e.target.value)} placeholder="CC_TOKEN" />
        <button className="primary" type="submit" disabled={!value.trim()}>進入</button>
      </form>
    </div>
  );
}
