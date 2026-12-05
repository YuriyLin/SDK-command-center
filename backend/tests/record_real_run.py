"""把一次真實執行錄成「轉換器的輸入」（hub 訊息），之後可以用目前的轉換器重新產生 ORQY 事件。

    python backend/tests/record_real_run.py <AO 專案 id> [--after <AO 事件 seq>] [--out 路徑]

需要：AO daemon 與指揮中心後端正在執行（讀 .env 的 CC_TOKEN），data/tracker.db 有那次的追蹤紀錄。

錄下的內容
- tracker_event：data/tracker.db 的時間軸（照原本的時間）
- ao_event：AO 事件串流裡這個專案與其他專案的 session_created、第一次 isTerminated（用來驗證別的專案會被濾掉）
- ao_activities：依照 Relay 的規則（進出 waiting_input、停下、結束時）重建當時讀得到的 activities。
  AO 沒有記下核准的時間，所以核准在「進入 waiting_input」時算待核准，「離開 waiting_input」時算已核准。
- ao_status：/api/orqy/events 裡已記錄的連線事件

路徑裡的使用者名稱會換成 <user>。
注意：session 被 kill 之後 AO 就不再提供它的 activities。目前的 real_run_raw.ndjson 裡 orqy-real-run-1 的
provider.failure（401）是 kill 之前從 /api/ao/sessions/orqy-real-run-1/conversation 讀到的原文，手動補進去的。
"""
from __future__ import annotations

import argparse
import json
import re
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = Path(__file__).resolve().parent / "fixtures" / "real_run_raw.ndjson"


def iso(v: str) -> float:
    return datetime.fromisoformat(v.replace("Z", "+00:00")).timestamp()


def sanitize(text: str) -> str:
    return re.sub(r"(?i)(C:\\\\Users\\\\)[^\\\"]+", r"\1<user>", re.sub(r"(?i)(C:[/\\]Users[/\\])[^/\\\"]+", r"\1<user>", text))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("--after", type=int, default=0)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()

    token = next(l.split("=", 1)[1].strip() for l in (ROOT / ".env").read_text(encoding="utf-8").splitlines()
                 if l.startswith("CC_TOKEN="))
    api = httpx.Client(base_url="http://127.0.0.1:8700", headers={"X-CC-Token": token}, timeout=30)
    ao_url = api.get("/api/ao/status").json()["daemon"]["url"]

    # AO 事件串流（SSE）：讀到目前為止的全部，然後停
    ao_events = []
    with httpx.stream("GET", f"{ao_url}/api/v1/events", params={"after": args.after}, timeout=httpx.Timeout(30, read=5)) as r:
        try:
            for line in r.iter_lines():
                if line.startswith("data: "):
                    ao_events.append(json.loads(line[6:]))
        except httpx.ReadTimeout:
            pass

    msgs: list[tuple[float, dict]] = []
    sessions = sorted({e["sessionId"] for e in ao_events if e.get("sessionId") and e.get("projectId") == args.project})
    activities = {sid: api.get(f"/api/ao/sessions/{sid}/conversation", params={"limit": 200}).json().get("activities") or []
                  for sid in sessions}

    terminated: set[str] = set()
    prev_activity: dict[str, str] = {}
    approval_state: dict[str, str] = {}
    for e in ao_events:
        sid, p = e.get("sessionId"), e.get("payload") or {}
        if not sid:
            continue
        ts = iso(e["createdAt"])
        if e["type"] == "session_created":
            msgs.append((ts, {"kind": "ao_event", "ts": ts, "event": e}))
        elif p.get("isTerminated") and sid not in terminated:
            terminated.add(sid)
            msgs.append((ts, {"kind": "ao_event", "ts": ts, "event": e}))
        act = p.get("activity")
        act = act.get("state") if isinstance(act, dict) else act
        if not act or e["type"] != "session_updated" or sid not in activities:
            continue
        prev = prev_activity.get(sid)
        if act == prev:
            continue
        prev_activity[sid] = act
        if "waiting_input" not in (act, prev) and act not in ("idle", "exited"):
            continue
        snap = []
        for a in activities[sid]:
            detail = a.get("detail") or {}
            if not a.get("createdAt") or iso(a["createdAt"]) > ts + 1:
                continue
            if detail.get("event") == "provider.failure":
                snap.append(a)
            elif a.get("activityKind") == "approval":
                st = approval_state.get(a["id"])
                if st is None and act == "waiting_input":
                    approval_state[a["id"]] = "pending"
                    snap.append({**a, "status": "pending", "detail": {k: v for k, v in detail.items() if k != "decision"}})
                elif st in ("pending", None) and act != "waiting_input":
                    approval_state[a["id"]] = "resolved"
                    snap.append(a)
        if snap:
            msgs.append((ts, {"kind": "ao_activities", "ts": ts, "session_id": sid, "project_id": e["projectId"],
                              "activities": snap}))

    db = sqlite3.connect(ROOT / "data" / "tracker.db")
    db.row_factory = sqlite3.Row
    for r in db.execute("SELECT * FROM tt_events ORDER BY seq"):
        ev = {"seq": r["seq"], "task_id": r["task_id"], "type": r["type"], "ts": r["ts"], **json.loads(r["body"])}
        msgs.append((r["ts"], {"kind": "tracker_event", "task_id": r["task_id"], "event": ev}))

    for e in api.get("/api/orqy/events", params={"limit": 5000}).json()["events"]:
        if e["type"] == "system.connection":
            ts = e["timestamp"] / 1000
            msgs.append((ts, {"kind": "ao_status", "ts": ts, **e["payload"]}))

    msgs.sort(key=lambda x: x[0])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text("".join(sanitize(json.dumps(m, ensure_ascii=False)) + "\n" for _, m in msgs), encoding="utf-8")
    print(f"錄下 {len(msgs)} 則訊息 → {args.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
