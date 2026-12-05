"""持久化任務追蹤（參考 ChatGPT Dot 的 Activity View）。

每個長任務／多步驟任務是一筆 TrackedTask，底下有：
- 事件時間軸（只記有意義的里程碑，不記微小步驟）
- 待你決定的事項（decision）
- 阻塞（blocker）
- 委派出去的工作（delegation，通常對應一個 Orchestrator worker session）

規則（由程式強制，不只是靠提示詞）：
- 里程碑標成「通過（passed）」一定要附驗收證據，否則拒絕。
- 任務要標完成，必須附結果摘要與證據，而且沒有未解的阻塞、沒有待決定事項。
- 長專案用同一筆任務延續，不會因為對話結束而消失（跟聊天紀錄分開存）。

儲存與引擎無關：換掉 Orchestrator 也不影響。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from enum import Enum
from pathlib import Path
from typing import Any, Callable

from pydantic import BaseModel, Field


class TrackerError(ValueError):
    pass


class TaskState(str, Enum):
    active = "active"            # 執行中
    monitoring = "monitoring"    # 背景監看（例如等 CI、等長時間訓練）
    paused = "paused"
    done = "done"
    failed = "failed"
    cancelled = "cancelled"


CLOSED = {TaskState.done, TaskState.failed, TaskState.cancelled}


class Check(str, Enum):
    passed = "passed"          # 已驗收（必須有證據）
    partial = "partial"        # 部分完成
    failed = "failed"
    unverified = "unverified"  # 有結果但還沒驗證


VIEWS = ("running", "awaiting", "monitoring", "delegated", "done", "all")


class TaskIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    goal: str = Field(min_length=1)
    scope: str = ""
    done_criteria: list[str] = []
    stage: str = ""
    next_step: str = ""
    project_id: str | None = None
    orchestrator_session_id: str | None = None
    actor: str = "總管"


class TaskPatch(BaseModel):
    title: str | None = None
    goal: str | None = None
    scope: str | None = None
    done_criteria: list[str] | None = None
    stage: str | None = None
    next_step: str | None = None
    state: TaskState | None = None
    orchestrator_session_id: str | None = None
    actor: str = "總管"


class MilestoneIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    summary: str = Field(min_length=1, description="實際結果，不是「做了某事」")
    check: Check = Check.unverified
    evidence: list[str] = Field(default=[], description="驗收證據：測試輸出、指標、檔案、PR 連結…")
    findings: list[str] = []
    limits: list[str] = Field(default=[], description="限制、已知問題")
    actor: str = "總管"
    stage: str | None = None
    next_step: str | None = None
    delegation_ids: list[str] = Field(default=[], description="這個里程碑屬於哪些子任務（委派 id）")
    reviewer_delegation_id: str | None = Field(default=None, description="做獨立審查的委派 id（必須是另一個已完成的委派）")


class DecisionIn(BaseModel):
    question: str = Field(min_length=1)
    options: list[str] = Field(min_length=2, max_length=6)
    recommended: int | None = None
    context: str = ""
    actor: str = "總管"


class DecisionResolve(BaseModel):
    choice: int
    note: str = ""
    actor: str = "你"


class BlockerIn(BaseModel):
    description: str = Field(min_length=1)
    needs: str = Field(default="", description="要解除需要什麼／誰")
    actor: str = "總管"


class BlockerClear(BaseModel):
    resolution: str = ""
    actor: str = "總管"


class DelegationIn(BaseModel):
    agent: str = Field(min_length=1, description="agent／harness，例如 codex")
    role: str = ""
    brief: str = Field(min_length=1)
    session_id: str | None = None
    depends_on: list[str] = Field(default=[], description="要等哪些委派完成才能開始（同一個任務的委派 id）")
    actor: str = "總管"


class DelegationUpdate(BaseModel):
    status: str | None = None   # running / idle / done / failed / terminated
    result: str | None = None
    actor: str = "總管"


class CompleteIn(BaseModel):
    summary: str = Field(min_length=1)
    evidence: list[str] = []
    failed: bool = False
    actor: str = "總管"


SCHEMA = """
CREATE TABLE IF NOT EXISTS tt_tasks (
    id TEXT PRIMARY KEY, body TEXT NOT NULL, state TEXT NOT NULL,
    created_at REAL NOT NULL, updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS tt_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, type TEXT NOT NULL,
    body TEXT NOT NULL, ts REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tt_events_task ON tt_events(task_id, seq);
CREATE TABLE IF NOT EXISTS tt_items (
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL,
    session_id TEXT, body TEXT NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tt_items_task ON tt_items(task_id, kind);
CREATE INDEX IF NOT EXISTS idx_tt_items_session ON tt_items(session_id);
"""

OPEN_DELEGATION = {"queued", "running", "idle", "needs_input", "stuck"}
QUIET_DELEGATION = {"queued", "running", "idle"}  # 這些狀態切換不進時間軸


def _id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


class Tracker:
    """SQLite 儲存。on_change 會在每次變更後被呼叫（給 WebSocket 推播用）。"""

    def __init__(self, path: Path, on_change: Callable[[dict], None] | None = None):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript(SCHEMA)
        self._lock = threading.RLock()
        self.on_change = on_change

    # ---------- 內部 ----------
    def _emit(self, task_id: str, type_: str, body: dict) -> dict:
        now = time.time()
        with self._lock, self._db:
            cur = self._db.execute("INSERT INTO tt_events(task_id, type, body, ts) VALUES(?,?,?,?)",
                                   (task_id, type_, json.dumps(body, ensure_ascii=False), now))
            self._db.execute("UPDATE tt_tasks SET updated_at=? WHERE id=?", (now, task_id))
        event = {"seq": cur.lastrowid, "task_id": task_id, "type": type_, "ts": now, **body}
        if self.on_change:
            self.on_change({"kind": "tracker_event", "task_id": task_id, "event": event})
        return event

    def _task_row(self, task_id: str) -> dict:
        row = self._db.execute("SELECT * FROM tt_tasks WHERE id=?", (task_id,)).fetchone()
        if not row:
            raise TrackerError(f"找不到任務 {task_id}")
        return {**json.loads(row["body"]), "id": row["id"], "state": row["state"],
                "created_at": row["created_at"], "updated_at": row["updated_at"]}

    def _save_task(self, task: dict) -> None:
        body = {k: v for k, v in task.items() if k not in ("id", "state", "created_at", "updated_at")}
        with self._lock, self._db:
            self._db.execute("UPDATE tt_tasks SET body=?, state=?, updated_at=? WHERE id=?",
                             (json.dumps(body, ensure_ascii=False), task["state"], time.time(), task["id"]))

    def _items(self, task_id: str, kind: str) -> list[dict]:
        rows = self._db.execute("SELECT * FROM tt_items WHERE task_id=? AND kind=? ORDER BY created_at",
                                (task_id, kind)).fetchall()
        return [self._item(r) for r in rows]

    @staticmethod
    def _item(row: sqlite3.Row) -> dict:
        return {**json.loads(row["body"]), "id": row["id"], "task_id": row["task_id"], "status": row["status"],
                "session_id": row["session_id"], "created_at": row["created_at"], "updated_at": row["updated_at"]}

    def _get_item(self, item_id: str, kind: str) -> dict:
        row = self._db.execute("SELECT * FROM tt_items WHERE id=? AND kind=?", (item_id, kind)).fetchone()
        if not row:
            raise TrackerError(f"找不到 {kind} {item_id}")
        return self._item(row)

    def _put_item(self, item: dict, kind: str) -> dict:
        body = {k: v for k, v in item.items()
                if k not in ("id", "task_id", "status", "session_id", "created_at", "updated_at")}
        now = time.time()
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO tt_items(id, task_id, kind, status, session_id, body, created_at, updated_at) "
                "VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, "
                "session_id=excluded.session_id, body=excluded.body, updated_at=excluded.updated_at",
                (item["id"], item["task_id"], kind, item["status"], item.get("session_id"),
                 json.dumps(body, ensure_ascii=False), item.get("created_at", now), now))
        item.setdefault("created_at", now)
        item["updated_at"] = now
        return item

    def _require_open(self, task: dict) -> None:
        if TaskState(task["state"]) in CLOSED:
            raise TrackerError(f"任務 {task['id']} 已結束（{task['state']}），請重新開啟或建立新任務")

    # ---------- 任務 ----------
    def create_task(self, data: TaskIn) -> dict:
        now = time.time()
        task_id = _id("tt")
        body = data.model_dump(exclude={"actor"})
        with self._lock, self._db:
            self._db.execute("INSERT INTO tt_tasks(id, body, state, created_at, updated_at) VALUES(?,?,?,?,?)",
                             (task_id, json.dumps(body, ensure_ascii=False), TaskState.active.value, now, now))
        self._emit(task_id, "created", {"title": data.title, "summary": data.goal, "actor": data.actor,
                                        "goal": data.goal, "scope": data.scope,
                                        "done_criteria": data.done_criteria})
        return self.get_task(task_id)

    def update_task(self, task_id: str, patch: TaskPatch) -> dict:
        task = self._task_row(task_id)
        changes = patch.model_dump(exclude_unset=True, exclude={"actor"})
        if "state" in changes:
            new_state = TaskState(changes["state"])
            if new_state == TaskState.done:
                raise TrackerError("要標成完成請用 complete（需要結果摘要與證據）")
            if new_state != TaskState(task["state"]):
                self._emit(task_id, "state_changed",
                           {"title": f"狀態：{task['state']} → {new_state.value}", "actor": patch.actor,
                            "from": task["state"], "to": new_state.value})
            task["state"] = new_state.value
            changes.pop("state")
        if "stage" in changes and changes["stage"] != task.get("stage"):
            self._emit(task_id, "stage", {"title": f"進入階段：{changes['stage']}", "actor": patch.actor,
                                          "next_step": changes.get("next_step", task.get("next_step", ""))})
        task.update(changes)
        self._save_task(task)
        return self.get_task(task_id)

    def get_task(self, task_id: str, with_timeline: bool = True) -> dict:
        task = self._task_row(task_id)
        task["decisions"] = self._items(task_id, "decision")
        task["blockers"] = self._items(task_id, "blocker")
        task["delegations"] = self._items(task_id, "delegation")
        task["views"] = self._views(task)
        if with_timeline:
            rows = self._db.execute("SELECT * FROM tt_events WHERE task_id=? ORDER BY seq", (task_id,)).fetchall()
            task["timeline"] = [{"seq": r["seq"], "task_id": r["task_id"], "type": r["type"], "ts": r["ts"],
                                 **json.loads(r["body"])} for r in rows]
            task["milestones_passed"] = sum(1 for e in task["timeline"]
                                            if e["type"] == "milestone" and e.get("check") == "passed")
        return task

    @staticmethod
    def _views(task: dict) -> list[str]:
        state = TaskState(task["state"])
        views = []
        pending = any(d["status"] == "pending" for d in task["decisions"])
        if state in (TaskState.done,):
            views.append("done")
        if state not in CLOSED:
            if pending:
                views.append("awaiting")
            if state == TaskState.monitoring:
                views.append("monitoring")
            elif state == TaskState.active:
                views.append("running")
            if any(d["status"] in OPEN_DELEGATION for d in task["delegations"]):
                views.append("delegated")
        return views

    def list_tasks(self, view: str = "all", limit: int = 200) -> list[dict]:
        if view not in VIEWS:
            raise TrackerError(f"view 必須是 {VIEWS} 之一")
        rows = self._db.execute("SELECT id FROM tt_tasks ORDER BY updated_at DESC LIMIT ?", (limit,)).fetchall()
        out = []
        for r in rows:
            t = self.get_task(r["id"], with_timeline=False)
            last = self._db.execute("SELECT type, body, ts FROM tt_events WHERE task_id=? ORDER BY seq DESC LIMIT 1",
                                    (r["id"],)).fetchone()
            t["last_event"] = {"type": last["type"], "ts": last["ts"], **json.loads(last["body"])} if last else None
            if view == "all" or view in t["views"]:
                out.append(t)
        return out

    def counts(self) -> dict[str, int]:
        tasks = self.list_tasks("all", limit=1000)
        return {v: sum(1 for t in tasks if v in t["views"]) for v in VIEWS if v != "all"}

    def find_by_session(self, session_id: str) -> list[dict]:
        rows = self._db.execute("SELECT * FROM tt_items WHERE session_id=?", (session_id,)).fetchall()
        return [self._item(r) for r in rows]

    # ---------- 里程碑 ----------
    def add_milestone(self, task_id: str, m: MilestoneIn) -> dict:
        task = self._task_row(task_id)
        self._require_open(task)
        if m.check == Check.passed and not [e for e in m.evidence if e.strip()]:
            raise TrackerError("里程碑標成 passed（已驗收）必須附上證據（evidence）；還沒驗證請用 unverified")
        linked = [self._own_delegation(task_id, d) for d in dict.fromkeys(m.delegation_ids)]
        body = m.model_dump(exclude={"stage", "next_step"})
        if m.reviewer_delegation_id:
            if not linked:
                raise TrackerError("有審查者時必須用 delegation_ids 指出審查的是哪些子任務")
            rev = self._own_delegation(task_id, m.reviewer_delegation_id)
            if rev["id"] in {d["id"] for d in linked}:
                raise TrackerError("審查者不能審查自己的委派")
            if rev.get("session_id") and rev["session_id"] in {d.get("session_id") for d in linked}:
                raise TrackerError("審查者和被審查的委派是同一個 session，不算獨立審查")
            if rev["status"] != "done":
                raise TrackerError("審查者的委派還沒完成（status 不是 done），不能當驗收依據")
            if m.check not in (Check.passed, Check.failed):
                raise TrackerError("有審查者的里程碑，check 必須是 passed 或 failed")
            body["reviewer_agent"] = rev["agent"]
        body["delegation_agents"] = {d["id"]: d["agent"] for d in linked}
        event = self._emit(task_id, "milestone", body)
        if m.stage is not None or m.next_step is not None:
            if m.stage is not None:
                task["stage"] = m.stage
            if m.next_step is not None:
                task["next_step"] = m.next_step
            self._save_task(task)
        return event

    # ---------- 決策 ----------
    def request_decision(self, task_id: str, d: DecisionIn) -> dict:
        task = self._task_row(task_id)
        self._require_open(task)
        if d.recommended is not None and not 0 <= d.recommended < len(d.options):
            raise TrackerError("recommended 超出選項範圍")
        item = self._put_item({"id": _id("dec"), "task_id": task_id, "status": "pending",
                               **d.model_dump(exclude={"actor"})}, "decision")
        self._emit(task_id, "decision_requested", {"title": d.question, "decision_id": item["id"],
                                                   "options": d.options, "recommended": d.recommended,
                                                   "context": d.context, "actor": d.actor})
        return item

    def resolve_decision(self, decision_id: str, r: DecisionResolve) -> dict:
        item = self._get_item(decision_id, "decision")
        if item["status"] != "pending":
            raise TrackerError("這個決定已經做過了")
        if not 0 <= r.choice < len(item["options"]):
            raise TrackerError("choice 超出選項範圍")
        item.update(status="resolved", choice=r.choice, note=r.note, resolved_by=r.actor)
        self._put_item(item, "decision")
        self._emit(item["task_id"], "decision_resolved",
                   {"title": item["question"], "decision_id": decision_id, "summary": item["options"][r.choice],
                    "note": r.note, "actor": r.actor})
        return item

    # ---------- 阻塞 ----------
    def open_blocker(self, task_id: str, b: BlockerIn) -> dict:
        task = self._task_row(task_id)
        self._require_open(task)
        item = self._put_item({"id": _id("blk"), "task_id": task_id, "status": "open",
                               **b.model_dump(exclude={"actor"})}, "blocker")
        self._emit(task_id, "blocker_opened", {"title": b.description, "blocker_id": item["id"],
                                               "summary": b.needs, "actor": b.actor})
        return item

    def clear_blocker(self, blocker_id: str, c: BlockerClear) -> dict:
        item = self._get_item(blocker_id, "blocker")
        if item["status"] != "open":
            raise TrackerError("這個阻塞已經解除")
        item.update(status="cleared", resolution=c.resolution)
        self._put_item(item, "blocker")
        self._emit(item["task_id"], "blocker_cleared", {"title": item["description"], "blocker_id": blocker_id,
                                                        "summary": c.resolution, "actor": c.actor})
        return item

    # ---------- 委派 ----------
    def _own_delegation(self, task_id: str, delegation_id: str) -> dict:
        try:
            item = self._get_item(delegation_id, "delegation")
        except TrackerError:
            raise TrackerError(f"找不到委派 {delegation_id}") from None
        if item["task_id"] != task_id:
            raise TrackerError(f"委派 {delegation_id} 不屬於任務 {task_id}")
        return item

    def add_delegation(self, task_id: str, d: DelegationIn) -> dict:
        task = self._task_row(task_id)
        self._require_open(task)
        for dep in dict.fromkeys(d.depends_on):
            self._own_delegation(task_id, dep)
        item = self._put_item({"id": _id("dlg"), "task_id": task_id, "status": "running",
                               **d.model_dump(exclude={"actor"})}, "delegation")
        self._emit(task_id, "delegated", {"title": f"委派給 {d.role or d.agent}", "summary": d.brief,
                                          "delegation_id": item["id"], "agent": d.agent, "role": d.role,
                                          "session_id": d.session_id, "status": item["status"],
                                          "depends_on": list(dict.fromkeys(d.depends_on)), "actor": d.actor})
        return item

    def update_delegation(self, delegation_id: str, u: DelegationUpdate, quiet: bool = False) -> dict:
        item = self._get_item(delegation_id, "delegation")
        changed = False
        if u.status and u.status != item["status"]:
            item["status"] = u.status
            changed = True
        if u.result and u.result != item.get("result"):
            item["result"] = u.result
            changed = True
        if not changed:
            return item
        self._put_item(item, "delegation")
        # 只有結束（或有結果）才進時間軸，idle/running 來回切換不算里程碑
        if not quiet and (item["status"] not in QUIET_DELEGATION or u.result):
            self._emit(item["task_id"], "delegation_updated",
                       {"title": f"{item.get('role') or item['agent']}：{item['status']}",
                        "summary": item.get("result", ""), "delegation_id": delegation_id,
                        "agent": item["agent"], "role": item.get("role", ""), "status": item["status"],
                        "actor": u.actor})
        elif self.on_change:
            self.on_change({"kind": "tracker_item", "task_id": item["task_id"], "item": item})
        return item

    # ---------- 完成 ----------
    def complete(self, task_id: str, c: CompleteIn) -> dict:
        task = self._task_row(task_id)
        self._require_open(task)
        if not c.failed:
            if not [e for e in c.evidence if e.strip()]:
                raise TrackerError("沒有驗收證據不能標成完成；若結果未驗證，請先記一個 unverified 里程碑並繼續驗證")
            open_blockers = [b for b in self._items(task_id, "blocker") if b["status"] == "open"]
            if open_blockers:
                raise TrackerError(f"還有 {len(open_blockers)} 個阻塞沒解除")
            pending = [d for d in self._items(task_id, "decision") if d["status"] == "pending"]
            if pending:
                raise TrackerError(f"還有 {len(pending)} 個待你決定的事項")
        task["state"] = (TaskState.failed if c.failed else TaskState.done).value
        task["result_summary"] = c.summary
        self._save_task(task)
        self._emit(task_id, "failed" if c.failed else "completed",
                   {"title": "任務失敗" if c.failed else "任務完成", "summary": c.summary,
                    "evidence": c.evidence, "actor": c.actor,
                    "check": "failed" if c.failed else "passed"})
        return self.get_task(task_id)

    def reopen(self, task_id: str, reason: str, actor: str = "你") -> dict:
        task = self._task_row(task_id)
        if TaskState(task["state"]) not in CLOSED:
            raise TrackerError("任務還沒結束")
        task["state"] = TaskState.active.value
        self._save_task(task)
        self._emit(task_id, "reopened", {"title": "重新開啟", "summary": reason, "actor": actor})
        return self.get_task(task_id)

    def note(self, task_id: str, text: str, actor: str = "你") -> dict:
        self._task_row(task_id)
        return self._emit(task_id, "note", {"title": text[:80], "summary": text, "actor": actor})


def as_json(obj: Any) -> Any:
    return json.loads(json.dumps(obj, ensure_ascii=False, default=str))
