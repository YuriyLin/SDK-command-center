"""FastAPI 入口：REST 派工 / 查詢 + WebSocket 即時事件。

啟動：  cd backend && python -m app
"""

from __future__ import annotations

import asyncio
import hmac
import json
from contextlib import asynccontextmanager
import time
import uuid
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .ao_client import AOClient, AOError
from .bridge import LiveHub, Relay, build_router
from .bus import EventBus
from .config import REPO_ROOT, Settings, load_settings
from .models import Event, Task, TaskCreate
from .store import Store
from .tasks import TaskError, TaskManager
from .orqy import Orqy
from .tracker import Tracker


class FollowUp(BaseModel):
    prompt: str = Field(min_length=1)


class Intervention(BaseModel):
    """使用者從 ORQY 介入一個子任務。介入只送出指令並記錄，任務狀態等後續真實事件再變。"""
    action: Literal["retry", "stop", "instruct"]
    project_id: str = Field(min_length=1)
    task_id: str = Field(min_length=1, description="子任務（委派）id")
    note: str = ""


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    store = Store(settings.db_path)
    store.mark_interrupted()
    bus = EventBus(store)
    manager: TaskManager | None = None
    hub = LiveHub()
    tracker = Tracker(settings.data_dir / "tracker.db", on_change=hub.publish)
    ao = AOClient(settings.ao.url, settings.ao.run_file)
    relay = Relay(ao, hub, tracker)
    orqy = Orqy(settings.data_dir / "orqy.db", tracker.find_by_session)
    pump_task: asyncio.Task | None = None

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        nonlocal manager, pump_task
        hub.bind_loop(asyncio.get_running_loop())
        orqy.hub.bind_loop(asyncio.get_running_loop())
        pump_task = asyncio.create_task(orqy.pump(hub))
        manager = TaskManager(settings, store, bus)
        app.state.manager = manager
        if settings.ao.relay_events:
            relay.start()
        yield
        await relay.stop()
        pump_task.cancel()
        for task_id in list(manager._running):
            await manager.cancel(task_id)

    app = FastAPI(title="SDK Command Center", lifespan=lifespan)
    app.state.settings = settings
    app.state.tracker = tracker
    app.state.hub = hub
    app.state.orqy = orqy

    def check_token(token: str | None) -> None:
        if not settings.token:
            return  # 沒設定 token 時不檢查（只建議在測試時這樣做）
        if not token or not hmac.compare_digest(token, settings.token):
            raise HTTPException(401, "缺少或錯誤的 CC_TOKEN")

    def auth(x_cc_token: str | None = Header(default=None)) -> None:
        check_token(x_cc_token)

    def mgr() -> TaskManager:
        assert manager is not None
        return manager

    def handle(fn, *args):
        try:
            return fn(*args)
        except TaskError as exc:
            raise HTTPException(400, str(exc)) from exc

    # ---------- agents / 設定 ----------
    @app.get("/api/agents", dependencies=[Depends(auth)])
    async def list_agents():
        m = mgr()
        results = await asyncio.gather(*(a.health() for a in m.adapters.values()))
        return [
            {"name": a.name, "label": a.label, "supports_resume": a.supports_resume,
             "supports_mcp": a.supports_mcp, "supports_orchestrate": a.supports_orchestrate, "health": h}
            for a, h in zip(m.adapters.values(), results)
        ]

    @app.get("/api/scripts", dependencies=[Depends(auth)])
    def list_scripts():
        return [{"name": n, "description": s.description, "command": s.command}
                for n, s in settings.scripts.items()]

    @app.get("/api/mcp", dependencies=[Depends(auth)])
    def list_mcp():
        return [{"name": n, "command": s.command, "args": s.args} for n, s in settings.mcp_servers.items()]

    # ---------- 任務 ----------
    @app.post("/api/tasks", response_model=Task, dependencies=[Depends(auth)])
    async def create_task(req: TaskCreate):
        return handle(mgr().create, req)

    @app.get("/api/tasks", response_model=list[Task], dependencies=[Depends(auth)])
    def list_tasks(limit: int = 200):
        return store.list_tasks(limit)

    @app.get("/api/tasks/{task_id}", response_model=Task, dependencies=[Depends(auth)])
    def get_task(task_id: str):
        return handle(mgr()._get, task_id)

    @app.get("/api/tasks/{task_id}/events", response_model=list[Event], dependencies=[Depends(auth)])
    def get_events(task_id: str, after: int = 0):
        handle(mgr()._get, task_id)
        return store.list_events(task_id, after)

    @app.get("/api/tasks/{task_id}/children", response_model=list[Task], dependencies=[Depends(auth)])
    def get_children(task_id: str):
        handle(mgr()._get, task_id)
        return mgr().children(task_id)

    @app.post("/api/tasks/{task_id}/cancel", response_model=Task, dependencies=[Depends(auth)])
    async def cancel_task(task_id: str):
        try:
            return await mgr().cancel(task_id)
        except TaskError as exc:
            raise HTTPException(400, str(exc)) from exc

    @app.post("/api/tasks/{task_id}/followup", response_model=Task, dependencies=[Depends(auth)])
    async def follow_up(task_id: str, body: FollowUp):
        return handle(mgr().follow_up, task_id, body.prompt)

    @app.get("/api/tasks/{task_id}/files/{path:path}", dependencies=[Depends(auth)])
    def get_file(task_id: str, path: str):
        task = handle(mgr()._get, task_id)
        root = Path(task.workdir).resolve()
        target = (root / path).resolve()
        if root not in target.parents or not target.is_file():
            raise HTTPException(404, "找不到檔案")
        return FileResponse(target)

    @app.post("/api/scripts/{name}/run", response_model=Task, dependencies=[Depends(auth)])
    async def run_script(name: str):
        return handle(mgr().run_script, name)

    # ---------- Orchestrator 橋接、團隊角色、任務追蹤 ----------
    app.include_router(build_router(ao, tracker, relay.status, auth))

    @app.websocket("/ws/live")
    async def ws_live(websocket: WebSocket, token: str | None = Query(default=None)):
        try:
            check_token(token)
        except HTTPException:
            await websocket.close(code=4401)
            return
        await websocket.accept()
        q = hub.subscribe()
        try:
            await websocket.send_json({"kind": "ao_status", **relay.status()})
            while True:
                await websocket.send_json(await q.get())
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            hub.unsubscribe(q)

    # ---------- ORQY 事件（前端的唯一資料來源）----------
    @app.get("/api/orqy/events", dependencies=[Depends(auth)])
    def orqy_events(after: int = 0, limit: int = Query(default=1000, le=5000), project_id: str | None = None):
        events = orqy.log.since(after, limit, project_id)
        last = orqy.log.last_seq()
        return {"events": events, "last_seq": last, "has_more": bool(events) and events[-1]["seq"] < last}

    @app.get("/api/orqy/export", dependencies=[Depends(auth)])
    def orqy_export(project_id: str | None = None):
        # NDJSON：一行一個事件，可存成檔案當重播與測試資料
        lines = [json.dumps(e, ensure_ascii=False) for e in orqy.log.since(0, 10_000_000, project_id)]
        return Response("\n".join(lines) + ("\n" if lines else ""), media_type="application/x-ndjson")

    @app.get("/api/orqy/projects", dependencies=[Depends(auth)])
    def orqy_projects():
        return {"projects": orqy.log.projects()}

    @app.post("/api/orqy/intervene", dependencies=[Depends(auth)])
    async def orqy_intervene(body: Intervention):
        """重試：請總管重新派工。停止：結束 worker session，並告訴總管。補充指示：傳訊息給 worker。
        每次介入（不論成功失敗）都記成 intervention.recorded 事件，出現在時間軸與重播裡。"""
        dlg = orqy.delegation(body.task_id)
        worker = dlg.get("sid")
        orch = None
        try:
            orch = tracker.get_task(body.project_id, False).get("orchestrator_session_id")
        except Exception:  # noqa: BLE001 — 追蹤器沒有這個專案（例如重播的錄製資料）
            orch = None
        note = body.note.strip()
        steps: list[dict] = []

        async def step(what: str, target: str | None, coro_fn) -> None:
            if not target:
                steps.append({"step": what, "ok": False, "error": "沒有可送達的 session"})
                return
            try:
                await coro_fn(target)
                steps.append({"step": what, "ok": True, "session_id": target})
            except AOError as exc:
                steps.append({"step": what, "ok": False, "session_id": target, "error": str(exc)})

        label = {"retry": "重試", "stop": "停止", "instruct": "補充指示"}[body.action]
        head = f"[介入] 使用者要求{label}委派 {body.task_id}"
        if body.action == "stop":
            await step("結束 worker session", worker, ao.kill)
            await step("通知總管", orch, lambda sid: ao.send_chat(
                sid, f"{head}。worker session {worker or '（未知）'} 已由使用者結束，不要再等它的結果。"
                + (f"\n原因：{note}" if note else "") + "\n請用 track_delegation_update 把它標成 failed 或重新規劃。"))
        elif body.action == "retry":
            await step("請總管重新派工", orch, lambda sid: ao.send_chat(
                sid, f"{head}。請重新派工（新的 worker），用 track_delegation 記錄，depends_on 沿用原本的。"
                + (f"\n使用者補充：{note}" if note else "")))
        else:
            if not note:
                raise HTTPException(400, "補充指示需要內容")
            await step("傳給 worker", worker, lambda sid: ao.send_chat(sid, f"[使用者補充指示] {note}"))
        ok = bool(steps) and all(x["ok"] for x in steps)
        event = {"event_id": f"int:{uuid.uuid4().hex[:12]}", "version": 1, "type": "intervention.recorded",
                 "timestamp": int(time.time() * 1000), "project_id": body.project_id, "task_id": body.task_id,
                 "session_id": worker, "payload": {"action": body.action, "note": note, "ok": ok, "steps": steps,
                                                   "actor": "你"}}
        rec = orqy.record(event)
        return {"ok": ok, "steps": steps, "event": rec}

    @app.websocket("/ws/orqy")
    async def ws_orqy(websocket: WebSocket, token: str | None = Query(default=None), after: int = 0):
        try:
            check_token(token)
        except HTTPException:
            await websocket.close(code=4401)
            return
        await websocket.accept()
        q = orqy.hub.subscribe()  # 先訂閱再補齊，之間發生的事件不會漏掉；重複的用 seq 去掉
        sent = after
        try:
            while True:
                batch = orqy.log.since(sent, 1000)
                if not batch:
                    break
                for e in batch:
                    await websocket.send_json({"kind": "orqy_event", "seq": e["seq"], "event": e})
                sent = batch[-1]["seq"]
            await websocket.send_json({"kind": "orqy_sync", "last_seq": sent})
            while True:
                msg = await q.get()
                if msg["seq"] > sent:
                    sent = msg["seq"]
                    await websocket.send_json(msg)
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            orqy.hub.unsubscribe(q)

    # ---------- WebSocket ----------
    @app.websocket("/ws")
    async def ws(websocket: WebSocket, token: str | None = Query(default=None)):
        try:
            check_token(token)
        except HTTPException:
            await websocket.close(code=4401)
            return
        await websocket.accept()
        q = bus.subscribe()
        try:
            while True:
                event = await q.get()
                await websocket.send_text(event.model_dump_json())
        except (WebSocketDisconnect, RuntimeError):
            pass
        finally:
            bus.unsubscribe(q)

    # ---------- 前端（第 3 步） ----------
    dist = REPO_ROOT / "frontend" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="frontend")

    return app
