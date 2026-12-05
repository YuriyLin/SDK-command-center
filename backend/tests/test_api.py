import asyncio
import os
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import AgentConfig, ScriptConfig, Settings, McpServerConfig
from app.main import create_app

FAKE = str(Path(__file__).parent / "fake_agents" / "fake_agent.py")


@pytest.fixture
def client(tmp_path, monkeypatch):
    settings = Settings(
        data_dir=tmp_path / "data",
        allowed_roots=[tmp_path / "proj"],
        agents={n: AgentConfig(command=FAKE) for n in ("claude-code", "codex", "antigravity", "hermes")},
        scripts={"hello": ScriptConfig(command=[sys.executable, "-c", "print('hello script')"], workdir=str(tmp_path))},
        mcp_servers={"fs": McpServerConfig(command="npx", args=["x"])},
        token="secret",
    )
    settings.workspaces_dir.mkdir(parents=True)
    (tmp_path / "proj").mkdir()
    with TestClient(create_app(settings), headers={"X-CC-Token": "secret"}) as c:
        yield c


def wait_done(client, task_id, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        t = client.get(f"/api/tasks/{task_id}").json()
        if t["status"] in ("completed", "failed", "cancelled"):
            return t
        time.sleep(0.1)
    raise AssertionError("timeout")


KINDS = {"claude-code": "claude", "codex": "codex", "antigravity": "antigravity", "hermes": "hermes"}


@pytest.mark.parametrize("agent", list(KINDS))
def test_agent_roundtrip(client, monkeypatch, agent):
    monkeypatch.setenv("FAKE_KIND", KINDS[agent])
    r = client.post("/api/tasks", json={"agent": agent, "prompt": "寫一首詩", "permission": "edit"})
    assert r.status_code == 200, r.text
    t = wait_done(client, r.json()["id"])
    assert t["status"] == "completed", t
    assert t["result"].endswith("寫一首詩")
    assert t["session_id"]
    types = [e["type"] for e in client.get(f"/api/tasks/{t['id']}/events").json()]
    assert types[0] == "queued" and "started" in types and types[-1] == "completed"
    assert "artifact" in types
    f = client.get(f"/api/tasks/{t['id']}/files/out.txt")
    assert f.status_code == 200 and "寫一首詩" in f.text


def test_followup_uses_session(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "claude")
    t = wait_done(client, client.post("/api/tasks", json={"agent": "claude-code", "prompt": "a"}).json()["id"])
    t2 = client.post(f"/api/tasks/{t['id']}/followup", json={"prompt": "b"}).json()
    t2 = wait_done(client, t2["id"])
    assert t2["parent_id"] == t["id"]
    out = client.get(f"/api/tasks/{t2['id']}/files/out.txt").text
    assert '"--resume", "sess-1"' in out


def test_hermes_plain_text_and_resume(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "hermes")
    t = wait_done(client, client.post("/api/tasks", json={"agent": "hermes", "prompt": "a"}).json()["id"])
    assert t["status"] == "completed", t
    assert t["result"] == "line one\n  done: a"
    assert t["session_id"] == "h-1"
    t2 = wait_done(client, client.post(f"/api/tasks/{t['id']}/followup", json={"prompt": "b"}).json()["id"])
    assert t2["status"] == "completed", t2
    assert '"--resume", "h-1"' in client.get(f"/api/tasks/{t2['id']}/files/out.txt").text


def test_mcp_config_passed_to_claude(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "claude")
    t = wait_done(client, client.post("/api/tasks", json={"agent": "claude-code", "prompt": "a", "mcp_servers": ["fs"]}).json()["id"])
    assert "--mcp-config" in client.get(f"/api/tasks/{t['id']}/files/out.txt").text
    r = client.post("/api/tasks", json={"agent": "codex", "prompt": "a", "mcp_servers": ["fs"]})
    assert r.status_code == 400


def test_failure_reported(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "fail")
    t = wait_done(client, client.post("/api/tasks", json={"agent": "codex", "prompt": "a"}).json()["id"])
    assert t["status"] == "failed"
    logs = [e for e in client.get(f"/api/tasks/{t['id']}/events").json() if e["type"] == "log"]
    assert any("boom" in e["data"].get("text", "") for e in logs)


def test_cancel(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "claude")
    t = client.post("/api/tasks", json={"agent": "claude-code", "prompt": "SLEEP"}).json()
    time.sleep(1)
    client.post(f"/api/tasks/{t['id']}/cancel")
    assert wait_done(client, t["id"])["status"] == "cancelled"


def test_workdir_must_be_allowed(client, tmp_path):
    r = client.post("/api/tasks", json={"agent": "codex", "prompt": "a", "workdir": "/"})
    assert r.status_code == 400
    r = client.post("/api/tasks", json={"agent": "codex", "prompt": "a", "workdir": str(tmp_path / "proj")})
    assert r.status_code == 200


def test_auth_required(client):
    assert client.get("/api/tasks", headers={"X-CC-Token": "wrong"}).status_code == 401


def test_script(client):
    t = wait_done(client, client.post("/api/scripts/hello/run").json()["id"])
    assert t["status"] == "completed" and "hello script" in t["result"]


def test_websocket_streams_events(client, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "codex")
    with client.websocket_connect("/ws?token=secret") as ws:
        client.post("/api/tasks", json={"agent": "codex", "prompt": "a"})
        seen = []
        while "completed" not in seen:
            seen.append(ws.receive_json()["type"])
    assert "message" in seen and "tool_call" in seen


def test_agents_health(client):
    agents = client.get("/api/agents").json()
    assert {a["name"] for a in agents} == set(KINDS)
    assert all(a["health"]["ok"] for a in agents)
