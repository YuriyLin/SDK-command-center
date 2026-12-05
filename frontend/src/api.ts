// 後端 API 的型別與呼叫函式

export type Permission = "read_only" | "edit" | "full";
export type TaskStatus = "queued" | "running" | "needs_input" | "completed" | "failed" | "cancelled";

export interface Task {
  id: string;
  agent: string;
  prompt: string;
  title: string;
  workdir: string;
  permission: Permission;
  mcp_servers: string[];
  session_id: string | null;
  parent_id: string | null;
  orchestrate: boolean;
  orchestrator_id: string | null;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
}

export type EventType =
  | "queued" | "started" | "session" | "message_delta" | "message" | "thought"
  | "tool_call" | "tool_result" | "file_change" | "artifact" | "needs_input"
  | "log" | "completed" | "failed" | "cancelled";

export interface TaskEvent {
  task_id: string;
  type: EventType;
  data: Record<string, any>;
  ts: number;
  seq: number | null;
}

export interface Agent {
  name: string;
  label: string;
  supports_resume: boolean;
  supports_mcp: boolean;
  supports_orchestrate: boolean;
  health: { ok: boolean; version?: string; path?: string; detail?: string };
}

export interface Script { name: string; description: string; command: string[] }
export interface McpServer { name: string; command: string; args: string[] }

export interface TaskCreate {
  agent: string;
  prompt: string;
  workdir?: string | null;
  permission: Permission;
  mcp_servers: string[];
  title?: string | null;
  orchestrate?: boolean;
}

export const FINISHED: TaskStatus[] = ["completed", "failed", "cancelled"];

const TOKEN_KEY = "cc_token";
export const getToken = () => localStorage.getItem(TOKEN_KEY) ?? "";
export const setToken = (t: string) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", "X-CC-Token": getToken(), ...(init.headers ?? {}) },
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const body = await res.json();
      msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail ?? body);
    } catch { /* 非 JSON */ }
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  agents: () => req<Agent[]>("/api/agents"),
  scripts: () => req<Script[]>("/api/scripts"),
  mcp: () => req<McpServer[]>("/api/mcp"),
  tasks: () => req<Task[]>("/api/tasks"),
  task: (id: string) => req<Task>(`/api/tasks/${id}`),
  events: (id: string, after = 0) => req<TaskEvent[]>(`/api/tasks/${id}/events?after=${after}`),
  create: (body: TaskCreate) => req<Task>("/api/tasks", { method: "POST", body: JSON.stringify(body) }),
  cancel: (id: string) => req<Task>(`/api/tasks/${id}/cancel`, { method: "POST" }),
  followUp: (id: string, prompt: string) =>
    req<Task>(`/api/tasks/${id}/followup`, { method: "POST", body: JSON.stringify({ prompt }) }),
  runScript: (name: string) => req<Task>(`/api/scripts/${encodeURIComponent(name)}/run`, { method: "POST" }),
};

/** 帶 token 下載任務產出檔案（瀏覽器的 <a href> 沒辦法加 header，所以用 fetch 轉成 blob） */
export async function downloadFile(taskId: string, path: string, open = false) {
  const res = await fetch(`/api/tasks/${taskId}/files/${path.split("/").map(encodeURIComponent).join("/")}`, {
    headers: { "X-CC-Token": getToken() },
  });
  if (!res.ok) throw new ApiError(res.status, "下載失敗");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  if (open) a.target = "_blank"; else a.download = path.split("/").pop() || "file";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** WebSocket：斷線自動重連（1s → 2s → 4s … 最多 15s） */
export function connectEvents(
  onEvent: (e: TaskEvent) => void,
  onStatus: (connected: boolean) => void,
): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 1000;
  let timer: number | undefined;

  const open = () => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(getToken())}`);
    ws.onopen = () => { delay = 1000; onStatus(true); };
    ws.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch { /* 忽略 */ } };
    ws.onclose = () => {
      onStatus(false);
      if (!stopped) timer = window.setTimeout(open, delay);
      delay = Math.min(delay * 2, 15000);
    };
  };
  open();
  return () => { stopped = true; clearTimeout(timer); ws?.close(); };
}
