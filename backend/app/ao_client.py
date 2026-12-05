"""Orchestrator.inc（AO）daemon 的用戶端。

AO 的 daemon 只綁 127.0.0.1，而且每次啟動的埠號不一定一樣，
所以每次連線前都從 ~/.ao/running.json 讀目前的埠號（可用 AO_URL 或 AO_RUN_FILE 覆寫）。
本機連線不需要 token。API 依 AO v0.15.9 的 openapi.yaml。
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, AsyncIterator

import httpx


class AOError(RuntimeError):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def default_run_file() -> Path:
    if os.environ.get("AO_RUN_FILE"):
        return Path(os.environ["AO_RUN_FILE"])
    return Path.home() / ".ao" / "running.json"


class AOClient:
    def __init__(self, base_url: str | None = None, run_file: Path | None = None, timeout: float = 30):
        self._fixed_url = (base_url or os.environ.get("AO_URL") or "").rstrip("/") or None
        self._run_file = run_file or default_run_file()
        self._timeout = timeout

    # ---------- 連線 ----------
    def base_url(self) -> str:
        if self._fixed_url:
            return self._fixed_url
        try:
            info = json.loads(self._run_file.read_text(encoding="utf-8"))
            port = int(info["port"])
        except FileNotFoundError as exc:
            raise AOError(f"找不到 {self._run_file}：Orchestrator 的 daemon 沒有在跑（請先執行 ao.exe daemon 或開啟桌面版）", 503) from exc
        except (ValueError, KeyError, TypeError) as exc:
            raise AOError(f"{self._run_file} 格式不對：{exc}", 503) from exc
        return f"http://127.0.0.1:{port}"

    async def request(self, method: str, path: str, *, params: dict | None = None, body: Any = None) -> Any:
        url = self.base_url() + path
        params = {k: v for k, v in (params or {}).items() if v is not None}
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as client:
                res = await client.request(method, url, params=params, json=body)
        except httpx.HTTPError as exc:
            raise AOError(f"連不到 Orchestrator（{url}）：{exc}", 503) from exc
        if res.status_code >= 400:
            try:
                detail = res.json()
                detail = detail.get("message") or detail.get("error") or detail
            except ValueError:
                detail = res.text
            raise AOError(f"Orchestrator 回應 {res.status_code}：{detail}", res.status_code)
        if not res.content:
            return None
        try:
            return res.json()
        except ValueError:
            return res.text

    async def health(self) -> dict:
        try:
            url = self.base_url()
            async with httpx.AsyncClient(timeout=5) as client:
                res = await client.get(url + "/healthz")
            return {"ok": res.status_code == 200, "url": url}
        except (AOError, httpx.HTTPError) as exc:
            return {"ok": False, "error": str(exc)}

    # ---------- 專案 / agent ----------
    async def projects(self) -> list[dict]:
        return (await self.request("GET", "/api/v1/projects")).get("projects", [])

    async def project(self, project_id: str) -> dict:
        return (await self.request("GET", f"/api/v1/projects/{project_id}"))["project"]

    async def set_orchestrator_rules(self, project_id: str, rules: str) -> dict:
        """把總管規則寫進專案設定的 orchestratorRules（保留其他設定）。"""
        project = await self.project(project_id)
        config = dict(project.get("config") or {})
        config["orchestratorRules"] = rules
        return await self.request("PUT", f"/api/v1/projects/{project_id}/config", body={"config": config})

    async def agents(self) -> Any:
        return await self.request("GET", "/api/v1/agents")

    # ---------- session ----------
    async def sessions(self, project: str | None = None, active: bool | None = None,
                       orchestrator_only: bool | None = None, limit: int | None = None) -> list[dict]:
        params = {"project": project, "limit": limit,
                  "active": None if active is None else str(active).lower(),
                  "orchestratorOnly": None if orchestrator_only is None else str(orchestrator_only).lower()}
        return (await self.request("GET", "/api/v1/sessions", params=params)).get("sessions", [])

    async def session(self, session_id: str) -> dict:
        return (await self.request("GET", f"/api/v1/sessions/{session_id}"))["session"]

    async def orchestrators(self, project: str | None = None) -> Any:
        return await self.request("GET", "/api/v1/orchestrators", params={"project": project})

    async def spawn_orchestrator(self, project_id: str, approval_mode: str = "default",
                                 mode: str = "chat", clean: bool = False) -> dict:
        body = {"projectId": project_id, "approvalMode": approval_mode, "mode": mode, "clean": clean}
        return (await self.request("POST", "/api/v1/orchestrators", body=body))["orchestrator"]

    async def spawn_worker(self, project_id: str, prompt: str, harness: str | None = None,
                           name: str | None = None, model: str | None = None,
                           parent_session_id: str | None = None) -> dict:
        body = {"projectId": project_id, "kind": "worker", "prompt": prompt, "harness": harness,
                "displayName": name, "model": model, "parentSessionId": parent_session_id}
        body = {k: v for k, v in body.items() if v is not None}
        return (await self.request("POST", "/api/v1/sessions", body=body))["session"]

    async def conversation(self, session_id: str, after: int | None = None, before: int | None = None,
                           limit: int | None = None) -> dict:
        params = {"afterSequence": after, "beforeSequence": before, "limit": limit}
        return await self.request("GET", f"/api/v1/sessions/{session_id}/conversation", params=params)

    async def send_chat(self, session_id: str, text: str, client_message_id: str | None = None) -> Any:
        body = {"text": text}
        if client_message_id:
            body["clientMessageId"] = client_message_id
        return await self.request("POST", f"/api/v1/sessions/{session_id}/conversation/messages", body=body)

    async def send(self, session_id: str, message: str) -> Any:
        body = {"message": message, "userAuthored": True}
        return await self.request("POST", f"/api/v1/sessions/{session_id}/send", body=body)

    async def interrupt(self, session_id: str) -> Any:
        return await self.request("POST", f"/api/v1/sessions/{session_id}/conversation/interrupt")

    async def kill(self, session_id: str) -> Any:
        return await self.request("POST", f"/api/v1/sessions/{session_id}/kill")

    async def reports(self, project_id: str) -> list[dict]:
        return (await self.request("GET", "/api/v1/reports", params={"projectId": project_id})).get("reports", [])

    # ---------- SSE 事件 ----------
    async def events(self, after: int | None = None) -> AsyncIterator[dict]:
        """逐一產出 AO 的 CDC 事件（session_created / session_updated / pr_* …）。

        斷線時丟出例外，由呼叫端負責重連並帶上最後的 seq。
        """
        url = self.base_url() + "/api/v1/events"
        params = {"after": str(after)} if after is not None else {"after": "latest"}
        timeout = httpx.Timeout(10, read=90)  # daemon 每隔一段時間會送 heartbeat
        async with httpx.AsyncClient(timeout=timeout) as client:
            async with client.stream("GET", url, params=params, headers={"Accept": "text/event-stream"}) as res:
                if res.status_code >= 400:
                    raise AOError(f"事件串流回應 {res.status_code}", res.status_code)
                event: dict[str, Any] = {}
                async for line in res.aiter_lines():
                    if line == "":
                        if event:
                            parsed = _finish_event(event)
                            if parsed is not None:
                                yield parsed
                        event = {}
                        continue
                    if line.startswith(":"):
                        continue
                    field, _, value = line.partition(":")
                    value = value[1:] if value.startswith(" ") else value
                    if field == "data":
                        event["data"] = event.get("data", "") + ("\n" if "data" in event else "") + value
                    elif field in ("event", "id"):
                        event[field] = value


def _finish_event(raw: dict) -> dict | None:
    name = raw.get("event", "message")
    if name in ("heartbeat", "cursor"):
        return {"type": name, "seq": int(raw["id"]) if raw.get("id", "").isdigit() else None, "control": True}
    try:
        data = json.loads(raw.get("data") or "{}")
    except json.JSONDecodeError:
        data = {"raw": raw.get("data")}
    if isinstance(data, dict):
        data.setdefault("type", name)
        if raw.get("id", "").isdigit():
            data.setdefault("seq", int(raw["id"]))
    return data
