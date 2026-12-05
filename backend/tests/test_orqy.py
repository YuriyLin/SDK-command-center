"""ORQY 事件層：轉換、去重、補齊、重播、斷線重連、重啟後狀態保留。"""
import json
import pytest

from app.orqy import Orqy, OrqyLog, Translator
from test_bridge import env, wait_for  # noqa: F401  (pytest fixture)


def tracker_ev(seq, type_, task="t1", **body):
    return {"kind": "tracker_event", "task_id": task, "event": {"seq": seq, "task_id": task, "type": type_,
                                                              "ts": 1000.0 + seq, **body}}


def types(events):
    return [e["type"] for e in events]


# ---------- 轉換（不需要伺服器）----------

def test_translate_full_task_lifecycle(tmp_path):
    o = Orqy(tmp_path / "o.db")
    out = []
    out += o.ingest(tracker_ev(1, "created", title="修 bug", summary="登入正常", goal="登入正常", done_criteria=["測試過"]))
    out += o.ingest(tracker_ev(2, "delegated", delegation_id="d1", agent="codex", role="engineer", summary="修登入",
                               session_id="s1", status="running"))
    out += o.ingest({"kind": "tracker_item", "task_id": "t1", "item": {"id": "d1", "task_id": "t1", "agent": "codex",
                                                                      "role": "engineer", "status": "idle", "session_id": "s1"}})
    out += o.ingest({"kind": "tracker_item", "task_id": "t1", "item": {"id": "d1", "task_id": "t1", "agent": "codex",
                                                                      "role": "engineer", "status": "running", "session_id": "s1"}})
    out += o.ingest(tracker_ev(3, "decision_requested", decision_id="dec1", title="付費 API？", options=["是", "否"],
                               recommended=0, context="每月 $12"))
    out += o.ingest(tracker_ev(4, "decision_resolved", decision_id="dec1", title="付費 API？", summary="是"))
    out += o.ingest(tracker_ev(5, "delegation_updated", delegation_id="d1", agent="codex", role="engineer",
                               status="done", summary="12/12 通過"))
    out += o.ingest(tracker_ev(6, "milestone", title="驗收", summary="測試通過", check="passed", evidence=["pytest 12 passed"]))
    out += o.ingest(tracker_ev(7, "completed", summary="完成", evidence=["pytest 12 passed"]))
    assert types(out) == [
        "project.created", "task.created", "task.assigned", "task.started",   # 委派建立時 running
        "task.started",                                                          # idle 之後回到 running 是 resumed
        "approval.requested", "approval.resolved", "task.completed", "milestone.recorded", "project.delivered"]
    resumed = [e for e in out if e["type"] == "task.started"]
    assert resumed[0]["payload"]["resumed"] is False and resumed[1]["payload"]["resumed"] is True
    created = next(e for e in out if e["type"] == "task.created")
    assert created["task_id"] == "d1" and created["project_id"] == "t1"
    assert created["payload"]["department"] == "工程部" and created["payload"]["agent"] == "codex"
    done = next(e for e in out if e["type"] == "task.completed")
    assert done["payload"]["verified"] is False  # agent 說完成不等於驗收
    assert [e["seq"] for e in out] == sorted(e["seq"] for e in out)


def test_provider_names_are_normalised(tmp_path):
    o = Orqy(tmp_path / "o.db")
    out = o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="claude-code", role="reviewer", summary="審", status="queued"))
    assigned = next(e for e in out if e["type"] == "task.assigned")
    assert assigned["payload"]["agent"] == "claude" and assigned["payload"]["harness"] == "claude-code"
    assert next(e for e in out if e["type"] == "task.created")["payload"]["department"] == "品質部"


def test_duplicate_messages_are_ignored(tmp_path):
    o = Orqy(tmp_path / "o.db")
    msg = tracker_ev(1, "created", title="T", summary="G")
    assert len(o.ingest(msg)) == 1
    assert o.ingest(msg) == []
    assert len(o.log.since(0)) == 1


def test_blocked_and_failed_delegation_states(tmp_path):
    o = Orqy(tmp_path / "o.db")
    o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="codex", role="", summary="x", status="running"))
    upd = lambda seq, st, **kw: o.ingest(tracker_ev(seq, "delegation_updated", delegation_id="d1", agent="codex", status=st, **kw))
    assert types(upd(2, "needs_input")) == ["task.blocked"]
    assert types(upd(3, "running")) == ["task.started"]
    assert types(upd(4, "stuck")) == ["task.blocked"]
    assert types(upd(5, "failed", summary="編譯失敗")) == ["task.failed"]
    assert o.log.since(0)[-1]["payload"]["reason"] == "編譯失敗"


def test_ao_session_events_and_termination_once(tmp_path):
    linked = [{"id": "d1", "task_id": "t1", "agent": "codex"}]
    o = Orqy(tmp_path / "o.db", lambda sid: linked if sid == "s1" else [])
    out = o.ingest({"kind": "ao_event", "event": {"seq": 5, "type": "session_created", "sessionId": "s1", "projectId": "p",
                                                   "payload": {"id": "s1"}}})
    assert types(out) == ["agent.started"] and out[0]["task_id"] == "d1" and out[0]["project_id"] == "t1"
    term = {"seq": 9, "type": "session_updated", "sessionId": "s1", "projectId": "p", "payload": {"id": "s1", "isTerminated": True}}
    assert types(o.ingest({"kind": "ao_event", "event": term})) == ["agent.stopped"]
    term2 = {**term, "seq": 10}
    assert o.ingest({"kind": "ao_event", "event": term2}) == []  # 同一個 session 只結束一次
    unlinked = o.ingest({"kind": "ao_event", "event": {"seq": 11, "type": "session_created", "sessionId": "zz", "projectId": "p",
                                                        "payload": {"id": "zz"}}})
    assert unlinked[0]["task_id"] is None


def test_connection_events_only_on_change(tmp_path):
    o = Orqy(tmp_path / "o.db")
    msg = lambda c: {"kind": "ao_status", "connected": c, "error": None if c else "斷線", "last_seq": 3}
    assert types(o.ingest(msg(True))) == ["system.connection"]
    assert o.ingest(msg(True)) == []
    out = o.ingest(msg(False))
    assert out[0]["payload"] == {"connected": False, "error": "斷線", "last_seq": 3}
    assert types(o.ingest(msg(True))) == ["system.connection"]  # 第二次連上不會跟第一次撞 event_id


def test_state_survives_restart(tmp_path):
    path = tmp_path / "o.db"
    o = Orqy(path)
    o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="codex", summary="x", status="running"))
    n = o.log.last_seq()
    o2 = Orqy(path)  # 重啟
    assert o2.log.last_seq() == n
    # 重啟後重送同樣的訊息（例如 tracker 重播）不會產生重複事件
    assert o2.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="codex", summary="x", status="running")) == []
    # 狀態沒變就不會產生新事件；變了才會
    item = {"id": "d1", "task_id": "t1", "agent": "codex", "status": "running"}
    assert o2.ingest({"kind": "tracker_item", "task_id": "t1", "item": item}) == []
    assert types(o2.ingest({"kind": "tracker_item", "task_id": "t1", "item": {**item, "status": "needs_input"}})) == ["task.blocked"]


def test_log_since_pages_and_filters(tmp_path):
    log = OrqyLog(tmp_path / "o.db")
    for i in range(25):
        log.append({"event_id": f"e{i}", "timestamp": i, "type": "x", "project_id": "a" if i % 2 else "b", "payload": {}})
    assert [e["seq"] for e in log.since(0, 10)] == list(range(1, 11))
    assert log.since(20, 100)[0]["seq"] == 21
    assert all(e["project_id"] == "a" for e in log.since(0, 100, "a"))


# ---------- 端到端（假的 AO daemon + 真的後端）----------

def test_events_api_and_resync(env):
    c, fake, _ = env  # noqa: F811
    wait_for(lambda: c.get("/api/ao/status").json()["events"]["connected"])
    tid = c.post("/api/tracker/tasks", json={"title": "修 bug", "goal": "登入正常"}).json()["id"]
    w = c.post("/api/ao/workers", json={"project_id": "proj1", "prompt": "修登入", "role": "engineer", "task_id": tid}).json()
    got = wait_for(lambda: (lambda r: r if {"project.created", "task.assigned", "agent.started"} <= set(types(r["events"])) else None)(
        c.get("/api/orqy/events").json()))
    first_last = got["last_seq"]
    assert [e["seq"] for e in got["events"]] == sorted(e["seq"] for e in got["events"])
    # 補齊：after=已看過的最後 seq，只拿到之後的
    fake.reports.append({"id": "r1", "projectId": "proj1", "sessionId": w["id"], "state": "done", "message": "好了",
                         "createdAt": "2026-12-05T10:00:00Z"})
    fake.emit("session_updated", "proj1", w["id"], {"id": w["id"], "activity": "idle", "isTerminated": False})
    more = wait_for(lambda: (lambda r: r if "task.completed" in types(r["events"]) else None)(
        c.get("/api/orqy/events", params={"after": first_last}).json()))
    assert all(e["seq"] > first_last for e in more["events"])
    ids = [e["event_id"] for e in c.get("/api/orqy/events").json()["events"]]
    assert len(ids) == len(set(ids))
    # 匯出成 NDJSON，每行都是合法事件
    lines = c.get("/api/orqy/export").text.strip().splitlines()
    assert len(lines) == len(ids) and all(json.loads(l)["version"] == 1 for l in lines)


def test_orqy_websocket_replays_then_streams_without_gaps_or_duplicates(env):
    from websockets.sync.client import connect
    c, fake, port = env  # noqa: F811
    wait_for(lambda: c.get("/api/ao/status").json()["events"]["connected"])
    tid = c.post("/api/tracker/tasks", json={"title": "T", "goal": "G"}).json()["id"]
    wait_for(lambda: "project.created" in types(c.get("/api/orqy/events").json()["events"]))
    seen = []
    with connect(f"ws://127.0.0.1:{port}/ws/orqy?token=tok&after=0") as ws:
        while True:  # 先補齊
            m = json.loads(ws.recv(timeout=5))
            if m["kind"] == "orqy_sync":
                break
            seen.append(m["seq"])
        assert seen and seen == sorted(seen)
        c.post(f"/api/tracker/tasks/{tid}/decisions", json={"question": "選？", "options": ["a", "b"]})
        m = json.loads(ws.recv(timeout=5))
        assert m["event"]["type"] == "approval.requested" and m["seq"] > seen[-1]
        last = m["seq"]
    # 斷線後從最後一個 seq 重連：不重複、不遺漏
    c.post(f"/api/tracker/tasks/{tid}/blockers", json={"description": "缺金鑰"})
    c.post(f"/api/tracker/tasks/{tid}/notes", json={"text": "備註"})
    with connect(f"ws://127.0.0.1:{port}/ws/orqy?token=tok&after={last}") as ws:
        got = []
        while True:
            m = json.loads(ws.recv(timeout=5))
            if m["kind"] == "orqy_sync":
                break
            got.append(m)
        assert [m["event"]["type"] for m in got] == ["task.blocked"]
        assert got[0]["seq"] == last + 1


def test_orqy_endpoints_require_token(env):
    c, _, port = env  # noqa: F811
    import httpx
    assert httpx.get(f"http://127.0.0.1:{port}/api/orqy/events").status_code == 401
    from websockets.sync.client import connect
    from websockets.exceptions import InvalidStatus
    with pytest.raises(InvalidStatus):  # 握手前就被拒絕（HTTP 403）
        connect(f"ws://127.0.0.1:{port}/ws/orqy?token=bad")


def test_committed_fixture_is_up_to_date():
    """前端用同一份檔案測試 Store。轉換器改了但沒重新產生的話，這裡會失敗。"""
    from make_orqy_fixture import OUT, build
    assert OUT.read_text(encoding="utf-8") == build(), "請執行 python backend/tests/make_orqy_fixture.py 後一併提交"
