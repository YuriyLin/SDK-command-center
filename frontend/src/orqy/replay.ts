// Workflow Replay：把一份事件從頭重建到任意一刻。
// 用獨立的 Store（不寫 localStorage），往回拖就從頭重建，所以「跳到第 i 個」一定等於「從頭依序套用到第 i 個」。

import type { OrqyEvent } from "./model";
import { Store } from "./store";

/** 播放時，兩個事件之間超過這個時間就壓縮掉（真實紀錄的空檔可能好幾個小時） */
export const MAX_GAP_MS = 3000;

export interface ReplaySource {
  id: string;
  label: string;
  /** real-recording：真實執行錄下來的；synthetic：測試用的合成資料；backend：後端事件紀錄 */
  kind: "real-recording" | "synthetic" | "backend" | "upload";
  note: string;
  events: OrqyEvent[];
}

/** 解析 NDJSON（/api/orqy/export 匯出的格式）。壞掉的行會被略過並回報 */
export function parseNdjson(text: string): { events: OrqyEvent[]; bad: number } {
  const events: OrqyEvent[] = [];
  let bad = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.event_id === "string" && typeof e.type === "string" && typeof e.timestamp === "number") events.push(e);
      else bad++;
    } catch { bad++; }
  }
  return { events, bad };
}

/** 依 seq（有的話）或時間排序；相對時間以第一個 project.created 為 0，沒有的話用第一個事件 */
export function normalize(events: OrqyEvent[]): OrqyEvent[] {
  const sorted = [...events].sort((a, b) => {
    const sa = (a as any).seq, sb = (b as any).seq;
    return sa !== undefined && sb !== undefined ? sa - sb : a.timestamp - b.timestamp;
  });
  const base = sorted.find((e) => e.type === "project.created")?.timestamp ?? sorted[0]?.timestamp ?? 0;
  return sorted.map((e) => ({ ...e, timestamp: e.timestamp - base }));
}

/** 前 n 個事件裡最晚的時間 */
export function horizon(events: OrqyEvent[], n: number) {
  let m = events[0]?.timestamp ?? 0;
  for (let i = 0; i < n; i++) m = Math.max(m, events[i].timestamp);
  return m;
}

export class Replayer {
  readonly store = new Store({ persist: false });
  readonly events: OrqyEvent[];
  /** 已套用到第幾個（0 = 什麼都還沒套用；n = 全部套用） */
  index = 0;
  /** 目前畫面的時間（播放時在兩個事件之間平滑前進） */
  clock = 0;
  playing = false;
  speed = 1;
  private listeners = new Set<() => void>();

  constructor(events: OrqyEvent[]) {
    this.events = normalize(events);
    this.clock = this.events[0]?.timestamp ?? 0;
  }

  get length() { return this.events.length; }
  get current(): OrqyEvent | undefined { return this.events[this.index - 1]; }
  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private notify() { for (const l of this.listeners) l(); this.store.notify(); }

  /** 跳到「已套用 i 個事件」的狀態 */
  seek(i: number) {
    const target = Math.max(0, Math.min(this.length, Math.round(i)));
    if (target < this.index) {
      this.store.reset();
      this.index = 0;
    }
    while (this.index < target) this.store.apply(this.events[this.index++]);
    this.clock = this.current?.timestamp ?? this.events[0]?.timestamp ?? 0;
    // 跳轉時不補播動畫：直接讓運送抵達，畫面就是那一刻的目標狀態。
    // 真實紀錄的時間不一定遞增（AO 事件比追蹤器事件早送到），所以用「目前為止最晚的時間」，結果才不會跟拖曳的路徑有關
    this.store.tick(horizon(this.events, this.index) + 60_000);
    this.store.s.clock = this.clock;
    this.notify();
  }

  step(delta: number) { this.playing = false; this.seek(this.index + delta); }

  setPlaying(v: boolean) {
    if (v && this.index >= this.length) this.seek(0);
    this.playing = v;
    this.notify();
  }

  setSpeed(v: number) { this.speed = v; this.notify(); }

  /** 每個畫面呼叫：時間前進，碰到下一個事件就套用。空檔超過 MAX_GAP_MS 會壓縮 */
  advance(realMs: number) {
    if (!this.playing) return;
    if (this.index >= this.length) { this.playing = false; this.notify(); return; }
    let next = this.events[this.index];
    if (next.timestamp - this.clock > MAX_GAP_MS) this.clock = next.timestamp - MAX_GAP_MS;
    this.clock += realMs * this.speed;
    while (next && next.timestamp <= this.clock) {
      this.store.apply(next);
      this.index++;
      next = this.events[this.index];
    }
    this.store.tick(this.clock);
    if (this.index >= this.length) this.playing = false;
    this.notify();
  }

  /** 里程碑等「值得跳過去看」的事件在第幾個 */
  marks(): { index: number; event: OrqyEvent }[] {
    const KEY = new Set(["project.created", "approval.requested", "task.failed", "agent.error", "review.passed", "review.failed",
      "milestone.recorded", "intervention.recorded", "project.delivered"]);
    return this.events.flatMap((e, i) => (KEY.has(e.type) ? [{ index: i + 1, event: e }] : []));
  }
}
