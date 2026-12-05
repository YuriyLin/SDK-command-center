"""讀取 config.yaml 與 .env。"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import yaml
from pydantic import BaseModel

REPO_ROOT = Path(__file__).resolve().parents[2]


class AgentConfig(BaseModel):
    enabled: bool = True
    command: str
    extra_args: list[str] = []


class ScriptConfig(BaseModel):
    description: str = ""
    command: list[str]
    workdir: str = "."


class McpServerConfig(BaseModel):
    command: str
    args: list[str] = []
    env: dict[str, str] = {}


class ServerConfig(BaseModel):
    host: str = "127.0.0.1"
    port: int = 8700


class AOConfig(BaseModel):
    """Orchestrator.inc daemon 連線設定。url 留空 = 從 run_file（預設 ~/.ao/running.json）讀埠號。"""
    url: str | None = None
    run_file: Path | None = None
    relay_events: bool = True


class Settings(BaseModel):
    server: ServerConfig = ServerConfig()
    ao: AOConfig = AOConfig()
    data_dir: Path = REPO_ROOT / "data"
    max_concurrent: int = 3
    allowed_roots: list[Path] = []
    agents: dict[str, AgentConfig] = {
        "antigravity": AgentConfig(command="agy"),
        "claude-code": AgentConfig(command="claude"),
        "codex": AgentConfig(command="codex"),
        "hermes": AgentConfig(command="hermes"),
    }
    scripts: dict[str, ScriptConfig] = {}
    mcp_servers: dict[str, McpServerConfig] = {}
    token: str = ""

    @property
    def workspaces_dir(self) -> Path:
        return self.data_dir / "workspaces"

    @property
    def db_path(self) -> Path:
        return self.data_dir / "command_center.db"

    def is_allowed_workdir(self, path: Path) -> bool:
        p = path.resolve()
        roots = [r.resolve() for r in self.allowed_roots] + [self.workspaces_dir.resolve()]
        return any(p == r or r in p.parents for r in roots)


def _load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def _resolve(base: Path, p: str | Path) -> Path:
    p = Path(p)
    return p if p.is_absolute() else (base / p)


def load_settings(config_path: Path | None = None) -> Settings:
    _load_dotenv(REPO_ROOT / ".env")
    config_path = config_path or Path(os.environ.get("CC_CONFIG", REPO_ROOT / "config.yaml"))
    raw: dict[str, Any] = {}
    if config_path.exists():
        raw = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    base = config_path.parent if config_path.exists() else REPO_ROOT

    settings = Settings(**raw)
    settings.data_dir = _resolve(base, settings.data_dir).resolve()
    settings.allowed_roots = [_resolve(base, r) for r in settings.allowed_roots]
    for script in settings.scripts.values():
        script.workdir = str(_resolve(base, script.workdir))
    settings.token = os.environ.get("CC_TOKEN", "")
    settings.workspaces_dir.mkdir(parents=True, exist_ok=True)
    return settings
