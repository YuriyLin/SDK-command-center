"""任務追蹤 MCP 工具（stdio），給 Orchestrator 裡的總管用。

註冊一次就好（Claude Code，使用者層級）：
    claude mcp add --scope user command-center-tracker -e CC_URL=http://127.0.0.1:8700 -e CC_TOKEN=<token> \
        -- <python> -m app.tracker_mcp
（scripts/register-tracker-mcp.ps1 會幫你組好這行指令。）

只用標準函式庫實作 MCP 的 stdio JSON-RPC。
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

SERVER_INFO = {"name": "command-center-tracker", "version": "0.1.0"}
DEFAULT_PROTOCOL = "2025-06-18"


def _url() -> str:
    return os.environ.get("CC_URL", "http://127.0.0.1:8700").rstrip("/")


def _http(method: str, path: str, body: dict | None = None) -> Any:
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(_url() + path, data=data, method=method, headers={
        "Content-Type": "application/json", "X-CC-Token": os.environ.get("CC_TOKEN", ""),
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
        raise RuntimeError(f"指揮中心拒絕（{exc.code}）：{detail}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"連不到指揮中心 {_url()}：{exc.reason}") from exc


def _actor(actor: str | None) -> str:
    return actor or os.environ.get("CC_ACTOR", "總管")


def _brief(t: dict) -> dict:
    keys = ("id", "title", "goal", "state", "stage", "next_step", "views", "done_criteria")
    out = {k: t.get(k) for k in keys}
    out["pending_decisions"] = [d["question"] for d in t.get("decisions", []) if d["status"] == "pending"]
    out["open_blockers"] = [b["description"] for b in t.get("blockers", []) if b["status"] == "open"]
    out["delegations"] = [{k: d.get(k) for k in ("id", "agent", "role", "status", "session_id")}
                          for d in t.get("delegations", [])]
    return out


# ---------- 工具 ----------

def track_task_list(view: str = "all") -> Any:
    return [_brief(t) for t in _http("GET", f"/api/tracker/tasks?view={urllib.parse.quote(view)}")]


def track_task_create(title: str, goal: str, done_criteria: list[str] | None = None, scope: str = "",
                      stage: str = "", next_step: str = "", project_id: str | None = None,
                      actor: str | None = None) -> Any:
    body = {"title": title, "goal": goal, "done_criteria": done_criteria or [], "scope": scope,
            "stage": stage, "next_step": next_step, "project_id": project_id or os.environ.get("AO_PROJECT_ID"),
            "orchestrator_session_id": os.environ.get("AO_SESSION_ID"), "actor": _actor(actor)}
    return _brief(_http("POST", "/api/tracker/tasks", body))


def track_task_get(task_id: str) -> Any:
    t = _http("GET", f"/api/tracker/tasks/{task_id}")
    out = _brief(t)
    out["recent_timeline"] = [{k: e.get(k) for k in ("type", "title", "summary", "check")} for e in t["timeline"][-10:]]
    return out


def track_task_update(task_id: str, stage: str | None = None, next_step: str | None = None,
                      state: str | None = None, scope: str | None = None,
                      done_criteria: list[str] | None = None, actor: str | None = None) -> Any:
    body = {k: v for k, v in {"stage": stage, "next_step": next_step, "state": state, "scope": scope,
                              "done_criteria": done_criteria}.items() if v is not None}
    body["actor"] = _actor(actor)
    return _brief(_http("PATCH", f"/api/tracker/tasks/{task_id}", body))


def track_milestone(task_id: str, title: str, summary: str, check: str = "unverified",
                    evidence: list[str] | None = None, findings: list[str] | None = None,
                    limits: list[str] | None = None, stage: str | None = None,
                    next_step: str | None = None, delegation_ids: list[str] | None = None,
                    reviewer_delegation_id: str | None = None, actor: str | None = None) -> Any:
    body = {"title": title, "summary": summary, "check": check, "evidence": evidence or [],
            "findings": findings or [], "limits": limits or [], "stage": stage, "next_step": next_step,
            "delegation_ids": delegation_ids or [], "reviewer_delegation_id": reviewer_delegation_id,
            "actor": _actor(actor)}
    return _http("POST", f"/api/tracker/tasks/{task_id}/milestones", body)


def track_decision_request(task_id: str, question: str, options: list[str], recommended: int | None = None,
                           context: str = "", actor: str | None = None) -> Any:
    body = {"question": question, "options": options, "recommended": recommended, "context": context,
            "actor": _actor(actor)}
    item = _http("POST", f"/api/tracker/tasks/{task_id}/decisions", body)
    return {"decision_id": item["id"], "status": item["status"],
            "note": "已送到使用者的「等你決定」。請停下來等，使用者的選擇會以 [決定] 開頭的訊息傳回。"}


def track_blocker(task_id: str, description: str, needs: str = "", actor: str | None = None) -> Any:
    return _http("POST", f"/api/tracker/tasks/{task_id}/blockers",
                 {"description": description, "needs": needs, "actor": _actor(actor)})


def track_blocker_clear(blocker_id: str, resolution: str = "", actor: str | None = None) -> Any:
    return _http("POST", f"/api/tracker/blockers/{blocker_id}/clear",
                 {"resolution": resolution, "actor": _actor(actor)})


def track_delegation(task_id: str, agent: str, brief: str, role: str = "", session_id: str | None = None,
                     depends_on: list[str] | None = None, actor: str | None = None) -> Any:
    return _http("POST", f"/api/tracker/tasks/{task_id}/delegations",
                 {"agent": agent, "brief": brief, "role": role, "session_id": session_id,
                  "depends_on": depends_on or [], "actor": _actor(actor)})


def track_delegation_update(delegation_id: str, status: str | None = None, result: str | None = None,
                            actor: str | None = None) -> Any:
    return _http("PATCH", f"/api/tracker/delegations/{delegation_id}",
                 {"status": status, "result": result, "actor": _actor(actor)})


def track_task_complete(task_id: str, summary: str, evidence: list[str] | None = None, failed: bool = False,
                        actor: str | None = None) -> Any:
    return _brief(_http("POST", f"/api/tracker/tasks/{task_id}/complete",
                        {"summary": summary, "evidence": evidence or [], "failed": failed, "actor": _actor(actor)}))


def list_roles() -> Any:
    return _http("GET", "/api/roles")


_S = {"type": "string"}
_L = {"type": "array", "items": {"type": "string"}}
_ACTOR = {"type": "string", "description": "記錄者名稱，預設「總管」"}

TOOLS: dict[str, tuple[Any, str, dict]] = {
    "track_task_list": (track_task_list, "列出追蹤中的任務。view: running/awaiting/monitoring/delegated/done/all。", {
        "type": "object", "properties": {"view": {"type": "string", "default": "all"}},
    }),
    "track_task_create": (track_task_create, (
        "為多步驟或長時間的工作建立一筆追蹤任務（簡單問答不要建）。done_criteria 要是可驗證的條列。"
    ), {
        "type": "object",
        "properties": {"title": _S, "goal": _S, "done_criteria": _L, "scope": _S, "stage": _S,
                       "next_step": _S, "project_id": _S, "actor": _ACTOR},
        "required": ["title", "goal"],
    }),
    "track_task_get": (track_task_get, "查看任務狀態、待決定、阻塞、委派與最近的時間軸。", {
        "type": "object", "properties": {"task_id": _S}, "required": ["task_id"],
    }),
    "track_task_update": (track_task_update, (
        "更新目前階段、下一步、範圍或狀態（active/monitoring/paused/cancelled）。完成請用 track_task_complete。"
    ), {
        "type": "object",
        "properties": {"task_id": _S, "stage": _S, "next_step": _S, "scope": _S, "done_criteria": _L,
                       "state": {"type": "string", "enum": ["active", "monitoring", "paused", "cancelled"]},
                       "actor": _ACTOR},
        "required": ["task_id"],
    }),
    "track_milestone": (track_milestone, (
        "記一個有意義的里程碑（不要記微小步驟）。summary 寫實際結果。"
        "check=passed 必須附 evidence；沒驗證就用 unverified。"
        "屬於某些子任務時用 delegation_ids 指出（委派 id）；是審查結論時，reviewer_delegation_id 填審查員的委派 id"
        "（必須是另一個已完成的委派），check 用 passed 或 failed。只有這樣子任務才算通過獨立驗收。"
    ), {
        "type": "object",
        "properties": {"task_id": _S, "title": _S, "summary": _S,
                       "check": {"type": "string", "enum": ["passed", "partial", "failed", "unverified"]},
                       "evidence": _L, "findings": _L, "limits": _L, "stage": _S, "next_step": _S,
                       "delegation_ids": _L, "reviewer_delegation_id": _S, "actor": _ACTOR},
        "required": ["task_id", "title", "summary"],
    }),
    "track_decision_request": (track_decision_request, (
        "請使用者拍板：2–4 個選項，recommended 是建議選項的索引（從 0 開始）。送出後停下來等回覆。"
    ), {
        "type": "object",
        "properties": {"task_id": _S, "question": _S, "options": _L, "recommended": {"type": "integer"},
                       "context": _S, "actor": _ACTOR},
        "required": ["task_id", "question", "options"],
    }),
    "track_blocker": (track_blocker, "記錄阻塞：卡在哪裡、需要什麼才能解除。", {
        "type": "object", "properties": {"task_id": _S, "description": _S, "needs": _S, "actor": _ACTOR},
        "required": ["task_id", "description"],
    }),
    "track_blocker_clear": (track_blocker_clear, "解除阻塞。", {
        "type": "object", "properties": {"blocker_id": _S, "resolution": _S, "actor": _ACTOR},
        "required": ["blocker_id"],
    }),
    "track_delegation": (track_delegation, (
        "派工給 worker 後立刻記錄（附 worker 的 session id 與角色）。"
        "這個子任務要等其他子任務完成才能開始時，depends_on 填那些委派的 id。"
    ), {
        "type": "object",
        "properties": {"task_id": _S, "agent": _S, "brief": _S, "role": _S, "session_id": _S,
                       "depends_on": _L, "actor": _ACTOR},
        "required": ["task_id", "agent", "brief"],
    }),
    "track_delegation_update": (track_delegation_update, "worker 回報後寫入結果；status: running/done/failed。", {
        "type": "object",
        "properties": {"delegation_id": _S, "status": _S, "result": _S, "actor": _ACTOR},
        "required": ["delegation_id"],
    }),
    "track_task_complete": (track_task_complete, (
        "整個任務完成（必須附結果摘要與 evidence，且沒有未解阻塞與待決定）或失敗（failed=true）。"
    ), {
        "type": "object",
        "properties": {"task_id": _S, "summary": _S, "evidence": _L, "failed": {"type": "boolean"},
                       "actor": _ACTOR},
        "required": ["task_id", "summary"],
    }),
    "list_roles": (list_roles, "列出團隊角色、各自的 harness、職責與並行上限。", {
        "type": "object", "properties": {},
    }),
}


def handle(msg: dict) -> dict | None:
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        result: Any = {"protocolVersion": (msg.get("params") or {}).get("protocolVersion", DEFAULT_PROTOCOL),
                       "capabilities": {"tools": {}}, "serverInfo": SERVER_INFO}
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (_, d, s) in TOOLS.items()]}
    elif method == "tools/call":
        params = msg.get("params") or {}
        name = params.get("name")
        if name not in TOOLS:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": f"未知工具 {name}"}}
        try:
            out = TOOLS[name][0](**(params.get("arguments") or {}))
            result = {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False, indent=2)}]}
        except Exception as exc:  # noqa: BLE001  工具錯誤回給模型看
            result = {"content": [{"type": "text", "text": str(exc)}], "isError": True}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"不支援 {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def main() -> None:
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except json.JSONDecodeError:
            continue
        for m in (msg if isinstance(msg, list) else [msg]):
            reply = handle(m)
            if reply is not None:
                sys.stdout.buffer.write((json.dumps(reply, ensure_ascii=False) + "\n").encode("utf-8"))
                sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
