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
        "approval.requested", "approval.resolved", "task.completed",
        "agent.stopped",                                                         # 回報完就下班（AO session 還在，只是閒著）
        "milestone.recorded", "project.delivered"]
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


@pytest.mark.parametrize("role,dept", [("研究員", "研究部"), ("審查員", "品質部"), ("工程師", "工程部"),
                                       ("介面設計師", "設計部"), ("researcher", "研究部"), ("", "工程部")])
def test_department_from_role_name_or_id(tmp_path, role, dept):
    o = Orqy(tmp_path / "o.db")
    out = o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="hermes", role=role, summary="x", status="queued"))
    assert next(e for e in out if e["type"] == "task.created")["payload"]["department"] == dept


def test_result_written_after_done_is_sent_with_session(tmp_path):
    """真實跑法：worker 停下時先被同步成 done（沒有結果），總管之後才用 track_delegation_update 寫結果。"""
    o = Orqy(tmp_path / "o.db")
    o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="codex", role="工程師", summary="x",
                        session_id="s1", status="running"))
    first = o.ingest(tracker_ev(2, "delegation_updated", delegation_id="d1", agent="codex", status="done", summary=""))
    assert types(first) == ["task.completed", "agent.stopped"]
    assert first[0]["session_id"] == "s1" and first[0]["payload"]["result"] is None
    later = o.ingest(tracker_ev(3, "delegation_updated", delegation_id="d1", agent="codex", status="done", summary="8 passed"))
    assert types(later) == ["task.completed"]
    assert later[0]["payload"] == {"update": True, "result": "8 passed", "verified": False}
    assert later[0]["session_id"] == "s1"
    assert o.ingest(tracker_ev(4, "delegation_updated", delegation_id="d1", agent="codex", status="done", summary="8 passed")) == []


def ao(seq, type_, sid, project="p", ts=None, **payload):
    msg = {"kind": "ao_event", "event": {"seq": seq, "type": type_, "sessionId": sid, "projectId": project,
                                          "payload": {"id": sid, **payload}}}
    return {**msg, "ts": ts} if ts else msg


T0 = 1796496000.0  # 2026-12-05T18:40:00Z，比下面 activities 的時間早


def test_session_keeps_its_first_tracker_project(tmp_path):
    """同一個 AO 專案開了新的追蹤任務後，舊總管後來讀到的 activities 仍然算在舊專案。"""
    o = Orqy(tmp_path / "o.db")
    o.ingest(ao(1, "session_created", "orch", ts=T0))
    o.ingest(tracker_ev(1, "created", task="old", title="舊任務", summary="g"))
    o.ingest(ao(2, "session_created", "w1", ts=T0))
    o.ingest(tracker_ev(2, "delegated", task="old", delegation_id="d1", agent="codex", summary="x", session_id="w1", status="running"))
    o.ingest(tracker_ev(3, "created", task="new", title="新任務", summary="g"))
    o.ingest(ao(3, "session_created", "w2", ts=T0))
    o.ingest(tracker_ev(4, "delegated", task="new", delegation_id="d2", agent="opencode", summary="y", session_id="w2", status="running"))
    approval = {"id": "a1", "activityKind": "approval", "status": "resolved", "requestId": "r1", "summary": "Read",
                "createdAt": "2026-12-05T20:14:17Z", "detail": {"decision": "allow", "decisions": [{"id": "allow", "label": "Allow Once"}]}}
    out = o.ingest({"kind": "ao_activities", "session_id": "orch", "project_id": "p", "activities": [approval]})
    assert out and all(e["project_id"] == "old" for e in out)


def test_activities_of_unknown_or_older_sessions_are_skipped(tmp_path):
    o = Orqy(tmp_path / "o.db")
    act = lambda created: {"id": f"a-{created}", "activityKind": "system", "status": "failed", "summary": "x", "createdAt": created,
                           "detail": {"event": "provider.failure", "text": "API error 401"}}
    msg = lambda sid, created: {"kind": "ao_activities", "session_id": sid, "project_id": "p", "activities": [act(created)]}
    assert o.ingest(msg("never-seen", "2026-12-05T20:00:00Z")) == []  # 沒看過啟動、沒有委派：不猜它屬於哪個專案
    o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="claude-code", summary="x", session_id="s1", status="running"))
    o.ingest(ao(1, "session_created", "s1", ts=T0))
    assert o.ingest(msg("s1", "2026-12-05T10:00:00Z")) == []          # 比 session 啟動還早
    assert types(o.ingest(msg("s1", "2026-12-05T18:52:39Z"))) == ["agent.error"]


def test_agent_events_wait_for_project_mapping_and_unrelated_projects_are_dropped(tmp_path):
    o = Orqy(tmp_path / "o.db")
    assert o.ingest(ao(1, "session_created", "orch")) == []          # 總管先啟動：還不知道屬於哪個追蹤專案
    assert o.ingest(ao(2, "session_created", "w1")) == []
    assert o.ingest(ao(3, "session_created", "other", project="elsewhere")) == []
    o.ingest(tracker_ev(1, "created", title="T", summary="G"))
    out = o.ingest(tracker_ev(2, "delegated", delegation_id="d1", agent="codex", role="工程師", summary="x",
                              session_id="w1", status="running"))
    starts = [e for e in out if e["type"] == "agent.started"]
    assert [e["session_id"] for e in starts] == ["orch", "w1"]
    assert all(e["project_id"] == "t1" for e in starts)               # 用追蹤專案 id，不是 AO 專案 id
    assert starts[1]["task_id"] == "d1" and starts[0]["task_id"] is None
    later = o.ingest(ao(4, "session_created", "w2"))                  # 對應建立後的新 session 直接送出
    assert types(later) == ["agent.started"] and later[0]["project_id"] == "t1"
    assert all(e["session_id"] != "other" for e in o.log.since(0))   # 別的 AO 專案不會出現


def test_ao_activities_become_agent_error_and_tool_approvals(tmp_path):
    o = Orqy(tmp_path / "o.db")
    o.ingest(tracker_ev(1, "delegated", delegation_id="d1", agent="claude-code", role="審查員", summary="x",
                        session_id="s1", status="running"))
    o.ingest(ao(1, "session_created", "s1", ts=T0))
    failure = {"kind": "activity", "id": "a1", "activityKind": "system", "status": "failed",
               "summary": "Retrying Claude, attempt 3 of 10.", "createdAt": "2026-12-05T18:52:39Z",
               "detail": {"category": "access", "event": "provider.failure", "severity": "warning",
                          "text": "API error 401. Trying again in 2.4s."}}
    approval = {"kind": "activity", "id": "a2", "activityKind": "approval", "status": "pending", "requestId": "req-1",
                "summary": "Read SKILL.md", "createdAt": "2026-12-05T20:14:17Z",
                "detail": {"decisions": [{"id": "reject", "kind": "reject_once", "label": "Deny"},
                                         {"id": "allow", "kind": "allow_once", "label": "Allow Once"}],
                           "subjectKind": "mcp_tool", "toolKind": "read"}}
    msg = lambda *acts: {"kind": "ao_activities", "session_id": "s1", "project_id": "p", "activities": list(acts)}
    out = o.ingest(msg(failure, approval))
    assert types(out) == ["agent.error", "approval.requested"]
    err = out[0]
    assert err["task_id"] == "d1" and err["project_id"] == "t1"
    assert err["payload"]["category"] == "access" and "401" in err["payload"]["message"]
    req = out[1]["payload"]
    assert req["approval_id"] == "req-1" and req["kind"] == "tool_permission" and req["options"] == ["Deny", "Allow Once"]
    # 同一批 activities 再讀一次不會重複；核准後只多一個 resolved
    resolved = {**approval, "status": "resolved", "detail": {**approval["detail"], "decision": "allow"}}
    out2 = o.ingest(msg(failure, resolved))
    assert types(out2) == ["approval.resolved"]
    assert out2[0]["payload"]["choice"] == 1 and out2[0]["payload"]["choice_label"] == "Allow Once"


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
    from make_orqy_fixture import OUT, REAL_OUT, STAGE_C_OUT, build, build_real, build_stage_c
    assert OUT.read_text(encoding="utf-8") == build(), "請執行 python backend/tests/make_orqy_fixture.py 後一併提交"
    assert REAL_OUT.read_text(encoding="utf-8") == build_real(), "請執行 python backend/tests/make_orqy_fixture.py 後一併提交"
    assert STAGE_C_OUT.read_text(encoding="utf-8") == build_stage_c(), "請執行 python backend/tests/make_orqy_fixture.py 後一併提交"


def test_real_run_replay():
    """真實執行（claude 總管、codex、hermes、claude 審查員）重播：部門、結果、下班、專案 id、錯誤與核准都要對。"""
    from make_orqy_fixture import build_real
    events = [json.loads(l) for l in build_real().splitlines()]
    by_type = lambda t: [e for e in events if e["type"] == t]
    tracker_pid = by_type("project.created")[0]["project_id"]
    depts = {e["payload"]["role"]: e["payload"]["department"] for e in by_type("task.created")}
    assert depts == {"工程師": "工程部", "研究員": "研究部", "審查員": "品質部"}
    finals = {}
    for e in by_type("task.completed"):
        assert e["session_id"]
        if e["payload"].get("result"):
            finals[e["task_id"]] = e["payload"]["result"]
    assert len(finals) == 3 and any("APPROVE" in r for r in finals.values())
    stopped = {e["session_id"] for e in by_type("agent.stopped")}
    assert {"orqy-real-run-3", "orqy-real-run-4", "orqy-real-run-5"} <= stopped
    agent_events = [e for e in events if e["type"].startswith("agent.")]
    assert agent_events and all(e["project_id"] == tracker_pid for e in agent_events)
    assert not [e for e in events if (e["session_id"] or "").startswith("ao-sandbox")]  # 別的 AO 專案被濾掉
    err = by_type("agent.error")
    assert len(err) == 1 and err[0]["session_id"] == "orqy-real-run-1" and "401" in err[0]["payload"]["message"]
    req, res = by_type("approval.requested"), by_type("approval.resolved")
    assert req and all(e["payload"]["kind"] == "tool_permission" for e in req + res)
    assert {e["payload"]["approval_id"] for e in res} <= {e["payload"]["approval_id"] for e in req}
