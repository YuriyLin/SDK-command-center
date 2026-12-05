// 共用小元件：狀態標記、資料來源標記、事件描述、圖示
import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import type { OrqyEvent, TaskStatus } from "./model";
import { AGENTS, INTERVENTION_LABEL, PHASES, PLACE_LABEL, STATUS_LABEL } from "./model";
import type { InterventionKind } from "./model";
import type { AgentId, PlaceId } from "./model";

/** 11 種任務狀態歸成 6 種視覺色調（色調之外一定還有文字，不只靠顏色） */
export function tone(st: TaskStatus) {
  switch (st) {
    case "running": case "dispatching": return "running";
    case "blocked": case "awaiting_approval": return "blocked";
    case "reviewing": case "revision": return "review";
    case "completed": return "completed";
    case "failed": return "failed";
    case "cancelled": return "cancelled";
    default: return "queued";
  }
}

export function StatusChip({ status }: { status: TaskStatus }) {
  return <span className={`oq-chip ${tone(status)}`}><StatusGlyph status={status} />{STATUS_LABEL[status]}</span>;
}
export function StatusDot({ status }: { status: TaskStatus }) {
  return <span className={`oq-dot ${tone(status)}`} aria-hidden="true" />;
}
export function StatusGlyph({ status }: { status: TaskStatus }) {
  const p = { width: 11, height: 11, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 3, "aria-hidden": true as const };
  const t = tone(status);
  if (t === "completed") return <svg {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
  if (t === "failed" || t === "cancelled") return <svg {...p}><path d="M6 6l12 12M18 6 6 18" /></svg>;
  if (t === "blocked") return <svg {...p}><path d="M12 7v6M12 17h.01" /></svg>;
  if (t === "running") return <svg {...p}><path d="M12 3a9 9 0 1 1-9 9" /></svg>;
  if (t === "review") return <svg {...p} strokeWidth={2.4}><circle cx="11" cy="11" r="6" /><path d="m20 20-4.5-4.5" /></svg>;
  return <svg {...p} strokeWidth={2.4}><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></svg>;
}

/** 目前畫面的資料來源。Src kind="auto" 依目前模式標成「模擬」或「即時」；kind="mock" 永遠是模擬 */
export const SourceCtx = createContext<"mock" | "real">("mock");
export const useSource = () => useContext(SourceCtx);
/** 重播錄下來的真實事件：資料是真的，但不是「即時」 */
export const RecordedCtx = createContext(false);

/** 資料來源：模擬、真實、無法取得，三種一定要分得出來 */
export function Src({ kind }: { kind: "mock" | "real" | "unavailable" | "auto" }) {
  const ctx = useSource();
  const recorded = useContext(RecordedCtx);
  const k = kind === "auto" ? ctx : kind;
  const label = k === "mock" ? "模擬" : k === "real" ? (recorded ? "錄製" : "即時") : "無法取得";
  return <span className={`oq-src ${k}`}>{label}</span>;
}

export function Agent({ id }: { id: AgentId | null | undefined }) {
  if (!id) return <span className="oq-quiet">尚未指派</span>;
  return <span className="oq-agent"><i style={{ background: AGENTS[id].color }} />{AGENTS[id].name}</span>;
}

/** 事件 → 一句人看得懂的話 */
export function describe(e: OrqyEvent): { text: string; tone?: "ok" | "warn" | "bad" } {
  const p = e.payload, id = e.task_id ?? "";
  const ag = (a: string) => AGENTS[a as AgentId]?.name ?? a;
  switch (e.type) {
    case "project.created": return { text: `新需求進入園區：${p.title}` };
    case "project.phase_changed": return { text: `進入「${p.stage || PHASES[p.phase - 1]}」階段` };
    case "task.created": return { text: `建立${p.kind === "feature" ? "功能" : "子任務"} ${id}：${p.title}` };
    case "task.decomposed": return { text: `總部拆解完成：${p.features} 個功能、${p.subtasks} 個子任務` };
    case "task.queued": return { text: `${id} 進入任務倉庫${p.waiting_on?.length ? `，等待 ${p.waiting_on.join("、")}` : ""}` };
    case "task.assigned": return { text: `${id} 派給 ${ag(p.agent)}` };
    case "task.started": return { text: `${id} ${p.resumed ? "繼續執行" : `開始執行（第 ${p.attempt} 次）`}` };
    case "task.blocked": return { text: `${id} ${p.approval ? "等你核准" : "受阻"}：${p.reason}`, tone: "warn" };
    case "task.completed": return p.update ? { text: `${id} 補上回報：${p.result ?? ""}` } : { text: `${id} agent 回報完成，等待獨立驗收` };
    case "task.failed": return { text: `${id} 失敗：${p.reason}`, tone: "bad" };
    case "task.cancelled": return { text: `${id} 已取消`, tone: "warn" };
    case "agent.started": return { text: `session ${e.session_id} 啟動` };
    case "agent.stopped": return { text: p.reason === "delegation_finished" ? `session ${e.session_id} 回報完成，閒置中` : `session ${e.session_id} 結束` };
    case "agent.error": return { text: `session ${e.session_id} 錯誤：${p.message ?? p.summary ?? ""}${p.retrying ? "（重試中）" : ""}`, tone: "bad" };
    case "agent.output": return { text: `${id} › ${p.line}` };
    case "subagent.spawned": return { text: `${id} 建立子 agent：${p.name}` };
    case "subagent.completed": return { text: `${id} 子 agent 完成` };
    case "artifact.created": return { text: `${id} 產出 ${p.name}` };
    case "artifact.transferred": return { text: `${id} 成果送往${PLACE_LABEL[p.to as PlaceId]}` };
    case "review.requested": return { text: `${id} 送交 ${ag(p.reviewer)} 審查` };
    case "review.passed": return { text: `${id} 通過驗收：${p.summary}`, tone: "ok" };
    case "review.failed": return { text: `${id} 審查未通過：${p.reason}`, tone: "bad" };
    case "revision.requested": return { text: `${id} 退回修正：${p.instructions}`, tone: "warn" };
    case "approval.requested": return p.kind === "tool_permission"
      ? { text: `session ${e.session_id} 等工具核准：${p.question}`, tone: "warn" } : { text: `等你決定：${p.question}`, tone: "warn" };
    case "approval.resolved": return p.kind === "tool_permission"
      ? { text: `工具核准：${p.choice_label ?? p.decision ?? ""}`, tone: "ok" } : { text: `已決定 ${p.approval_id}`, tone: "ok" };
    case "project.delivered": return { text: "專案交付完成", tone: "ok" };
    case "milestone.recorded": return { text: `里程碑：${p.title}`, tone: p.check === "passed" ? "ok" : p.check === "failed" ? "bad" : undefined };
    case "intervention.recorded": return { text: `你介入 ${id}：${INTERVENTION_LABEL[p.action as InterventionKind] ?? p.action}${p.note ? `「${p.note}」` : ""}${p.ok ? "" : "（沒有送達）"}`, tone: p.ok ? "warn" : "bad" };
    case "system.connection": return p.connected ? { text: "與 Orchestrator 連線", tone: "ok" } : { text: `與 Orchestrator 斷線${p.error ? `：${p.error}` : ""}`, tone: "warn" };
  }
}

export function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="oq-sec">
      <header><h3>{title}</h3>{aside}</header>
      {children}
    </section>
  );
}

// ---------- 圖示 ----------
const ic = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
export const I = {
  command: () => <svg {...ic}><path d="M4 5h16v11H9l-5 4z" /></svg>,
  project: () => <svg {...ic}><rect x="3" y="7" width="18" height="13" rx="1.5" /><path d="M8 7V4h8v3M3 12h18" /></svg>,
  world: () => <svg {...ic}><path d="M3 9l9-5 9 5v10H3z" /><path d="M8 19v-6h8v6" /></svg>,
  agents: () => <svg {...ic}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><circle cx="17.5" cy="9" r="2.5" /><path d="M17 14.5c2.3.2 4 1.8 4.5 4.5" /></svg>,
  flow: () => <svg {...ic}><circle cx="5" cy="6" r="2" /><circle cx="5" cy="18" r="2" /><circle cx="19" cy="12" r="2" /><path d="M7 6h4l4 6M7 18h4l4-6" /></svg>,
  book: () => <svg {...ic}><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2z" /><path d="M4 19V5" /></svg>,
  history: () => <svg {...ic}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></svg>,
  settings: () => <svg {...ic}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>,
  play: () => <svg {...ic} width={14} height={14} strokeWidth={2}><path d="M7 5l12 7-12 7z" fill="currentColor" /></svg>,
  pause: () => <svg {...ic} width={14} height={14} strokeWidth={2.4}><path d="M8 5v14M16 5v14" /></svg>,
  back: () => <svg {...ic} width={14} height={14} strokeWidth={2}><path d="M15 6l-6 6 6 6" /></svg>,
  send: () => <svg {...ic} width={16} height={16} strokeWidth={2}><path d="M4 12l16-8-6 16-2.5-6.5z" /></svg>,
  chevron: ({ up }: { up?: boolean }) => <svg {...ic} width={14} height={14} strokeWidth={2}><path d={up ? "M6 15l6-6 6 6" : "M6 9l6 6 6-6"} /></svg>,
  check: () => <svg {...ic} width={14} height={14} strokeWidth={2.6}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>,
  cross: () => <svg {...ic} width={14} height={14} strokeWidth={2.6}><path d="M6 6l12 12M18 6 6 18" /></svg>,
  dot: () => <svg {...ic} width={14} height={14}><circle cx="12" cy="12" r="3.5" fill="currentColor" /></svg>,
  wait: () => <svg {...ic} width={14} height={14} strokeWidth={2.4}><path d="M12 7v6M12 17h.01" /></svg>,
};
