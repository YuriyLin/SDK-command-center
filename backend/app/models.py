"""統一的任務與事件資料模型。"""

from __future__ import annotations

import time
import uuid
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, Field

Permission = Literal["read_only", "edit", "full"]
PERMISSION_RANK = {"read_only": 0, "edit": 1, "full": 2}


class TaskStatus(str, Enum):
    queued = "queued"
    running = "running"
    needs_input = "needs_input"
    completed = "completed"
    failed = "failed"
    cancelled = "cancelled"

    @property
    def finished(self) -> bool:
        return self in (TaskStatus.completed, TaskStatus.failed, TaskStatus.cancelled)


class EventType(str, Enum):
    queued = "queued"
    started = "started"
    session = "session"            # agent 回報了 session / conversation id
    message_delta = "message_delta"  # 串流文字片段
    message = "message"            # 一段完整訊息
    thought = "thought"            # 推理
    tool_call = "tool_call"        # 工具或指令呼叫
    tool_result = "tool_result"
    file_change = "file_change"
    artifact = "artifact"          # 產出檔案
    needs_input = "needs_input"
    log = "log"                    # 其他原始輸出（stderr、無法辨識的行）
    completed = "completed"
    failed = "failed"
    cancelled = "cancelled"


class TaskCreate(BaseModel):
    agent: str
    prompt: str = Field(min_length=1)
    workdir: str | None = None
    permission: Permission = "read_only"
    mcp_servers: list[str] = []
    session_id: str | None = None   # 續接既有對話
    title: str | None = None
    orchestrate: bool = False       # 總管模式：這個 agent 可以透過 MCP 把子任務派給其他 agent
    orchestrator_id: str | None = None  # 由哪個總管任務派出（由 MCP 工具填入）


class Task(BaseModel):
    id: str = Field(default_factory=lambda: uuid.uuid4().hex[:12])
    agent: str
    prompt: str
    title: str
    workdir: str
    permission: Permission = "read_only"
    mcp_servers: list[str] = []
    session_id: str | None = None
    parent_id: str | None = None        # 追問自哪個任務
    orchestrate: bool = False
    orchestrator_id: str | None = None  # 派出這個子任務的總管任務
    status: TaskStatus = TaskStatus.queued
    result: str | None = None
    error: str | None = None
    created_at: float = Field(default_factory=time.time)
    started_at: float | None = None
    finished_at: float | None = None


class Event(BaseModel):
    task_id: str
    type: EventType
    data: dict[str, Any] = {}
    ts: float = Field(default_factory=time.time)
    seq: int | None = None
