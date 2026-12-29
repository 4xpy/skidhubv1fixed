# Creates a new public GitHub repository for this project and uploads everything in one go.
# Run it with publish.bat (double-click), or right-click this file and choose "Run with PowerShell".

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

function Need-Restart($tool) {
    Write-Host "$tool was just installed. Close this window, then double-click publish.bat again." -ForegroundColor Yellow
    Read-Host "Press Enter to close"
    exit
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Host "Installing Git..." -ForegroundColor Cyan
    winget install --id Git.Git -e --accept-package-agreements --accept-source-agreements
    Need-Restart "Git"
}
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
    Write-Host "Installing the GitHub CLI..." -ForegroundColor Cyan
    winget install --id GitHub.cli -e --accept-package-agreements --accept-source-agreements
    Need-Restart "GitHub CLI"
}

# Sign in to GitHub once. A browser window opens; approve it there.
gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "Sign in to GitHub in the browser window that opens..." -ForegroundColor Cyan
    gh auth login --web --git-protocol https
}

$login = (gh api user --jq .login).Trim()
if (-not (git config user.name)) { git config user.name $login }
if (-not (git config user.email)) { git config user.email "$login@users.noreply.github.com" }

# .gitignore keeps .env, data/ and node_modules/ out of the upload.
if (-not (Test-Path .git)) {
    git init -b main | Out-Null
    git add -A
    git commit -m "Initial upload" | Out-Null
}

$name = Read-Host "Repository name (press Enter for rbxm-hub)"
if (-not $name) { $name = "rbxm-hub" }

gh repo create $name --public --source . --remote origin --push
if ($LASTEXITCODE -eq 0) {
    Write-Host ""
    Write-Host "Done. Your code is at https://github.com/$login/$name" -ForegroundColor Green
    Write-Host "Next: in Render, create a new Blueprint from this repository." -ForegroundColor Green
} else {
    Write-Host "The upload failed. Copy the red text above and send it to me." -ForegroundColor Red
}
Read-Host "Press Enter to close"
