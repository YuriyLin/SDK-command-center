"""Claude Code：`claude -p --output-format stream-json --verbose`，提示詞走 stdin。

文件：https://code.claude.com/docs/en/headless
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunSpec, RunState, clip

PERMISSION_FLAGS = {
    # -p 模式沒有人能按「允許」，需要核准的動作會被拒絕；dontAsk 讓唯讀動作照常執行
    "read_only": ["--permission-mode", "dontAsk"],
    "edit": ["--permission-mode", "acceptEdits"],
    "full": ["--permission-mode", "bypassPermissions"],
}


class ClaudeCodeAdapter(AgentAdapter):
    name = "claude-code"
    label = "Claude Code"
    supports_mcp = True

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        argv = [exe, "-p", "--output-format", "stream-json", "--verbose"]
        argv += PERMISSION_FLAGS[task.permission]
        if task.session_id:
            argv += ["--resume", task.session_id]
        if mcp_config:
            argv += ["--mcp-config", str(mcp_config)]
        argv += self.cfg.extra_args
        return RunSpec(argv=argv, stdin_text=task.prompt)

    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents:
        out: ParsedEvents = []
        t = obj.get("type")
        if t == "system":
            sub = obj.get("subtype")
            if sub == "init":
                state.session_id = obj.get("session_id")
                out.append((EventType.session, {
                    "session_id": state.session_id,
                    "model": obj.get("model"),
                    "mcp_servers": obj.get("mcp_servers"),
                }))
            elif sub == "permission_denied":
                out.append((EventType.log, {"stream": "system", "text": f"權限被拒：{clip(obj)}"}))
            elif sub == "api_retry":
                out.append((EventType.log, {"stream": "system", "text": f"API 重試第 {obj.get('attempt')} 次（{obj.get('error')}）"}))
            return out

        if t == "assistant":
            for block in obj.get("message", {}).get("content", []) or []:
                bt = block.get("type")
                if bt == "text" and block.get("text"):
                    state.texts.append(block["text"])
                    out.append((EventType.message, {"text": block["text"]}))
                elif bt == "thinking" and block.get("thinking"):
                    out.append((EventType.thought, {"text": clip(block["thinking"])}))
                elif bt == "tool_use":
                    out.append((EventType.tool_call, {
                        "id": block.get("id"),
                        "name": block.get("name"),
                        "input": clip(block.get("input")),
                    }))
                    if block.get("name") in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
                        path = (block.get("input") or {}).get("file_path")
                        if path:
                            # 等 tool_result 成功才回報：權限被拒時檔案根本沒寫
                            state.extra.setdefault("pending_writes", {})[block.get("id")] = (path, block.get("name"))
            return out

        if t == "user":
            for block in obj.get("message", {}).get("content", []) or []:
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    content = block.get("content")
                    if isinstance(content, list):
                        content = "\n".join(c.get("text", "") for c in content if isinstance(c, dict))
                    out.append((EventType.tool_result, {
                        "id": block.get("tool_use_id"),
                        "is_error": bool(block.get("is_error")),
                        "output": clip(content),
                    }))
                    pending = state.extra.get("pending_writes", {}).pop(block.get("tool_use_id"), None)
                    if pending and not block.get("is_error"):
                        out.append((EventType.file_change, {"path": pending[0], "tool": pending[1]}))
            return out

        if t == "rate_limit_event":
            return out  # 每回合都會送一次額度狀態，不需要顯示

        if t == "result":
            state.session_id = obj.get("session_id") or state.session_id
            state.result_text = obj.get("result")
            state.extra["cost_usd"] = obj.get("total_cost_usd")
            if obj.get("is_error") or obj.get("subtype") not in (None, "success"):
                state.error = obj.get("result") or f"Claude Code 回報 {obj.get('subtype')}"
            return out

        return [(EventType.log, {"stream": "stdout", "text": clip(obj)})]
