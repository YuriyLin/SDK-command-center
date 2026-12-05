// Mock Event Generator（Demo Mode）。扮演「後端」：決定什麼時候發生什麼事，只透過事件告訴前端。
// 不呼叫任何 CLI、不讀寫檔案、不消耗額度。數字（token、成本、檔案）都是假的，畫面上會標示「模擬」。

import type { AgentId, Department, EventType, InterventionKind, InterventionResult, OrqyEvent, PlaceId } from "./model";
import { AGENTS, STATUS_LABEL } from "./model";
import type { Store } from "./store";

interface PlanTask {
  id: string;
  parent: string;
  title: string;
  department: Department;
  agent: AgentId;
  deps: string[];
  work: number;
  subagents?: string[];
  acceptance: string[];
  artifact: string;
  approval?: { at: number; question: string; detail: string; options: string[] };
  block?: { at: number; reason: string; for: number };
  failReview?: { reason: string; evidence: string[]; fix: string };
  output: string[];
  summary: string;
  evidence: string[];
  limits?: string[];
}

interface PlanFeature { id: string; title: string; department: Department }

const FEATURES: PlanFeature[] = [
  { id: "F-1", title: "研究與架構", department: "架構部" },
  { id: "F-2", title: "介面設計", department: "設計部" },
  { id: "F-3", title: "後端與 AI", department: "工程部" },
  { id: "F-4", title: "前端", department: "工程部" },
  { id: "F-5", title: "整合與交付", department: "整合部" },
];

const TASKS: PlanTask[] = [
  { id: "T-101", parent: "F-1", title: "調查論文管理與 AI 問答的現有方案", department: "研究部", agent: "hermes", deps: [], work: 6000,
    acceptance: ["比較至少 3 個方案", "附來源連結"], artifact: "research/landscape.md",
    output: ["搜尋 Zotero、Paperpile、Semantic Scholar API", "整理授權與 API 限制", "寫入 research/landscape.md"],
    summary: "比較 4 個方案，建議自建論文庫並串接 Semantic Scholar 取得中繼資料", evidence: ["research/landscape.md", "12 個來源連結"] },
  { id: "T-102", parent: "F-1", title: "系統架構、資料模型與 API 規格", department: "架構部", agent: "claude", deps: ["T-101"], work: 6500,
    acceptance: ["OpenAPI 規格", "資料表與關聯", "前後端共用契約"], artifact: "docs/architecture.md、api/openapi.yaml",
    output: ["讀取 research/landscape.md", "定義 users、papers、notes、qa_sessions 資料表", "產生 api/openapi.yaml（14 個端點）"],
    summary: "完成架構文件與 14 個 API 端點的規格，作為各工作站的共用契約", evidence: ["api/openapi.yaml", "docs/architecture.md"] },
  { id: "T-201", parent: "F-2", title: "設計系統與主要畫面", department: "設計部", agent: "antigravity", deps: ["T-102"], work: 7000,
    acceptance: ["登入、論文列表、問答 3 個畫面", "元件符合設計規範"], artifact: "design/screens.fig、ui/tokens.css",
    output: ["建立色彩與字體 token", "繪製登入、論文列表、問答畫面", "在瀏覽器驗證三種寬度"],
    summary: "完成 3 個主要畫面與設計 token，已在桌機、平板、手機寬度檢查", evidence: ["ui/tokens.css", "3 張畫面截圖"] },
  { id: "T-301", parent: "F-3", title: "資料庫與 API", department: "工程部", agent: "codex", deps: ["T-102"], work: 9000,
    subagents: ["API Worker", "Database Worker", "Authentication Worker"],
    acceptance: ["符合 openapi.yaml", "登入使用安全的密碼雜湊", "遷移可重複執行"], artifact: "server/、migrations/",
    output: ["建立 migrations/0001_init.sql", "實作 /auth/login、/auth/register", "實作 /papers CRUD 與上傳"],
    summary: "14 個端點全部實作，與 openapi.yaml 比對無差異", evidence: ["openapi diff：0 差異", "server/ 共 23 個檔案"] },
  { id: "T-302", parent: "F-3", title: "AI 問答整合", department: "工程部", agent: "opencode", deps: ["T-102"], work: 8000,
    subagents: ["Retrieval Worker", "Prompt Worker"],
    acceptance: ["可針對單篇論文提問", "回答附引用段落", "逾時與錯誤有處理"], artifact: "server/qa/",
    approval: { at: 0.4, question: "AI 問答要使用付費 API 嗎？", detail: "預估每月約 US$12（模擬數字）。也可以改用本機模型，但回答品質較低。", options: ["核准付費 API", "改用本機模型"] },
    failReview: { reason: "API 逾時沒有處理，2 個測試失敗", evidence: ["tests/qa/test_timeout.py 失敗", "tests/qa/test_empty_doc.py 失敗"], fix: "加入逾時重試與空文件檢查" },
    output: ["建立段落切分與向量索引", "實作 /qa/ask，回答附引用", "加入逾時重試"],
    summary: "問答可引用原文段落；逾時與空文件情況已處理", evidence: ["tests/qa：18 通過", "引用段落正確率 17/18（抽樣）"], limits: ["引用正確率以 18 題抽樣估計"] },
  { id: "T-303", parent: "F-3", title: "後端單元測試", department: "品質部", agent: "codex", deps: ["T-301"], work: 6500,
    subagents: ["Unit Test Worker", "Fixture Worker"],
    acceptance: ["核心端點覆蓋率 80% 以上"], artifact: "tests/",
    block: { at: 0.35, reason: "測試資料庫容器沒有啟動，等待重新啟動", for: 3500 },
    output: ["建立測試資料夾構", "撰寫 auth 與 papers 測試", "覆蓋率報告"],
    summary: "新增 64 個測試，全部通過，核心端點覆蓋率 86%", evidence: ["pytest：64 passed", "coverage：86%"] },
  { id: "T-401", parent: "F-4", title: "前端介面", department: "工程部", agent: "antigravity", deps: ["T-201", "T-301"], work: 7500,
    acceptance: ["3 個畫面可操作", "串接真實 API"], artifact: "web/",
    output: ["依 ui/tokens.css 建立元件", "串接 /auth、/papers、/qa", "瀏覽器端對端檢查"],
    summary: "3 個畫面可操作並串接 API，瀏覽器檢查通過", evidence: ["e2e：9 passed", "3 張畫面截圖"] },
  { id: "T-501", parent: "F-5", title: "整合與合併各工作樹", department: "整合部", agent: "claude", deps: ["T-201", "T-301", "T-302", "T-303", "T-401"], work: 6000,
    subagents: ["Merge Worker", "Smoke Test Worker"],
    acceptance: ["依依賴順序合併", "無衝突殘留", "整體測試通過"], artifact: "main 分支（模擬）",
    output: ["依序合併 5 個工作樹", "解決 2 個衝突（web/api.ts、server/routes.py）", "整體測試 91 passed"],
    summary: "5 個工作樹依序合併，解決 2 個衝突，整體測試 91 項通過", evidence: ["git log：5 個合併", "全部測試 91 passed"] },
];

const REVIEWER: Record<AgentId, AgentId> = { codex: "claude", claude: "codex", antigravity: "claude", hermes: "claude", opencode: "codex" };

export class MockGenerator {
  clock = 0;
  speed = 1;
  paused = true;
  running = false;
  private seq = 0;
  private timers: { at: number; fn: () => void }[] = [];
  private projectId = "";
  private progress: Record<string, number> = {};
  private plan: PlanTask[] = TASKS;

  constructor(private store: Store) {}

  reset() {
    this.clock = 0; this.paused = true; this.running = false; this.timers = []; this.progress = {};
    this.store.reset();
  }

  start(prompt: string) {
    this.reset();
    this.running = true;
    this.paused = false;
    this.projectId = `P-${Date.now().toString(36).slice(-5).toUpperCase()}`;
    const title = /論文|AI 問答|網站/.test(prompt) || prompt.length < 4 ? "論文管理與 AI 問答網站" : prompt.slice(0, 24);
    this.store.say("user", prompt);
    this.emit("project.created", {
      title, brief: prompt, goal: "可登入、管理論文並針對論文提問的網站",
      acceptance: ["登入、論文管理、AI 問答三項功能可用", "測試全部通過", "經過獨立審查"],
      scope: ["只修改這個專案的 repo", "不動正式資料庫", "付費 API 需要你核准"], budget_usd: 20, source: "mock",
    });
    this.after(1600, () => this.store.say("hq", "收到。我先整理需求與驗收條件，再拆解成任務。"));
    this.after(3400, () => this.decompose());
    this.store.notify();
  }

  setPaused(p: boolean) { this.paused = p; this.store.notify(); }
  setSpeed(v: number) { this.speed = v; this.store.notify(); }

  advance(realMs: number) {
    if (this.paused || !this.running) return;
    const target = this.clock + realMs * this.speed;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (!next || next.at > target) break;
      this.timers.shift();
      this.work(next.at);
      this.clock = next.at;
      this.store.tick(this.clock);
      next.fn();
    }
    this.work(target);
    this.clock = target;
    this.store.tick(target);
    this.store.notify();
  }

  resolveApproval(id: string, choice: number) {
    const a = this.store.s.approvals.find((x) => x.id === id);
    if (!a || a.resolved !== undefined) return;
    this.store.say("user", a.options[choice]);
    this.emit("approval.resolved", { approval_id: id, choice }, a.taskId);
    if (!a.taskId && choice === 1) {
      for (const t of this.plan) this.emit("task.cancelled", { reason: "使用者未核准計畫" }, t.id);
      this.store.say("hq", "好，計畫先保留，不會派工。想再試一次時，在下方輸入新的需求。");
      this.running = false;
    } else if (!a.taskId) {
      this.store.say("hq", "好，開始派工。研究與架構先跑，完成後設計與工程會平行進行。");
      this.after(2600, () => {
        for (const t of this.plan) this.emit("task.queued", { waiting_on: t.deps }, t.id);
        this.phase(2);
        this.schedule();
      });
    } else {
      const t = this.store.task(a.taskId);
      if (t) this.emit("task.started", { resumed: true, attempt: t.attempts }, t.id, t.sessionId);
    }
    this.store.notify();
  }

  /** 人工介入（示範）：跟真實模式一樣先記一個 intervention.recorded，再由「後端」（這裡是 generator）照做 */
  async intervene({ action, taskId, note = "" }: { action: InterventionKind; taskId: string; note?: string }): Promise<InterventionResult> {
    const t = this.store.task(taskId);
    const p = this.plan.find((x) => x.id === taskId);
    if (!t || !p || t.kind !== "subtask") return { ok: false, message: "找不到這個子任務" };
    const record = (step: string) => this.emit("intervention.recorded", { action, note, ok: true, steps: [{ step: `${step}（模擬）`, ok: true }], actor: "你", simulated: true }, taskId, t.sessionId);
    let msg = "";
    if (action === "stop") {
      if (t.accepted || t.status === "cancelled") return { ok: false, message: "這個子任務已經結束，不需要停止" };
      record("結束 worker session");
      this.emit("task.cancelled", { reason: note || "使用者停止" }, taskId);
      if (t.sessionId) this.emit("agent.stopped", { reason: "stopped_by_user" }, taskId, t.sessionId);
      msg = "已停止（模擬）。依賴它的子任務會停在任務倉庫，直到你重試它。";
    } else if (action === "retry") {
      if (t.accepted) return { ok: false, message: "已經通過驗收，不需要重試" };
      if (!["running", "blocked", "failed", "cancelled"].includes(t.status)) return { ok: false, message: `目前是「${STATUS_LABEL[t.status]}」，不能重試` };
      record("請總部重新派工");
      if (!t.sessionId || !t.agent) {
        this.emit("task.queued", { waiting_on: p.deps }, taskId);
        this.schedule();
      } else {
        this.emit("revision.requested", { instructions: note || "使用者要求重試" }, taskId);
        const session = t.sessionId;
        this.after(2600, () => { const cur = this.store.task(taskId); if (cur?.status === "revision") this.begin(p, session, cur.attempts + 1); });
      }
      msg = "已請總部重新派工（模擬）。";
    } else {
      if (!note.trim()) return { ok: false, message: "補充指示需要內容" };
      record("傳給 worker");
      this.after(600, () => { if (this.store.task(taskId)?.status === "running") this.emit("agent.output", { line: `收到補充指示：${note}` }, taskId, t.sessionId); });
      msg = "已傳給 worker（模擬）。";
    }
    this.store.notify();
    return { ok: true, message: msg };
  }

  /** 指令列：示範模式只認得幾個指令，其他的會說明 */
  command(text: string): string {
    const s = this.store.s;
    const q = text.trim();
    if (!s.project) { this.start(q); return ""; }
    if (/暫停|pause/i.test(q)) { this.setPaused(true); return "已暫停。"; }
    if (/繼續|resume/i.test(q)) { this.setPaused(false); return "繼續執行。"; }
    if (/重設|reset/i.test(q)) { this.reset(); return ""; }
    const agent = (Object.keys(AGENTS) as AgentId[]).find((a) => q.toLowerCase().includes(a) || q.includes(AGENTS[a].name));
    if (agent) {
      const here = s.tasks.filter((t) => t.agent === agent && ["dispatching", "running", "blocked", "awaiting_approval", "revision"].includes(t.status));
      return here.length ? `${AGENTS[agent].name} 現在處理：${here.map((t) => `${t.id} ${t.title}`).join("；")}` : `${AGENTS[agent].name} 目前沒有進行中的任務。`;
    }
    if (/進度|狀態|status|說明/i.test(q)) {
      const subs = s.tasks.filter((t) => t.kind === "subtask");
      const done = subs.filter((t) => t.accepted).length;
      const wait = s.approvals.filter((a) => a.resolved === undefined).length;
      return `已驗收 ${done}/${subs.length} 個子任務，目前在「${["", "需求分析", "研究與規劃", "設計與開發", "整合", "交叉審查", "修正", "交付"][s.project?.phase ?? 1]}」階段${wait ? `，有 ${wait} 件事等你決定` : ""}。`;
    }
    if (/重新執行|重跑|retry/i.test(q)) {
      const failed = s.tasks.filter((t) => t.status === "failed");
      return failed.length ? `示範模式：會把 ${failed.length} 個失敗任務重新排隊。` : "目前沒有失敗的任務。退回修正的任務會自動重跑。";
    }
    if (!this.running) { this.start(q); return ""; }
    return "示範模式只支援：進度、暫停、繼續、重設、某個 agent 在做什麼（例如「codex 在做什麼」）。接上真實後端後，指令會交給總管處理。";
  }

  // ---------- 流程 ----------
  private decompose() {
    for (const f of FEATURES) this.emit("task.created", { kind: "feature", title: f.title, department: f.department, parent_id: null }, f.id);
    for (const t of this.plan) {
      this.emit("task.created", {
        kind: "subtask", title: t.title, department: t.department, parent_id: t.parent, deps: t.deps,
        acceptance: t.acceptance, input: `${t.title}。可修改範圍：${t.artifact}。驗收：${t.acceptance.join("、")}`,
      }, t.id);
    }
    this.emit("task.decomposed", { features: FEATURES.length, subtasks: this.plan.length });
    this.store.say("hq", `我把需求拆成 ${FEATURES.length} 個功能、${this.plan.length} 個子任務，依相依關係分批派給工廠。開始前請確認計畫與預算。`,
      { list: this.plan.map((t) => `${t.id} ${t.title}（${AGENTS[t.agent].name}）`) });
    this.after(900, () => {
      const id = "A-1";
      this.emit("approval.requested", {
        approval_id: id, question: "確認計畫與預算後開始派工？", detail: "8 個子任務、預算上限 US$20（模擬）。付費 API 與合併到主分支前會再問你。",
        options: ["確認並開始", "先不要"], recommended: 0,
      });
      this.store.say("hq", "計畫需要你確認才會派工。", { approvalId: id });
    });
  }

  /** 調度：依賴完成、工廠有空位才派送 */
  private schedule() {
    const s = this.store.s;
    for (const p of this.plan) {
      const t = this.store.task(p.id);
      if (!t || t.status !== "queued") continue;
      if (!p.deps.every((d) => this.store.task(d)?.accepted)) continue;
      if (p.id === "T-501") { this.startIntegration(p); continue; }
      const busy = s.tasks.filter((x) => x.agent === p.agent && x.kind === "subtask" && ["dispatching", "running", "blocked", "awaiting_approval", "revision"].includes(x.status)).length;
      if (busy >= AGENTS[p.agent].capacity) continue;
      const session = `sess-${p.agent}-${p.id.slice(2)}`;
      if (["T-201", "T-301", "T-302"].includes(p.id)) this.phase(3);
      this.emit("task.assigned", { agent: p.agent, model: AGENTS[p.agent].model, from: "queue", to: p.agent,
        reason: `${t.department}，${AGENTS[p.agent].strengths.slice(0, 2).join("、")}` }, p.id, session);
      this.after(2800, () => this.begin(p, session, 1));
    }
  }

  private begin(p: PlanTask, session: string, attempt: number) {
    this.emit("agent.started", { place: p.agent }, p.id, session);
    this.emit("task.started", { attempt }, p.id, session);
    this.progress[p.id] = attempt > 1 ? 0.55 : 0;
    if (p.subagents && attempt === 1) {
      p.subagents.forEach((name, i) => this.after(500 + i * 450, () => this.emit("subagent.spawned", { subagent_id: `${p.id}-s${i + 1}`, name }, p.id, session)));
    }
    p.output.forEach((line, i) => this.after(900 + i * (p.work / (p.output.length + 1)), () => {
      if (this.store.task(p.id)?.status === "running") this.emit("agent.output", { line }, p.id, session);
    }));
  }

  /** 推進執行中任務（只有 generator 知道真實進度；前端只看事件） */
  private work(target: number) {
    const dt = target - this.clock;
    if (dt <= 0) return;
    for (const p of this.plan) {
      const t = this.store.task(p.id);
      if (!t || t.status !== "running") continue;
      const before = this.progress[p.id] ?? 0;
      const now = Math.min(1, before + dt / p.work);
      this.progress[p.id] = now;
      if (p.approval && t.attempts === 1 && before < p.approval.at && now >= p.approval.at && !this.store.s.approvals.some((a) => a.taskId === p.id)) {
        this.emit("task.blocked", { reason: p.approval.question, approval: true }, p.id, t.sessionId);
        this.emit("approval.requested", { approval_id: `A-${p.id}`, question: p.approval.question, detail: p.approval.detail, options: p.approval.options, recommended: 0 }, p.id, t.sessionId);
        this.store.say("hq", `${AGENTS[p.agent].name} 在「${p.title}」需要你決定：${p.approval.question}`, { approvalId: `A-${p.id}` });
        continue;
      }
      if (p.block && t.attempts === 1 && before < p.block.at && now >= p.block.at) {
        this.emit("task.blocked", { reason: p.block.reason }, p.id, t.sessionId);
        this.after(p.block.for, () => { if (this.store.task(p.id)?.status === "blocked") this.emit("task.started", { resumed: true, attempt: t.attempts }, p.id, t.sessionId); });
        continue;
      }
      // 子 agent 依進度陸續完成
      if (p.subagents && t.attempts === 1) {
        p.subagents.forEach((_, i) => {
          const at = (i + 1) / (p.subagents!.length + 0.6);
          if (before < at && now >= at) this.emit("subagent.completed", { subagent_id: `${p.id}-s${i + 1}` }, p.id, t.sessionId);
        });
      }
      if (now >= 1 && before < 1) this.finish(p);
    }
  }

  private finish(p: PlanTask) {
    const t = this.store.task(p.id)!;
    if (p.subagents) t.subagents.filter((s) => !s.done).forEach((s) => this.emit("subagent.completed", { subagent_id: s.id }, p.id, t.sessionId));
    const tokens = Math.round(p.work * 9 + p.title.length * 400);
    this.emit("task.completed", { tokens, cost: +(tokens / 1e6 * 6).toFixed(2), simulated: true }, p.id, t.sessionId);
    this.emit("artifact.created", { name: p.artifact }, p.id, t.sessionId);
    this.emit("agent.stopped", {}, p.id, t.sessionId);
    const from: PlaceId = p.id === "T-501" ? "assembly" : p.agent;
    const reviewer = REVIEWER[p.agent];
    if (p.id === "T-501") this.phase(5);
    this.emit("review.requested", { reviewer, from }, p.id, t.sessionId);
    this.after(2600 + 2200, () => this.review(p, reviewer));
    this.schedule();
  }

  private review(p: PlanTask, reviewer: AgentId) {
    const t = this.store.task(p.id)!;
    if (t.status !== "reviewing") return; // 送審後被你停止或重試了
    if (p.failReview && t.attempts === 1) {
      this.emit("review.failed", { reviewer, reason: p.failReview.reason, evidence: p.failReview.evidence }, p.id);
      this.after(1200, () => {
        this.emit("revision.requested", { instructions: p.failReview!.fix, max_attempts: 3 }, p.id);
        this.after(2600, () => { if (this.store.task(p.id)?.status === "revision") this.begin(p, t.sessionId!, 2); });
      });
      return;
    }
    this.emit("review.passed", { reviewer, summary: p.summary, evidence: p.evidence, limits: p.limits }, p.id);
    if (p.id === "T-501") { this.after(1500, () => this.deliver()); return; }
    this.after(800, () => {
      this.emit("artifact.transferred", { from: "qa", to: "assembly", artifact: p.artifact }, p.id);
      this.schedule();
    });
  }

  private startIntegration(p: PlanTask) {
    const session = "sess-claude-integration";
    this.phase(4);
    this.emit("task.assigned", { agent: p.agent, model: AGENTS[p.agent].model, from: "assembly", to: "assembly", reason: "整合部，由 Claude Code 依依賴順序合併" }, p.id, session);
    this.after(2400, () => {
      this.emit("agent.started", { place: "assembly" }, p.id, session);
      this.emit("task.started", { attempt: 1, place: "assembly" }, p.id, session);
      this.progress[p.id] = 0;
      p.subagents!.forEach((name, i) => this.after(400 + i * 400, () => this.emit("subagent.spawned", { subagent_id: `${p.id}-s${i + 1}`, name }, p.id, session)));
      p.output.forEach((line, i) => this.after(900 + i * 1600, () => this.emit("agent.output", { line }, p.id, session)));
    });
  }

  private deliver() {
    const s = this.store.s;
    const subs = s.tasks.filter((t) => t.kind === "subtask");
    const report = {
      features: ["登入與註冊", "論文上傳、列表與筆記", "針對單篇論文的 AI 問答（附引用段落）"],
      files: ["server/（23 個檔案）", "web/（31 個檔案）", "migrations/0001_init.sql", "api/openapi.yaml", "tests/（64 + 18 + 9 項）"],
      tests: "91 項全部通過，核心端點覆蓋率 86%",
      issues: ["引用正確率以 18 題抽樣估計", "Windows 上的測試資料庫需手動啟動"],
      contributions: subs.map((t) => `${AGENTS[t.agent!].name}：${t.title}${t.attempts > 1 ? `（修正 ${t.attempts - 1} 次）` : ""}`),
      next: ["補上論文全文搜尋", "加入使用量與成本監控"],
    };
    this.phase(7);
    this.emit("project.delivered", { report });
    const cost = subs.reduce((n, t) => n + (t.cost ?? 0), 0);
    this.store.say("hq", `全部完成，已交付。花費約 US$${cost.toFixed(2)}、${Math.round(this.clock / 1000)} 秒（皆為模擬數字）。`, {
      list: [...report.features.map((f) => `完成：${f}`), `測試：${report.tests}`, ...report.issues.map((i) => `已知問題：${i}`)],
    });
    this.running = false;
  }

  // ---------- 工具 ----------
  private phase(n: number) {
    if ((this.store.s.project?.phase ?? 0) < n) this.emit("project.phase_changed", { phase: n });
  }

  private emit(type: EventType, payload: Record<string, any>, taskId?: string, sessionId?: string) {
    const e: OrqyEvent = {
      event_id: `ev-${++this.seq}`, version: 1, type, timestamp: this.clock, project_id: this.projectId,
      task_id: taskId, session_id: sessionId, payload,
    };
    this.store.apply(e);
  }

  private after(ms: number, fn: () => void) { this.timers.push({ at: this.clock + ms, fn }); }
}

export const SAMPLE_PROMPTS = [
  "建立一個支援登入、論文管理與 AI 問答的網站",
];
