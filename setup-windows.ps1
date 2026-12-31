param(
  [ValidateSet("install", "start", "stop", "restart", "update", "cleanup", "setup-ai")]
  [string]$Action = "start",
  [string]$ZipPath = "",
  [switch]$Here,
  [switch]$IncludeAI
)

$ErrorActionPreference = "Stop"
$AppDir = (Split-Path -Parent $MyInvocation.MyCommand.Path).TrimEnd("\")
$DataDir = Join-Path $AppDir "data"
$localAppBase = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE "AppData\Local" }
$InstallDir = (Join-Path $localAppBase "AuntiesEyes").TrimEnd("\")
Set-Location $AppDir

function Get-NormalizedPath([string]$PathValue) {
  if (-not $PathValue) { return "" }
  try {
    return ([System.IO.Path]::GetFullPath($PathValue)).TrimEnd("\")
  } catch {
    return $PathValue.TrimEnd("\")
  }
}

function Find-Node {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($candidate in @("$env:ProgramFiles\nodejs\node.exe", "${env:ProgramFiles(x86)}\nodejs\node.exe")) {
    if (Test-Path $candidate) { return $candidate }
  }
  return $null
}

function Test-RealPython([string]$ExePath) {
  if (-not $ExePath -or -not (Test-Path $ExePath)) { return $false }
  if ($ExePath -like "*\Microsoft\WindowsApps\*") { return $false }
  try {
    $out = & $ExePath -c "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')" 2>$null
    if ($LASTEXITCODE -eq 0 -and "$out" -match "^3\.\d+") { return $true }
  } catch { }
  return $false
}

function Find-Python {
  # 1. Check standard real Python install directories first (avoids Store alias stubs)
  $dirs = @(
    "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe",
    "$env:LOCALAPPDATA\Programs\Python\Python311\python.exe",
    "$env:LOCALAPPDATA\Programs\Python\Python313\python.exe",
    "$env:LOCALAPPDATA\Programs\Python\Python310\python.exe",
    "$env:ProgramFiles\Python312\python.exe",
    "$env:ProgramFiles\Python311\python.exe",
    "$env:ProgramFiles\Python313\python.exe",
    "C:\Python312\python.exe",
    "C:\Python311\python.exe"
  )
  foreach ($cand in $dirs) {
    if (Test-RealPython $cand) { return $cand }
  }
  # 2. Check Python Launcher (py.exe -3)
  $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
  if ($pyLauncher -and $pyLauncher.Source -notlike "*\Microsoft\WindowsApps\*") {
    try {
      $resolved = & $pyLauncher.Source -3 -c "import sys; print(sys.executable)" 2>$null
      $resolved = "$resolved".Trim()
      if ($LASTEXITCODE -eq 0 -and (Test-RealPython $resolved)) { return $resolved }
    } catch { }
  }
  # 3. Check PATH entries excluding WindowsApps Store stubs
  foreach ($name in @("python3", "python")) {
    $cmds = @(Get-Command $name -All -ErrorAction SilentlyContinue)
    foreach ($cmd in $cmds) {
      if (Test-RealPython $cmd.Source) { return $cmd.Source }
    }
  }
  return $null
}

function Test-HasUserData([string]$TargetDataDir) {
  if (-not $TargetDataDir -or -not (Test-Path $TargetDataDir)) { return $false }
  foreach ($marker in @("kp2p.pass", "config.json", "map.json", "identities.json", "soundboard.json")) {
    if (Test-Path (Join-Path $TargetDataDir $marker)) { return $true }
  }
  return $false
}

function Get-UserDataInfo([string]$CandidateAppDir) {
  $normApp = Get-NormalizedPath $CandidateAppDir
  if (-not $normApp) { return $null }
  $dPath = Join-Path $normApp "data"
  if (-not (Test-HasUserData $dPath)) { return $null }

  $score = 0
  $newestTicks = [long]0
  $weights = @{
    "kp2p.pass"       = 1000
    "map.json"        = 100
    "identities.json" = 50
    "config.json"     = 20
    "soundboard.json" = 10
  }
  foreach ($key in $weights.Keys) {
    $fp = Join-Path $dPath $key
    if (Test-Path $fp) {
      $score += $weights[$key]
      try {
        $ticks = (Get-Item $fp -ErrorAction SilentlyContinue).LastWriteTimeUtc.Ticks
        if ($ticks -gt $newestTicks) { $newestTicks = $ticks }
      } catch { }
    }
  }
  return [PSCustomObject]@{
    AppDir      = $normApp
    DataDir     = $dPath
    Score       = $score
    NewestTicks = $newestTicks
  }
}

function Find-ExistingInstallDirs([string]$ExcludeDir = "") {
  $normExclude = Get-NormalizedPath $ExcludeDir
  $seen = New-Object "System.Collections.Generic.HashSet[string]" ([System.StringComparer]::OrdinalIgnoreCase)
  $candidates = New-Object "System.Collections.Generic.List[string]"

  $addCand = {
    param([string]$P)
    $norm = Get-NormalizedPath $P
    if (-not $norm) { return }
    if ($normExclude -and $norm.Equals($normExclude, [System.StringComparison]::OrdinalIgnoreCase)) { return }
    if (-not (Test-Path $norm)) { return }
    if ($seen.Add($norm)) { [void]$candidates.Add($norm) }
  }

  # 1. Existing Desktop & Start Menu shortcuts (highest confidence - finds custom locations!)
  try {
    $ws = New-Object -ComObject WScript.Shell
    $shortcutDirs = @(
      [Environment]::GetFolderPath("Desktop"),
      [Environment]::GetFolderPath("CommonDesktopDirectory"),
      (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Auntie's Eyes"),
      (Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\EseeView")
    )
    $shortcutNames = @(
      "Start Auntie's Eyes.lnk", "Stop Auntie's Eyes.lnk", "Update Auntie's Eyes.lnk",
      "Start EseeView.lnk", "Stop EseeView.lnk", "Update EseeView.lnk"
    )
    foreach ($sd in $shortcutDirs) {
      if (-not $sd -or -not (Test-Path $sd)) { continue }
      foreach ($sn in $shortcutNames) {
        $sp = Join-Path $sd $sn
        if (Test-Path $sp) {
          try {
            $lnk = $ws.CreateShortcut($sp)
            if ($lnk.WorkingDirectory) { & $addCand $lnk.WorkingDirectory }
            if ($lnk.TargetPath) { & $addCand (Split-Path -Parent $lnk.TargetPath) }
          } catch { }
        }
      }
    }
  } catch { }

  # 2. Well-known standard folders
  $desktop = [Environment]::GetFolderPath("Desktop")
  $documents = [Environment]::GetFolderPath("MyDocuments")
  $downloads = Join-Path $env:USERPROFILE "Downloads"
  foreach ($fixed in @(
    $InstallDir,
    (Join-Path $desktop "AuntiesEyes"),
    (Join-Path $desktop "EseeView"),
    (Join-Path $documents "AuntiesEyes"),
    (Join-Path $documents "EseeView"),
    "C:\AuntiesEyes",
    "C:\EseeView"
  )) {
    & $addCand $fixed
  }

  # 3. Quick depth-2 scan of Desktop, Downloads, and Documents for *esee* / *auntie* folders
  foreach ($root in @($desktop, $downloads, $documents)) {
    if (-not $root -or -not (Test-Path $root)) { continue }
    $lvl1 = @(Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue | Where-Object {
      $_.Name -like "*esee*" -or $_.Name -like "*auntie*"
    })
    foreach ($d1 in $lvl1) {
      & $addCand $d1.FullName
      $lvl2 = @(Get-ChildItem -Path $d1.FullName -Directory -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -ne "data" -and $_.Name -ne "public" -and $_.Name -ne "lib" -and $_.Name -ne "ai-worker"
      })
      foreach ($d2 in $lvl2) {
        & $addCand $d2.FullName
      }
    }
  }

  $found = @()
  foreach ($cand in $candidates) {
    $info = Get-UserDataInfo $cand
    if ($info) { $found += $info }
  }
  return @($found | Sort-Object -Property @{ Expression = "Score"; Descending = $true }, @{ Expression = "NewestTicks"; Descending = $true })
}

function Stop-ProcessTree([int]$TargetPid) {
  if ($TargetPid -le 0) { return }
  $exists = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
  if ($exists) {
    & taskkill.exe /T /F /PID $TargetPid 2>$null | Out-Null
  }
}

function Stop-InstallAt([string]$TargetDir) {
  if (-not $TargetDir -or -not (Test-Path $TargetDir)) { return }
  foreach ($pidFile in @("data\eseeview.pid", "data\go2rtc.pid", "data\aiworker.pid")) {
    $fullPidPath = Join-Path $TargetDir $pidFile
    if (Test-Path $fullPidPath) {
      $raw = Get-Content $fullPidPath -ErrorAction SilentlyContinue | Select-Object -First 1
      $pidNum = 0
      if ([int]::TryParse([string]$raw, [ref]$pidNum) -and $pidNum -gt 0) {
        Stop-ProcessTree -TargetPid $pidNum
      }
      Remove-Item $fullPidPath -Force -ErrorAction SilentlyContinue
    }
  }
  $expectedGo2Rtc = Get-NormalizedPath (Join-Path $TargetDir "go2rtc.exe")
  Get-Process -Name "go2rtc" -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      if ($_.Path -and (Get-NormalizedPath $_.Path) -ieq $expectedGo2Rtc) {
        Stop-ProcessTree -TargetPid $_.Id
      }
    } catch { }
  }
}

function Stop-EseeView {
  Write-Host "Stopping Auntie's Eyes, go2rtc, and AI worker..." -ForegroundColor Yellow

  # 1. Stop recorded PID trees in current folder (and standard install folder if different)
  Stop-InstallAt $AppDir
  if ($InstallDir -and ($InstallDir -ine $AppDir)) {
    Stop-InstallAt $InstallDir
  }

  # 2. Catch any orphaned node/go2rtc still holding ports 3000, 1984, or 8000
  $getNet = Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue
  if ($getNet) {
    foreach ($port in @(3000, 1984, 8000)) {
      $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
      foreach ($c in $conns) {
        $proc = Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue
        if ($proc -and ($proc.ProcessName -in @("node", "go2rtc"))) {
          Stop-ProcessTree -TargetPid $proc.Id
        }
      }
    }
  }

  Write-Host "Auntie's Eyes stopped cleanly." -ForegroundColor Green
}

function Copy-AppFiles([string]$SrcRoot, [string]$DestDir) {
  if (-not (Test-Path $DestDir)) {
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
  }
  Get-ChildItem -Path $SrcRoot -Force | ForEach-Object {
    if ($_.Name -ieq "data" -or $_.Name -ieq ".git") { return }
    if ($_.Name -like "*.zip" -or $_.Name -like "*.pid") { return }
    $dest = Join-Path $DestDir $_.Name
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
}

function Migrate-UserDataIfNeeded([string]$DestDir, [string]$PreferSrcAppDir = "") {
  $destData = Join-Path $DestDir "data"
  if (Test-HasUserData $destData) { return $false }

  $allCandidates = @()
  if ($PreferSrcAppDir) {
    $prefInfo = Get-UserDataInfo $PreferSrcAppDir
    if ($prefInfo -and ($prefInfo.AppDir -ine (Get-NormalizedPath $DestDir))) {
      $allCandidates += $prefInfo
    }
  }
  $allCandidates += @(Find-ExistingInstallDirs -ExcludeDir $DestDir)
  if ($allCandidates.Count -eq 0) { return $false }

  $best = $allCandidates |
    Sort-Object -Property @{ Expression = "Score"; Descending = $true }, @{ Expression = "NewestTicks"; Descending = $true } |
    Select-Object -First 1
  if (-not $best) { return $false }

  Write-Host "Found your existing setup in: $($best.AppDir)" -ForegroundColor Cyan
  Write-Host "Automatically bringing over your cameras, password, map & settings (no copy/paste needed)..." -ForegroundColor Yellow
  Stop-InstallAt $best.AppDir

  New-Item -ItemType Directory -Force -Path $destData | Out-Null
  Get-ChildItem -Path $best.DataDir -Force | ForEach-Object {
    if ($_.Name -like "*.pid" -or $_.Name -ieq ".last-update") { return }
    Copy-Item -Path $_.FullName -Destination (Join-Path $destData $_.Name) -Recurse -Force
  }

  $oldGo2Rtc = Join-Path $best.AppDir "go2rtc.exe"
  $newGo2Rtc = Join-Path $DestDir "go2rtc.exe"
  if ((Test-Path $oldGo2Rtc) -and -not (Test-Path $newGo2Rtc)) {
    Copy-Item -Path $oldGo2Rtc -Destination $newGo2Rtc -Force
  }

  if (Test-HasUserData $destData) {
    Set-Content -Path (Join-Path $destData ".migrated-from") -Value $best.AppDir -Encoding UTF8
    Write-Host "Saved data migrated safely! (Your old folder was left untouched as a backup.)" -ForegroundColor Green
    return $true
  }
  return $false
}

function Invoke-Cleanup {
  $removed = 0
  $safeRemove = {
    param([string]$Target)
    if ($Target -and (Test-Path $Target)) {
      try {
        Remove-Item -Path $Target -Recurse -Force -ErrorAction Stop
        $script:removedCount++
      } catch { }
    }
  }
  $script:removedCount = 0

  # 1. Remove old troubleshooting scripts and temp update archives from %TEMP%
  foreach ($pat in @("kp2p-test*.js", "c90-kp2p*.js", "kp2p-probe*.js", "eseeview-update-*", "eseeview-*.tmp", "aunties-eyes-*.zip", "aunties-eyes-update-*", "aunties-eyes-install-*")) {
    Get-ChildItem -Path $env:TEMP -Filter $pat -ErrorAction SilentlyContinue | ForEach-Object {
      & $safeRemove $_.FullName
    }
  }

  # 2. Remove obsolete/unneeded files inside app folder (NEVER touches user data\)
  foreach ($oldRel in @("start.bat", "INSTALL-AND-START.bat", "INSTALL-ONLINE.bat", "INSTALL-AI-WORKER.bat", "STOP.bat", "UPDATE.bat", "go2rtc_win64.zip", "ai-worker\__pycache__")) {
    & $safeRemove (Join-Path $AppDir $oldRel)
  }
  if (Test-Path (Join-Path $AppDir "go2rtc.exe")) {
    & $safeRemove (Join-Path $AppDir "go2rtc_windows_amd64.exe")
  }
  foreach ($pat in @("*.old", "*.bak", "*.tmp", "eseeview-windows*.zip", "aunties-eyes-*.zip")) {
    Get-ChildItem -Path $AppDir -Filter $pat -File -ErrorAction SilentlyContinue | ForEach-Object {
      & $safeRemove $_.FullName
    }
  }
  $aiDir = Join-Path $AppDir "ai-worker"
  if (Test-Path $aiDir) {
    Get-ChildItem -Path $aiDir -Filter "*.pyc" -Recurse -File -ErrorAction SilentlyContinue | ForEach-Object {
      & $safeRemove $_.FullName
    }
  }

  # 3. One-time clear of pre-v6 baked-in demo thumbnails (keeps real live thumbnails forever afterward)
  $cacheMarker = Join-Path $DataDir ".cache-migrated-v6"
  $cacheDir = Join-Path $DataDir "cache"
  if (-not (Test-Path $cacheMarker)) {
    New-Item -ItemType Directory -Force -Path $cacheDir | Out-Null
    Get-ChildItem -Path $cacheDir -Filter "*__last.jpg" -File -ErrorAction SilentlyContinue | ForEach-Object {
      & $safeRemove $_.FullName
    }
    "migrated" | Set-Content -Path $cacheMarker -Encoding Ascii
  }

  $removed = $script:removedCount
  if ($removed -gt 0) {
    Write-Host "Cleaned $removed old/temp file(s). Your data, map, and password stayed safe." -ForegroundColor Gray
  }
}

function Install-Shortcuts {
  try {
    $ws = New-Object -ComObject WScript.Shell
    $desktop = [Environment]::GetFolderPath("Desktop")
    $oldStartMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\EseeView"
    $startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\Auntie's Eyes"
    if (Test-Path $oldStartMenu) { Remove-Item -Path $oldStartMenu -Recurse -Force -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $startMenu | Out-Null

    # Remove old EseeView Desktop shortcuts so there are no duplicates
    foreach ($oldName in @("Start EseeView.lnk", "Stop EseeView.lnk", "Update EseeView.lnk")) {
      $oldPath = Join-Path $desktop $oldName
      if (Test-Path $oldPath) { Remove-Item -Path $oldPath -Force -ErrorAction SilentlyContinue }
    }

    $psExe = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
    $scriptPath = Join-Path $AppDir "setup-windows.ps1"
    $specs = @(
      @{ Name = "Start Auntie's Eyes.lnk";  Args = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Action start";    Desc = "Start Auntie's Eyes Security Viewer"; Icon = "$env:SystemRoot\System32\shell32.dll,15";  Win = 7; OnDesktop = $true },
      @{ Name = "Stop Auntie's Eyes.lnk";   Args = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Action stop";     Desc = "Stop Auntie's Eyes & go2rtc";         Icon = "$env:SystemRoot\System32\shell32.dll,27";  Win = 7; OnDesktop = $true },
      @{ Name = "Update Auntie's Eyes.lnk"; Args = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Action update";   Desc = "Update Auntie's Eyes automatically";  Icon = "$env:SystemRoot\System32\shell32.dll,238"; Win = 1; OnDesktop = $true },
      @{ Name = "Setup Python AI.lnk";      Args = "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Action setup-ai"; Desc = "Install optional YOLOv8 AI Worker";   Icon = "$env:SystemRoot\System32\shell32.dll,22";  Win = 1; OnDesktop = $false }
    )

    foreach ($s in $specs) {
      $dirs = if ($s.OnDesktop) { @($desktop, $startMenu) } else { @($startMenu) }
      foreach ($dir in $dirs) {
        if (-not $dir -or -not (Test-Path $dir)) { continue }
        $lnk = $ws.CreateShortcut((Join-Path $dir $s.Name))
        $lnk.TargetPath = $psExe
        $lnk.Arguments = $s.Args
        $lnk.WorkingDirectory = $AppDir
        $lnk.Description = $s.Desc
        $lnk.IconLocation = $s.Icon
        $lnk.WindowStyle = $s.Win
        $lnk.Save()
      }
    }
    Write-Host "Desktop & Start Menu shortcuts updated (Start / Stop / Update Auntie's Eyes)." -ForegroundColor Gray
  } catch {
    Write-Host "Note: Could not create Desktop shortcuts ($($_.Exception.Message))." -ForegroundColor DarkYellow
  }
}

function Get-LocalVersion([string]$TargetDir = "") {
  $baseDir = if ($TargetDir) { $TargetDir } else { $AppDir }
  $vPath = Join-Path $baseDir "version.json"
  if (Test-Path $vPath) {
    try {
      $obj = Get-Content -Path $vPath -Raw | ConvertFrom-Json
      if ($obj.version) { return "$($obj.version)".Trim().TrimStart("v") }
    } catch { }
  }
  return "0.0.0"
}

function Compare-SemVer([string]$A, [string]$B) {
  $pa = ($A.TrimStart("v") -split '\.' | ForEach-Object { [int]($_ -replace '\D.*$','') })
  $pb = ($B.TrimStart("v") -split '\.' | ForEach-Object { [int]($_ -replace '\D.*$','') })
  for ($i = 0; $i -lt 3; $i++) {
    $va = if ($i -lt $pa.Count) { $pa[$i] } else { 0 }
    $vb = if ($i -lt $pb.Count) { $pb[$i] } else { 0 }
    if ($va -gt $vb) { return 1 }
    if ($va -lt $vb) { return -1 }
  }
  return 0
}

function Test-ShouldAutoRelocate {
  if ($Here -or $env:AUNTIE_NO_RELOCATE -eq "1") { return $false }
  $normApp = Get-NormalizedPath $AppDir
  $normInstall = Get-NormalizedPath $InstallDir
  if (-not $normInstall -or ($normApp -ieq $normInstall)) { return $false }

  $downloadsDir = Get-NormalizedPath (Join-Path $env:USERPROFILE "Downloads")
  $tempDir = Get-NormalizedPath $env:TEMP
  if ($downloadsDir -and $normApp.StartsWith($downloadsDir, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  if ($tempDir -and $normApp.StartsWith($tempDir, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
  if ($normApp -match "(^|\\)(aunties-eyes|quinineclint-ui-aunties-eyes|eseeview-windows)[\w.-]*(\\|$)") { return $true }
  return $false
}

function Invoke-AutoInstallAndLaunch {
  Write-Host "=== Auntie's Eyes Automatic Setup ===" -ForegroundColor Cyan
  Write-Host "Installing cleanly into: $InstallDir" -ForegroundColor Gray
  Write-Host "(No manual copying, pasting, or renaming needed!)" -ForegroundColor Gray

  Stop-EseeView

  $srcVer = Get-LocalVersion $AppDir
  $dstVer = Get-LocalVersion $InstallDir
  if (-not (Test-Path (Join-Path $InstallDir "server.js")) -or (Compare-SemVer $srcVer $dstVer) -ge 0) {
    Copy-AppFiles -SrcRoot $AppDir -DestDir $InstallDir
    Write-Host "Installed Auntie's Eyes v$srcVer to $InstallDir" -ForegroundColor Green
  } else {
    Write-Host "Existing install is already newer (v$dstVer >= v$srcVer) - keeping it." -ForegroundColor Yellow
  }

  [void](Migrate-UserDataIfNeeded -DestDir $InstallDir -PreferSrcAppDir $AppDir)

  $env:AUNTIE_NO_RELOCATE = "1"
  $targetScript = Join-Path $InstallDir "setup-windows.ps1"
  $nextAction = if ($Action -eq "install") { "install" } else { "start" }
  $nextArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $targetScript, "-Action", $nextAction)
  if ($IncludeAI) { $nextArgs += "-IncludeAI" }
  & powershell.exe @nextArgs
}

function Apply-UpdateZip([string]$ZipFile, [string]$Stamp = "") {
  Write-Host "Applying update package: $ZipFile" -ForegroundColor Cyan
  Stop-EseeView

  $tempDir = Join-Path $env:TEMP ("aunties-eyes-update-" + [DateTime]::UtcNow.Ticks)
  try {
    New-Item -ItemType Directory -Force -Path $tempDir | Out-Null
    Expand-Archive -Path $ZipFile -DestinationPath $tempDir -Force

    $srcRoot = $tempDir
    foreach ($candidate in @("EseeView", "AuntiesEyes", "aunties-eyes")) {
      $sub = Join-Path $tempDir $candidate
      if (Test-Path $sub) { $srcRoot = $sub; break }
    }
    if ($srcRoot -eq $tempDir) {
      # Handle GitHub zipball single top-level folder (e.g. quinineclint-ui-aunties-eyes-<sha>/)
      $topItems = @(Get-ChildItem -Path $tempDir -Force)
      if ($topItems.Count -eq 1 -and $topItems[0].PSIsContainer) {
        $srcRoot = $topItems[0].FullName
      }
    }

    Write-Host "Copying updated files (keeping data\, password, camera names & map safe)..." -ForegroundColor Yellow
    Copy-AppFiles -SrcRoot $srcRoot -DestDir $AppDir
    if ($Stamp) {
      New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
      Set-Content -Path (Join-Path $DataDir ".last-update") -Value $Stamp -Encoding ASCII
    }
    Write-Host "Update installed cleanly!" -ForegroundColor Green
  } finally {
    if (Test-Path $tempDir) { Remove-Item -Path $tempDir -Recurse -Force -ErrorAction SilentlyContinue }
  }
}

function Check-GitHubAutoUpdate {
  if ($env:AUNTIE_SKIP_UPDATE -eq "1") { return $false }
  $repo = "quinineclint-ui/aunties-eyes"
  $localVer = Get-LocalVersion
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $apiUrl = "https://api.github.com/repos/$repo/releases/latest"
    $rel = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "AuntiesEyes-Updater" } -TimeoutSec 4 -ErrorAction Stop
    $remoteTag = "$($rel.tag_name)".Trim().TrimStart("v")
    if (-not $remoteTag -or (Compare-SemVer $remoteTag $localVer) -le 0) {
      return $false
    }
    $asset = $rel.assets | Where-Object { $_.name -like "*.zip" } | Select-Object -First 1
    $dlUrl = if ($asset -and $asset.browser_download_url) { $asset.browser_download_url } else { $rel.zipball_url }
    if (-not $dlUrl) { return $false }
    Write-Host "New version found on GitHub: v$remoteTag (you have v$localVer). Updating automatically..." -ForegroundColor Green
    $dlPath = Join-Path $env:TEMP ("aunties-eyes-" + $remoteTag + ".zip")
    Invoke-WebRequest -Uri $dlUrl -OutFile $dlPath -UseBasicParsing -TimeoutSec 60 -Headers @{ "User-Agent" = "AuntiesEyes-Updater" }
    if ((Test-Path $dlPath) -and ((Get-Item $dlPath).Length -gt 10240)) {
      Apply-UpdateZip -ZipFile $dlPath -Stamp "gh:$remoteTag"
      Remove-Item -Path $dlPath -Force -ErrorAction SilentlyContinue
      return $true
    }
  } catch {
    # Offline or rate-limited - continue launching cleanly without delay
  }
  return $false
}

function Check-LocalZipAutoUpdate {
  if ($env:AUNTIE_SKIP_UPDATE -eq "1") { return $false }
  $markerPath = Join-Path $DataDir ".last-update"
  $lastStamp = if (Test-Path $markerPath) { (Get-Content -Path $markerPath -Raw).Trim() } else { "" }
  $searchDirs = @(
    (Join-Path $env:USERPROFILE "Downloads"),
    [Environment]::GetFolderPath("Desktop")
  )
  $found = @()
  foreach ($d in $searchDirs) {
    if ($d -and (Test-Path $d)) {
      $found += Get-ChildItem -Path $d -File -ErrorAction SilentlyContinue | Where-Object {
        $_.Name -like "eseeview-windows*.zip" -or $_.Name -like "aunties-eyes*.zip"
      }
    }
  }
  $localVer = Get-LocalVersion
  $latest = $found | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $latest) { return $false }
  if ($latest.Name -match "(\d+\.\d+\.\d+)" -and (Compare-SemVer $matches[1] $localVer) -le 0) {
    return $false
  }
  $stamp = "local:$($latest.Name):$($latest.LastWriteTimeUtc.Ticks):$($latest.Length)"
  if ($stamp -eq $lastStamp) { return $false }
  Write-Host "Found newer zip in Downloads/Desktop: $($latest.Name). Updating automatically..." -ForegroundColor Green
  Apply-UpdateZip -ZipFile $latest.FullName -Stamp $stamp
  return $true
}

function Start-EseeView {
  # If launched from a downloaded/extracted zip folder, install cleanly to %LOCALAPPDATA%\AuntiesEyes
  # and automatically migrate any existing user data - zero manual copy/paste or renaming!
  if (Test-ShouldAutoRelocate) {
    Invoke-AutoInstallAndLaunch
    return
  }

  Write-Host "=== Auntie's Eyes Windows Launcher ===" -ForegroundColor Cyan

  # 0. Quietly check GitHub latest release (and Downloads fallback) for updates on launch
  if ($env:AUNTIE_SKIP_UPDATE -ne "1") {
    $didUpdate = $false
    if (Check-GitHubAutoUpdate) { $didUpdate = $true }
    elseif (Check-LocalZipAutoUpdate) { $didUpdate = $true }
    if ($didUpdate) {
      $env:AUNTIE_SKIP_UPDATE = "1"
      $env:AUNTIE_NO_RELOCATE = "1"
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AppDir "setup-windows.ps1") -Action start
      return
    }
  }

  # 0b. If this install has no saved user data yet, automatically pull it from any prior EseeView / Auntie's Eyes folder
  [void](Migrate-UserDataIfNeeded -DestDir $AppDir)

  # 1. Ensure data directories exist
  @("data", "data\snapshots", "data\identities", "data\crops", "data\cache", "data\property-docs", "data\map") | ForEach-Object {
    New-Item -ItemType Directory -Force -Path (Join-Path $AppDir $_) | Out-Null
  }
  $go2rtcYaml = Join-Path $DataDir "go2rtc.yaml"
  if (-not (Test-Path $go2rtcYaml)) {
    New-Item -ItemType File -Force -Path $go2rtcYaml | Out-Null
  }

  # 2. Stop any stale instance first & clean up old/temp files
  Stop-EseeView
  Invoke-Cleanup

  # 3. Check for Node.js (auto-install via winget if missing)
  $nodeExe = Find-Node
  if (-not $nodeExe) {
    Write-Host "Node.js not found. Attempting automatic install via winget..." -ForegroundColor Yellow
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
      $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
      $nodeExe = Find-Node
    }
    if (-not $nodeExe) {
      Write-Host "Could not install Node.js automatically. Opening https://nodejs.org/ ..." -ForegroundColor Red
      Start-Process "https://nodejs.org/"
      throw "Please install Node.js LTS, then double-click Start Auntie's Eyes again."
    }
  }
  Write-Host "Node.js ready: $nodeExe" -ForegroundColor Green

  # 4. Download go2rtc.exe if not already present
  $go2rtcExe = Join-Path $AppDir "go2rtc.exe"
  if (-not (Test-Path $go2rtcExe)) {
    $existingExe = Get-ChildItem -Path $AppDir -Filter "go2rtc*.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($existingExe) {
      Move-Item -Path $existingExe.FullName -Destination $go2rtcExe -Force
    }
  }
  if (-not (Test-Path $go2rtcExe)) {
    Write-Host "Downloading official go2rtc for Windows (64-bit)..." -ForegroundColor Yellow
    $goZip = Join-Path $AppDir "go2rtc_win64.zip"
    $url = "https://github.com/AlexxIT/go2rtc/releases/latest/download/go2rtc_win64.zip"
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $goZip -UseBasicParsing
    Expand-Archive -Path $goZip -DestinationPath $AppDir -Force
    Remove-Item $goZip -Force -ErrorAction SilentlyContinue
    $extractedExe = Get-ChildItem -Path $AppDir -Filter "go2rtc*.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($extractedExe -and $extractedExe.FullName -ne $go2rtcExe) {
      Move-Item -Path $extractedExe.FullName -Destination $go2rtcExe -Force
    }
    if (-not (Test-Path $go2rtcExe)) {
      throw "go2rtc.exe was not found after extracting go2rtc_win64.zip."
    }
  }
  Write-Host "go2rtc ready." -ForegroundColor Green

  # 5. Check for ffmpeg (required to wrap JA-D300 KP2P H.265 streams for go2rtc)
  $ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
  if (-not $ffmpegCmd) {
    Write-Host "ffmpeg not found. Attempting automatic install via winget (needed for JA-D300 KP2P live video)..." -ForegroundColor Yellow
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
      $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
      $ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
    }
  }
  if ($ffmpegCmd) {
    Write-Host "ffmpeg ready: $($ffmpegCmd.Source)" -ForegroundColor Green
  } else {
    Write-Host "WARNING: ffmpeg not installed yet. Run: winget install Gyan.FFmpeg" -ForegroundColor Yellow
  }

  # 6. Create/refresh Desktop & Start Menu shortcuts (Start / Stop / Update)
  Install-Shortcuts

  # 7. Start go2rtc (hidden) & Auntie's Eyes server (minimized so logs remain inspectable if needed)
  $go2rtcProc = Start-Process -FilePath $go2rtcExe -ArgumentList "-config", "data\go2rtc.yaml" -WorkingDirectory $AppDir -WindowStyle Hidden -PassThru
  $go2rtcProc.Id | Set-Content (Join-Path $DataDir "go2rtc.pid")

  $env:PORT = "3000"
  $env:GO2RTC_URL = "http://127.0.0.1:1984"
  $nodeProc = Start-Process -FilePath $nodeExe -ArgumentList "server.js" -WorkingDirectory $AppDir -WindowStyle Minimized -PassThru
  $nodeProc.Id | Set-Content (Join-Path $DataDir "eseeview.pid")

  # Optional: during full install (-Action install), offer/install Local Python AI Worker right inside the one installer
  $aiPy = Join-Path $AppDir "ai-worker\.venv\Scripts\python.exe"
  if (($Action -eq "install" -or $IncludeAI) -and -not (Test-Path $aiPy)) {
    $wantAi = [bool]$IncludeAI
    if (-not $wantAi) {
      Write-Host ""
      Write-Host "Optional: Local Python YOLOv8 AI Worker adds heavier on-PC object detection (browser AI already works!)." -ForegroundColor Cyan
      try {
        & cmd.exe /c "choice /C YN /T 10 /D N /M `"Install Local Python AI Worker now (takes ~2-4 min)?`""
        if ($LASTEXITCODE -eq 1) { $wantAi = $true }
      } catch { }
    }
    if ($wantAi) {
      try {
        Install-AiWorker
      } catch {
        Write-Host "Note: Optional Python AI Worker skipped ($($_.Exception.Message)). Continuing launch..." -ForegroundColor DarkYellow
      }
    }
  }

  # Optional: auto-start Local Python AI Worker if installed
  if (Test-Path $aiPy) {
    $env:ESEEVIEW_URL = "http://127.0.0.1:3000"
    $env:DATA_DIR = $DataDir
    $aiProc = Start-Process -FilePath $aiPy -ArgumentList "-m", "uvicorn", "worker:app", "--host", "127.0.0.1", "--port", "8000" -WorkingDirectory (Join-Path $AppDir "ai-worker") -WindowStyle Minimized -PassThru
    $aiProc.Id | Set-Content (Join-Path $DataDir "aiworker.pid")
    Write-Host "Local Python AI Worker started (port 8000)." -ForegroundColor Green
  }

  # 8. Wait for server & open browser
  Write-Host "Starting Auntie's Eyes on http://localhost:3000 ..." -ForegroundColor Cyan
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 400
    try {
      $res = Invoke-WebRequest -Uri "http://127.0.0.1:3000/api/health" -UseBasicParsing -TimeoutSec 2
      if ($res.StatusCode -eq 200) { break }
    } catch { }
  }

  Start-Process "http://localhost:3000"
  Write-Host ""
  Write-Host "Auntie's Eyes v$(Get-LocalVersion) is running from: $AppDir" -ForegroundColor Green
  Write-Host "  * Stop anytime: click the red Power button in Auntie's Eyes OR your Desktop 'Stop Auntie's Eyes' icon." -ForegroundColor Gray
  Write-Host "  * Future updates: happen automatically every time you click 'Start Auntie's Eyes'!" -ForegroundColor Gray
  if (-not (Test-Path $aiPy)) {
    Write-Host "  * Optional Python YOLOv8 AI: run INSTALL-AUNTIES-EYES.bat (or Start Menu -> Auntie's Eyes -> Setup Python AI)." -ForegroundColor Gray
  }
  Start-Sleep -Seconds 2
}

function Invoke-Update {
  Write-Host "=== Auntie's Eyes One-Click Updater ===" -ForegroundColor Cyan

  $candidateZip = $null
  if ($ZipPath -and (Test-Path $ZipPath)) {
    $candidateZip = Get-Item $ZipPath
  } else {
    $searchDirs = @(
      (Join-Path $env:USERPROFILE "Downloads"),
      [Environment]::GetFolderPath("Desktop"),
      (Split-Path -Parent $AppDir)
    )
    $found = @()
    foreach ($d in $searchDirs) {
      if ($d -and (Test-Path $d)) {
        $found += Get-ChildItem -Path $d -File -ErrorAction SilentlyContinue | Where-Object {
          $_.Name -like "eseeview-windows*.zip" -or $_.Name -like "aunties-eyes*.zip"
        }
      }
    }
    $localVer = Get-LocalVersion
    $candidateZip = $found |
      Sort-Object LastWriteTime -Descending |
      Where-Object {
        -not ($_.Name -match "(\d+\.\d+\.\d+)" -and (Compare-SemVer $matches[1] $localVer) -le 0)
      } |
      Select-Object -First 1
  }

  if (-not $candidateZip) {
    Write-Host "Checking GitHub (quinineclint-ui/aunties-eyes) for the latest release..." -ForegroundColor Cyan
    if (Check-GitHubAutoUpdate) {
      $env:AUNTIE_SKIP_UPDATE = "1"
      $env:AUNTIE_NO_RELOCATE = "1"
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AppDir "setup-windows.ps1") -Action start
      return
    }
    Write-Host "You're already up to date (v$(Get-LocalVersion))! No newer release found on GitHub or in Downloads/Desktop." -ForegroundColor Green
    Start-Sleep -Seconds 3
    return
  }

  $stamp = "local:$($candidateZip.Name):$($candidateZip.LastWriteTimeUtc.Ticks):$($candidateZip.Length)"
  Apply-UpdateZip -ZipFile $candidateZip.FullName -Stamp $stamp

  # Run the NEW setup script cleanly to clean old files, refresh shortcuts, and start Auntie's Eyes
  $env:AUNTIE_SKIP_UPDATE = "1"
  $env:AUNTIE_NO_RELOCATE = "1"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $AppDir "setup-windows.ps1") -Action start
}

function Install-AiWorker {
  Write-Host "=== Auntie's Eyes Local Python AI Worker Setup ===" -ForegroundColor Cyan
  Write-Host "Installs YOLOv8n local object detection (people, pets, vehicles) into ai-worker\.venv." -ForegroundColor Gray
  Write-Host "Browser-side AI already works without this, so this is optional for heavier local ID." -ForegroundColor Gray
  Write-Host ""

  $pyExe = Find-Python
  if (-not $pyExe) {
    Write-Host "Python 3.12 not found. Attempting automatic install via winget..." -ForegroundColor Yellow
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if ($winget) {
      winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
      $env:Path = [System.Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path", "User")
      $pyExe = Find-Python
    }
    if (-not $pyExe) {
      throw "Please install Python 3.11 or 3.12 from python.org, then run INSTALL-AUNTIES-EYES.bat again."
    }
  }
  Write-Host "Python ready: $pyExe" -ForegroundColor Green

  $aiDir = Join-Path $AppDir "ai-worker"
  $venvDir = Join-Path $aiDir ".venv"
  $venvPy = Join-Path $venvDir "Scripts\python.exe"
  if (-not (Test-Path $venvPy)) {
    if (Test-Path $venvDir) {
      Remove-Item -Path $venvDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    Write-Host "Creating virtual environment in ai-worker\.venv ..." -ForegroundColor Yellow
    & $pyExe -m venv $venvDir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $venvPy)) {
      throw "Could not create Python virtual environment using '$pyExe'. Make sure real Python 3.12 is installed (not the Microsoft Store stub) and try again."
    }
  }
  Write-Host "Installing core AI worker dependencies + YOLOv8n (ultralytics)..." -ForegroundColor Yellow
  Write-Host "This one-time download may take 2-5 minutes depending on internet speed." -ForegroundColor Gray
  & $venvPy -m pip install --upgrade pip
  if ($LASTEXITCODE -ne 0) { throw "Failed to upgrade pip inside ai-worker\.venv." }
  & $venvPy -m pip install -r (Join-Path $aiDir "requirements.txt") "ultralytics>=8.3.0"
  if ($LASTEXITCODE -ne 0) { throw "Failed to install AI worker packages. Check the message above." }
  Write-Host ""
  Write-Host "Local Python AI Worker installed!" -ForegroundColor Green
  Write-Host "Click 'Start Auntie's Eyes' on your Desktop to launch Auntie's Eyes with Python AI enabled." -ForegroundColor Gray
}

switch ($Action) {
  "install"  { Start-EseeView }
  "stop"     { Stop-EseeView }
  "cleanup"  { Invoke-Cleanup }
  "update"   { Invoke-Update }
  "restart"  { Start-EseeView }
  "setup-ai" { Install-AiWorker }
  default    { Start-EseeView }
}
