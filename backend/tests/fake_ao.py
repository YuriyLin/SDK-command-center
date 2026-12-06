"""假的 Orchestrator.inc daemon：只實作指揮中心會用到的 API（形狀依 v0.15.9 openapi）。"""
from __future__ import annotations

import asyncio
import json
import time
import uuid

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import StreamingResponse


class FakeAO:
    def __init__(self) -> None:
        self.projects = {"proj1": {"id": "proj1", "name": "Sandbox", "path": "D:/ao-sandbox",
                                   "config": {"defaultBranch": "main", "agentRules": "keep"}}}
        self.sessions: dict[str, dict] = {}
        self.messages: dict[str, list[dict]] = {}
        self.sent: list[tuple[str, str]] = []
        self.killed: list[str] = []
        self.reports: list[dict] = []
        self.events: list[dict] = []
        self.seq = 0
        self._cond: asyncio.Condition | None = None
        self.app = self._build()

    def emit(self, type_: str, project_id: str, session_id: str | None, payload: dict) -> None:
        self.seq += 1
        self.events.append({"seq": self.seq, "projectId": project_id, "sessionId": session_id, "type": type_,
                            "payload": payload, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ")})

    def new_session(self, project_id: str, kind: str, harness: str, name: str = "") -> dict:
        sid = f"{kind[:4]}-{uuid.uuid4().hex[:6]}"
        s = {"id": sid, "projectId": project_id, "kind": kind, "harness": harness, "displayName": name,
             "status": "working", "activity": {"state": "active", "lastActivityAt": "now"},
             "isTerminated": False, "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ")}
        self.sessions[sid] = s
        self.messages[sid] = []
        self.emit("session_created", project_id, sid, {"id": sid, "activity": "active"})
        return s

    def _build(self) -> FastAPI:
        app = FastAPI()
        ao = self

        @app.get("/healthz")
        def healthz():
            return {"ok": True}

        @app.get("/api/v1/projects")
        def projects():
            return {"projects": list(ao.projects.values())}

        @app.get("/api/v1/projects/{pid}")
        def project(pid: str):
            if pid not in ao.projects:
                raise HTTPException(404, "no project")
            return {"project": ao.projects[pid]}

        @app.put("/api/v1/projects/{pid}/config")
        async def set_config(pid: str, request: Request):
            body = await request.json()
            ao.projects[pid]["config"] = body["config"]
            return {"project": ao.projects[pid]}

        @app.get("/api/v1/sessions")
        def sessions(project: str | None = None, active: str | None = None, orchestratorOnly: str | None = None):
            out = [s for s in ao.sessions.values() if not project or s["projectId"] == project]
            if active == "true":
                out = [s for s in out if not s["isTerminated"]]
            if orchestratorOnly == "true":
                out = [s for s in out if s["kind"] == "orchestrator"]
            return {"sessions": out}

        @app.post("/api/v1/sessions")
        async def spawn(request: Request):
            b = await request.json()
            return {"session": ao.new_session(b["projectId"], b.get("kind", "worker"), b.get("harness", "claude-code"),
                                              b.get("displayName", ""))}

        @app.get("/api/v1/sessions/{sid}")
        def session(sid: str):
            if sid not in ao.sessions:
                raise HTTPException(404, "no session")
            return {"session": ao.sessions[sid]}

        @app.post("/api/v1/orchestrators")
        async def orch(request: Request):
            b = await request.json()
            s = ao.new_session(b["projectId"], "orchestrator", "claude-code")
            return {"orchestrator": {"id": s["id"], "projectId": b["projectId"], "projectName": "Sandbox"}}

        @app.get("/api/v1/sessions/{sid}/conversation")
        def conversation(sid: str):
            return {"sessionId": sid, "conversationId": "c1", "messages": ao.messages[sid], "turns": [],
                    "activities": [], "latestSequence": len(ao.messages[sid]), "hasMoreBefore": False}

        @app.post("/api/v1/sessions/{sid}/conversation/messages", status_code=202)
        async def chat(sid: str, request: Request):
            b = await request.json()
            ao.sent.append((sid, b["text"]))
            ao.messages[sid].append({"role": "user", "text": b["text"]})
            return {"accepted": True}

        @app.post("/api/v1/sessions/{sid}/send")
        async def send(sid: str, request: Request):
            b = await request.json()
            ao.sent.append((sid, b["message"]))
            return {"ok": True}

        @app.post("/api/v1/sessions/{sid}/kill")
        def kill(sid: str):
            if sid not in ao.sessions:
                raise HTTPException(404, "no session")
            ao.killed.append(sid)
            ao.sessions[sid]["isTerminated"] = True
            ao.emit("session_updated", ao.sessions[sid]["projectId"], sid, {"id": sid, "activity": "exited", "isTerminated": True})
            return {"ok": True}

        @app.get("/api/v1/reports")
        def reports(projectId: str):
            return {"reports": [r for r in ao.reports if r["projectId"] == projectId]}

        @app.get("/api/v1/events")
        async def events(request: Request, after: str | None = None):
            start = 0 if after in (None, "", "latest") else int(after)
            if after == "latest":
                start = ao.seq

            async def gen():
                yield f"id: {start}\nevent: cursor\ndata: {{}}\n\n"
                sent = start
                while True:
                    if await request.is_disconnected():
                        return
                    for e in ao.events:
                        if e["seq"] > sent:
                            yield f"id: {e['seq']}\nevent: {e['type']}\ndata: {json.dumps(e)}\n\n"
                            sent = e["seq"]
                    await asyncio.sleep(0.05)

            return StreamingResponse(gen(), media_type="text/event-stream")

        return app
