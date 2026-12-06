"""Orchestrator 橋接、團隊角色、任務追蹤、追蹤 MCP 的測試（用假的 AO daemon）。"""
import json
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from app.config import AOConfig, ServerConfig, Settings
from app.main import create_app
from fake_ao import FakeAO

BACKEND = Path(__file__).resolve().parents[1]


def free_port() -> int:
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


def serve(app, port):
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning"))
    th = threading.Thread(target=server.run, daemon=True); th.start()
    while not server.started:
        time.sleep(0.05)
    return server, th


def wait_for(fn, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        v = fn()
        if v:
            return v
        time.sleep(0.1)
    raise AssertionError("timeout")


@pytest.fixture
def env(tmp_path, monkeypatch):
    fake = FakeAO()
    ao_port = free_port()
    ao_server, ao_th = serve(fake.app, ao_port)
    run_file = tmp_path / "running.json"
    run_file.write_text(json.dumps({"pid": 1, "port": ao_port, "startedAt": "now"}))  # 用埠號探索
    roles = tmp_path / "roles.yaml"
    roles.write_text((BACKEND.parent / "roles.yaml").read_text(encoding="utf-8"), encoding="utf-8")
    monkeypatch.setenv("CC_ROLES", str(roles))
    port = free_port()
    settings = Settings(server=ServerConfig(port=port), data_dir=tmp_path / "data", token="tok",
                        ao=AOConfig(run_file=run_file), agents={})
    settings.workspaces_dir.mkdir(parents=True)
    server, th = serve(create_app(settings), port)
    client = httpx.Client(base_url=f"http://127.0.0.1:{port}", headers={"X-CC-Token": "tok"}, timeout=10)
    yield client, fake, port
    server.should_exit = True; th.join(5)
    ao_server.should_exit = True; ao_th.join(5)


def test_requires_token(env):
    c, _, port = env
    assert httpx.get(f"http://127.0.0.1:{port}/api/tracker/tasks").status_code == 401


def test_status_and_projects(env):
    c, fake, _ = env
    st = c.get("/api/ao/status").json()
    assert st["daemon"]["ok"] is True
    wait_for(lambda: c.get("/api/ao/status").json()["events"]["connected"])
    assert c.get("/api/ao/projects").json()[0]["id"] == "proj1"


def test_chat_start_writes_rules_and_reuses_orchestrator(env):
    c, fake, _ = env
    first = c.post("/api/chat/start", json={"project_id": "proj1"}).json()
    assert first["created"] is True and first["session"]["kind"] == "orchestrator"
    cfg = fake.projects["proj1"]["config"]
    assert "工程師" in cfg["orchestratorRules"] and "track_milestone" in cfg["orchestratorRules"]
    assert cfg["agentRules"] == "keep"  # 其他設定保留
    assert "介面設計師" in cfg["orchestratorRules"]  # Antigravity 設計師已啟用
    assert "目前停用" not in cfg["orchestratorRules"]
    again = c.post("/api/chat/start", json={"project_id": "proj1"}).json()
    assert again["created"] is False and again["session"]["id"] == first["session"]["id"]
    sid = first["session"]["id"]
    assert c.post(f"/api/chat/{sid}/messages", json={"text": "幫我修登入錯誤"}).json()["ok"]
    assert fake.sent[-1] == (sid, "幫我修登入錯誤")
    conv = c.get(f"/api/ao/sessions/{sid}/conversation").json()
    assert conv["messages"][-1]["text"] == "幫我修登入錯誤"


def test_ao_errors_are_reported(env):
    c, _, _ = env
    r = c.get("/api/ao/sessions/nope")
    assert r.status_code == 404 and "Orchestrator" in r.json()["detail"]


def test_roles_roundtrip_and_validation(env):
    c, _, _ = env
    team = c.get("/api/roles").json()
    assert {r["id"] for r in team["roles"]} >= {"engineer", "researcher", "reviewer"}
    team["roles"].append({"id": "writer", "name": "寫手", "harness": "claude-code", "duties": "寫文件"})
    out = c.put("/api/roles", json={"orchestrator": team["orchestrator"], "roles": team["roles"]}).json()
    assert "寫手" in out["rules_preview"]
    bad = {"orchestrator": team["orchestrator"], "roles": [{"id": "x", "name": "X", "harness": "gpt", "duties": "d"}]}
    assert c.put("/api/roles", json=bad).status_code == 400


def test_tracking_rules(env):
    c, _, _ = env
    t = c.post("/api/tracker/tasks", json={"title": "AOI 實驗", "goal": "提升 F1", "done_criteria": ["F1 > 0.9"]}).json()
    tid = t["id"]
    assert t["views"] == ["running"]
    # 沒證據不能標通過
    r = c.post(f"/api/tracker/tasks/{tid}/milestones", json={"title": "訓練完成", "summary": "F1 0.91", "check": "passed"})
    assert r.status_code == 400 and "證據" in r.json()["detail"]
    ok = c.post(f"/api/tracker/tasks/{tid}/milestones", json={
        "title": "訓練完成", "summary": "F1 0.91", "check": "passed", "evidence": ["runs/exp3/metrics.json"],
        "stage": "驗證", "next_step": "跑測試集"}).json()
    assert ok["type"] == "milestone"
    # 決策 → 等你決定
    d = c.post(f"/api/tracker/tasks/{tid}/decisions", json={"question": "要用哪個模型？", "options": ["A", "B"], "recommended": 0}).json()
    assert "awaiting" in c.get(f"/api/tracker/tasks/{tid}").json()["views"]
    assert c.get("/api/tracker/counts").json()["awaiting"] == 1
    # 有待決定不能完成
    r = c.post(f"/api/tracker/tasks/{tid}/complete", json={"summary": "done", "evidence": ["x"]})
    assert r.status_code == 400
    c.post(f"/api/tracker/decisions/{d['id']}/resolve", json={"choice": 1})
    b = c.post(f"/api/tracker/tasks/{tid}/blockers", json={"description": "GPU 不夠", "needs": "借機器"}).json()
    assert c.post(f"/api/tracker/tasks/{tid}/complete", json={"summary": "done", "evidence": ["x"]}).status_code == 400
    c.post(f"/api/tracker/blockers/{b['id']}/clear", json={"resolution": "借到了"})
    # 沒證據不能完成
    assert c.post(f"/api/tracker/tasks/{tid}/complete", json={"summary": "done"}).status_code == 400
    # 不能用 PATCH 繞過
    assert c.patch(f"/api/tracker/tasks/{tid}", json={"state": "done"}).status_code == 400
    done = c.post(f"/api/tracker/tasks/{tid}/complete", json={"summary": "F1 0.91", "evidence": ["report.md"]}).json()
    assert done["state"] == "done" and done["views"] == ["done"]
    types = [e["type"] for e in done["timeline"]]
    assert types == ["created", "milestone", "decision_requested", "decision_resolved", "blocker_opened",
                     "blocker_cleared", "completed"]
    assert done["stage"] == "驗證" and done["milestones_passed"] == 1
    assert c.post(f"/api/tracker/tasks/{tid}/milestones", json={"title": "x", "summary": "y"}).status_code == 400
    assert c.post(f"/api/tracker/tasks/{tid}/reopen", json={"reason": "還要再測"}).json()["state"] == "active"


def test_decision_goes_back_to_orchestrator(env):
    c, fake, _ = env
    sid = c.post("/api/chat/start", json={"project_id": "proj1"}).json()["session"]["id"]
    tid = c.post("/api/tracker/tasks", json={"title": "T", "goal": "G", "orchestrator_session_id": sid}).json()["id"]
    d = c.post(f"/api/tracker/tasks/{tid}/decisions", json={"question": "走哪條？", "options": ["左", "右"]}).json()
    out = c.post(f"/api/tracker/decisions/{d['id']}/resolve", json={"choice": 1, "note": "比較快"}).json()
    assert out["delivered_to_orchestrator"] is True
    to, text = fake.sent[-1]
    assert to == sid and text.startswith("[決定]") and "我選：右" in text and "比較快" in text


def test_delegation_synced_from_ao_events_and_reports(env):
    c, fake, _ = env
    wait_for(lambda: c.get("/api/ao/status").json()["events"]["connected"])
    tid = c.post("/api/tracker/tasks", json={"title": "修 bug", "goal": "登入正常"}).json()["id"]
    w = c.post("/api/ao/workers", json={"project_id": "proj1", "prompt": "修登入", "role": "engineer", "task_id": tid}).json()
    assert w["harness"] == "codex" and w["displayName"].startswith("工程師：")
    t = c.get(f"/api/tracker/tasks/{tid}").json()
    assert "delegated" in t["views"] and t["delegations"][0]["session_id"] == w["id"]
    # worker 回報完成並變成 idle → 委派自動標成 done 並帶結果
    fake.reports.append({"id": "r1", "projectId": "proj1", "sessionId": w["id"], "state": "done",
                         "note": "已修好，測試 12/12 通過", "createdAt": "2026-12-05T10:00:00Z"})
    fake.emit("session_updated", "proj1", w["id"], {"id": w["id"], "activity": "idle", "isTerminated": False})
    t = wait_for(lambda: (lambda t: t if t["delegations"][0]["status"] == "done" else None)(
        c.get(f"/api/tracker/tasks/{tid}").json()))
    assert t["delegations"][0]["result"] == "已修好，測試 12/12 通過"
    assert "delegated" not in t["views"]
    assert t["timeline"][-1]["type"] == "delegation_updated"


def test_disabled_role_rejected(env):
    c, fake, _ = env
    team = c.get("/api/roles").json()
    for r in team["roles"]:
        if r["id"] == "designer":
            r["enabled"] = False
    assert c.put("/api/roles", json={"orchestrator": team["orchestrator"], "roles": team["roles"]}).status_code == 200
    r = c.post("/api/ao/workers", json={"project_id": "proj1", "prompt": "畫圖", "role": "designer"})
    assert r.status_code == 400 and "停用" in r.json()["detail"]
    c.post("/api/chat/start", json={"project_id": "proj1"})
    assert "目前停用（不要派工給它們）：介面設計師" in fake.projects["proj1"]["config"]["orchestratorRules"]


def test_live_websocket_gets_tracker_and_ao_events(env):
    from websockets.sync.client import connect
    c, fake, port = env
    with connect(f"ws://127.0.0.1:{port}/ws/live?token=tok") as ws:
        first = json.loads(ws.recv(timeout=5))
        assert first["kind"] == "ao_status"
        c.post("/api/tracker/tasks", json={"title": "T", "goal": "G"})
        fake.emit("session_updated", "proj1", "x", {"id": "x", "activity": "active"})
        kinds = set()
        end = time.time() + 5
        while time.time() < end and not {"tracker_event", "ao_event"} <= kinds:
            kinds.add(json.loads(ws.recv(timeout=5))["kind"])
        assert {"tracker_event", "ao_event"} <= kinds


def test_tracker_mcp_end_to_end(env):
    c, _, port = env
    envv = {**os.environ, "CC_URL": f"http://127.0.0.1:{port}", "CC_TOKEN": "tok", "AO_SESSION_ID": "orch-1"}
    msgs = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
        {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "track_task_create", "arguments": {
            "title": "MCP 任務", "goal": "測試", "done_criteria": ["通過"]}}},
    ]
    p = subprocess.run([sys.executable, str(BACKEND / "app" / "tracker_mcp.py")],
                       input="\n".join(json.dumps(m, ensure_ascii=False) for m in msgs) + "\n",
                       capture_output=True, text=True, encoding="utf-8", env=envv, timeout=20)
    replies = {r["id"]: r for r in map(json.loads, p.stdout.splitlines())}
    names = {t["name"] for t in replies[2]["result"]["tools"]}
    assert {"track_task_create", "track_milestone", "track_decision_request", "track_task_complete"} <= names
    created = json.loads(replies[3]["result"]["content"][0]["text"])
    tid = created["id"]
    assert c.get(f"/api/tracker/tasks/{tid}").json()["orchestrator_session_id"] == "orch-1"
    # 工具錯誤（沒證據標 passed）要以 isError 回給模型
    bad = [{"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": "track_milestone", "arguments": {
        "task_id": tid, "title": "x", "summary": "y", "check": "passed"}}}]
    p = subprocess.run([sys.executable, str(BACKEND / "app" / "tracker_mcp.py")],
                       input=json.dumps(bad[0]) + "\n", capture_output=True, text=True, encoding="utf-8",
                       env=envv, timeout=20)
    r = json.loads(p.stdout)
    assert r["result"]["isError"] is True and "證據" in r["result"]["content"][0]["text"]
