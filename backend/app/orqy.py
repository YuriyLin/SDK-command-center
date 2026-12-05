"""ORQY 事件層：把 AO 的 SSE 事件與任務追蹤事件轉成 ORQY 事件，存下來、可補齊、可重播。

資料流：AO SSE / Tracker ─(hub 訊息)→ Translator ─→ OrqyLog（SQLite，單調遞增 seq）─→ /ws/orqy、/api/orqy/events

設計重點
- 前端只讀 ORQY 事件，不看 AO 或 tracker 的原始格式。換引擎只要換轉換器。
- 每個事件有穩定的 event_id（重送、重播都不會重複套用）和遞增的 seq（斷線後 `after=seq` 補齊）。
- 狀態一律從事件重建：前端重新整理時從 seq 0 重播即可恢復，不需要另外的快照。
- 拿不到的資料不編造：AO 沒有逐行輸出與工具呼叫事件，所以沒有 agent.output、tool.called。
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Callable

from .bridge import LiveHub

log = logging.getLogger("command_center.orqy")

VERSION = 1

# AO 的 harness 名稱 → ORQY 的 Provider
PROVIDER = {"claude-code": "claude", "claude": "claude", "codex": "codex", "agy": "antigravity",
            "antigravity": "antigravity", "hermes": "hermes", "opencode": "opencode"}
# Role → Department。Department 與 Provider 無關，同一個 Provider 可以在不同任務擔任不同 Role
DEPARTMENT = {"researcher": "研究部", "engineer": "工程部", "developer": "工程部", "reviewer": "品質部",
              "designer": "設計部", "architect": "架構部", "integrator": "整合部"}


def provider_of(agent: str) -> str:
    return PROVIDER.get(agent, agent)


SCHEMA = """
CREATE TABLE IF NOT EXISTS orqy_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, ts REAL NOT NULL,
    type TEXT NOT NULL, project_id TEXT, task_id TEXT, session_id TEXT, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orqy_project ON orqy_events(project_id, seq);
CREATE TABLE IF NOT EXISTS orqy_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
"""


class OrqyLog:
    """事件紀錄。seq 由 SQLite 保證遞增；event_id 唯一，重複 append 會被忽略。"""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._db.executescript(SCHEMA)
        self._lock = threading.RLock()

    def append(self, event: dict) -> dict | None:
        with self._lock, self._db:
            try:
                cur = self._db.execute(
                    "INSERT INTO orqy_events(event_id, ts, type, project_id, task_id, session_id, payload) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (event["event_id"], event["timestamp"], event["type"], event.get("project_id"),
                     event.get("task_id"), event.get("session_id"), json.dumps(event["payload"], ensure_ascii=False)))
            except sqlite3.IntegrityError:
                return None
        return {**event, "seq": cur.lastrowid}

    @staticmethod
    def _row(r: sqlite3.Row) -> dict:
        return {"seq": r["seq"], "event_id": r["event_id"], "version": VERSION, "type": r["type"],
                "timestamp": int(r["ts"]), "project_id": r["project_id"], "task_id": r["task_id"],
                "session_id": r["session_id"], "payload": json.loads(r["payload"])}

    def since(self, after: int = 0, limit: int = 1000, project_id: str | None = None) -> list[dict]:
        q, args = "SELECT * FROM orqy_events WHERE seq>?", [after]
        if project_id:
            q += " AND project_id=?"
            args.append(project_id)
        rows = self._db.execute(q + " ORDER BY seq LIMIT ?", (*args, limit)).fetchall()
        return [self._row(r) for r in rows]

    def last_seq(self) -> int:
        row = self._db.execute("SELECT MAX(seq) AS m FROM orqy_events").fetchone()
        return row["m"] or 0

    def get_state(self, key: str) -> Any:
        row = self._db.execute("SELECT v FROM orqy_state WHERE k=?", (key,)).fetchone()
        return json.loads(row["v"]) if row else None

    def set_state(self, key: str, value: Any) -> None:
        with self._lock, self._db:
            self._db.execute("INSERT INTO orqy_state(k, v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v",
                             (key, json.dumps(value, ensure_ascii=False)))


class Translator:
    """把 hub 訊息（tracker_event、tracker_item、ao_event、ao_status）轉成 ORQY 事件的 payload 清單。"""

    def __init__(self, log_: OrqyLog, find_by_session: Callable[[str], list[dict]] | None = None):
        self.log = log_
        self.find_by_session = find_by_session or (lambda _sid: [])

    # 每個轉換結果是 (suffix, type, project_id, task_id, session_id, payload, timestamp)
    def translate(self, msg: dict) -> list[dict]:
        kind = msg.get("kind")
        if kind == "tracker_event":
            return self._tracker_event(msg["event"])
        if kind == "tracker_item":
            return self._delegation_status(msg["item"], None, msg.get("ts") or time.time(), f"itm:{msg['item']['id']}")
        if kind == "ao_event":
            return self._ao_event(msg["event"], msg.get("ts") or time.time())
        if kind == "ao_status":
            return self._connection(msg, msg.get("ts") or time.time())
        return []

    @staticmethod
    def _ev(id_: str, type_: str, ts: float, project_id: str | None, task_id: str | None = None,
            session_id: str | None = None, **payload: Any) -> dict:
        return {"event_id": id_, "version": VERSION, "type": type_, "timestamp": int(ts * 1000),
                "project_id": project_id, "task_id": task_id, "session_id": session_id, "payload": payload}

    # ----- tracker -----
    def _tracker_event(self, e: dict) -> list[dict]:
        t, ts, pid, seq = e["type"], e["ts"], e["task_id"], e["seq"]
        base = f"trk:{seq}"
        ev = self._ev
        if t == "created":
            return [ev(base, "project.created", ts, pid, title=e.get("title", ""), brief=e.get("summary", ""),
                       goal=e.get("goal", ""), acceptance=e.get("done_criteria", []),
                       scope=[e["scope"]] if e.get("scope") else [], actor=e.get("actor"))]
        if t == "stage":
            return [ev(base, "project.phase_changed", ts, pid, stage=e.get("title", ""))]
        if t == "milestone":
            return [ev(base, "milestone.recorded", ts, pid, title=e.get("title", ""), summary=e.get("summary", ""),
                       check=e.get("check", "unverified"), evidence=e.get("evidence", []),
                       findings=e.get("findings", []), limits=e.get("limits", []), actor=e.get("actor"))]
        if t == "decision_requested":
            return [ev(base, "approval.requested", ts, pid, approval_id=e["decision_id"], question=e.get("title", ""),
                       detail=e.get("context", ""), options=e.get("options", []),
                       recommended=e.get("recommended"), actor=e.get("actor"))]
        if t == "decision_resolved":
            return [ev(base, "approval.resolved", ts, pid, approval_id=e["decision_id"], choice_label=e.get("summary", ""),
                       note=e.get("note", ""), actor=e.get("actor"))]
        if t == "blocker_opened":
            return [ev(base, "task.blocked", ts, pid, pid, reason=e.get("title", ""), needs=e.get("summary", ""),
                       blocker_id=e["blocker_id"], scope="project")]
        if t == "blocker_cleared":
            return [ev(base, "task.started", ts, pid, pid, resumed=True, blocker_id=e["blocker_id"],
                       resolution=e.get("summary", ""), scope="project")]
        if t == "completed":
            return [ev(base, "project.delivered", ts, pid, summary=e.get("summary", ""), evidence=e.get("evidence", []),
                       actor=e.get("actor"))]
        if t == "failed":
            return [ev(base, "task.failed", ts, pid, pid, reason=e.get("summary", ""), scope="project")]
        if t == "reopened":
            return [ev(base, "task.started", ts, pid, pid, resumed=True, scope="project", reason=e.get("summary", ""))]
        if t == "delegated":
            did, role, agent = e["delegation_id"], e.get("role", ""), e.get("agent", "")
            out = [ev(f"{base}:created", "task.created", ts, pid, did, kind="subtask", title=(e.get("summary") or "")[:80],
                      department=DEPARTMENT.get(role, "工程部"), parent_id=None, deps=[], input=e.get("summary", ""),
                      agent=provider_of(agent), role=role),
                   ev(f"{base}:assigned", "task.assigned", ts, pid, did, e.get("session_id"),
                      agent=provider_of(agent), role=role, harness=agent, reason=f"{role or '委派'}")]
            self.log.set_state(f"dlg:{did}", {"status": None, "n": 0})
            out += self._delegation_status({"id": did, "task_id": pid, "status": e.get("status", "running"),
                                            "agent": agent, "role": role, "session_id": e.get("session_id")},
                                           None, ts, f"{base}:st")
            return out
        if t == "delegation_updated":
            item = {"id": e["delegation_id"], "task_id": pid, "status": e.get("status"), "agent": e.get("agent", ""),
                    "role": e.get("role", ""), "result": e.get("summary")}
            return self._delegation_status(item, None, ts, base)
        return []

    def _delegation_status(self, item: dict, _unused: Any, ts: float, base: str) -> list[dict]:
        if "agent" not in item:  # 不是委派（是 decision 或 blocker 的狀態列）
            return []
        did, status, pid = item["id"], item.get("status"), item.get("task_id")
        st = self.log.get_state(f"dlg:{did}") or {"status": None, "n": 0}
        if status == st["status"]:
            return []
        prev, n = st["status"], st["n"] + 1
        self.log.set_state(f"dlg:{did}", {"status": status, "n": n})
        sid, eid = item.get("session_id"), f"dlg:{did}:{n}"
        ev = self._ev
        if status == "running":
            return [ev(eid, "task.started", ts, pid, did, sid, attempt=1, resumed=prev not in (None, "queued"))]
        if status in ("needs_input", "stuck"):
            return [ev(eid, "task.blocked", ts, pid, did, sid, reason=status, approval=False)]
        if status == "done":
            return [ev(eid, "task.completed", ts, pid, did, sid, result=item.get("result"), verified=False)]
        if status == "failed":
            return [ev(eid, "task.failed", ts, pid, did, sid, reason=item.get("result") or "failed")]
        if status == "terminated" and prev not in ("done", "failed"):
            return [ev(eid, "task.failed", ts, pid, did, sid, reason="session 被終止")]
        return []  # idle、queued：不是需要畫面反應的事

    # ----- AO -----
    def _ao_event(self, e: dict, ts: float) -> list[dict]:
        t, seq, sid = e.get("type"), e.get("seq"), e.get("sessionId")
        payload = e.get("payload") or {}
        sid = sid or payload.get("id")
        pid = e.get("projectId")
        if not sid or seq is None:
            return []
        linked = [i for i in self.find_by_session(sid) if i.get("agent")]
        task_id = linked[0]["id"] if linked else None
        tracker_pid = linked[0]["task_id"] if linked else pid
        ev = self._ev
        if t == "session_created":
            return [ev(f"ao:{seq}", "agent.started", ts, tracker_pid, task_id, sid, ao_project=pid)]
        if t == "session_updated" and payload.get("isTerminated") and not self.log.get_state(f"term:{sid}"):
            self.log.set_state(f"term:{sid}", True)
            return [ev(f"ao:{seq}", "agent.stopped", ts, tracker_pid, task_id, sid, ao_project=pid)]
        return []

    def _connection(self, msg: dict, ts: float) -> list[dict]:
        connected = bool(msg.get("connected"))
        if self.log.get_state("conn") == connected:
            return []
        self.log.set_state("conn", connected)
        n = (self.log.get_state("conn_n") or 0) + 1
        self.log.set_state("conn_n", n)
        return [self._ev(f"conn:{n}", "system.connection", ts, None, connected=connected,
                         error=msg.get("error"), last_seq=msg.get("last_seq"))]


class Orqy:
    """把轉換、存檔、廣播接在一起。ingest 可以從任何執行緒呼叫。"""

    def __init__(self, path: Path, find_by_session: Callable[[str], list[dict]] | None = None):
        self.log = OrqyLog(path)
        self.translator = Translator(self.log, find_by_session)
        self.hub = LiveHub()
        self._lock = threading.Lock()

    def ingest(self, msg: dict) -> list[dict]:
        with self._lock:
            stored = []
            for e in self.translator.translate(msg):
                rec = self.log.append(e)
                if rec:
                    stored.append(rec)
                    self.hub.publish({"kind": "orqy_event", "seq": rec["seq"], "event": rec})
            return stored

    async def pump(self, source: LiveHub) -> None:
        """訂閱 /ws/live 的 hub，持續轉換。"""
        q = source.subscribe()
        try:
            while True:
                msg = await q.get()
                try:
                    self.ingest(msg)
                except Exception:  # noqa: BLE001 — 單一事件轉換失敗不能拖垮整條管線
                    log.exception("轉換事件失敗：%s", msg.get("kind"))
        except asyncio.CancelledError:
            raise
        finally:
            source.unsubscribe(q)
