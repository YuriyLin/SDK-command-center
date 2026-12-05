"""自動化腳本：照 config.yaml 註冊的命令執行，逐行回報 stdout/stderr。"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..config import AgentConfig, ScriptConfig
from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunOutcome, RunSpec, RunState, clip


class ScriptAdapter(AgentAdapter):
    name = "script"
    label = "腳本"
    supports_resume = False

    def __init__(self, script_name: str, script: ScriptConfig):
        super().__init__(AgentConfig(command=script.command[0]))
        self.script_name = script_name
        self.script = script

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        return RunSpec(argv=[exe, *self.script.command[1:]])

    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents:
        return [(EventType.log, {"stream": "stdout", "text": clip(obj)})]

    async def _read_stdout(self, proc, state, emit) -> None:  # type: ignore[override]
        tail: list[str] = []
        async for raw in proc.stdout:
            line = raw.decode("utf-8", errors="replace").rstrip()
            tail = (tail + [line])[-200:]
            await emit(EventType.log, {"stream": "stdout", "text": clip(line)})
        state.result_text = "\n".join(tail)

    def finalize(self, state: RunState, returncode: int) -> RunOutcome:
        ok = returncode == 0
        return RunOutcome(ok, state.result_text, None if ok else f"腳本結束代碼 {returncode}", None)
