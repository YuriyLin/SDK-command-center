#!/usr/bin/env python3
"""測試用假 agent：依環境變數 FAKE_KIND 印出各家 CLI 的串流格式。"""
import json, os, sys, time

kind = os.environ.get("FAKE_KIND", "claude")
if "--version" in sys.argv:
    print(f"fake-{kind} 1.0"); sys.exit(0)
prompt = sys.stdin.read() if not sys.stdin.isatty() else ""
if kind == "antigravity":
    prompt = sys.argv[sys.argv.index("-p") + 1]
if "SLEEP" in prompt:
    time.sleep(60)
open("out.txt", "w", encoding="utf-8").write("argv=" + json.dumps(sys.argv[1:]) + "\nprompt=" + prompt)
def p(o): print(json.dumps(o), flush=True)
if kind == "claude":
    p({"type": "system", "subtype": "init", "session_id": "sess-1", "model": "x"})
    p({"type": "assistant", "message": {"content": [{"type": "text", "text": "hi"}, {"type": "tool_use", "id": "t1", "name": "Write", "input": {"file_path": "out.txt"}}]}})
    p({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}})
    p({"type": "result", "subtype": "success", "result": "done: " + prompt, "session_id": "sess-1", "total_cost_usd": 0.01})
elif kind == "codex":
    p({"type": "thread.started", "thread_id": "th-1"})
    p({"type": "item.completed", "item": {"type": "command_execution", "command": "ls", "aggregated_output": "a", "exit_code": 0}})
    p({"type": "item.completed", "item": {"type": "agent_message", "text": "done: " + prompt}})
    p({"type": "turn.completed", "usage": {}})
elif kind == "antigravity":
    p({"event": "init", "init": {"model": "g", "permission_mode": "request-review", "cwd": "."}})
    p({"event": "step_update", "step_update": {"conversation_id": "c-1", "text_delta": "do"}})
    p({"event": "step_update", "step_update": {"conversation_id": "c-1", "text_delta": "ne"}})
    p({"event": "result", "result": {"conversation_id": "c-1", "status": "SUCCESS", "response": "done: " + prompt}})
elif kind == "hermes":
    # v0.21 的 -Q 模式：回覆是純文字（stdout），session 資訊在 stderr
    if "--format" in sys.argv:
        print("hermes: error: unrecognized arguments: --format", file=sys.stderr); sys.exit(2)
    sys.stdout.reconfigure(encoding="utf-8")
    print("line one\n\n  done: " + prompt, flush=True)
    print("session_id: h-1", file=sys.stderr, flush=True)
elif kind == "fail":
    print("boom", file=sys.stderr); sys.exit(3)
