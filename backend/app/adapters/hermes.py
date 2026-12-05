"""Hermes Agent（Nous Research）：`hermes chat --query-file - --oneshot --format stream-json`。

文件：https://hermes-agent.nousresearch.com/docs/reference/cli-commands
事件種類：system、text、tool_use、tool_result、result。欄位名稱文件沒寫完整，這裡寬鬆解析。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunSpec, RunState, clip


def _first(obj: dict[str, Any], *keys: str) -> Any:
    for k in keys:
        if obj.get(k) not in (None, ""):
            return obj[k]
    return None


class HermesAdapter(AgentAdapter):
    name = "hermes"
    label = "Hermes"
    supports_resume = False  # 續接旗標在 -q 單次模式下的行為尚未確認

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        argv = [exe, "chat", "--query-file", "-", "--oneshot", "--format", "stream-json"]
        if task.permission == "full":
            argv.append("--yolo")
        argv += self.cfg.extra_args
        return RunSpec(argv=argv, stdin_text=task.prompt)

    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents:
        t = obj.get("type")
        if t == "system":
            sid = _first(obj, "session_id", "session")
            if sid:
                state.session_id = str(sid)
                return [(EventType.session, {"session_id": state.session_id})]
            return [(EventType.log, {"stream": "system", "text": clip(obj)})]
        if t == "text":
            text = _first(obj, "text", "content", "delta") or ""
            state.texts.append(text)
            return [(EventType.message, {"text": text})]
        if t == "tool_use":
            return [(EventType.tool_call, {
                "name": _first(obj, "name", "tool"),
                "input": clip(_first(obj, "input", "arguments", "args")),
            })]
        if t == "tool_result":
            return [(EventType.tool_result, {
                "is_error": bool(obj.get("is_error") or obj.get("error")),
                "output": clip(_first(obj, "output", "content", "result")),
            })]
        if t == "result":
            text = _first(obj, "result", "text", "response")
            if isinstance(text, str):
                state.result_text = text
            if obj.get("exit_code") not in (0, None):
                state.error = _first(obj, "error", "message") or f"Hermes 結束代碼 {obj.get('exit_code')}"
            sid = _first(obj, "session_id")
            if sid:
                state.session_id = str(sid)
            return []
        return [(EventType.log, {"stream": "stdout", "text": clip(obj)})]
