"""SQLite 儲存：任務與事件。單一使用者、本機，所以用同步 sqlite3 就夠了。"""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

from .models import Event, EventType, Task, TaskStatus

SCHEMA = """
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    ts REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_task ON events(task_id, seq);
"""


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.executescript(SCHEMA)
        self._lock = threading.Lock()

    def save_task(self, task: Task) -> None:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO tasks(id, body, status, created_at) VALUES(?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET body=excluded.body, status=excluded.status",
                (task.id, task.model_dump_json(), task.status.value, task.created_at),
            )

    def get_task(self, task_id: str) -> Task | None:
        row = self._db.execute("SELECT body FROM tasks WHERE id=?", (task_id,)).fetchone()
        return Task.model_validate_json(row[0]) if row else None

    def list_tasks(self, limit: int = 200) -> list[Task]:
        rows = self._db.execute(
            "SELECT body FROM tasks ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        return [Task.model_validate_json(r[0]) for r in rows]

    def add_event(self, event: Event) -> Event:
        with self._lock, self._db:
            cur = self._db.execute(
                "INSERT INTO events(task_id, type, data, ts) VALUES(?,?,?,?)",
                (event.task_id, event.type.value, json.dumps(event.data, ensure_ascii=False), event.ts),
            )
            event.seq = cur.lastrowid
        return event

    def list_events(self, task_id: str, after: int = 0) -> list[Event]:
        rows = self._db.execute(
            "SELECT seq, task_id, type, data, ts FROM events WHERE task_id=? AND seq>? ORDER BY seq",
            (task_id, after),
        ).fetchall()
        return [
            Event(seq=r[0], task_id=r[1], type=EventType(r[2]), data=json.loads(r[3]), ts=r[4])
            for r in rows
        ]

    def mark_interrupted(self) -> None:
        """後端重啟時，把上次沒跑完的任務標成失敗。"""
        for task in self.list_tasks(limit=10_000):
            if not task.status.finished:
                task.status = TaskStatus.failed
                task.error = "後端重新啟動，任務被中斷"
                self.save_task(task)
