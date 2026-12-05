"""Hermes Agent（Nous Research）：`hermes chat --query-file - -Q --source tool`，提示詞走 stdin。

文件：https://hermes-agent.nousresearch.com/docs/reference/cli-commands
實測 v0.21.1（Windows）：
  - 沒有 `--format stream-json`（會被拒絕，結束代碼 2）
  - `-Q/--quiet` 只把最後的回覆以純文字印到 stdout，`session_id: <id>` 印到 stderr
  - `--resume <id>` 可以續接；`--source tool` 讓派工的對話不出現在使用者的 session 清單
若日後版本輸出 JSON 行，parse_line 仍會寬鬆解析（system / text / tool_use / tool_result / result）。
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunOutcome, RunSpec, RunState, clip

SESSION_RE = re.compile(r"^\s*session[_ ]id:\s*(\S+)\s*$", re.IGNORECASE)


def _first(obj: dict[str, Any], *keys: str) -> Any:
    for k in keys:
        if obj.get(k) not in (None, ""):
            return obj[k]
    return None


class HermesAdapter(AgentAdapter):
    name = "hermes"
    label = "Hermes"

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        argv = [exe, "chat", "--query-file", "-", "-Q", "--source", "tool"]
        if task.session_id:
            argv += ["--resume", task.session_id]
        if task.permission == "full":
            argv.append("--yolo")
        argv += self.cfg.extra_args
        return RunSpec(argv=argv, stdin_text=task.prompt)

    def _session_line(self, line: str, state: RunState) -> ParsedEvents | None:
        m = SESSION_RE.match(line)
        if not m:
            return None
        state.session_id = m.group(1)
        return [(EventType.session, {"session_id": state.session_id})]

    def parse_text_line(self, line: str, state: RunState) -> ParsedEvents:
        sess = self._session_line(line, state)
        if sess is not None:
            return sess
        state.extra.setdefault("plain", []).append(line)
        return [(EventType.message_delta, {"text": line + "\n"})]

    def parse_stderr_line(self, line: str, state: RunState) -> ParsedEvents:
        sess = self._session_line(line, state)
        if sess is not None:
            return sess
        return super().parse_stderr_line(line, state)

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
        # 其他 JSON（例如回覆本身就是 JSON）當成純文字回覆
        return self.parse_text_line(json.dumps(obj, ensure_ascii=False), state)

    def finalize(self, state: RunState, returncode: int) -> RunOutcome:
        plain = state.extra.get("plain")
        if state.result_text is None and not state.texts and plain:
            state.result_text = "\n".join(plain).strip()
        return super().finalize(state, returncode)

