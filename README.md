# SDK Command Center

本機的 AI Agent 可視化指揮中心：一個畫面就能派工給 Antigravity、Claude Code、Codex、Hermes（之後加上 opencode 和 ChatGPT Dot），看即時進度、收產出。

> 目前進度：**第 2 步 後端 MVP** 完成。前端是第 3 步。架構見 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 需求

- Windows 10/11（macOS、Linux 也可以）
- Python 3.11 以上
- 已安裝並登入的 agent CLI：`agy`、`claude`、`codex`、`hermes`（沒裝的會在 `/api/agents` 顯示為不可用）

## 安裝與啟動（PowerShell）

```powershell
cd SDK-command-center
copy .env.example .env            # 把 CC_TOKEN 改成一串隨機字元
copy config.example.yaml config.yaml   # 修改 allowed_roots 成你的專案資料夾
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -e ".[dev]"
python -m app                     # 開在 http://127.0.0.1:8700
```

API 文件：<http://127.0.0.1:8700/docs>

## 試用（PowerShell）

```powershell
$h = @{ "X-CC-Token" = "你的 CC_TOKEN" }

# 看哪些 agent 可用
irm http://127.0.0.1:8700/api/agents -Headers $h

# 派工給 Claude Code（預設 read_only；要改檔用 edit，完全放行用 full）
$body = @{ agent = "claude-code"; prompt = "列出這個資料夾的檔案並總結"; workdir = "D:/projects/demo"; permission = "read_only" } | ConvertTo-Json
$t = irm http://127.0.0.1:8700/api/tasks -Method Post -Headers $h -Body $body -ContentType "application/json; charset=utf-8"

# 看進度與結果
irm "http://127.0.0.1:8700/api/tasks/$($t.id)/events" -Headers $h
irm "http://127.0.0.1:8700/api/tasks/$($t.id)" -Headers $h

# 追問（同一個 session）
$f = @{ prompt = "再詳細一點" } | ConvertTo-Json
irm "http://127.0.0.1:8700/api/tasks/$($t.id)/followup" -Method Post -Headers $h -Body $f -ContentType "application/json; charset=utf-8"
```

即時事件：連線 `ws://127.0.0.1:8700/ws?token=<CC_TOKEN>`。

## API 一覽

| 方法 | 路徑 | 用途 |
|---|---|---|
| GET | `/api/agents` | 各 agent 是否安裝、版本 |
| POST | `/api/tasks` | 派工 `{agent, prompt, workdir?, permission, mcp_servers?, session_id?}` |
| GET | `/api/tasks` | 任務列表 |
| GET | `/api/tasks/{id}` | 單一任務（狀態、結果、session） |
| GET | `/api/tasks/{id}/events?after=` | 事件紀錄 |
| POST | `/api/tasks/{id}/cancel` | 取消 |
| POST | `/api/tasks/{id}/followup` | 在同一個 session 追問 |
| GET | `/api/tasks/{id}/files/{path}` | 下載任務資料夾中的產出檔案 |
| GET / POST | `/api/scripts`、`/api/scripts/{name}/run` | 自動化腳本 |
| GET | `/api/mcp` | 已註冊的 MCP 伺服器 |
| WS | `/ws?token=` | 所有任務的即時事件 |

## 權限對照

| 指揮中心 | Claude Code | Codex | Antigravity | Hermes |
|---|---|---|---|---|
| `read_only` | `--permission-mode dontAsk` | `--sandbox read-only` | `--sandbox` | （預設） |
| `edit` | `--permission-mode acceptEdits` | `--sandbox workspace-write` | （預設） | （預設） |
| `full` | `--permission-mode bypassPermissions` | `--sandbox danger-full-access` | `--dangerously-skip-permissions` | `--yolo` |

## 安全

- 後端只綁 `127.0.0.1`，所有 API 都要帶 `CC_TOKEN`。
- 指定的工作資料夾必須在 `config.yaml` 的 `allowed_roots` 底下；沒指定就用 `data/workspaces/<任務 id>`。
- `.env`、`config.yaml`、`data/` 都不進版控。**這個 repo 是公開的，請勿提交任何金鑰。**

## 已知限制

- Antigravity CLI 在子行程下有時 stdout 是空的（[issue #76](https://github.com/google-antigravity/antigravity-cli/issues/76)），轉接器會嘗試從本機 transcript 讀回回覆。Windows 上請在 `config.yaml` 填 `agy.exe` 的完整路徑。
- Hermes 的續接對話、Codex / Antigravity / Hermes 帶入 MCP 伺服器，之後再加。

## 測試

```powershell
cd backend
pytest
```

測試用假的 agent 程式模擬各家 CLI 的輸出格式，不會真的呼叫 AI。
