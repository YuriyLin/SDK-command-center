# 把「任務追蹤」MCP 工具註冊給 Claude Code（使用者層級），讓 Orchestrator 裡的總管可以記里程碑。
# 用法（在 repo 根目錄的一般 PowerShell）：  .\scripts\register-tracker-mcp.ps1
# 會讀 .env 裡的 CC_TOKEN。只需要執行一次；換 token 後再執行一次。
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root ".env"
$token = (Get-Content $envFile | Where-Object { $_ -match '^\s*CC_TOKEN\s*=' } | Select-Object -First 1) -replace '^\s*CC_TOKEN\s*=\s*', '' -replace '["'']', ''
if (-not $token) { throw "在 .env 找不到 CC_TOKEN" }
$py = Join-Path $root "backend\.venv\Scripts\python.exe"
if (-not (Test-Path $py)) { $py = (Get-Command python).Source }
$server = Join-Path $root "backend\app\tracker_mcp.py"
$url = "http://127.0.0.1:8700"
# 第一次註冊時沒有東西可移除；PowerShell 5.1 會把 stderr 當成錯誤，所以忽略
try { claude mcp remove --scope user command-center-tracker 2>$null | Out-Null } catch { }
claude mcp add --scope user command-center-tracker -e "CC_URL=$url" -e "CC_TOKEN=$token" -- $py $server
Write-Host "已註冊 command-center-tracker（$server）。用 claude mcp list 確認。"
