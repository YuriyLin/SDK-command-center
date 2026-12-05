"""任務管理：建立、排隊、執行、取消、續接，並在結束時收集產出。"""

from __future__ import annotations

import asyncio
import json
import sys
import time
from pathlib import Path
from typing import Any

from .adapters import build_adapters
from .adapters.base import AgentAdapter
from .adapters.script import ScriptAdapter
from .bus import EventBus
from .config import Settings
from .models import PERMISSION_RANK, Event, EventType, Task, TaskCreate, TaskStatus
from .store import Store

IGNORED_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".command-center"}
MAX_ARTIFACTS = 200


class TaskError(Exception):
    pass


class TaskManager:
    def __init__(self, settings: Settings, store: Store, bus: EventBus):
        self.settings = settings
        self.store = store
        self.bus = bus
        self.adapters: dict[str, AgentAdapter] = build_adapters(settings)
        self._sem = asyncio.Semaphore(settings.max_concurrent)
        self._running: dict[str, tuple[asyncio.Task, AgentAdapter]] = {}

    # ---------- 建立 ----------
    def _resolve_workdir(self, task_id: str, workdir: str | None) -> Path:
        if not workdir:
            path = self.settings.workspaces_dir / task_id
            path.mkdir(parents=True, exist_ok=True)
            return path
        path = Path(workdir).expanduser()
        if not path.is_dir():
            raise TaskError(f"工作資料夾不存在：{workdir}")
        if not self.settings.is_allowed_workdir(path):
            raise TaskError(f"工作資料夾不在 allowed_roots 允許的範圍內：{workdir}")
        return path.resolve()

    def create(self, req: TaskCreate, parent_id: str | None = None) -> Task:
        adapter = self.adapters.get(req.agent)
        if not adapter:
            raise TaskError(f"未知或已停用的 agent：{req.agent}")
        if req.session_id and not adapter.supports_resume:
            raise TaskError(f"{adapter.label} 目前不支援續接對話")
        unknown = [m for m in req.mcp_servers if m not in self.settings.mcp_servers]
        if unknown:
            raise TaskError(f"未註冊的 MCP 伺服器：{', '.join(unknown)}")
        if req.mcp_servers and not adapter.supports_mcp:
            raise TaskError(f"{adapter.label} 目前還不支援從指揮中心帶入 MCP 伺服器")
        if req.orchestrate and not adapter.supports_orchestrate:
            raise TaskError(f"{adapter.label} 目前不能當總管")
        if req.orchestrator_id:
            boss = self._get(req.orchestrator_id)
            if not boss.orchestrate:
                raise TaskError("只有總管任務可以派子任務")
            if boss.status.finished:
                raise TaskError("總管任務已經結束，不能再派子任務")
            if req.orchestrate:
                raise TaskError("子任務不能再當總管（只允許一層）")
            if PERMISSION_RANK[req.permission] > PERMISSION_RANK[boss.permission]:
                raise TaskError(f"子任務權限不能超過總管的權限（{boss.permission}）")

        task = Task(
            agent=req.agent,
            prompt=req.prompt,
            title=req.title or req.prompt.strip().splitlines()[0][:80],
            workdir="",
            permission=req.permission,
            mcp_servers=req.mcp_servers,
            session_id=req.session_id,
            parent_id=parent_id,
            orchestrate=req.orchestrate,
            orchestrator_id=req.orchestrator_id,
        )
        task.workdir = str(self._resolve_workdir(task.id, req.workdir))
        self.store.save_task(task)
        self._emit(task, EventType.queued, {
            "agent": task.agent, "title": task.title, "orchestrator_id": task.orchestrator_id,
        })
        if task.orchestrator_id:
            self.bus.publish(Event(task_id=task.orchestrator_id, type=EventType.log, data={
                "stream": "system", "text": f"派出子任務 {task.id} → {adapter.label}：{task.title}",
                "child_id": task.id,
            }))
        self._start(task, adapter)
        return task

    def children(self, task_id: str) -> list[Task]:
        return [t for t in self.store.list_tasks(limit=10_000) if t.orchestrator_id == task_id]

    def follow_up(self, task_id: str, prompt: str) -> Task:
        prev = self._get(task_id)
        if not prev.session_id:
            raise TaskError("這個任務沒有可續接的 session")
        if not prev.status.finished:
            raise TaskError("任務還在執行中，請等它結束再追問")
        req = TaskCreate(
            agent=prev.agent, prompt=prompt, workdir=prev.workdir, permission=prev.permission,
            mcp_servers=prev.mcp_servers, session_id=prev.session_id,
            orchestrate=prev.orchestrate, orchestrator_id=prev.orchestrator_id,
        )
        return self.create(req, parent_id=prev.id)

    def run_script(self, name: str) -> Task:
        script = self.settings.scripts.get(name)
        if not script:
            raise TaskError(f"未註冊的腳本：{name}")
        adapter = ScriptAdapter(name, script)
        task = Task(agent="script", prompt=" ".join(script.command), title=f"腳本：{name}",
                    workdir=str(Path(script.workdir).resolve()), permission="full")
        if not Path(task.workdir).is_dir():
            raise TaskError(f"腳本工作資料夾不存在：{task.workdir}")
        self.store.save_task(task)
        self._emit(task, EventType.queued, {"agent": "script", "title": task.title})
        self._start(task, adapter)
        return task

    # ---------- 執行 ----------
    def _start(self, task: Task, adapter: AgentAdapter) -> None:
        aio_task = asyncio.create_task(self._run(task, adapter))
        self._running[task.id] = (aio_task, adapter)
        aio_task.add_done_callback(lambda _: self._running.pop(task.id, None))

    async def _run(self, task: Task, adapter: AgentAdapter) -> None:
        async with self._sem:
            if task.status == TaskStatus.cancelled:
                return
            task.status = TaskStatus.running
            task.started_at = time.time()
            self.store.save_task(task)
            self._emit(task, EventType.started, {})

            async def emit(etype: EventType, data: dict[str, Any]) -> None:
                if etype == EventType.session and data.get("session_id"):
                    task.session_id = data["session_id"]
                    self.store.save_task(task)
                self._emit(task, etype, data)

            before = _snapshot(Path(task.workdir))
            mcp_path = self._write_mcp_config(task)
            try:
                outcome = await adapter.run(task, emit, mcp_path)
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                from .adapters.base import RunOutcome
                outcome = RunOutcome(False, None, f"{type(exc).__name__}: {exc}", None)
            finally:
                if mcp_path:  # 設定檔裡有 token，用完就刪
                    mcp_path.unlink(missing_ok=True)

            task.finished_at = time.time()
            task.session_id = outcome.session_id or task.session_id
            task.result = outcome.result
            task.error = outcome.error
            self._collect_artifacts(task, before)

            if outcome.cancelled:
                task.status = TaskStatus.cancelled
                self._emit(task, EventType.cancelled, {})
            elif outcome.ok:
                task.status = TaskStatus.completed
                self._emit(task, EventType.completed, {"result": outcome.result})
            else:
                task.status = TaskStatus.failed
                self._emit(task, EventType.failed, {"error": outcome.error, "result": outcome.result})
            self.store.save_task(task)

    async def cancel(self, task_id: str) -> Task:
        task = self._get(task_id)
        running = self._running.get(task_id)
        if task.status == TaskStatus.queued and running:
            task.status = TaskStatus.cancelled  # 還在排隊，直接標記
            self.store.save_task(task)
            running[0].cancel()
            self._emit(task, EventType.cancelled, {})
        elif running:
            await running[1].cancel(task_id)
        if task.orchestrate:  # 停掉總管時，一併停掉它派出、還在跑的子任務
            for child in self.children(task_id):
                if not child.status.finished:
                    await self.cancel(child.id)
        return self._get(task_id)

    # ---------- 輔助 ----------
    def _get(self, task_id: str) -> Task:
        task = self.store.get_task(task_id)
        if not task:
            raise TaskError(f"找不到任務：{task_id}")
        return task

    def _emit(self, task: Task, etype: EventType, data: dict[str, Any]) -> None:
        self.bus.publish(Event(task_id=task.id, type=etype, data=data))

    def _write_mcp_config(self, task: Task) -> Path | None:
        if not task.mcp_servers and not task.orchestrate:
            return None
        servers = {
            name: {"type": "stdio", **self.settings.mcp_servers[name].model_dump()}
            for name in task.mcp_servers
        }
        if task.orchestrate:
            servers["command-center"] = {
                "type": "stdio",
                "command": sys.executable,
                "args": [str(Path(__file__).with_name("mcp_server.py"))],
                "env": {
                    "CC_URL": f"http://{self.settings.server.host}:{self.settings.server.port}",
                    "CC_TOKEN": self.settings.token,
                    "CC_PARENT_TASK": task.id,
                },
            }
        path = self.settings.data_dir / "mcp" / f"{task.id}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"mcpServers": servers}, ensure_ascii=False, indent=2), encoding="utf-8")
        return path

    def _collect_artifacts(self, task: Task, before: dict[str, float]) -> None:
        root = Path(task.workdir)
        after = _snapshot(root)
        changed = [p for p, m in after.items() if before.get(p) != m]
        for rel in sorted(changed)[:MAX_ARTIFACTS]:
            full = root / rel
            self._emit(task, EventType.artifact, {
                "path": rel, "size": full.stat().st_size if full.exists() else 0,
                "new": rel not in before,
            })
        if len(changed) > MAX_ARTIFACTS:
            self._emit(task, EventType.log, {"stream": "system", "text": f"還有 {len(changed) - MAX_ARTIFACTS} 個變更檔案未列出"})


def _snapshot(root: Path, limit: int = 20_000) -> dict[str, float]:
    """記錄資料夾內檔案的修改時間，用來比對任務前後產生或修改了哪些檔案。"""
    result: dict[str, float] = {}
    if not root.is_dir():
        return result
    stack = [root]
    while stack and len(result) < limit:
        d = stack.pop()
        try:
            entries = list(d.iterdir())
        except OSError:
            continue
        for e in entries:
            if e.is_dir():
                if e.name not in IGNORED_DIRS:
                    stack.append(e)
            elif e.is_file():
                try:
                    result[e.relative_to(root).as_posix()] = e.stat().st_mtime
                except OSError:
                    pass
    return result
