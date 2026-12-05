"""總管模式端對端測試：真的啟動 uvicorn，讓假總管透過 MCP 工具呼叫 HTTP API 派子任務。"""
import socket
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from app.config import AgentConfig, ServerConfig, Settings
from app.main import create_app

HERE = Path(__file__).parent / "fake_agents"


def free_port() -> int:
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


@pytest.fixture
def live(tmp_path, monkeypatch):
    monkeypatch.setenv("FAKE_KIND", "codex")
    port = free_port()
    settings = Settings(
        server=ServerConfig(port=port), data_dir=tmp_path / "data",
        agents={"claude-code": AgentConfig(command=str(HERE / "fake_orchestrator.py")),
                "codex": AgentConfig(command=str(HERE / "fake_agent.py"))},
        token="tok",
    )
    settings.workspaces_dir.mkdir(parents=True)
    server = uvicorn.Server(uvicorn.Config(create_app(settings), host="127.0.0.1", port=port, log_level="warning"))
    th = threading.Thread(target=server.run, daemon=True); th.start()
    while not server.started: time.sleep(0.05)
    client = httpx.Client(base_url=f"http://127.0.0.1:{port}", headers={"X-CC-Token": "tok"}, timeout=10)
    yield client, settings
    server.should_exit = True; th.join(5)


def wait_done(c, tid, timeout=40):
    end = time.time() + timeout
    while time.time() < end:
        t = c.get(f"/api/tasks/{tid}").json()
        if t["status"] in ("completed", "failed", "cancelled"):
            return t
        time.sleep(0.2)
    raise AssertionError("timeout")


def test_orchestrator_dispatches_children(live):
    c, settings = live
    boss = c.post("/api/tasks", json={"agent": "claude-code", "prompt": "做大目標", "permission": "edit", "orchestrate": True}).json()
    boss = wait_done(c, boss["id"])
    assert boss["status"] == "completed", boss
    assert "done: 子任務 A" in boss["result"] and "done: 子任務 B" in boss["result"]
    assert "權限不能超過" in boss["result"]
    kids = c.get(f"/api/tasks/{boss['id']}/children").json()
    assert len(kids) == 3 and all(k["status"] == "completed" for k in kids)
    assert all(k["orchestrator_id"] == boss["id"] for k in kids)
    # MCP 設定檔含 token，用完要刪掉
    assert not list((settings.data_dir / "mcp").glob("*.json"))


def test_child_rules(live):
    c, _ = live
    plain = wait_done(c, c.post("/api/tasks", json={"agent": "codex", "prompt": "a"}).json()["id"])
    r = c.post("/api/tasks", json={"agent": "codex", "prompt": "b", "orchestrator_id": plain["id"]})
    assert r.status_code == 400 and "總管" in r.json()["detail"]
    r = c.post("/api/tasks", json={"agent": "codex", "prompt": "a", "orchestrate": True})
    assert r.status_code == 400
