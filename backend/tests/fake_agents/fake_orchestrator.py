#!/usr/bin/env python3
"""測試用假總管：模擬 Claude Code 透過 command-center MCP 工具派子任務、等結果、彙整。"""
import json, subprocess, sys

if "--version" in sys.argv:
    print("fake-orchestrator 1.0"); sys.exit(0)
prompt = sys.stdin.read()
argv = sys.argv[1:]
def out(o): print(json.dumps(o, ensure_ascii=False), flush=True)
out({"type": "system", "subtype": "init", "session_id": "boss-1", "model": "x"})

cfg = json.load(open(argv[argv.index("--mcp-config") + 1], encoding="utf-8"))["mcpServers"]["command-center"]
assert "mcp__command-center" in argv[argv.index("--allowedTools") + 1]
srv = subprocess.Popen([cfg["command"], *cfg["args"]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                       env={**__import__("os").environ, **cfg["env"]}, text=True, encoding="utf-8")
n = 0
def rpc(method, params=None):
    global n; n += 1
    srv.stdin.write(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params or {}}) + "\n")
    srv.stdin.flush()
    return json.loads(srv.stdout.readline())
def call(name, **args):
    r = rpc("tools/call", {"name": name, "arguments": args})["result"]
    out({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": f"t{n}", "name": f"mcp__command-center__{name}", "input": args}]}})
    text = r["content"][0]["text"]
    return text if r.get("isError") else json.loads(text)

rpc("initialize", {"protocolVersion": "2025-06-18"})
names = [t["name"] for t in rpc("tools/list")["result"]["tools"]]
assert "dispatch_task" in names
agents = call("list_agents")
a = call("dispatch_task", agent="codex", prompt="子任務 A")
b = call("dispatch_task", agent="codex", prompt="子任務 B")
too_much = call("dispatch_task", agent="codex", prompt="X", permission="full")
nested = call("dispatch_task", agent="codex", prompt="Y")  # 正常
waited = call("wait_for_tasks", task_ids=[a["id"], b["id"], nested["id"]], timeout_seconds=30)
srv.stdin.close(); srv.wait(timeout=5)
summary = " | ".join(t["result"] for t in waited["tasks"])
out({"type": "result", "subtype": "success", "session_id": "boss-1",
     "result": f"彙整：{summary} || 權限檢查：{too_much} || agents={len(agents)}"})
