from ..config import Settings
from .antigravity import AntigravityAdapter
from .base import AgentAdapter
from .claude_code import ClaudeCodeAdapter
from .codex import CodexAdapter
from .hermes import HermesAdapter

ADAPTER_CLASSES: dict[str, type[AgentAdapter]] = {
    cls.name: cls
    for cls in (AntigravityAdapter, ClaudeCodeAdapter, CodexAdapter, HermesAdapter)
}


def build_adapters(settings: Settings) -> dict[str, AgentAdapter]:
    adapters: dict[str, AgentAdapter] = {}
    for name, cfg in settings.agents.items():
        cls = ADAPTER_CLASSES.get(name)
        if cls and cfg.enabled:
            adapters[name] = cls(cfg)
    return adapters
