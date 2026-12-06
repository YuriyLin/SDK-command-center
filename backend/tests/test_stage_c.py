"""ORQY 階段 C：子任務依賴、里程碑綁定與獨立審查、專案清單、人工介入。"""
import json

import pytest

from app.orqy import Orqy
from app.tracker import Check, DelegationIn, DelegationUpdate, MilestoneIn, TaskIn, Tracker, TrackerError
from test_bridge import env, wait_for  # noqa: F401  (pytest fixture)


def types(events):
    return [e["type"] for e in events]


@pytest.fixture()
def wired(tmp_path):
    """真的 Tracker → 真的轉換器（跟後端的接法一樣，只是不經過 hub）。"""
    o = Orqy(tmp_path / "o.db")
    out: list[dict] = []
    tr = Tracker(tmp_path / "t.db", on_change=lambda m: out.extend(o.ingest(m)))
    return tr, o, out


def test_depends_on_must_be_same_task_and_reaches_task_created(wired):
    tr, _, out = wired
    t = tr.create_task(TaskIn(title="T", goal="G"))
    other = tr.create_task(TaskIn(title="別的", goal="G"))
    a = tr.add_delegation(t["id"], DelegationIn(agent="codex", role="工程師", brief="寫 API", session_id="s1"))
    x = tr.add_delegation(other["id"], DelegationIn(agent="codex", brief="別的", session_id="s9"))
    with pytest.raises(TrackerError, match="不屬於"):
        tr.add_delegation(t["id"], DelegationIn(agent="codex", brief="b", depends_on=[x["id"]]))
    with pytest.raises(TrackerError, match="找不到"):
        tr.add_delegation(t["id"], DelegationIn(agent="codex", brief="b", depends_on=["dlg_nope"]))
    b = tr.add_delegation(t["id"], DelegationIn(agent="hermes", brief="寫文件", session_id="s2", depends_on=[a["id"], a["id"]]))
    created = {e["task_id"]: e for e in out if e["type"] == "task.created"}
    assert created[b["id"]]["payload"]["deps"] == [a["id"]]
    assert created[a["id"]]["payload"]["deps"] == []


def test_only_independent_review_produces_review_passed(wired):
    tr, _, out = wired
    t = tr.create_task(TaskIn(title="T", goal="G"))
    eng = tr.add_delegation(t["id"], DelegationIn(agent="codex", role="工程師", brief="實作", session_id="s1"))
    rev = tr.add_delegation(t["id"], DelegationIn(agent="claude-code", role="審查員", brief="審查", session_id="s2"))
    same = tr.add_delegation(t["id"], DelegationIn(agent="claude-code", role="審查員", brief="同 session", session_id="s1"))
    ok = MilestoneIn(title="審查通過", summary="APPROVE", check="passed", evidence=["pytest 2 passed"],
                     delegation_ids=[eng["id"]], reviewer_delegation_id=rev["id"])
    with pytest.raises(TrackerError, match="還沒完成"):
        tr.add_milestone(t["id"], ok)
    tr.update_delegation(rev["id"], DelegationUpdate(status="done", result="APPROVE"))
    tr.update_delegation(same["id"], DelegationUpdate(status="done", result="APPROVE"))
    with pytest.raises(TrackerError, match="同一個 session"):
        tr.add_milestone(t["id"], ok.model_copy(update={"reviewer_delegation_id": same["id"]}))
    with pytest.raises(TrackerError, match="自己"):
        tr.add_milestone(t["id"], ok.model_copy(update={"delegation_ids": [rev["id"]]}))
    with pytest.raises(TrackerError, match="delegation_ids"):
        tr.add_milestone(t["id"], ok.model_copy(update={"delegation_ids": []}))
    with pytest.raises(TrackerError, match="passed 或 failed"):
        tr.add_milestone(t["id"], ok.model_copy(update={"check": Check.unverified}))
    with pytest.raises(TrackerError, match="證據"):
        tr.add_milestone(t["id"], ok.model_copy(update={"evidence": []}))
    # 只綁子任務、沒有審查者：記里程碑，但不產生驗收
    tr.add_milestone(t["id"], MilestoneIn(title="工程師回報", summary="測試過", check="unverified", delegation_ids=[eng["id"]]))
    assert "review.passed" not in types(out)
    linked = [e for e in out if e["type"] == "milestone.recorded"][-1]
    assert linked["payload"]["task_ids"] == [eng["id"]]
    tr.add_milestone(t["id"], ok)
    passed = [e for e in out if e["type"] == "review.passed"]
    assert len(passed) == 1 and passed[0]["task_id"] == eng["id"]
    assert passed[0]["payload"]["reviewer"] == "claude" and passed[0]["payload"]["quiet"] is True
    assert passed[0]["payload"]["evidence"] == ["pytest 2 passed"]


def test_failed_review_produces_review_failed(wired):
    tr, _, out = wired
    t = tr.create_task(TaskIn(title="T", goal="G"))
    eng = tr.add_delegation(t["id"], DelegationIn(agent="codex", brief="實作", session_id="s1"))
    rev = tr.add_delegation(t["id"], DelegationIn(agent="claude-code", brief="審查", session_id="s2"))
    tr.update_delegation(rev["id"], DelegationUpdate(status="done", result="REQUEST CHANGES"))
    tr.add_milestone(t["id"], MilestoneIn(title="審查未過", summary="缺邊界測試", check="failed",
                                          delegation_ids=[eng["id"]], reviewer_delegation_id=rev["id"]))
    assert [e["task_id"] for e in out if e["type"] == "review.failed"] == [eng["id"]]
    assert "review.passed" not in types(out)


def test_projects_list_from_real_recording(tmp_path):
    """階段 A 的真實錄製回放進事件紀錄：專案清單要有那個專案、已送達、3 個子任務、0 個驗收（當時沒有審查綁定）。"""
    from make_orqy_fixture import build_real
    o = Orqy(tmp_path / "o.db")
    for line in build_real().splitlines():
        e = json.loads(line)
        e.pop("seq", None)
        o.log.append(e)
    ps = o.log.projects()
    assert len(ps) == 1
    p = ps[0]
    assert p["project_id"] == "tt_9e789838bb" and p["state"] == "delivered"
    assert p["subtasks"] == 3 and p["accepted"] == 0
    assert p["title"].startswith("ORQY 真實事件測試")


def test_projects_api_and_interventions(env):
    c, fake, _ = env  # noqa: F811
    wait_for(lambda: c.get("/api/ao/status").json()["events"]["connected"])
    orch = fake.new_session("proj1", "orchestrator", "claude-code")
    tid = c.post("/api/tracker/tasks", json={"title": "修 bug", "goal": "登入正常", "orchestrator_session_id": orch["id"]}).json()["id"]
    w = c.post("/api/ao/workers", json={"project_id": "proj1", "prompt": "修登入", "role": "engineer", "task_id": tid}).json()
    dlg = c.get(f"/api/tracker/tasks/{tid}").json()["delegations"][0]["id"]
    wait_for(lambda: "task.assigned" in types(c.get("/api/orqy/events").json()["events"]))
    ps = c.get("/api/orqy/projects").json()["projects"]
    assert [p["project_id"] for p in ps] == [tid] and ps[0]["state"] == "running" and ps[0]["subtasks"] == 1

    # 補充指示：傳給 worker
    r = c.post("/api/orqy/intervene", json={"action": "instruct", "project_id": tid, "task_id": dlg, "note": "記得寫測試"}).json()
    assert r["ok"] and (w["id"], "[使用者補充指示] 記得寫測試") in fake.sent
    assert c.post("/api/orqy/intervene", json={"action": "instruct", "project_id": tid, "task_id": dlg}).status_code == 400
    # 重試：請總管重新派工
    r = c.post("/api/orqy/intervene", json={"action": "retry", "project_id": tid, "task_id": dlg, "note": "換個做法"}).json()
    assert r["ok"] and any(sid == orch["id"] and "[介入]" in txt and dlg in txt and "換個做法" in txt for sid, txt in fake.sent)
    # 停止：kill worker 並通知總管
    r = c.post("/api/orqy/intervene", json={"action": "stop", "project_id": tid, "task_id": dlg}).json()
    assert r["ok"] and fake.killed == [w["id"]]
    assert [s["step"] for s in r["steps"]] == ["結束 worker session", "通知總管"]
    # 送不到（session 不存在）也要記成失敗，不假裝成功
    r = c.post("/api/orqy/intervene", json={"action": "stop", "project_id": tid, "task_id": "dlg_unknown"}).json()
    assert r["ok"] is False and r["steps"][0]["error"] == "沒有可送達的 session"
    evs = [e for e in c.get("/api/orqy/events").json()["events"] if e["type"] == "intervention.recorded"]
    assert [(e["payload"]["action"], e["payload"]["ok"]) for e in evs] == [
        ("instruct", True), ("retry", True), ("stop", True), ("stop", False)]
    assert all(e["project_id"] == tid and e["payload"]["actor"] == "你" for e in evs)
    # 介入本身不會產生任務狀態事件；kill 之後的狀態來自 AO 的 session_updated
    assert wait_for(lambda: "agent.stopped" in types(c.get("/api/orqy/events").json()["events"]))


def test_tracker_db_rebuilt_does_not_collide_with_old_events(tmp_path):
    """tracker.db 被刪掉重建後 seq 會從 1 重來；事件紀錄還在時，新專案的事件不能因為 id 相同被丟掉。"""
    o = Orqy(tmp_path / "o.db")
    first = Tracker(tmp_path / "t1.db", on_change=o.ingest)
    first.create_task(TaskIn(title="舊的", goal="G"))
    second = Tracker(tmp_path / "t2.db", on_change=o.ingest)  # 等於重建 tracker.db
    t = second.create_task(TaskIn(title="新的", goal="G"))
    assert {p["title"] for p in o.log.projects()} == {"新的", "舊的"}
    assert any(e["project_id"] == t["id"] and e["type"] == "project.created" for e in o.log.since(0))
