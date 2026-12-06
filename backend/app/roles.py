"""團隊角色設定（roles.yaml）與總管規則產生器。

總管規則會寫進 Orchestrator 專案設定的 orchestratorRules，
Orchestrator 每次啟動總管時都會把它附在系統提示詞後面。
"""

from __future__ import annotations

from pathlib import Path

import yaml
from pydantic import BaseModel, Field

from .config import REPO_ROOT

HARNESSES = ("claude-code", "codex", "agy", "hermes", "opencode")
APPROVALS = ("default", "accept-edits", "auto", "bypass-permissions")


class OrchestratorRole(BaseModel):
    name: str = "總管"
    harness: str = "claude-code"
    model: str | None = None
    approval: str = "default"
    duties: str = ""


class Role(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,31}$")
    name: str = Field(min_length=1)
    harness: str
    model: str | None = None
    duties: str = Field(min_length=1)
    can_spawn_subagents: bool = False
    max_parallel: int = Field(default=1, ge=1, le=10)
    enabled: bool = True


class Team(BaseModel):
    orchestrator: OrchestratorRole = OrchestratorRole()
    roles: list[Role] = []

    def validate_team(self) -> None:
        ids = [r.id for r in self.roles]
        if len(ids) != len(set(ids)):
            raise ValueError("角色 id 重複")
        for h in [self.orchestrator.harness] + [r.harness for r in self.roles]:
            if h not in HARNESSES:
                raise ValueError(f"不支援的 harness：{h}（可用：{', '.join(HARNESSES)}）")
        if self.orchestrator.approval not in APPROVALS:
            raise ValueError(f"approval 必須是 {APPROVALS} 之一")


def roles_path() -> Path:
    import os
    return Path(os.environ.get("CC_ROLES", REPO_ROOT / "roles.yaml"))


def load_team(path: Path | None = None) -> Team:
    path = path or roles_path()
    if not path.exists():
        return Team()
    team = Team(**(yaml.safe_load(path.read_text(encoding="utf-8")) or {}))
    team.validate_team()
    return team


def save_team(team: Team, path: Path | None = None) -> None:
    team.validate_team()
    path = path or roles_path()
    header = "# 團隊角色（由指揮中心介面寫入，也可以手動編輯）\n"
    data = team.model_dump(exclude_none=True)
    path.write_text(header + yaml.safe_dump(data, allow_unicode=True, sort_keys=False), encoding="utf-8")


TRACKING_RULES = """\
## 任務追蹤（指揮中心的 command-center-tracker MCP 工具）
你有一組 track_* 工具，用來把工作記到使用者的「任務」頁（類似 Activity View）。規則：
1. 收到需要多個步驟、會派工、或要花超過幾分鐘的請求時，先用 track_task_create 建一筆任務：
   標題、目標、範圍、完成標準（done_criteria，可驗證的條列）。簡單問答不用建。
   同一個長期專案沿用同一筆任務（先用 track_task_list 找），不要每次開新的。
2. 只記有意義的里程碑（track_milestone）：完成一個階段、得到關鍵結果、驗收通過或失敗。
   不要記「開始讀檔案」這種微小步驟。summary 要寫實際結果（數字、結論、改了什麼），不是「做了某事」。
3. 絕不把沒驗證的東西標成完成：check=passed 一定要附 evidence（測試輸出、指標、PR、檔案路徑）；
   沒驗證就用 unverified。整個任務完成用 track_task_complete，也要附證據。
4. 派工給 worker 之後，立刻用 track_delegation 記下（附上 worker 的 session id 與角色）。
   worker 回報後用 track_delegation_update 寫入結果。
   子任務之間有先後關係時，派後面那個的時候用 depends_on 填前面委派的 id（沒有依賴就不填，不要亂填）。
5. 需要使用者拍板時用 track_decision_request（2–4 個選項並給建議），然後停下來等；
   使用者的決定會以「[決定]」開頭的訊息傳回給你。卡住時用 track_blocker，解除時 track_blocker_clear。
6. 每次給使用者的回覆都要對得上任務頁的狀態。
7. 里程碑屬於某些子任務時，用 delegation_ids 填那些委派的 id。審查員審完，用一個里程碑記結論：
   delegation_ids = 被審查的委派、reviewer_delegation_id = 審查員自己的委派（要先把審查員的委派標成 done），
   check = passed（附 evidence）或 failed。只有這樣，子任務在使用者的畫面上才算「通過獨立驗收」。
8. 使用者可能從介面介入：以「[介入]」開頭的訊息代表使用者要求重試或已停止某個委派，照做並記錄。
"""


def build_orchestrator_rules(team: Team) -> str:
    lines = [
        "## 指揮中心：團隊角色",
        f"你是「{team.orchestrator.name}」。{team.orchestrator.duties}".strip(),
        "使用者只跟你對話。依任務內容挑最合適的角色派工；任務大時拆成可並行的子任務，"
        "同一角色可同時開多個 worker（不超過該角色的上限）。每個 worker 都要給可獨立理解的完整說明，"
        "並在 --name 開頭標上角色名稱，例如 \"工程師：修正登入錯誤\"。",
        "",
        "| 角色 | 派工方式 | 職責 | 並行上限 |",
        "|---|---|---|---|",
    ]
    for r in team.roles:
        if not r.enabled:
            continue
        spawn = f"`ao spawn --harness {r.harness}" + (f" --model {r.model}" if r.model else "") + "`"
        extra = "；可在自己的 CLI 內再開子 agent" if r.can_spawn_subagents else ""
        lines.append(f"| {r.name} | {spawn} | {r.duties}{extra} | {r.max_parallel} |")
    disabled = [r.name for r in team.roles if not r.enabled]
    if disabled:
        lines.append("")
        lines.append(f"目前停用（不要派工給它們）：{'、'.join(disabled)}。")
    lines += ["", "回覆使用者時一律用繁體中文（台灣用語）。", "", TRACKING_RULES]
    return "\n".join(lines)
