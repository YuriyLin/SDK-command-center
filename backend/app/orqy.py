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
# 追蹤器記的是角色的顯示名稱（roles.yaml 的 name，例如「研究員」），用關鍵字對應部門
DEPARTMENT_KEYWORDS = (("研究", "研究部"), ("審查", "品質部"), ("品質", "品質部"), ("測試", "品質部"),
                       ("設計", "設計部"), ("架構", "架構部"), ("整合", "整合部"), ("工程", "工程部"),
                       ("開發", "工程部"))


def provider_of(agent: str) -> str:
    return PROVIDER.get(agent, agent)


def department_of(role: str) -> str:
    role = (role or "").strip()
    if role.lower() in DEPARTMENT:
        return DEPARTMENT[role.lower()]
    for word, dept in DEPARTMENT_KEYWORDS:
        if word in role:
            return dept
    return "工程部"


SCHEMA = """
CREATE TABLE IF NOT EXISTS orqy_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE, ts REAL NOT NULL,
    type TEXT NOT NULL, project_id TEXT, task_id TEXT, session_id TEXT, payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orqy_project ON orqy_events(project_id, seq);
CREATE TABLE IF NOT EXISTS orqy_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
"""


def _iso_ts(value: str | None) -> float | None:
    if not value:
        return None
    try:
        from datetime import datetime
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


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

    def projects(self) -> list[dict]:
        """事件紀錄裡的每個專案（有 project.created 的），新的在前。追蹤頁的持久化清單就是這個。"""
        rows = self._db.execute(
            "SELECT project_id, MIN(seq) AS first_seq, MAX(seq) AS last_seq, MIN(ts) AS first_ts, MAX(ts) AS last_ts, "
            "COUNT(*) AS n FROM orqy_events WHERE project_id IS NOT NULL GROUP BY project_id").fetchall()
        out = []
        for r in rows:
            pid = r["project_id"]
            created = self._db.execute(
                "SELECT ts, payload FROM orqy_events WHERE project_id=? AND type='project.created' ORDER BY seq LIMIT 1",
                (pid,)).fetchone()
            if not created:
                continue
            p = json.loads(created["payload"])
            last = self._db.execute(
                "SELECT type, payload FROM orqy_events WHERE project_id=? AND type IN "
                "('project.delivered','task.failed','task.started') AND (task_id IS NULL OR task_id=project_id) "
                "ORDER BY seq DESC LIMIT 1", (pid,)).fetchone()
            state = "running"
            if last and last["type"] == "project.delivered":
                state = "delivered"
            elif last and last["type"] == "task.failed":
                state = "failed"
            subtasks = self._db.execute(
                "SELECT COUNT(DISTINCT task_id) AS n FROM orqy_events WHERE project_id=? AND type='task.created'",
                (pid,)).fetchone()["n"]
            accepted = self._db.execute(
                "SELECT COUNT(DISTINCT task_id) AS n FROM orqy_events WHERE project_id=? AND type='review.passed'",
                (pid,)).fetchone()["n"]
            out.append({"project_id": pid, "title": p.get("title") or pid, "state": state,
                        "created_at": int(created["ts"]), "last_at": int(r["last_ts"]), "events": r["n"],
                        "first_seq": r["first_seq"], "last_seq": r["last_seq"],
                        "subtasks": subtasks, "accepted": accepted})
        out.sort(key=lambda x: x["created_at"], reverse=True)
        return out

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
        if kind == "ao_activities":
            return self._activities(msg, msg.get("ts") or time.time())
        return []

    @staticmethod
    def _ev(id_: str, type_: str, ts: float, project_id: str | None, task_id: str | None = None,
            session_id: str | None = None, **payload: Any) -> dict:
        return {"event_id": id_, "version": VERSION, "type": type_, "timestamp": int(ts * 1000),
                "project_id": project_id, "task_id": task_id, "session_id": session_id, "payload": payload}

    # ----- tracker -----
    def _tracker_event(self, e: dict) -> list[dict]:
        t, ts, pid, seq = e["type"], e["ts"], e["task_id"], e["seq"]
        # 帶上追蹤任務 id：tracker.db 重建後 seq 會從 1 重來，不能讓新事件撞到事件紀錄裡的舊 id 而被丟掉
        base = f"trk:{pid}:{seq}"
        ev = self._ev
        if t == "created":
            return [ev(base, "project.created", ts, pid, title=e.get("title", ""), brief=e.get("summary", ""),
                       goal=e.get("goal", ""), acceptance=e.get("done_criteria", []),
                       scope=[e["scope"]] if e.get("scope") else [], actor=e.get("actor"))]
        if t == "stage":
            return [ev(base, "project.phase_changed", ts, pid, stage=e.get("title", ""))]
        if t == "milestone":
            dids = e.get("delegation_ids") or []
            out = [ev(base, "milestone.recorded", ts, pid, title=e.get("title", ""), summary=e.get("summary", ""),
                      check=e.get("check", "unverified"), evidence=e.get("evidence", []),
                      findings=e.get("findings", []), limits=e.get("limits", []), actor=e.get("actor"),
                      task_ids=dids, reviewer_delegation_id=e.get("reviewer_delegation_id"))]
            # 只有追蹤器驗證過的獨立審查（另一個已完成的委派、不同 session、passed 附證據或 failed）才算驗收結論
            reviewer = e.get("reviewer_agent")
            if reviewer and e.get("check") in ("passed", "failed"):
                type_ = "review.passed" if e["check"] == "passed" else "review.failed"
                for did in dids:
                    out.append(ev(f"{base}:rv:{did}", type_, ts, pid, did, reviewer=provider_of(reviewer),
                                  reviewer_delegation_id=e.get("reviewer_delegation_id"),
                                  summary=e.get("summary", ""), reason=e.get("summary", ""),
                                  evidence=e.get("evidence", []), limits=e.get("limits", []), quiet=True))
            return out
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
            did, role, agent, sid = e["delegation_id"], e.get("role", ""), e.get("agent", ""), e.get("session_id")
            out = [ev(f"{base}:created", "task.created", ts, pid, did, kind="subtask", title=(e.get("summary") or "")[:80],
                      department=department_of(role), parent_id=None, deps=list(e.get("depends_on") or []),
                      input=e.get("summary", ""),
                      agent=provider_of(agent), role=role),
                   ev(f"{base}:assigned", "task.assigned", ts, pid, did, sid,
                      agent=provider_of(agent), role=role, harness=agent, reason=f"{role or '委派'}")]
            self.log.set_state(f"dlg:{did}", {"status": None, "n": 0, "sid": sid, "result": None})
            if sid:
                # 委派和 AO session 的對應自己記一份：重播錄下來的事件時不用查追蹤器
                self.log.set_state(f"dsess:{sid}", {"id": did, "task_id": pid})
                ao_pid = (self.log.get_state(f"sess:{sid}") or {}).get("ao_project")
                if ao_pid:
                    out += self._map_project(ao_pid, pid)
            out += self._delegation_status({"id": did, "task_id": pid, "status": e.get("status", "running"),
                                            "agent": agent, "role": role, "session_id": sid},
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
        st = {"status": None, "n": 0, "sid": None, "result": None, **(self.log.get_state(f"dlg:{did}") or {})}
        sid = item.get("session_id") or st["sid"]
        result = item.get("result") or None
        ev = self._ev
        if status == st["status"]:
            # 狀態沒變，但結果摘要後來才補上（worker 先停下，總管之後才寫結果）：補一個帶結果的完成事件
            if status in ("done", "failed") and result and result != st["result"]:
                n = st["n"] + 1
                self.log.set_state(f"dlg:{did}", {**st, "n": n, "sid": sid, "result": result})
                type_ = "task.completed" if status == "done" else "task.failed"
                extra = {"result": result, "verified": False} if status == "done" else {"reason": result}
                return [ev(f"dlg:{did}:{n}", type_, ts, pid, did, sid, update=True, **extra)]
            return []
        prev, n = st["status"], st["n"] + 1
        self.log.set_state(f"dlg:{did}", {**st, "status": status, "n": n, "sid": sid, "result": result or st["result"]})
        eid = f"dlg:{did}:{n}"
        if status == "running":
            return [ev(eid, "task.started", ts, pid, did, sid, attempt=1, resumed=prev not in (None, "queued"))]
        if status in ("needs_input", "stuck"):
            return [ev(eid, "task.blocked", ts, pid, did, sid, reason=status, approval=False)]
        if status in ("done", "failed") or (status == "terminated" and prev not in ("done", "failed")):
            if status == "done":
                out = [ev(eid, "task.completed", ts, pid, did, sid, result=result, verified=False)]
            else:
                out = [ev(eid, "task.failed", ts, pid, did, sid, reason=result or ("session 被終止" if status == "terminated" else "failed"))]
            # worker 回報完就閒著（AO 不會結束 session）：畫面上當作下班，不然 3D 世界會一直顯示它在工作
            if sid and not self.log.get_state(f"term:{sid}"):
                self.log.set_state(f"term:{sid}", True)
                out.append(ev(f"{eid}:stop", "agent.stopped", ts, pid, did, sid, reason="delegation_finished",
                              session_alive=status != "terminated"))
            return out
        return []  # idle、queued：不是需要畫面反應的事

    # ----- AO -----
    def _link(self, sid: str) -> dict | None:
        """這個 AO session 對應到哪一筆委派（追蹤器裡的，或轉換器自己記的）。"""
        linked = [i for i in self.find_by_session(sid) if i.get("agent")]
        if linked:
            return {"id": linked[0]["id"], "task_id": linked[0]["task_id"]}
        return self.log.get_state(f"dsess:{sid}")

    def _map_project(self, ao_pid: str, tracker_pid: str) -> list[dict]:
        """AO 專案第一次對應到追蹤專案：記下對應，並送出之前暫存的 agent 事件（改用追蹤專案 id）。"""
        if self.log.get_state(f"aoproj:{ao_pid}") == tracker_pid:
            return []
        self.log.set_state(f"aoproj:{ao_pid}", tracker_pid)
        pending = self.log.get_state(f"pending:{ao_pid}") or []
        self.log.set_state(f"pending:{ao_pid}", [])
        out = []
        for e in pending:
            sid = e.get("session_id")
            link = self._link(sid) if sid else None
            pid = (link or {}).get("task_id") or (self.log.get_state(f"sproj:{sid}") if sid else None) or tracker_pid
            if sid and not self.log.get_state(f"sproj:{sid}"):
                self.log.set_state(f"sproj:{sid}", pid)
            out.append({**e, "project_id": pid, "task_id": e.get("task_id") or (link or {}).get("id")})
        return out

    def _route(self, ao_pid: str | None, sid: str, events: list[dict]) -> list[dict]:
        """agent 事件一律用追蹤專案的 id。還不知道屬於哪個追蹤專案的先暫存；
        一直沒有委派連到的 AO 專案（例如別的專案）就不會出現在 ORQY。"""
        link = self._link(sid)
        out: list[dict] = []
        if link and ao_pid:
            out += self._map_project(ao_pid, link["task_id"])
        # 優先順序：委派的追蹤專案 → 這個 session 第一次出現時的追蹤專案 → AO 專案目前對應的追蹤專案。
        # session 的專案一旦決定就不變：同一個 AO 專案之後開了新的追蹤任務，舊總管的事件也不會跑到新專案
        tracker_pid = (link["task_id"] if link else None) or self.log.get_state(f"sproj:{sid}") \
            or (self.log.get_state(f"aoproj:{ao_pid}") if ao_pid else None)
        if tracker_pid:
            if not self.log.get_state(f"sproj:{sid}"):
                self.log.set_state(f"sproj:{sid}", tracker_pid)
            return out + [{**e, "project_id": tracker_pid, "task_id": e.get("task_id") or (link or {}).get("id")}
                          for e in events]
        if ao_pid:
            pending = self.log.get_state(f"pending:{ao_pid}") or []
            known = {p["event_id"] for p in pending}
            pending += [e for e in events if e["event_id"] not in known]
            self.log.set_state(f"pending:{ao_pid}", pending[-200:])
        return out

    def _ao_event(self, e: dict, ts: float) -> list[dict]:
        t, seq, sid = e.get("type"), e.get("seq"), e.get("sessionId")
        payload = e.get("payload") or {}
        sid = sid or payload.get("id")
        pid = e.get("projectId")
        if not sid or seq is None:
            return []
        ev = self._ev
        if t == "session_created":
            if self.log.get_state(f"sess:{sid}"):
                return []
            self.log.set_state(f"sess:{sid}", {"ao_project": pid, "ts": ts})
            return self._route(pid, sid, [ev(f"ao:{seq}", "agent.started", ts, None, None, sid, ao_project=pid)])
        if t == "session_updated" and payload.get("isTerminated") and not self.log.get_state(f"term:{sid}"):
            self.log.set_state(f"term:{sid}", True)
            return self._route(pid, sid, [ev(f"ao:{seq}", "agent.stopped", ts, None, None, sid, ao_project=pid,
                                             reason="terminated", session_alive=False)])
        return []

    def _activities(self, msg: dict, ts: float) -> list[dict]:
        """AO 對話裡的 activities（Relay 在 session 等待輸入、停下時讀回來）：
        provider.failure → agent.error；權限核准 → approval.requested / approval.resolved（kind=tool_permission）。"""
        sid, ao_pid = msg["session_id"], msg.get("project_id")
        sess = self.log.get_state(f"sess:{sid}")
        if not sess and not self._link(sid):
            return []  # 沒看過它啟動、也沒有委派連到它的 session：不知道屬於哪個專案，不猜
        first_seen = (sess or {}).get("ts")
        events = []
        for a in msg.get("activities") or []:
            aid, detail = a.get("id"), a.get("detail") or {}
            if not aid:
                continue
            at = _iso_ts(a.get("createdAt")) or ts
            if first_seen and at < first_seen - 5:
                continue  # 比這個 session 第一次出現還早的 activity（例如舊對話留下的）
            if detail.get("event") == "provider.failure":
                events.append(self._ev(f"act:{aid}", "agent.error", at, None, None, sid,
                                       category=detail.get("category"), severity=detail.get("severity"),
                                       message=detail.get("text") or a.get("summary", ""), summary=a.get("summary", ""),
                                       retrying=a.get("status") == "failed" and "Retrying" in (a.get("summary") or "")))
            elif a.get("activityKind") == "approval":
                req = a.get("requestId") or aid
                options = [d.get("label", d.get("id", "")) for d in detail.get("decisions") or []]
                events.append(self._ev(f"act:{aid}:requested", "approval.requested", at, None, None, sid,
                                       approval_id=req, kind="tool_permission", question=a.get("summary", ""),
                                       detail=" / ".join(x for x in (detail.get("subjectKind"), detail.get("toolKind")) if x),
                                       options=options, recommended=None, actor="agent"))
                if a.get("status") == "resolved":
                    ids = [d.get("id") for d in detail.get("decisions") or []]
                    choice = detail.get("decision")
                    events.append(self._ev(f"act:{aid}:resolved", "approval.resolved", at, None, None, sid,
                                           approval_id=req, kind="tool_permission", decision=choice,
                                           choice=ids.index(choice) if choice in ids else None,
                                           choice_label=options[ids.index(choice)] if choice in ids else (choice or "")))
        return self._route(ao_pid, sid, events) if events else []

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

    def record(self, event: dict) -> dict | None:
        """直接記一個 ORQY 事件（不經轉換），例如使用者的介入。"""
        with self._lock:
            rec = self.log.append(event)
            if rec:
                self.hub.publish({"kind": "orqy_event", "seq": rec["seq"], "event": rec})
            return rec

    def delegation(self, delegation_id: str) -> dict:
        """轉換器記下的委派狀態：最後的 session、狀態。"""
        return self.log.get_state(f"dlg:{delegation_id}") or {}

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
