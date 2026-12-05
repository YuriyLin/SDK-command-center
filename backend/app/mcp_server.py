"""指揮中心的 MCP 工具（stdio）：讓一個 agent 當「總管」，把子任務派給其他 agent。

由後端在總管任務啟動時自動帶入，不需要手動設定。也可以單獨執行：
    CC_URL=http://127.0.0.1:8700 CC_TOKEN=... python -m app.mcp_server

只用標準函式庫實作 MCP 的 stdio JSON-RPC，避免額外依賴。
環境變數：
    CC_URL          指揮中心後端位址
    CC_TOKEN        存取 token
    CC_PARENT_TASK  總管任務 id（子任務會掛在它底下）
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from typing import Any

SERVER_INFO = {"name": "command-center", "version": "0.1.0"}
DEFAULT_PROTOCOL = "2025-06-18"
FINISHED = {"completed", "failed", "cancelled"}
MAX_WAIT = 600

URL = os.environ.get("CC_URL", "http://127.0.0.1:8700").rstrip("/")
TOKEN = os.environ.get("CC_TOKEN", "")
PARENT = os.environ.get("CC_PARENT_TASK") or None


def _http(method: str, path: str, body: dict | None = None) -> Any:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(URL + path, data=data, method=method, headers={
        "Content-Type": "application/json", "X-CC-Token": TOKEN,
    })
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return json.loads(res.read().decode())
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode(errors="replace")
        try:
            detail = json.loads(detail).get("detail", detail)
        except Exception:  # noqa: BLE001
            pass
        raise RuntimeError(f"指揮中心回應 {exc.code}：{detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"連不到指揮中心 {URL}：{exc.reason}") from exc


def _summary(t: dict) -> dict:
    return {k: t.get(k) for k in ("id", "agent", "title", "status", "result", "error", "session_id", "workdir")}


# ---------- 工具 ----------

def list_agents() -> Any:
    return [
        {"name": a["name"], "label": a["label"], "available": a["health"]["ok"],
         "supports_followup": a["supports_resume"]}
        for a in _http("GET", "/api/agents")
    ]


def dispatch_task(agent: str, prompt: str, permission: str = "read_only", workdir: str | None = None,
                  title: str | None = None) -> Any:
    body = {"agent": agent, "prompt": prompt, "permission": permission, "workdir": workdir,
            "title": title, "orchestrator_id": PARENT}
    return _summary(_http("POST", "/api/tasks", body))


def get_task(task_id: str) -> Any:
    return _summary(_http("GET", f"/api/tasks/{task_id}"))


def wait_for_tasks(task_ids: list[str], timeout_seconds: int = 300) -> Any:
    deadline = time.time() + min(max(timeout_seconds, 1), MAX_WAIT)
    while True:
        tasks = [_http("GET", f"/api/tasks/{tid}") for tid in task_ids]
        if all(t["status"] in FINISHED for t in tasks) or time.time() >= deadline:
            return {"all_finished": all(t["status"] in FINISHED for t in tasks),
                    "tasks": [_summary(t) for t in tasks]}
        time.sleep(2)


def follow_up(task_id: str, prompt: str) -> Any:
    return _summary(_http("POST", f"/api/tasks/{task_id}/followup", {"prompt": prompt}))


def cancel_task(task_id: str) -> Any:
    return _summary(_http("POST", f"/api/tasks/{task_id}/cancel"))


TOOLS: dict[str, tuple[Any, str, dict]] = {
    "list_agents": (list_agents, "列出指揮中心可以派工的 agent 及是否可用。", {
        "type": "object", "properties": {},
    }),
    "dispatch_task": (dispatch_task, (
        "把一個子任務派給指定的 agent，立刻回傳任務 id（不等它完成）。"
        "可以一次派多個平行執行，再用 wait_for_tasks 等結果。"
        "permission 不能超過總管自己的權限；workdir 留空會建立新的資料夾。"
    ), {
        "type": "object",
        "properties": {
            "agent": {"type": "string", "description": "agent 名稱，例如 codex、hermes、antigravity"},
            "prompt": {"type": "string", "description": "給該 agent 的完整、可獨立理解的任務說明"},
            "permission": {"type": "string", "enum": ["read_only", "edit", "full"], "default": "read_only"},
            "workdir": {"type": "string", "description": "工作資料夾的絕對路徑（選填）"},
            "title": {"type": "string", "description": "簡短標題（選填）"},
        },
        "required": ["agent", "prompt"],
    }),
    "get_task": (get_task, "查詢單一任務的狀態與結果。", {
        "type": "object", "properties": {"task_id": {"type": "string"}}, "required": ["task_id"],
    }),
    "wait_for_tasks": (wait_for_tasks, (
        f"等待一個或多個任務結束（最多 {MAX_WAIT} 秒），回傳每個任務的狀態和結果。"
        "若 all_finished 是 false，代表還沒全部完成，可以再呼叫一次。"
    ), {
        "type": "object",
        "properties": {
            "task_ids": {"type": "array", "items": {"type": "string"}},
            "timeout_seconds": {"type": "integer", "default": 300},
        },
        "required": ["task_ids"],
    }),
    "follow_up": (follow_up, "對已完成的子任務在同一個對話裡追問，回傳新的任務 id。", {
        "type": "object",
        "properties": {"task_id": {"type": "string"}, "prompt": {"type": "string"}},
        "required": ["task_id", "prompt"],
    }),
    "cancel_task": (cancel_task, "取消一個執行中的子任務。", {
        "type": "object", "properties": {"task_id": {"type": "string"}}, "required": ["task_id"],
    }),
}


# ---------- JSON-RPC over stdio ----------

def handle(msg: dict) -> dict | None:
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:
        return None  # 通知，不回應
    try:
        if method == "initialize":
            result: Any = {
                "protocolVersion": (msg.get("params") or {}).get("protocolVersion", DEFAULT_PROTOCOL),
                "capabilities": {"tools": {}},
                "serverInfo": SERVER_INFO,
            }
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": [
                {"name": n, "description": d, "inputSchema": s} for n, (_, d, s) in TOOLS.items()
            ]}
        elif method == "tools/call":
            params = msg.get("params") or {}
            name = params.get("name")
            if name not in TOOLS:
                return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"未知工具 {name}"}}
            try:
                out = TOOLS[name][0](**(params.get("arguments") or {}))
                result = {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False, indent=2)}]}
            except Exception as exc:  # noqa: BLE001  工具錯誤回給模型看，不是協定錯誤
                result = {"content": [{"type": "text", "text": str(exc)}], "isError": True}
        else:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"不支援 {method}"}}
        return {"jsonrpc": "2.0", "id": mid, "result": result}
    except Exception as exc:  # noqa: BLE001
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": str(exc)}}


def main() -> None:
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer
    for raw in stdin:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        msgs = msg if isinstance(msg, list) else [msg]
        replies = [r for r in (handle(m) for m in msgs) if r is not None]
        for r in replies:
            stdout.write((json.dumps(r, ensure_ascii=False) + "\n").encode("utf-8"))
            stdout.flush()


if __name__ == "__main__":
    main()
