// 真實事件來源：連到後端的 /ws/orqy，把 ORQY 事件交給同一個 Store。
// 斷線後用最後的 seq 補齊；重新整理後從 seq 0 重播就能恢復狀態。畫面不依賴動畫是否播完。

import type { Actions, OrqyEvent } from "./model";
import type { Store } from "./store";

export type LiveStatus = "idle" | "connecting" | "syncing" | "live" | "offline" | "unavailable";

interface WireMsg { kind: "orqy_event" | "orqy_sync"; seq?: number; last_seq?: number; event?: OrqyEvent & { seq?: number } }

export class LiveSource {
  status: LiveStatus = "idle";
  lastSeq = 0;
  error: string | null = null;
  /** 第一個事件的時間；畫面用「相對時間」顯示，跟示範模式一致 */
  base: number | null = null;
  private ws: WebSocket | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private delay = 1000;
  private stopped = true;
  private onChange: () => void = () => {};

  constructor(private store: Store, private token: () => string, private makeUrl: (after: number, token: string) => string = defaultUrl) {}

  onStatus(fn: () => void) { this.onChange = fn; }

  /** 後端有沒有開、token 對不對：不通就不要讓使用者切到真實模式 */
  async probe(fetchFn: typeof fetch = fetch): Promise<boolean> {
    try {
      const r = await fetchFn("/api/orqy/events?limit=1", { headers: { "X-CC-Token": this.token() } });
      if (!r.ok) throw new Error(r.status === 401 ? "token 不正確" : `HTTP ${r.status}`);
      const ct = r.headers.get("content-type") ?? "";
      if (!ct.includes("json")) throw new Error("這個網址不是 ORQY 後端");
      this.error = null;
      return true;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      this.setStatus("unavailable");
      return false;
    }
  }

  start() {
    this.stopped = false;
    this.lastSeq = 0;
    this.base = null;
    this.delay = 1000;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ws?.close();
    this.ws = null;
    this.setStatus("idle");
  }

  /** 每個畫面更新時呼叫：把時鐘推到現在（相對於第一個事件） */
  advance(now = Date.now()) {
    if (this.base !== null && this.status !== "unavailable") this.store.tick(now - this.base);
  }

  private setStatus(s: LiveStatus) {
    if (this.status === s) return;
    this.status = s;
    this.onChange();
  }

  private connect() {
    if (this.stopped) return;
    this.setStatus(this.lastSeq ? "syncing" : "connecting");
    let ws: WebSocket;
    try { ws = new WebSocket(this.makeUrl(this.lastSeq, this.token())); } catch (e) { this.fail(e); return; }
    this.ws = ws;
    ws.onmessage = (m) => this.handle(JSON.parse(m.data as string) as WireMsg);
    ws.onclose = () => { if (this.ws === ws) this.fail(new Error("連線中斷")); };
    ws.onerror = () => { /* onclose 會接著處理 */ };
  }

  private fail(e: unknown) {
    this.ws = null;
    this.error = e instanceof Error ? e.message : String(e);
    this.setStatus("offline");
    if (this.stopped) return;
    this.timer = setTimeout(() => this.connect(), this.delay);
    this.delay = Math.min(this.delay * 2, 30000);
  }

  /** 收到一則訊息。公開出來是為了讓測試可以直接餵事件 */
  handle(m: WireMsg) {
    if (m.kind === "orqy_sync") {
      this.delay = 1000;
      this.setStatus("live");
      this.store.notify();
      return;
    }
    const ev = m.event;
    if (m.kind !== "orqy_event" || !ev || m.seq === undefined) return;
    if (m.seq <= this.lastSeq) return; // 已經套用過
    if (m.seq > this.lastSeq + 1 && this.lastSeq > 0) {
      // 中間漏了事件：關掉連線，從最後一個連續的 seq 重新補齊
      this.ws?.close();
      return;
    }
    this.lastSeq = m.seq;
    this.base ??= ev.timestamp;
    this.store.apply({ ...ev, timestamp: ev.timestamp - this.base });
    if (this.status === "live") this.store.notify();
  }
}

function defaultUrl(after: number, token: string) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}/ws/orqy?token=${encodeURIComponent(token)}&after=${after}`;
}

/** 真實模式的人工操作：核准、決定、介入都走後端 API，後端會把決定與介入送到 Orchestrator */
export function liveActions(token: () => string, projectId: () => string | undefined, fetchFn: typeof fetch = fetch): Actions {
  return {
    async intervene({ action, taskId, note = "" }) {
      const pid = projectId();
      if (!pid) return { ok: false, message: "目前沒有真實專案" };
      try {
        const r = await fetchFn("/api/orqy/intervene", {
          method: "POST", headers: { "Content-Type": "application/json", "X-CC-Token": token() },
          body: JSON.stringify({ action, project_id: pid, task_id: taskId, note }),
        });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) return { ok: false, message: `後端拒絕：${body.detail ?? `HTTP ${r.status}`}` };
        const steps: { step: string; ok: boolean; error?: string }[] = body.steps ?? [];
        const text = steps.map((x) => `${x.step}${x.ok ? "：已送出" : `：失敗（${x.error ?? "未知"}）`}`).join("；");
        return { ok: !!body.ok, message: body.ok ? `${text}。狀態會在 agent 回應後更新。` : `沒有完全送達：${text}` };
      } catch (e) {
        return { ok: false, message: `連不到後端：${e instanceof Error ? e.message : String(e)}` };
      }
    },
    resolveApproval(id: string, choice: number) {
      void fetchFn(`/api/tracker/decisions/${encodeURIComponent(id)}/resolve`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-CC-Token": token() },
        body: JSON.stringify({ choice, actor: "你" }),
      });
    },
  };
}

/** 後端事件紀錄裡的專案（追蹤頁的持久化清單） */
export interface RemoteProject {
  project_id: string; title: string; state: "running" | "delivered" | "failed"; created_at: number; last_at: number;
  events: number; subtasks: number; accepted: number;
}

export async function fetchProjects(token: () => string, fetchFn: typeof fetch = fetch): Promise<RemoteProject[]> {
  const r = await fetchFn("/api/orqy/projects", { headers: { "X-CC-Token": token() } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json()).projects ?? [];
}

/** 一個專案的全部事件（分頁讀完）。重播與「打開舊專案」都用這個 */
export async function fetchProjectEvents(token: () => string, projectId: string, fetchFn: typeof fetch = fetch): Promise<OrqyEvent[]> {
  const out: OrqyEvent[] = [];
  let after = 0;
  for (;;) {
    const r = await fetchFn(`/api/orqy/events?project_id=${encodeURIComponent(projectId)}&after=${after}&limit=5000`, { headers: { "X-CC-Token": token() } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = await r.json();
    const evs: (OrqyEvent & { seq: number })[] = body.events ?? [];
    out.push(...evs);
    if (evs.length < 5000) return out;
    after = evs[evs.length - 1].seq;
  }
}

/** AO 的對話紀錄（Agent Inspection 按需讀取，真實資料） */
export async function fetchConversation(token: () => string, sessionId: string, fetchFn: typeof fetch = fetch): Promise<{ role: string; text: string }[]> {
  const r = await fetchFn(`/api/ao/sessions/${encodeURIComponent(sessionId)}/conversation?limit=60`, { headers: { "X-CC-Token": token() } });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body.detail ?? `HTTP ${r.status}`);
  }
  const body = await r.json();
  const msgs: any[] = body.messages ?? [];
  return msgs.map((m) => ({ role: String(m.role ?? m.author ?? "?"), text: typeof m.text === "string" ? m.text : typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? m).slice(0, 2000) }));
}
