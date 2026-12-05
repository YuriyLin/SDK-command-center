// ORQY 的資料模型與事件格式。世界、任務圖、追蹤頁都只讀這裡定義的狀態。
// 規格：Task Hierarchy（parentId）與 Task Dependency DAG（deps）分開建模。

export type TaskStatus =
  | "planning" | "queued" | "dispatching" | "running" | "blocked" | "awaiting_approval"
  | "reviewing" | "revision" | "completed" | "failed" | "cancelled";

export type AgentId = "claude" | "codex" | "antigravity" | "hermes" | "opencode";
export type PlaceId = "entrance" | "hq" | "checkpoint" | "queue" | "qa" | "assembly" | "delivery" | AgentId;
export type Department = "研究部" | "架構部" | "設計部" | "工程部" | "品質部" | "整合部";
export type DataKind = "mock" | "real" | "unavailable";

/** 規格第 10 節的事件格式 */
export interface OrqyEvent {
  event_id: string;
  version: 1;
  type: EventType;
  timestamp: number; // 模擬毫秒
  project_id: string;
  task_id?: string;
  session_id?: string;
  payload: Record<string, any>;
}

export type EventType =
  | "project.created" | "project.phase_changed" | "project.delivered"
  | "task.created" | "task.decomposed" | "task.queued" | "task.assigned" | "task.started" | "task.blocked"
  | "task.completed" | "task.failed" | "task.cancelled"
  | "agent.started" | "agent.stopped" | "agent.output" | "agent.error"
  | "subagent.spawned" | "subagent.completed"
  | "artifact.created" | "artifact.transferred"
  | "review.requested" | "review.passed" | "review.failed" | "revision.requested"
  | "approval.requested" | "approval.resolved"
  | "milestone.recorded" | "intervention.recorded" | "system.connection";

export interface Subagent { id: string; name: string; done: boolean }

export interface Task {
  id: string;
  projectId: string;
  parentId: string | null;
  kind: "feature" | "subtask";
  title: string;
  department: Department;
  agent: AgentId | null;
  /** Role（職務）：同一個 Provider 可以在不同任務擔任不同 Role */
  role?: string;
  model?: string;
  sessionId?: string;
  deps: string[];
  acceptance: string[];
  input: string;
  status: TaskStatus;
  place: PlaceId | "road";
  attempts: number;
  subagents: Subagent[];
  reviewer?: AgentId;
  blockedReason?: string;
  failure?: string;
  /** agent 執行環境的錯誤（例如 provider 401），和審查失敗分開 */
  error?: string;
  artifacts: string[];
  logs: { at: number; text: string }[];
  tokens?: number; // 模擬值
  cost?: number; // 模擬值（USD）
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** 通過獨立驗收的時間 */
  acceptedAt?: number;
  /** 進入受阻／等核准的時間（瓶頸分析用） */
  blockedAt?: number;
  /** 這個子任務本身是審查（審查別人的委派），不是交付物；不算進進度分母 */
  reviewOf?: string[];
  accepted: boolean; // 通過獨立驗收（不是 agent 自己說完成）
}

export interface Approval {
  id: string;
  taskId?: string;
  question: string;
  detail: string;
  options: string[];
  recommended: number;
  resolved?: number;
  requestedAt: number;
  resolvedAt?: number;
}

/** 追蹤頁（像追蹤網購訂單）用的里程碑；只有有意義的事件才會成為里程碑 */
export interface Milestone {
  id: string;
  at: number;
  title: string;
  summary: string;
  who: string;
  check: "passed" | "failed" | "pending" | "info";
  evidence?: string[];
  limits?: string[];
  taskId?: string;
  /** 總管把里程碑綁定到哪些子任務（沒有綁定就是空的，不猜） */
  taskIds?: string[];
  /** 這是使用者的介入 */
  intervention?: boolean;
}

export interface Project {
  id: string;
  title: string;
  brief: string;
  goal: string;
  acceptance: string[];
  scope: string[];
  budgetUsd: number;
  phase: number; // 1–7
  revisions: number;
  createdAt: number;
  deliveredAt?: number;
  state: "planning" | "awaiting" | "running" | "delivered" | "interrupted";
  /** 事件來源：模擬（Mock Event Generator）或真實後端。兩者在畫面上要分得出來 */
  source: "mock" | "real";
  /** 真實專案沒有固定的 7 階段，由總管回報的階段名稱 */
  stage?: string;
  milestones: Milestone[];
  /** 委派明細（持久化時一起存，重新整理後仍可看到每個子任務最後的狀態） */
  rollup?: { id: string; title: string; agent: AgentId | null; status: TaskStatus; accepted: boolean; attempts: number }[];
  report?: { features: string[]; files: string[]; tests: string; issues: string[]; contributions: string[]; next: string[] };
}

/** 視覺物流：跟任務狀態分開。動畫播完與否不影響任務狀態 */
export interface Transfer {
  id: string;
  kind: "project" | "dispatch" | "review" | "revision" | "artifact" | "module" | "delivery";
  from: PlaceId;
  to: PlaceId;
  cargo: string[];
  t0: number;
  dur: number;
}

export interface Connection { connected: boolean | null; error?: string | null }

export type InterventionKind = "retry" | "stop" | "instruct";
export interface InterventionResult { ok: boolean; message: string }

/** 畫面上的人工操作。示範模式由 Mock 處理；真實模式送到後端；重播時沒有（不能介入過去） */
export interface Actions {
  resolveApproval(id: string, choice: number): void;
  intervene?(a: { action: InterventionKind; taskId: string; note?: string }): Promise<InterventionResult>;
}

export const INTERVENTION_LABEL: Record<InterventionKind, string> = { retry: "重試", stop: "停止", instruct: "補充指示" };

export interface ChatMsg {
  id: string;
  from: "user" | "hq";
  at: number;
  text: string;
  list?: string[];
  approvalId?: string;
}

export const AGENTS: Record<AgentId, { name: string; cli: string; color: string; capacity: number; model: string; strengths: string[]; subagents: "native" | "orqy" }> = {
  claude: { name: "Claude Code", cli: "claude", color: "#C08A6E", capacity: 2, model: "claude-opus", strengths: ["架構分析", "複雜程式理解", "規劃", "Code Review"], subagents: "native" },
  codex: { name: "Codex", cli: "codex", color: "#7E9F86", capacity: 2, model: "gpt-5-codex", strengths: ["功能開發", "除錯", "測試", "重構"], subagents: "native" },
  antigravity: { name: "Antigravity", cli: "agy", color: "#9A93B5", capacity: 1, model: "gemini", strengths: ["前端開發", "介面實作", "瀏覽器驗證"], subagents: "orqy" },
  hermes: { name: "Hermes", cli: "hermes", color: "#6E9FA4", capacity: 1, model: "hermes", strengths: ["資訊研究", "工具操作", "背景工作"], subagents: "orqy" },
  opencode: { name: "OpenCode", cli: "opencode", color: "#B9A46E", capacity: 1, model: "可自選", strengths: ["彈性模型", "程式開發", "補充實作"], subagents: "orqy" },
};
export const AGENT_IDS = Object.keys(AGENTS) as AgentId[];

export const STATUS_LABEL: Record<TaskStatus, string> = {
  planning: "規劃中", queued: "排隊中", dispatching: "派送中", running: "執行中", blocked: "受阻",
  awaiting_approval: "等你核准", reviewing: "審查中", revision: "退回修正", completed: "已完成",
  failed: "失敗", cancelled: "已取消",
};

export const PHASES = ["需求分析", "研究與規劃", "設計與開發", "整合", "交叉審查", "修正", "交付"];

export const PLACE_LABEL: Record<PlaceId, string> = {
  entrance: "園區入口", hq: "中央指揮總部", checkpoint: "檢查哨", queue: "任務倉庫", qa: "品質檢驗站",
  assembly: "組裝中心", delivery: "成品交付站",
  claude: "Claude Code 工廠", codex: "Codex 工廠", antigravity: "Antigravity 工廠", hermes: "Hermes 工廠", opencode: "OpenCode 工廠",
};
export const PLACE_ROLE: Record<PlaceId, string> = {
  entrance: "新需求從這裡進入園區", hq: "Master Orchestrator：理解需求、拆解任務、建立 DAG、協調部門",
  checkpoint: "人工核准關卡：計畫、預算與高風險操作要你確認", queue: "Task Queue：等待依賴的貨箱與可派送的貨箱分開堆放",
  qa: "由不同於實作者的 agent 審查、測試與驗收", assembly: "Integration：依依賴順序合併各工作樹的成果",
  delivery: "通過驗收的成品，統整後回報給你",
  claude: "Agent Provider 與執行環境", codex: "Agent Provider 與執行環境", antigravity: "Agent Provider 與執行環境",
  hermes: "Agent Provider 與執行環境", opencode: "Agent Provider 與執行環境",
};

/** 相對時間（距離專案開始）。真實紀錄裡會有比專案更早的事件（例如總管 session 先啟動），顯示成負的，不壓成 00:00 */
export function fmtClock(ms: number) {
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const body = h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return neg && s > 0 ? `−${body}` : body;
}
