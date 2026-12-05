"""事件匯流排：寫入資料庫，同時推給所有 WebSocket 訂閱者。"""

from __future__ import annotations

import asyncio

from .models import Event
from .store import Store


class EventBus:
    def __init__(self, store: Store):
        self.store = store
        self._subscribers: set[asyncio.Queue[Event]] = set()

    def publish(self, event: Event) -> Event:
        event = self.store.add_event(event)
        for q in list(self._subscribers):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass  # 太慢的訂閱者直接丟棄，前端可用 REST 補抓
        return event

    def subscribe(self) -> asyncio.Queue[Event]:
        q: asyncio.Queue[Event] = asyncio.Queue(maxsize=5000)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[Event]) -> None:
        self._subscribers.discard(q)
