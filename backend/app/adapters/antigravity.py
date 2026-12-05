"""Antigravity CLI：`agy -p <提示詞> --output-format stream-json`。

文件：https://antigravity.google/docs/cli/headless
已知問題：https://github.com/google-antigravity/antigravity-cli/issues/76
  在非終端機（子行程）下 stdout 有時是空的。這裡的對策：
  1. stdin 接 DEVNULL（避免卡住）
  2. 若結束時沒拿到回覆，從本機 transcript 讀回最後一則回覆
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..models import EventType, Task
from .base import AgentAdapter, ParsedEvents, RunOutcome, RunSpec, RunState, clip

PERMISSION_FLAGS = {
    # headless 沒有核准提示，需要核准的動作會被拒絕但不中斷
    "read_only": ["--sandbox"],
    "edit": [],
    "full": ["--dangerously-skip-permissions"],
}

AGY_HOME = Path.home() / ".gemini" / "antigravity-cli"


class AntigravityAdapter(AgentAdapter):
    name = "antigravity"
    label = "Antigravity"

    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec:
        argv = [exe, "-p", task.prompt, "--output-format", "stream-json"]
        argv += PERMISSION_FLAGS[task.permission]
        if task.session_id:
            argv += ["--conversation", task.session_id]
        argv += self.cfg.extra_args
        return RunSpec(argv=argv, stdin_text=None, prompt_in_argv=True)

    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents:
        ev = obj.get("event")
        if ev == "init":
            init = obj.get("init") or {}
            return [(EventType.log, {"stream": "system", "text": (
                f"Antigravity 啟動：model={init.get('model')} 權限={init.get('permission_mode')} cwd={init.get('cwd')}"
            )})]

        if ev == "step_update":
            su = obj.get("step_update") or {}
            out: ParsedEvents = []
            cid = su.get("conversation_id")
            if cid and cid != state.session_id:
                state.session_id = cid
                out.append((EventType.session, {"session_id": cid}))
            delta = su.get("text_delta")
            if delta:
                state.extra.setdefault("buf", []).append(delta)
                out.append((EventType.message_delta, {"text": delta, "step": su.get("step_index")}))
            if su.get("step_type") == "tool" and su.get("state") == "DONE":
                info = su.get("tool_info") or {}
                out.append((EventType.tool_call, {
                    "name": info.get("name") or su.get("tool_name"),
                    "input": clip(info.get("parameters")),
                }))
                out.append((EventType.tool_result, {
                    "is_error": bool(info.get("error")),
                    "output": clip(info.get("error") or info.get("output")),
                }))
            if su.get("subagent_info"):
                out.append((EventType.log, {"stream": "system", "text": f"子 agent：{clip(su['subagent_info'])}"}))
            return out

        if ev == "result":
            res = obj.get("result") or {}
            state.session_id = res.get("conversation_id") or state.session_id
            state.result_text = res.get("response")
            state.extra["usage"] = res.get("usage")
            status = res.get("status")
            if status and status != "SUCCESS":
                state.error = (res.get("error") or {}).get("message") if isinstance(res.get("error"), dict) else (res.get("error") or f"Antigravity 狀態 {status}")
            return []

        return [(EventType.log, {"stream": "stdout", "text": clip(obj)})]

    def finalize(self, state: RunState, returncode: int) -> RunOutcome:
        if state.result_text is None and state.extra.get("buf"):
            state.result_text = "".join(state.extra["buf"])
        if not state.result_text and returncode == 0:
            recovered = recover_from_transcript(state.session_id)
            if recovered:
                state.result_text = recovered
            else:
                state.error = state.error or "Antigravity 沒有輸出任何回覆（可能是已知的非終端機輸出問題，見 issue #76）"
        return super().finalize(state, returncode)


def recover_from_transcript(conversation_id: str | None) -> str | None:
    """從 ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl 讀最後一則回覆（盡力而為）。"""
    if not conversation_id:
        return None
    path = AGY_HOME / "brain" / conversation_id / ".system_generated" / "logs" / "transcript.jsonl"
    if not path.exists():
        return None
    last: str | None = None
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if "PLANNER_RESPONSE" in json.dumps(obj)[:500]:
            for key in ("response", "text", "content", "message"):
                val = obj.get(key) if isinstance(obj, dict) else None
                if isinstance(val, str) and val.strip():
                    last = val
                    break
    return last
