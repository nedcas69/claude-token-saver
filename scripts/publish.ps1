# Publishes this folder to github.com/nedcas69/claude-token-saver (public).
# Run from the repo folder:  powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1
# Native tools write normal messages to stderr, so we check exit codes ourselves.
$ErrorActionPreference = 'Continue'
Set-Location (Split-Path $PSScriptRoot -Parent)
$gh = 'C:\Program Files\GitHub CLI\gh.exe'

function Fail($msg) { Write-Host "ERROR: $msg" -ForegroundColor Red; exit 1 }

cmd /c "`"$gh`" auth status >nul 2>&1"
if ($LASTEXITCODE -ne 0) {
  Write-Host 'Logging in to GitHub (a browser window will open)...'
  & $gh auth login --hostname github.com --web --git-protocol https
  if ($LASTEXITCODE -ne 0) { Fail 'GitHub login failed' }
}
# Same as `gh auth setup-git`, done by git itself (gh can't launch git on some Windows setups).
git config --global --replace-all credential.https://github.com.helper ''
git config --global --add credential.https://github.com.helper "!'C:/Program Files/GitHub CLI/gh.exe' auth git-credential"

# Trust this folder even if .git was created by another Windows user/sandbox.
$safe = 'safe.directory=' + ((Get-Location).Path -replace '\\', '/')
if (-not (Test-Path .git)) { git init -b main }
git -c $safe add -A
if ($LASTEXITCODE -ne 0) { Fail 'git add failed' }
cmd /c "git -c $safe rev-parse --verify HEAD >nul 2>&1"
$noCommits = ($LASTEXITCODE -ne 0)
cmd /c "git -c $safe diff --cached --quiet"
if ($noCommits -or $LASTEXITCODE -ne 0) {
  git -c $safe -c user.name=nedcas69 -c user.email=nedcas69@users.noreply.github.com commit -m 'claude-token-saver v0.1.0: delegate heavy work to free LLM APIs' -m 'MCP server for Claude Code with daily free-model discovery, task-based routing with fallback, draft-review-fix loop, secret masking and CLI.' -m 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'
  if ($LASTEXITCODE -ne 0) { Fail 'git commit failed' }
}

cmd /c "`"$gh`" repo view nedcas69/claude-token-saver >nul 2>&1"
if ($LASTEXITCODE -ne 0) {
  # gh runs plain git for --push, so trust the folder globally (only once).
  $dir = $safe -replace '^safe.directory=', ''
  if (-not ((git config --global --get-all safe.directory) -contains $dir)) { git config --global --add safe.directory $dir }
  # Create the empty repo only; plain git pushes below (gh's own git call can crash on some Windows setups).
  & $gh repo create nedcas69/claude-token-saver --public `
    --description 'Make your Claude Code plan go further: delegate token-heavy work to free LLM APIs (Gemini, DeepSeek, Qwen, Kimi, Groq, OpenRouter...) and let Claude only verify.' `
    --homepage 'https://github.com/nedcas69/claude-token-saver#readme'
  if ($LASTEXITCODE -ne 0) { Fail 'repo create failed' }
}
if ($true) {
  cmd /c "git -c $safe remote get-url origin >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { git -c $safe remote add origin https://github.com/nedcas69/claude-token-saver.git }
  git -c $safe push -u origin main
  if ($LASTEXITCODE -ne 0) { Fail 'git push failed' }
}

& $gh repo edit nedcas69/claude-token-saver --add-topic claude-code,mcp,mcp-server,llm,free-llm,gemini,deepseek,qwen,openrouter,groq,ai-tools,token-saving

Write-Host ''
Write-Host 'Done: https://github.com/nedcas69/claude-token-saver' -ForegroundColor Green
