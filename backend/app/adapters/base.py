"""轉接器基底：把一個 agent CLI 當子行程執行，逐行解析輸出成統一事件。"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable

from ..config import AgentConfig
from ..models import EventType, Task

Emit = Callable[[EventType, dict[str, Any]], Awaitable[None]]
ParsedEvents = list[tuple[EventType, dict[str, Any]]]

IS_WINDOWS = sys.platform == "win32"
MAX_FIELD = 4000  # 單一事件欄位最多保留的字元數，避免資料庫塞爆


def clip(value: Any, limit: int = MAX_FIELD) -> Any:
    if isinstance(value, str) and len(value) > limit:
        return value[:limit] + f"…（已截斷，共 {len(value)} 字）"
    if isinstance(value, (dict, list)):
        text = json.dumps(value, ensure_ascii=False)
        if len(text) > limit:
            return text[:limit] + "…（已截斷）"
    return value


@dataclass
class RunSpec:
    argv: list[str]
    stdin_text: str | None = None      # 有值就寫進 stdin 再關閉；None 則 stdin 接到 DEVNULL
    prompt_in_argv: bool = False       # 提示詞放在命令列參數（Windows .cmd 殼層下不安全）
    env: dict[str, str] | None = None


@dataclass
class RunState:
    """解析過程中累積的狀態。"""
    session_id: str | None = None
    result_text: str | None = None
    error: str | None = None
    texts: list[str] = field(default_factory=list)
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class RunOutcome:
    ok: bool
    result: str | None
    error: str | None
    session_id: str | None
    cancelled: bool = False


class AgentAdapter(ABC):
    name: str = ""
    label: str = ""
    supports_resume: bool = True
    supports_mcp: bool = False
    supports_orchestrate: bool = False

    def __init__(self, cfg: AgentConfig):
        self.cfg = cfg
        self._procs: dict[str, asyncio.subprocess.Process] = {}
        self._cancelled: set[str] = set()

    # ---- 子類別實作 ----
    @abstractmethod
    def build(self, task: Task, exe: str, mcp_config: Path | None) -> RunSpec: ...

    @abstractmethod
    def parse_line(self, obj: dict[str, Any], state: RunState) -> ParsedEvents: ...

    def parse_text_line(self, line: str, state: RunState) -> ParsedEvents:
        """stdout 中不是 JSON 物件的行。預設當成紀錄；純文字輸出的 CLI 可覆寫。"""
        return [(EventType.log, {"stream": "stdout", "text": clip(line)})]

    def parse_stderr_line(self, line: str, state: RunState) -> ParsedEvents:
        """stderr 的一行。預設當成紀錄；有些 CLI 把 session 資訊寫在 stderr。"""
        return [(EventType.log, {"stream": "stderr", "text": clip(line)})]

    def finalize(self, state: RunState, returncode: int) -> RunOutcome:
        result = state.result_text if state.result_text is not None else "\n\n".join(state.texts) or None
        ok = returncode == 0 and state.error is None
        error = state.error or (None if ok else f"程式結束代碼 {returncode}")
        return RunOutcome(ok=ok, result=result, error=error, session_id=state.session_id)

    # ---- 共用 ----
    def executable(self) -> str | None:
        return shutil.which(self.cfg.command) or (
            self.cfg.command if Path(self.cfg.command).is_file() else None
        )

    async def health(self) -> dict[str, Any]:
        exe = self.executable()
        if not self.cfg.enabled:
            return {"ok": False, "detail": "已在設定中停用"}
        if not exe:
            return {"ok": False, "detail": f"找不到執行檔 `{self.cfg.command}`"}
        try:
            proc = await asyncio.create_subprocess_exec(
                *_with_interpreter([exe, "--version"]),
                stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=15)
            version = out.decode(errors="replace").strip().splitlines()
            return {"ok": proc.returncode == 0, "path": exe, "version": version[0] if version else ""}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "path": exe, "detail": f"執行 --version 失敗：{exc}"}

    async def run(self, task: Task, emit: Emit, mcp_config: Path | None = None) -> RunOutcome:
        exe = self.executable()
        if not exe:
            return RunOutcome(False, None, f"找不到執行檔 `{self.cfg.command}`", None)
        spec = self.build(task, exe, mcp_config)
        spec.argv = _with_interpreter(spec.argv)
        if spec.prompt_in_argv and IS_WINDOWS and exe.lower().endswith((".cmd", ".bat")):
            return RunOutcome(
                False, None,
                f"`{exe}` 是 .cmd 殼層，把提示詞放在命令列不安全。請在 config.yaml 填入原生 .exe 的完整路徑。",
                None,
            )

        kwargs: dict[str, Any] = {}
        if IS_WINDOWS:
            kwargs["creationflags"] = 0x00000200  # CREATE_NEW_PROCESS_GROUP，才能送 CTRL_BREAK 中止
        else:
            kwargs["start_new_session"] = True

        env = {**os.environ, **(spec.env or {})}
        env.setdefault("PYTHONIOENCODING", "utf-8")
        proc = await asyncio.create_subprocess_exec(
            *spec.argv,
            cwd=task.workdir,
            env=env,
            stdin=asyncio.subprocess.PIPE if spec.stdin_text is not None else asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=16 * 1024 * 1024,
            **kwargs,
        )
        self._procs[task.id] = proc
        await emit(EventType.log, {"stream": "system", "text": "啟動：" + " ".join(_display_argv(spec))})

        if spec.stdin_text is not None and proc.stdin:
            proc.stdin.write(spec.stdin_text.encode("utf-8"))
            await proc.stdin.drain()
            proc.stdin.close()

        state = RunState()
        try:
            await asyncio.gather(
                self._read_stdout(proc, state, emit),
                self._read_stderr(proc, state, emit),
            )
            returncode = await proc.wait()
        finally:
            self._procs.pop(task.id, None)

        if task.id in self._cancelled:
            self._cancelled.discard(task.id)
            return RunOutcome(False, None, "已取消", state.session_id, cancelled=True)
        return self.finalize(state, returncode)

    async def _read_stdout(self, proc: asyncio.subprocess.Process, state: RunState, emit: Emit) -> None:
        assert proc.stdout
        async for raw in proc.stdout:
            text = raw.decode("utf-8", errors="replace").rstrip()
            line = text.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                obj = None
            try:
                parsed = self.parse_line(obj, state) if isinstance(obj, dict) else self.parse_text_line(text, state)
            except Exception as exc:  # noqa: BLE001  解析失敗不應讓任務中斷
                parsed = [(EventType.log, {"stream": "stdout", "text": clip(line), "parse_error": str(exc)})]
            for etype, data in parsed:
                await emit(etype, data)

    async def _read_stderr(self, proc: asyncio.subprocess.Process, state: RunState, emit: Emit) -> None:
        assert proc.stderr
        async for raw in proc.stderr:
            line = raw.decode("utf-8", errors="replace").rstrip()
            if not line:
                continue
            try:
                parsed = self.parse_stderr_line(line, state)
            except Exception as exc:  # noqa: BLE001
                parsed = [(EventType.log, {"stream": "stderr", "text": clip(line), "parse_error": str(exc)})]
            for etype, data in parsed:
                await emit(etype, data)

    async def cancel(self, task_id: str) -> bool:
        proc = self._procs.get(task_id)
        if not proc or proc.returncode is not None:
            return False
        self._cancelled.add(task_id)
        try:
            if IS_WINDOWS:
                proc.send_signal(signal.CTRL_BREAK_EVENT)  # type: ignore[attr-defined]
            else:
                os.killpg(proc.pid, signal.SIGINT)
        except (ProcessLookupError, OSError):
            pass
        try:
            await asyncio.wait_for(proc.wait(), timeout=8)
        except asyncio.TimeoutError:
            try:
                if IS_WINDOWS:
                    proc.kill()
                else:
                    os.killpg(proc.pid, signal.SIGKILL)
            except (ProcessLookupError, OSError):
                pass
        return True


def _display_argv(spec: RunSpec) -> list[str]:
    """紀錄用：把提示詞從命令列中遮掉，避免太長。"""
    return [a if len(a) < 120 else a[:60] + "…" for a in spec.argv]


def _with_interpreter(argv: list[str]) -> list[str]:
    """`.py` 檔用目前的 Python 執行（測試用假 agent、也方便自訂 Python 腳本當 agent）。"""
    if argv and argv[0].lower().endswith(".py"):
        return [sys.executable, *argv]
    return argv
