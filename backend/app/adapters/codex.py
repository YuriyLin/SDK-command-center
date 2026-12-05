"""Codex：`codex exec --json`，提示詞用 `-` 從 stdin 讀。

文件：https://learn.chatgpt.com/docs/non-interactive-mode.md
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunSpec, RunState, clip

SANDBOX = {"read_only": "read-only", "edit": "workspace-write", "full": "danger-full-access"}


class CodexAdapter(AgentAdapter):
    name = "codex"
    label = "Codex"

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        argv = [exe, "exec", "--json", "--skip-git-repo-check", "--sandbox", SANDBOX[task.permission]]
        argv += self.cfg.extra_args
        if task.session_id:
            argv += ["resume", task.session_id]
        argv.append("-")
        return RunSpec(argv=argv, stdin_text=task.prompt)

    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents:
        t = obj.get("type", "")
        if t == "thread.started":
            state.session_id = obj.get("thread_id")
            return [(EventType.session, {"session_id": state.session_id})]
        if t == "turn.failed":
            state.error = (obj.get("error") or {}).get("message") or "Codex 回合失敗"
            return [(EventType.log, {"stream": "system", "text": state.error})]
        if t == "error":
            state.error = obj.get("message") or "Codex 錯誤"
            return [(EventType.log, {"stream": "system", "text": state.error})]
        if t == "turn.completed":
            state.extra["usage"] = obj.get("usage")
            return []
        if t in ("turn.started", "item.started", "item.updated"):
            return []
        if t == "item.completed":
            return self._item(obj.get("item") or {}, state)
        return [(EventType.log, {"stream": "stdout", "text": clip(obj)})]

    def _item(self, item: dict[str, Any], state: RunState) -> ParsedEvents:
        it = item.get("type") or item.get("item_type")
        if it == "agent_message":
            text = item.get("text", "")
            state.texts.append(text)
            state.result_text = text  # Codex 的最後一則訊息就是產出
            return [(EventType.message, {"text": text})]
        if it == "reasoning":
            return [(EventType.thought, {"text": clip(item.get("text", ""))})]
        if it == "command_execution":
            return [
                (EventType.tool_call, {"name": "shell", "input": item.get("command")}),
                (EventType.tool_result, {
                    "exit_code": item.get("exit_code"),
                    "is_error": item.get("exit_code") not in (0, None),
                    "output": clip(item.get("aggregated_output", "")),
                }),
            ]
        if it == "file_change":
            return [(EventType.file_change, {"path": c.get("path"), "kind": c.get("kind")})
                    for c in item.get("changes", []) or []]
        if it == "mcp_tool_call":
            return [(EventType.tool_call, {
                "name": f"{item.get('server')}.{item.get('tool')}",
                "input": clip(item.get("arguments")),
                "status": item.get("status"),
            })]
        if it == "web_search":
            return [(EventType.tool_call, {"name": "web_search", "input": item.get("query")})]
        if it in ("todo_list", "plan_update"):
            return [(EventType.thought, {"text": clip(item.get("items") or item)})]
        if it == "error":
            return [(EventType.log, {"stream": "system", "text": item.get("message")})]
        return [(EventType.log, {"stream": "stdout", "text": clip(item)})]
