"""產生 ORQY 事件的契約測試資料：後端轉換器的輸出，前端的 Store 用同一份檔案重播。

    python backend/tests/make_orqy_fixture.py          # 重新產生
    pytest backend/tests/test_orqy.py                  # 會檢查已提交的檔案沒有過期

換成在真實電腦上錄下的事件（GET /api/orqy/export）時，把它放進同一個資料夾，前端測試會自動重播它。
"""
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.orqy import Orqy  # noqa: E402

FIXTURES = Path(__file__).resolve().parents[2] / "frontend" / "src" / "orqy" / "fixtures"
OUT = FIXTURES / "lifecycle.ndjson"
# 真實執行（claude 總管 + codex、hermes、claude 審查員）錄下的轉換器輸入，見 record_real_run.py
REAL_RAW = Path(__file__).resolve().parent / "fixtures" / "real_run_raw.ndjson"
REAL_OUT = FIXTURES / "real-run.ndjson"


def build() -> str:
    clock = {"t": 1_000_000.0}

    def now():
        clock["t"] += 1.5
        return clock["t"]

    with tempfile.TemporaryDirectory() as d, mock.patch("app.orqy.time.time", now):
        o = Orqy(Path(d) / "o.db")
        seq = iter(range(1, 1000))
        T = lambda type_, task="t1", **body: {"kind": "tracker_event", "task_id": task,
                                              "event": {"seq": next(seq), "task_id": task, "type": type_, "ts": now(), **body}}
        item = lambda did, status, agent="codex", role="engineer", sid="s1": {
            "kind": "tracker_item", "ts": now(), "task_id": "t1", "item": {"id": did, "task_id": "t1", "agent": agent, "role": role,
                                                              "status": status, "session_id": sid}}
        ao = lambda n, type_, sid, **p: {"kind": "ao_event", "ts": now(), "event": {"seq": n, "type": type_, "sessionId": sid, "projectId": "p", "payload": {"id": sid, **p}}}
        conn = lambda c: {"kind": "ao_status", "ts": now(), "connected": c, "error": None if c else "事件串流結束", "last_seq": 7}
        msgs = [
            conn(True),
            T("created", title="論文管理網站", summary="做一個論文管理與問答網站", goal="可登入、可問答", done_criteria=["測試全過", "經過獨立審查"], scope="只動這個 repo"),
            T("delegated", delegation_id="d1", agent="hermes", role="researcher", summary="調查現有方案", session_id="s1", status="running"),
            ao(1, "session_created", "s1"),
            T("delegated", delegation_id="d2", agent="codex", role="engineer", summary="實作後端 API", session_id="s2", status="running"),
            ao(2, "session_created", "s2"),
            T("decision_requested", decision_id="dec1", title="AI 問答要用付費 API 嗎？", options=["核准", "改用本機模型"], recommended=0, context="每月約 US$12"),
            conn(False),                      # 後端斷線
            conn(True),                       # 重連
            T("decision_resolved", decision_id="dec1", title="AI 問答要用付費 API 嗎？", summary="核准"),
            item("d2", "idle", "codex", "engineer", "s2"),
            item("d2", "running", "codex", "engineer", "s2"),
            T("delegation_updated", delegation_id="d1", agent="hermes", role="researcher", status="done", summary="比較 4 個方案"),
            ao(3, "session_updated", "s1", isTerminated=True),
            T("blocker_opened", blocker_id="b1", title="測試資料庫沒有啟動", summary="需要你啟動 Docker"),
            T("blocker_cleared", blocker_id="b1", title="測試資料庫沒有啟動", summary="已啟動"),
            T("delegation_updated", delegation_id="d2", agent="codex", role="engineer", status="failed", summary="編譯失敗"),
            T("milestone", title="研究完成", summary="建議自建論文庫", check="passed", evidence=["research/landscape.md"], findings=[], limits=[], actor="總管"),
            T("milestone", title="後端草稿", summary="API 可呼叫，尚未跑測試", check="unverified", evidence=[], findings=[], limits=["沒有測試"], actor="總管"),
            T("stage", title="進入階段：整合"),
            T("completed", summary="網站完成", evidence=["pytest 91 passed"], actor="總管"),
            # 第二個專案：驗證切換
            T("created", task="t2", title="第二個專案", summary="另一件事", goal="g", done_criteria=[], scope=""),
        ]
        for m in msgs:
            o.ingest(m)
        import json
        out = "".join(json.dumps(e, ensure_ascii=False) + "\n" for e in o.log.since(0, 10_000))
        o.log._db.close()  # Windows 不能刪除仍開著的 SQLite 檔
        return out


def build_real() -> str:
    """用目前的轉換器重播真實執行的輸入。時間用每則訊息自己的時間，所以結果固定。"""
    import json
    msgs = [json.loads(l) for l in REAL_RAW.read_text(encoding="utf-8").splitlines() if l.strip()]
    clock = {"t": 0.0}
    with tempfile.TemporaryDirectory() as d, mock.patch("app.orqy.time.time", lambda: clock["t"]):
        o = Orqy(Path(d) / "o.db")
        for m in msgs:
            clock["t"] = m.get("ts") or (m.get("event") or {}).get("ts") or clock["t"]
            o.ingest(m)
        out = "".join(json.dumps(e, ensure_ascii=False) + "\n" for e in o.log.since(0, 10_000))
        o.log._db.close()
        return out


if __name__ == "__main__":
    for path, fn in ((OUT, build), (REAL_OUT, build_real)):
        path.write_text(fn(), encoding="utf-8", newline="\n")
        print(f"寫入 {path}（{len(path.read_text(encoding='utf-8').splitlines())} 筆事件）")
