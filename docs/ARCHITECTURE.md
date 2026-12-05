# SDK Command Center 架構文件（第 1 步）

> 目標：用 Antigravity SDK 當核心，把分散的 AI Agent、自動化腳本和 MCP 工具收進同一個本機「可視化指揮中心」。一個畫面就能派工、看進度、收產出。
>
> 執行環境：Yuriy 自己的 Windows 電腦（本機執行，不上雲）。
>
> 2026-12-05 更新：Antigravity 改用 CLI（`agy`）控制，Antigravity Python SDK 不再是必要依賴；新增 Hermes。
> 程式碼倉庫：`github.com/YuriyLin/SDK-command-center`

---

## 1. 各 agent 的控制方式（調查結果，2026-12-05）

| Agent | 怎麼用程式驅動 | 進度串流 | 續接對話 | 中止 | 備註 |
|---|---|---|---|---|---|
| **Antigravity** | CLI：`agy -p "<任務>" --output-format stream-json`（Yuriy 用 CLI，已登入帳號，不需要 API 金鑰） | NDJSON：`init`、`step_update`（`text_delta`、工具步驟）、`result` | `--conversation <id>` | 中斷子行程 | 已知問題 [#76](https://github.com/google-antigravity/antigravity-cli/issues/76)：子行程下 stdout 可能是空的。對策：stdin 接 DEVNULL，拿不到回覆時從本機 transcript 讀回。⚠️ 官方尚未回答「本機程式呼叫 `agy -p`」是否符合帳號使用條款 |
| **Hermes** | CLI：`hermes chat --query-file - -Q --source tool`（v0.21.1 實測沒有 `--format stream-json`） | 純文字：stdout 是最後的回覆，stderr 有 `session_id: <id>` | `--resume <id>` | 中斷子行程 | `full` 權限對應 `--yolo`；`read_only` 沒有對應的沙箱旗標 |
| **Claude Code** | CLI：`claude -p "<任務>" --output-format stream-json --verbose --include-partial-messages`，或 Python Agent SDK | stream-json 每行一個事件（`system/init`、`assistant`、`stream_event`、`result`…） | `--resume <session_id>` | SIGINT 結束當前回合（SIGTERM 會丟掉該回合） | 無人值守加 `--permission-mode acceptEdits --permission-prompts none`；MCP 用 `--mcp-config` |
| **Codex** | CLI：`codex exec --json --sandbox workspace-write -o <檔案> "<任務>"` | JSONL 事件：`thread.started`、`turn.*`、`item.*`（訊息、推理、指令、檔案變更、MCP 呼叫） | `codex exec resume <SESSION_ID>` | 結束子行程 | 預設唯讀沙箱；`-o` 直接寫出最後產出 |
| **opencode** | 啟動本機 `opencode serve`，用 HTTP API 控制 | `GET /api/experimental/session/{id}/log?follow=true`（SSE） | 同一個 session 再 `POST .../prompt` | `POST /api/session/{id}/interrupt` | 建立：`POST /api/session`；派工：`POST /api/session/{id}/prompt`；差異：`GET .../diff`。⚠️ 實作前要對照 Yuriy 安裝的版本再確認一次端點 |
| **ChatGPT Dot** | **沒有官方 API**。走 Slack 橋接：後端用 Slack Bot 傳訊給 Dot，再讀它的回覆 | 輪詢 Slack 對話回覆（或 Socket Mode 事件） | 同一個 Slack 討論串 | 傳「停止」訊息 | Dot 建立的 Codex 雲端任務也可一併顯示；用量算進 ChatGPT 方案額度。OpenAI 若推出 API 再換正式接法 |
| **自動化腳本** | 子行程執行（PowerShell / Python / bat） | 逐行讀 stdout / stderr | — | 結束子行程 | 腳本在設定檔中註冊 |
| **MCP 工具** | 在一份設定檔集中註冊，派工時轉成各 agent 的格式（Antigravity `McpStdioServer`、Claude `--mcp-config`、Codex `config.toml`） | — | — | — | 也可以從介面直接呼叫單一工具 |

**結論：** Antigravity、Claude Code、Codex、Hermes 都用 CLI 子行程控制，opencode 用本機 HTTP，Dot 用 Slack。所以需要一層共用的「轉接器（Adapter）」，把每個 agent 的各種事件格式統一成同一套。

---

## 2. 整體架構

```
┌──────────────── 瀏覽器（http://127.0.0.1:8700）────────────────┐
│  派工面板  │   任務看板（即時進度）   │   產出面板（文字/檔案/差異） │
└───────────────────────────┬────────────────────────────────────┘
                REST（派工、查詢） + WebSocket（即時事件）
┌───────────────────────────┴────────────────────────────────────┐
│ FastAPI 後端（本機，只綁 127.0.0.1）                             │
│  ├─ Task Manager：佇列、併發上限、狀態機                          │
│  ├─ Event Bus：統一事件 → 寫入 SQLite → 推給 WebSocket            │
│  ├─ Artifact Store：每個任務一個工作資料夾，收集產出檔案            │
│  ├─ Registry：agents / scripts / MCP servers 設定（YAML）         │
│  └─ Adapters                                                     │
│      ├─ AntigravityAdapter（子行程，agy -p stream-json）           │
│      ├─ HermesAdapter（子行程，-Q 純文字）                         │
│      ├─ ClaudeCodeAdapter（子行程，stream-json）                   │
│      ├─ CodexAdapter（子行程，exec --json）                        │
│      ├─ OpenCodeAdapter（HTTP + SSE 到 opencode serve）            │
│      ├─ DotSlackAdapter（Slack API）                              │
│      └─ ScriptAdapter（子行程）                                    │
└──────────────────────────────────────────────────────────────────┘
```

### 總管模式（已實作）

指揮中心的 API 之後可以包成一個 MCP 伺服器，讓任何一個 agent（例如 Antigravity）當「總管」，讓你用一句話描述目標，由 Antigravity 拆解並分派給適合的 agent。目前由 Claude Code 當總管（`--mcp-config` 帶入 `command-center` MCP 工具、`--allowedTools mcp__command-center`、`--append-system-prompt` 附加分派說明），不需要 Gemini API 金鑰。子任務權限不超過總管、只允許一層。

---

## 3. 統一介面

```python
class AgentAdapter(Protocol):
    name: str                      # "claude-code"
    capabilities: set[str]         # {"stream", "resume", "cancel", "mcp", "write_files"}

    async def health(self) -> HealthStatus: ...           # 是否已安裝、已登入
    def run(self, task: Task) -> AsyncIterator[Event]: ... # 開始執行並串流事件
    async def cancel(self, task_id: str) -> None: ...
    async def resume(self, task: Task, prompt: str) -> AsyncIterator[Event]: ...
```

```python
class Task:
    id: str
    agent: str                 # 交給哪個 agent
    prompt: str
    workdir: Path              # 在哪個資料夾工作
    permission: Literal["read_only", "edit", "full"]
    mcp_servers: list[str]     # 從 Registry 選
    session_id: str | None     # 續接用

class Event:
    task_id: str
    ts: datetime
    type: Literal[
        "queued", "started",
        "message_delta",   # 文字串流
        "thought",         # 推理
        "tool_call",       # 工具 / 指令呼叫
        "file_change",     # 檔案變更
        "artifact",        # 產出檔案
        "needs_input",     # 需要你回覆
        "completed", "failed", "cancelled",
    ]
    data: dict
```

任務狀態：`queued → running → (needs_input ↔ running) → completed | failed | cancelled`

---

## 4. 技術選擇

| 項目 | 選擇 | 原因 |
|---|---|---|
| 後端 | Python 3.11+、FastAPI、uvicorn、asyncio | asyncio 適合同時管很多子行程和串流 |
| 資料庫 | SQLite（SQLModel） | 本機、零設定，任務和事件可回放 |
| 前端 | Vite + React + TypeScript，打包後由 FastAPI 提供 | 一個指令就能跑起來 |
| 即時通訊 | WebSocket | 進度即時推送 |
| 設定 | `config.yaml` + `.env`（金鑰） | `.env` 不進版控 |
| 平台 | Windows 優先（子行程用 `asyncio.create_subprocess_exec`，中止改用 `CTRL_BREAK_EVENT`） | 你的電腦是 Windows |

---

## 5. 安全原則

- 後端只綁 `127.0.0.1`，並要求一組本機存取 token。
- 預設權限是「唯讀」，要改檔或跑指令需在派工時明確選擇。
- 每個任務有自己的工作資料夾，不會預設在整顆硬碟操作。
- 所有金鑰放 `.env`，`.gitignore` 排除。⚠️ **目前 repo 是公開的**，絕對不要把金鑰、Slack token、`auth.json` 推上去；建議考慮改成私人。

---

## 6. Repo 結構（預計）

```
SDK-command-center/
├─ backend/
│  ├─ app/
│  │  ├─ main.py            # FastAPI 入口
│  │  ├─ models.py          # Task / Event
│  │  ├─ tasks.py           # Task Manager
│  │  ├─ events.py          # Event Bus + WebSocket
│  │  ├─ registry.py        # 讀 config.yaml
│  │  └─ adapters/
│  │     ├─ base.py
│  │     ├─ antigravity.py
│  │     ├─ claude_code.py
│  │     ├─ codex.py
│  │     ├─ opencode.py
│  │     ├─ dot_slack.py
│  │     └─ script.py
│  └─ tests/
├─ frontend/                # Vite + React
├─ config.example.yaml
├─ .env.example
├─ docs/ARCHITECTURE.md
└─ README.md
```

---

## 7. 里程碑

1. ✅ **架構與介面**（本文件）
2. ✅ **後端 MVP**：Task Manager、Event Bus、SQLite、Antigravity / Claude Code / Codex / Hermes 轉接器、腳本、MCP 註冊（Claude Code 已可帶入）、REST + WebSocket。
3. ✅ **前端**：派工面板、任務看板、詳情面板（時間軸、結果、產出檔案、停止、追問）。Vite + React + TypeScript，建置後由 FastAPI 提供。
4. **擴充**：OpenCodeAdapter、DotSlackAdapter（＋ Codex 雲端任務檢視），以及 Antigravity「總管」自動分派。

---

## 8. 待確認事項

- Slack 工作區已建立（第 4 步會用到）。

## 參考資料

- [Antigravity SDK](https://github.com/google-antigravity/antigravity-sdk-python)
- [Antigravity CLI headless 模式](https://antigravity.google/docs/cli/headless)
- [Hermes CLI 指令](https://hermes-agent.nousresearch.com/docs/reference/cli-commands)
- [Claude Code 非互動模式](https://code.claude.com/docs/en/headless)
- [Codex 非互動模式](https://learn.chatgpt.com/docs/non-interactive-mode.md)
- [opencode Server API](https://opencode.ai/docs/server/)
- [ChatGPT Dot 入門](https://help.openai.com/en/articles/20001530-getting-started-with-your-dot)
