# Auntie's Eyes - One-Line Automatic Windows Installer & Upgrader
# Usage (PowerShell):
#   irm https://raw.githubusercontent.com/quinineclint-ui/aunties-eyes/main/setup-online.ps1 | iex
#
# What it does automatically (ZERO manual extracting, copying, pasting, or renaming):
#   1. Downloads the latest published release from GitHub into %TEMP%.
#   2. Installs/updates cleanly into %LOCALAPPDATA%\AuntiesEyes (keeping data\, go2rtc.exe, and ai-worker\.venv safe).
#   3. Hands off to setup-windows.ps1 which automatically:
#        - finds & migrates your existing cameras, password, map & settings from any prior EseeView / Auntie's Eyes folder
#        - cleans old temp clutter & legacy EseeView shortcuts
#        - installs Node.js, go2rtc.exe, and ffmpeg if missing
#        - creates Start / Stop / Update Auntie's Eyes shortcuts on Desktop & Start Menu
#        - launches Auntie's Eyes and opens http://localhost:3000

$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Repo = "quinineclint-ui/aunties-eyes"
$localAppBase = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
$InstallDir = Join-Path $localAppBase "AuntiesEyes"

Write-Host ""
Write-Host "=== Auntie's Eyes Automatic Installer ===" -ForegroundColor Cyan
Write-Host "Install folder: $InstallDir" -ForegroundColor Gray

$dlUrl = "https://github.com/$Repo/archive/refs/heads/main.zip"
$targetLabel = "latest"
try {
  $apiUrl = "https://api.github.com/repos/$Repo/releases/latest"
  $rel = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "AuntiesEyes-OnlineInstaller" } -TimeoutSec 10 -ErrorAction Stop
  if ($rel.tag_name) { $targetLabel = "$($rel.tag_name)" }
  $asset = $rel.assets | Where-Object { $_.name -like "*.zip" } | Select-Object -First 1
  if ($asset -and $asset.browser_download_url) {
    $dlUrl = $asset.browser_download_url
  } elseif ($rel.zipball_url) {
    $dlUrl = $rel.zipball_url
  }
} catch {
  Write-Host "GitHub release check hit a limit - falling back to latest main branch..." -ForegroundColor Yellow
}

$ticks = [DateTime]::UtcNow.Ticks
$zipPath = Join-Path $env:TEMP ("aunties-eyes-install-" + $ticks + ".zip")
$tempExtract = Join-Path $env:TEMP ("aunties-eyes-install-" + $ticks)

try {
  Write-Host "Downloading Auntie's Eyes ($targetLabel)..." -ForegroundColor Yellow
  Invoke-WebRequest -Uri $dlUrl -OutFile $zipPath -UseBasicParsing -TimeoutSec 90 -Headers @{ "User-Agent" = "AuntiesEyes-OnlineInstaller" }
  if (-not (Test-Path $zipPath) -or ((Get-Item $zipPath).Length -lt 10240)) {
    throw "Download looked incomplete. Please check your internet connection and try again."
  }

  Write-Host "Extracting package..." -ForegroundColor Yellow
  New-Item -ItemType Directory -Force -Path $tempExtract | Out-Null
  Expand-Archive -Path $zipPath -DestinationPath $tempExtract -Force

  $srcRoot = $tempExtract
  foreach ($candidate in @("AuntiesEyes", "EseeView", "aunties-eyes")) {
    $sub = Join-Path $tempExtract $candidate
    if (Test-Path $sub) { $srcRoot = $sub; break }
  }
  if ($srcRoot -eq $tempExtract) {
    $topItems = @(Get-ChildItem -Path $tempExtract -Force)
    if ($topItems.Count -eq 1 -and $topItems[0].PSIsContainer) {
      $srcRoot = $topItems[0].FullName
    }
  }

  # Stop any currently running Auntie's Eyes / EseeView instance inside InstallDir first
  $existingSetup = Join-Path $InstallDir "setup-windows.ps1"
  if (Test-Path $existingSetup) {
    try {
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $existingSetup -Action stop
    } catch { }
  }

  Write-Host "Installing files into $InstallDir (keeping any existing data\ safe)..." -ForegroundColor Yellow
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  Get-ChildItem -Path $srcRoot -Force | ForEach-Object {
    if ($_.Name -ieq "data" -or $_.Name -ieq ".git") { return }
    if ($_.Name -like "*.zip" -or $_.Name -like "*.pid") { return }
    $dest = Join-Path $InstallDir $_.Name
    if ($_.PSIsContainer) {
      if (-not (Test-Path $dest)) { New-Item -ItemType Directory -Force -Path $dest | Out-Null }
      if (@(Get-ChildItem -Path $_.FullName -Force -ErrorAction SilentlyContinue).Count -gt 0) {
        Copy-Item -Path (Join-Path $_.FullName "*") -Destination $dest -Recurse -Force
      }
    } else {
      if ($_.Name -ieq "go2rtc.exe" -and (Test-Path $dest)) { return }
      Copy-Item -Path $_.FullName -Destination $dest -Force
    }
  }

  Write-Host "Running automatic setup, data migration & launch..." -ForegroundColor Green
  $env:AUNTIE_NO_RELOCATE = "1"
  $env:AUNTIE_SKIP_UPDATE = "1"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $InstallDir "setup-windows.ps1") -Action install
} finally {
  if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue }
  if (Test-Path $tempExtract) { Remove-Item -Path $tempExtract -Recurse -Force -ErrorAction SilentlyContinue }
}
