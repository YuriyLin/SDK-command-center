"""直接餵各家 CLI 的實際輸出給 parse_*，不啟動子行程。"""
from app.adapters.base import RunState
from app.adapters.claude_code import ClaudeCodeAdapter
from app.adapters.hermes import HermesAdapter
from app.config import AgentConfig
from app.models import EventType


def _types(events):
    return [e[0] for e in events]


def test_claude_file_change_only_after_successful_write():
    a = ClaudeCodeAdapter(AgentConfig(command="claude"))
    st = RunState()
    use = {"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "t1", "name": "Write", "input": {"file_path": "a.txt"}},
        {"type": "tool_use", "id": "t2", "name": "Write", "input": {"file_path": "b.txt"}},
    ]}}
    assert EventType.file_change not in _types(a.parse_line(use, st))
    # 實測 -p 模式權限被拒時的 tool_result
    denied = {"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "t1", "is_error": True,
         "content": "Claude requested permissions to write to a.txt, but you haven't granted it yet."},
    ]}}
    assert EventType.file_change not in _types(a.parse_line(denied, st))
    ok = {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t2", "content": "ok"}]}}
    out = a.parse_line(ok, st)
    assert (EventType.file_change, {"path": "b.txt", "tool": "Write"}) in out


def test_claude_rate_limit_event_is_quiet():
    a = ClaudeCodeAdapter(AgentConfig(command="claude"))
    assert a.parse_line({"type": "rate_limit_event", "rate_limit_info": {"status": "allowed"}}, RunState()) == []


def test_hermes_quiet_mode_lines():
    a = HermesAdapter(AgentConfig(command="hermes"))
    st = RunState()
    assert a.parse_stderr_line("session_id: 20261205_180849_6040c1", st)[0][0] == EventType.session
    assert st.session_id == "20261205_180849_6040c1"
    assert a.parse_stderr_line("↻ Resumed session x (1 user message)", st)[0][0] == EventType.log
    a.parse_text_line("PONG", st)
    assert a.finalize(st, 0).result == "PONG"
