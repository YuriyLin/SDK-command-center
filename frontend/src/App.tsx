import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, clearToken, setToken } from "./api";
import type { AOProject, AOSession, AOStatus, Counts, LiveMsg, Team } from "./cc";
import { cc, connectLive } from "./cc";
import LegacyApp from "./legacy/LegacyApp";
import OrqyApp from "./orqy/OrqyApp";
import ChatPage from "./pages/ChatPage";
import TasksPage from "./pages/TasksPage";
import TeamPage from "./pages/TeamPage";

export type Route = { page: "chat"; session?: string } | { page: "tasks"; task?: string } | { page: "team" } | { page: "legacy" } | { page: "orqy" };

function parseHash(): Route {
  const [page, id] = location.hash.replace(/^#\/?/, "").split("/");
  if (page === "tasks") return { page: "tasks", task: id || undefined };
  if (page === "team") return { page: "team" };
  if (page === "legacy") return { page: "legacy" };
  if (page === "orqy") return { page: "orqy" };
  return { page: "chat", session: id || undefined };
}
export function go(r: Route) {
  const id = r.page === "chat" ? r.session : r.page === "tasks" ? r.task : undefined;
  location.hash = `#/${r.page}${id ? `/${id}` : ""}`;
}

export interface Shared {
  projects: AOProject[];
  project: AOProject | null;
  setProject: (id: string) => void;
  sessions: AOSession[];
  refreshSessions: () => void;
  status: AOStatus | null;
  live: boolean;
  team: Team | null;
  setTeam: (t: Team) => void;
  counts: Counts | null;
  trackerTick: number;
  aoTick: number;
  lastAoSession: string | null;
  toast: (msg: string) => void;
  guard: <T>(p: Promise<T>) => Promise<T | undefined>;
}

const PROJECT_KEY = "cc_project";

export default function App() {
  const [route, setRoute] = useState<Route>(parseHash);
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [projects, setProjects] = useState<AOProject[]>([]);
  const [projectId, setProjectId] = useState<string | null>(() => localStorage.getItem(PROJECT_KEY));
  const [sessions, setSessions] = useState<AOSession[]>([]);
  const [status, setStatus] = useState<AOStatus | null>(null);
  const [live, setLive] = useState(false);
  const [team, setTeam] = useState<Team | null>(null);
  const [counts, setCounts] = useState<Counts | null>(null);
  const [trackerTick, setTrackerTick] = useState(0);
  const [aoTick, setAoTick] = useState(0);
  const [lastAoSession, setLastAoSession] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const sessionsTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const toast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((t) => (t === msg ? null : t)), 6000);
  }, []);

  const guard = useCallback(async <T,>(p: Promise<T>): Promise<T | undefined> => {
    try {
      return await p;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { clearToken(); setAuthed(false); return; }
      toast(e instanceof Error ? e.message : String(e));
    }
  }, [toast]);

  // 第一次載入：驗證 token、讀團隊與引擎狀態
  const boot = useCallback(async () => {
    try {
      const [st, t] = await Promise.all([cc.status(), cc.team()]);
      setStatus(st); setTeam(t); setAuthed(true);
      if (st.daemon.ok) {
        const ps = await cc.projects();
        setProjects(ps);
        setProjectId((cur) => (cur && ps.some((p) => p.id === cur) ? cur : ps[0]?.id ?? null));
      }
      setCounts(await cc.counts());
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAuthed(false);
      else { setAuthed(true); toast(`連不到指揮中心後端：${e instanceof Error ? e.message : e}`); }
    }
  }, [toast]);
  useEffect(() => { boot(); }, [boot]);

  const project = projects.find((p) => p.id === projectId) ?? null;
  const setProject = useCallback((id: string) => { localStorage.setItem(PROJECT_KEY, id); setProjectId(id); }, []);

  const refreshSessions = useCallback(() => {
    if (!projectId) return;
    cc.sessions(projectId).then(setSessions).catch(() => { /* 引擎離線時忽略 */ });
  }, [projectId]);
  useEffect(() => { setSessions([]); refreshSessions(); }, [refreshSessions]);

  // 即時事件
  useEffect(() => {
    if (!authed) return;
    return connectLive((m: LiveMsg) => {
      if (m.kind === "ao_status") {
        setStatus((s) => (s ? { ...s, events: { connected: m.connected, error: m.error } } : s));
        if (m.connected) boot();
      } else if (m.kind === "ao_event") {
        setAoTick((n) => n + 1);
        if (m.event.sessionId) setLastAoSession(m.event.sessionId);
        if (m.event.type.startsWith("session_") || m.event.type.startsWith("pr_")) {
          clearTimeout(sessionsTimer.current);
          sessionsTimer.current = window.setTimeout(refreshSessions, 400);
        }
      } else {
        setTrackerTick((n) => n + 1);
      }
    }, setLive);
  }, [authed, refreshSessions, boot]);

  useEffect(() => {
    if (authed) cc.counts().then(setCounts).catch(() => {});
  }, [trackerTick, authed]);

  // 引擎離線時定期重試
  useEffect(() => {
    if (!authed || status?.daemon.ok) return;
    const t = window.setInterval(() => cc.status().then((st) => { setStatus(st); if (st.daemon.ok) boot(); }).catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [authed, status?.daemon.ok, boot]);

  if (route.page === "legacy") return <LegacyApp />;
  if (route.page === "orqy") return <OrqyApp />;
  if (authed === null) return <div className="cc-boot"><span className="cc-logo" />連線中…</div>;
  if (!authed) return <Login onDone={() => { setAuthed(null); boot(); }} />;

  const shared: Shared = {
    projects, project, setProject, sessions, refreshSessions, status, live, team, setTeam, counts,
    trackerTick, aoTick, lastAoSession, toast, guard,
  };

  return (
    <div className="cc-app">
      {route.page === "chat" && <ChatPage s={shared} sessionId={route.session} />}
      {route.page === "tasks" && <TasksPage s={shared} taskId={route.task} />}
      {route.page === "team" && <TeamPage s={shared} />}
      {toastMsg && <div className="cc-toast" role="alert" onClick={() => setToastMsg(null)}>{toastMsg}</div>}
    </div>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setToken(value.trim());
    try { await api.tasks(); onDone(); } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "Token 不對，請確認 .env 裡的 CC_TOKEN" : "連不到後端");
    }
  };
  return (
    <div className="cc-login">
      <form onSubmit={submit} className="cc-login-card">
        <div className="cc-brand"><span className="cc-logo" />指揮中心</div>
        <p>輸入 <code>.env</code> 裡的 <code>CC_TOKEN</code>。只會存在這台電腦的瀏覽器裡。</p>
        <input autoFocus type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="CC_TOKEN" aria-label="CC_TOKEN" />
        {error && <div className="cc-err">{error}</div>}
        <button className="cc-btn primary" disabled={!value.trim()}>進入</button>
      </form>
    </div>
  );
}
