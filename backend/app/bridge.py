"""Orchestrator.inc 橋接層：聊天、session、團隊角色、任務追蹤的 REST，以及即時事件轉送。

前端只跟這個後端講話：
- /api/ao/*       Orchestrator 狀態、專案、session、對話（代理到 AO daemon）
- /api/chat/*     跟總管對話（自動啟動總管、把團隊規則寫進專案設定）
- /api/roles      團隊角色
- /api/tracker/*  持久化任務追蹤
- /ws/live        即時事件：AO 的 CDC 事件 + 任務追蹤變更
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from typing import Any, Callable

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from .ao_client import AOClient, AOError
from .roles import Team, build_orchestrator_rules, load_team, save_team
from .tracker import (BlockerClear, BlockerIn, CompleteIn, DecisionIn, DecisionResolve, DelegationIn,
                      DelegationUpdate, MilestoneIn, TaskIn, TaskPatch, Tracker, TrackerError)

log = logging.getLogger("command_center.bridge")


class LiveHub:
    """把 dict 事件廣播給所有 /ws/live 訂閱者。"""

    def __init__(self) -> None:
        self._subs: set[asyncio.Queue[dict]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def publish(self, msg: dict) -> None:
        # 可能從同步的 threadpool（FastAPI 同步端點）被呼叫
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if self._loop and running is not self._loop:
            self._loop.call_soon_threadsafe(self._deliver, msg)
        else:
            self._deliver(msg)

    def _deliver(self, msg: dict) -> None:
        for q in list(self._subs):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

    def subscribe(self) -> asyncio.Queue[dict]:
        q: asyncio.Queue[dict] = asyncio.Queue(maxsize=5000)
        self._subs.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[dict]) -> None:
        self._subs.discard(q)


# ---------- AO 事件轉送 ----------

ACTIVITY_TO_STATUS = {"active": "running", "idle": "idle", "waiting_input": "needs_input",
                      "blocked": "needs_input", "exited": "exited"}
REPORT_TO_STATUS = {"done": "done", "stuck": "stuck", "needs_input": "needs_input"}


class Relay:
    """訂閱 AO 的 SSE，轉送到 /ws/live，並同步委派工作的狀態。斷線會自動重連。"""

    def __init__(self, ao: AOClient, hub: LiveHub, tracker: Tracker, retry_max: float = 30):
        self.ao, self.hub, self.tracker = ao, hub, tracker
        self.last_seq: int | None = None
        self.connected = False
        self.error: str | None = None
        self._retry_max = retry_max
        self._task: asyncio.Task | None = None
        self._activity: dict[str, str] = {}  # session → 上一次的 activity 狀態

    def start(self) -> None:
        self._task = asyncio.create_task(self._run())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    def status(self) -> dict:
        return {"connected": self.connected, "last_seq": self.last_seq, "error": self.error}

    async def _run(self) -> None:
        delay = 1.0
        while True:
            try:
                async for ev in self.ao.events(after=self.last_seq):
                    if not self.connected:
                        self.connected, self.error, delay = True, None, 1.0
                        self.hub.publish({"kind": "ao_status", **self.status()})
                    if ev.get("seq") is not None:
                        self.last_seq = ev["seq"]
                    if ev.get("control"):
                        continue
                    self.hub.publish({"kind": "ao_event", "event": ev})
                    await self._sync_delegation(ev)
                    await self._fetch_activities(ev)
                raise AOError("事件串流結束")
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                was = self.connected
                self.connected, self.error = False, str(exc)
                if was:
                    self.hub.publish({"kind": "ao_status", **self.status()})
                await asyncio.sleep(delay)
                delay = min(delay * 2, self._retry_max)

    async def _fetch_activities(self, ev: dict) -> None:
        """AO 的事件串流沒有權限核准與 provider 錯誤，只有 activity 狀態（waiting_input 等）。
        session 進入或離開 waiting_input、停下或結束時，去讀對話的 activities 補上這些資訊。"""
        if ev.get("type") != "session_updated":
            return
        payload = ev.get("payload") or {}
        session_id = ev.get("sessionId") or payload.get("id")
        activity = payload.get("activity")
        if isinstance(activity, dict):
            activity = activity.get("state")
        if not session_id or not activity:
            return
        prev = self._activity.get(session_id)
        if activity == prev:
            return
        self._activity[session_id] = activity
        if "waiting_input" not in (activity, prev) and activity not in ("idle", "exited"):
            return
        try:
            conv = await self.ao.conversation(session_id, limit=100)
        except AOError as exc:
            log.debug("讀取 activities 失敗：%s", exc)
            return
        acts = [a for a in conv.get("activities") or []
                if a.get("activityKind") == "approval"
                or (a.get("detail") or {}).get("event") == "provider.failure"]
        if acts:
            self.hub.publish({"kind": "ao_activities", "session_id": session_id,
                              "project_id": ev.get("projectId"), "activities": acts})

    async def _sync_delegation(self, ev: dict) -> None:
        if ev.get("type") not in ("session_updated", "session_created"):
            return
        payload = ev.get("payload") or {}
        session_id = ev.get("sessionId") or payload.get("id")
        if not session_id:
            return
        items = [i for i in self.tracker.find_by_session(session_id) if i.get("agent")]  # 只看委派
        if not items:
            return
        status: str | None = None
        if payload.get("isTerminated"):
            status = "terminated"
        else:
            activity = payload.get("activity")
            if isinstance(activity, dict):
                activity = activity.get("state")
            status = ACTIVITY_TO_STATUS.get(activity or "")
        result = None
        # worker 用 `ao report` 回報；結束或停下來時去讀它的最新回報
        if status in ("idle", "needs_input", "exited", "terminated") and ev.get("projectId"):
            try:
                reports = [r for r in await self.ao.reports(ev["projectId"]) if r.get("sessionId") == session_id]
                if reports:
                    latest = max(reports, key=lambda r: r.get("createdAt", ""))
                    status = REPORT_TO_STATUS.get(latest.get("state", ""), status)
                    result = latest.get("note") or latest.get("message")  # AO 回報的摘要欄位叫 note
            except AOError as exc:
                log.debug("讀取回報失敗：%s", exc)
        for item in items:
            if item["status"] in ("done", "failed"):
                continue
            try:
                self.tracker.update_delegation(item["id"], DelegationUpdate(status=status, result=result,
                                                                            actor="Orchestrator"))
            except TrackerError:
                pass


# ---------- REST ----------

class ChatStart(BaseModel):
    project_id: str
    new: bool = False


class ChatMessage(BaseModel):
    text: str = Field(min_length=1)


class SpawnWorker(BaseModel):
    project_id: str
    prompt: str = Field(min_length=1)
    role: str | None = None
    harness: str | None = None
    name: str | None = None
    task_id: str | None = Field(default=None, description="若有，會自動在該追蹤任務記一筆委派")


class Reopen(BaseModel):
    reason: str = Field(min_length=1)


class Note(BaseModel):
    text: str = Field(min_length=1)


def build_router(ao: AOClient, tracker: Tracker, relay_status: Callable[[], dict],
                 auth: Callable[..., Any]) -> APIRouter:
    r = APIRouter(dependencies=[Depends(auth)])

    async def call(coro):
        try:
            return await coro
        except AOError as exc:
            raise HTTPException(exc.status if 400 <= exc.status < 600 else 502, str(exc)) from exc

    def track(fn, *args):
        try:
            return fn(*args)
        except TrackerError as exc:
            raise HTTPException(400, str(exc)) from exc

    # ----- Orchestrator 狀態 / 代理 -----
    @r.get("/api/ao/status")
    async def ao_status():
        return {"daemon": await ao.health(), "events": relay_status()}

    @r.get("/api/ao/projects")
    async def ao_projects():
        return await call(ao.projects())

    @r.get("/api/ao/agents")
    async def ao_agents():
        return await call(ao.agents())

    @r.get("/api/ao/sessions")
    async def ao_sessions(project: str | None = None, active: bool | None = None,
                          orchestrator_only: bool | None = None, limit: int | None = None):
        return await call(ao.sessions(project, active, orchestrator_only, limit))

    @r.get("/api/ao/sessions/{session_id}")
    async def ao_session(session_id: str):
        return await call(ao.session(session_id))

    @r.get("/api/ao/sessions/{session_id}/conversation")
    async def ao_conversation(session_id: str, after: int | None = None, before: int | None = None,
                              limit: int | None = None):
        return await call(ao.conversation(session_id, after, before, limit))

    @r.post("/api/ao/sessions/{session_id}/send")
    async def ao_send(session_id: str, body: ChatMessage):
        return await call(ao.send(session_id, body.text))

    @r.post("/api/ao/sessions/{session_id}/interrupt")
    async def ao_interrupt(session_id: str):
        return await call(ao.interrupt(session_id))

    @r.post("/api/ao/sessions/{session_id}/kill")
    async def ao_kill(session_id: str):
        return await call(ao.kill(session_id))

    @r.get("/api/ao/reports")
    async def ao_reports(project_id: str):
        return await call(ao.reports(project_id))

    @r.post("/api/ao/workers")
    async def ao_spawn_worker(body: SpawnWorker):
        """手動派工給某個角色（不經過總管）。"""
        team = load_team()
        harness, name = body.harness, body.name
        role = next((x for x in team.roles if x.id == body.role), None) if body.role else None
        if body.role and not role:
            raise HTTPException(400, f"找不到角色 {body.role}")
        if role:
            if not role.enabled:
                raise HTTPException(400, f"角色「{role.name}」目前停用")
            harness = harness or role.harness
            name = name or f"{role.name}：{body.prompt[:40]}"
        session = await call(ao.spawn_worker(body.project_id, body.prompt, harness=harness, name=name,
                                             model=role.model if role else None))
        if body.task_id:
            track(tracker.add_delegation, body.task_id, DelegationIn(
                agent=harness or session.get("harness", "?"), role=role.name if role else "",
                brief=body.prompt, session_id=session["id"], actor="你"))
        return session

    # ----- 跟總管對話 -----
    @r.post("/api/chat/start")
    async def chat_start(body: ChatStart):
        """找到（或啟動）這個專案的總管，並把最新的團隊規則寫進專案設定。"""
        team = load_team()
        await call(ao.set_orchestrator_rules(body.project_id, build_orchestrator_rules(team)))
        if not body.new:
            existing = await call(ao.sessions(body.project_id, active=True, orchestrator_only=True))
            if existing:
                latest = max(existing, key=lambda s: s.get("lastInteractionAt") or s.get("createdAt") or "")
                return {"session": latest, "created": False}
        orch = await call(ao.spawn_orchestrator(body.project_id, approval_mode=team.orchestrator.approval,
                                                clean=body.new))
        return {"session": await call(ao.session(orch["id"])), "created": True}

    @r.post("/api/chat/{session_id}/messages")
    async def chat_send(session_id: str, body: ChatMessage):
        client_id = f"cc_{uuid.uuid4().hex[:12]}"
        await call(ao.send_chat(session_id, body.text, client_id))
        return {"ok": True, "client_message_id": client_id}

    # ----- 團隊角色 -----
    @r.get("/api/roles")
    def get_roles():
        team = load_team()
        return {**team.model_dump(), "rules_preview": build_orchestrator_rules(team)}

    @r.put("/api/roles")
    def put_roles(team: Team):
        try:
            save_team(team)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        return {**team.model_dump(), "rules_preview": build_orchestrator_rules(team),
                "note": "下次開始對話（或按「套用到總管」）時會寫進 Orchestrator 專案設定"}

    @r.post("/api/roles/apply/{project_id}")
    async def apply_roles(project_id: str):
        await call(ao.set_orchestrator_rules(project_id, build_orchestrator_rules(load_team())))
        return {"ok": True}

    # ----- 任務追蹤 -----
    @r.get("/api/tracker/tasks")
    def tt_list(view: str = "all", limit: int = 200):
        return track(tracker.list_tasks, view, limit)

    @r.get("/api/tracker/counts")
    def tt_counts():
        return tracker.counts()

    @r.post("/api/tracker/tasks")
    def tt_create(body: TaskIn):
        return track(tracker.create_task, body)

    @r.get("/api/tracker/tasks/{task_id}")
    def tt_get(task_id: str):
        return track(tracker.get_task, task_id)

    @r.patch("/api/tracker/tasks/{task_id}")
    def tt_patch(task_id: str, body: TaskPatch):
        return track(tracker.update_task, task_id, body)

    @r.post("/api/tracker/tasks/{task_id}/milestones")
    def tt_milestone(task_id: str, body: MilestoneIn):
        return track(tracker.add_milestone, task_id, body)

    @r.post("/api/tracker/tasks/{task_id}/decisions")
    def tt_decision(task_id: str, body: DecisionIn):
        return track(tracker.request_decision, task_id, body)

    @r.post("/api/tracker/decisions/{decision_id}/resolve")
    async def tt_resolve(decision_id: str, body: DecisionResolve):
        item = track(tracker.resolve_decision, decision_id, body)
        task = track(tracker.get_task, item["task_id"], False)
        delivered = None
        session_id = task.get("orchestrator_session_id")
        if session_id:  # 把決定直接告訴總管，讓它繼續
            text = (f"[決定] 任務「{task['title']}」（{task['id']}）：{item['question']}\n"
                    f"我選：{item['options'][body.choice]}" + (f"\n補充：{body.note}" if body.note else ""))
            try:
                await ao.send_chat(session_id, text)
                delivered = True
            except AOError as exc:
                delivered = False
                tracker.note(item["task_id"], f"決定沒有送到總管：{exc}", actor="指揮中心")
        return {**item, "delivered_to_orchestrator": delivered}

    @r.post("/api/tracker/tasks/{task_id}/blockers")
    def tt_blocker(task_id: str, body: BlockerIn):
        return track(tracker.open_blocker, task_id, body)

    @r.post("/api/tracker/blockers/{blocker_id}/clear")
    def tt_blocker_clear(blocker_id: str, body: BlockerClear):
        return track(tracker.clear_blocker, blocker_id, body)

    @r.post("/api/tracker/tasks/{task_id}/delegations")
    def tt_delegation(task_id: str, body: DelegationIn):
        return track(tracker.add_delegation, task_id, body)

    @r.patch("/api/tracker/delegations/{delegation_id}")
    def tt_delegation_update(delegation_id: str, body: DelegationUpdate):
        return track(tracker.update_delegation, delegation_id, body)

    @r.post("/api/tracker/tasks/{task_id}/complete")
    def tt_complete(task_id: str, body: CompleteIn):
        return track(tracker.complete, task_id, body)

    @r.post("/api/tracker/tasks/{task_id}/reopen")
    def tt_reopen(task_id: str, body: Reopen):
        return track(tracker.reopen, task_id, body.reason)

    @r.post("/api/tracker/tasks/{task_id}/notes")
    def tt_note(task_id: str, body: Note):
        return track(tracker.note, task_id, body.text)

    return r
