param(
    [switch]$Force = $false,
    [string]$Token = "",
    [int]$WaitPid = 0,
    [switch]$NoBrowser = $false
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Continue"
$repoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "          Paperdana 업데이터             " -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

Set-Location $repoRoot

if ($WaitPid -gt 0) {
    for ($w = 0; $w -lt 25; $w++) {
        $alive = Get-Process -Id $WaitPid -ErrorAction SilentlyContinue
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 400
    }
}

# ----------------------------------------------------
# Host Config & Runtime Directory Resolution (SSOT)
# ----------------------------------------------------
function Resolve-HostConfigDir ([string]$appDir) {
    if ($env:PAPERDANA_HOST_CONFIG_DIR -and $env:PAPERDANA_HOST_CONFIG_DIR.Trim()) {
        return $env:PAPERDANA_HOST_CONFIG_DIR.Trim()
    }
    if ($env:PAPERDANA_SERVER_CONFIG_FILE -and $env:PAPERDANA_SERVER_CONFIG_FILE.Trim()) {
        return (Split-Path -Parent $env:PAPERDANA_SERVER_CONFIG_FILE.Trim())
    }
    $parentDir = Split-Path -Parent $appDir
    if (((Split-Path -Leaf $appDir) -eq "app") -and (Test-Path (Join-Path $parentDir "dev")) -and (Test-Path (Join-Path $parentDir ".git"))) {
        return (Join-Path $parentDir "dev\runtime\host_config")
    }
    $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $HOME "AppData\Local" }
    return (Join-Path $localAppData "Paperdana\host_config")
}

$hostConfigDir = Resolve-HostConfigDir $repoRoot
$serverConfigFile = Join-Path $hostConfigDir "server_config.json"

function Get-SavedGithubToken {
    if (Test-Path $serverConfigFile) {
        try {
            $cfgObj = Get-Content $serverConfigFile -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json
            if ($cfgObj -and $cfgObj.github_token) {
                $t = ([string]$cfgObj.github_token).Trim()
                if ($t) { return $t }
            }
        } catch {}
    }
    return ""
}

function Save-GithubToken ([string]$NewToken) {
    $cleanTok = if ($NewToken) { $NewToken.Trim() } else { "" }
    if (-not $cleanTok) { return $false }
    try {
        if (-not (Test-Path $hostConfigDir)) {
            New-Item -ItemType Directory -Path $hostConfigDir -Force -ErrorAction Stop | Out-Null
        }
        $cfgTable = [ordered]@{}
        if (Test-Path $serverConfigFile) {
            try {
                $rawJson = Get-Content $serverConfigFile -Raw -Encoding UTF8 -ErrorAction Stop
                $parsed = $rawJson | ConvertFrom-Json -ErrorAction Stop
                if ($null -eq $parsed) { throw "Empty JSON" }
                foreach ($prop in $parsed.PSObject.Properties) {
                    $cfgTable[$prop.Name] = $prop.Value
                }
            } catch {
                Write-Host "[!] Warning: host_config/server_config.json is unreadable; refusing to overwrite." -ForegroundColor Yellow
                return $false
            }
        }
        $cfgTable["github_token"] = $cleanTok
        $jsonOut = $cfgTable | ConvertTo-Json -Depth 10
        $tmpFile = Join-Path $hostConfigDir ("server_config.{0}.tmp" -f ([System.Guid]::NewGuid().ToString("N").Substring(0, 8)))
        [System.IO.File]::WriteAllText($tmpFile, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))
        Move-Item -Path $tmpFile -Destination $serverConfigFile -Force
        return $true
    } catch {
        return $false
    }
}

if (-not $Token) {
    $Token = Get-SavedGithubToken
}
if (-not $Token -and $env:GITHUB_TOKEN) {
    $Token = $env:GITHUB_TOKEN.Trim()
}
if ($Token) {
    Save-GithubToken $Token | Out-Null
}

# ----------------------------------------------------
# Version Helper Functions
# ----------------------------------------------------
function Get-VersionInfoFromString ([string]$content) {
    $ver = "0.0.0"
    $bld = ""
    if ($content -match '__version__\s*=\s*["'']([^"'']+)["'']') {
        $ver = $matches[1]
    }
    if ($content -match '__build__\s*=\s*["'']([^"'']+)["'']') {
        $bld = $matches[1]
    }
    return @{ Version = $ver; Build = $bld }
}

function Format-VersionString ($info) {
    $str = "v$($info.Version)"
    if ($info.Build) {
        $str += " (Build: $($info.Build))"
    }
    return $str
}

function Compare-VersionTuple ($local, $remote) {
    try {
        $vLocal = [System.Version]$local.Version
        $vRemote = [System.Version]$remote.Version
        $cmp = $vRemote.CompareTo($vLocal)
        if ($cmp -ne 0) {
            return $cmp
        }
    } catch {
        if ($remote.Version -ne $local.Version) {
            return [string]::Compare($remote.Version, $local.Version)
        }
    }

    $bLocal = [string]$local.Build
    $bRemote = [string]$remote.Build
    if ($bRemote -and $bLocal) {
        if ($bRemote -gt $bLocal) { return 1 }
        if ($bRemote -lt $bLocal) { return -1 }
        return 0
    } elseif ($bRemote -and -not $bLocal) {
        return 1
    } elseif (-not $bRemote -and $bLocal) {
        return -1
    }
    return 0
}

function Show-VersionComparison ($local, $remote) {
    Write-Host ""
    Write-Host "--------------------------------------------------" -ForegroundColor DarkGray
    Write-Host " [Current Local Version]   $(Format-VersionString $local)" -ForegroundColor White
    Write-Host " [Remote Latest Version]   $(Format-VersionString $remote)" -ForegroundColor Cyan
    Write-Host "--------------------------------------------------" -ForegroundColor DarkGray
    Write-Host ""
}

function Stop-PaperdanaServer {
    Write-Host ""
    Write-Host "[*] Checking for running Paperdana instances in $repoRoot..." -ForegroundColor Yellow

    $normalizedRoot = $repoRoot.TrimEnd('\')
    $escapedRoot = [WildcardPattern]::Escape($normalizedRoot)
    $parentDir = (Split-Path -Parent $repoRoot).TrimEnd('\')
    $escapedParent = [WildcardPattern]::Escape($parentDir)
    $escapedBundledPy = [WildcardPattern]::Escape((Join-Path $parentDir "runtime\python"))
    $isAppSubdir = ((Split-Path -Leaf $repoRoot) -ieq "app")

    # 1. Stop PID recorded in host_config paperdana.pid first (verify process ownership to prevent PID reuse kills)
    $pidFile = Join-Path $hostConfigDir "paperdana.pid"
    if (Test-Path $pidFile) {
        $savedPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($savedPid -match "^\d+$") {
            try {
                $pidInt = [int]$savedPid
                $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $pidInt" -ErrorAction SilentlyContinue
                $isOwnedPaperdana = $false
                if ($procInfo) {
                    $pName = [string]$procInfo.Name
                    $pExe = [string]$procInfo.ExecutablePath
                    $pCmd = [string]$procInfo.CommandLine
                    if (
                        ($pName -in @("python.exe", "pythonw.exe")) -and
                        (
                            $pExe -like "$escapedRoot*" -or
                            $pCmd -like "*$escapedRoot*" -or
                            ($isAppSubdir -and $pExe -like "$escapedBundledPy*")
                        ) -and
                        (
                            $pCmd -like "*tray_app.py*" -or
                            $pCmd -like "*uvicorn*" -or
                            $pCmd -like "*backend.main*" -or
                            $pCmd -like "*$escapedRoot*"
                        )
                    ) {
                        $isOwnedPaperdana = $true
                    }
                }
                if ($isOwnedPaperdana) {
                    Stop-Process -Id $pidInt -Force -ErrorAction SilentlyContinue
                }
            } catch {}
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }

    # 2. Terminate tray app, uvicorn, and Paperdana.exe launcher belonging ONLY to this workspace/install
    $procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        (
            ($_.Name -in @("python.exe", "pythonw.exe")) -and
            (
                $_.ExecutablePath -like "$escapedRoot*" -or
                $_.CommandLine -like "*$escapedRoot*" -or
                ($isAppSubdir -and $_.ExecutablePath -like "$escapedBundledPy*")
            ) -and
            ($_.CommandLine -like "*tray_app.py*" -or $_.CommandLine -like "*backend.main:app*" -or $_.CommandLine -like "*uvicorn*")
        ) -or (
            ($_.Name -in @("Paperdana.exe", "PaperdanaStartup.exe")) -and
            ($_.ExecutablePath -like "$escapedParent*" -or $_.ExecutablePath -like "$escapedRoot*")
        )
    }
    if ($procs) {
        $count = @($procs).Count
        Write-Host "    Stopping $count running workspace process(es) before update..." -ForegroundColor Yellow
        foreach ($p in $procs) {
            try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } catch {}
        }
    }

    # 3. Free workspace port ONLY if the owning process belongs to $repoRoot
    $portFile = Join-Path $hostConfigDir "paperdana.port"
    if (Test-Path $portFile) {
        $saved = (Get-Content $portFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($saved -match "^\d+$") {
            $wsPort = [int]$saved
            try {
                Get-NetTCPConnection -LocalPort $wsPort -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
                    $ownerPid = $_.OwningProcess
                    $ownerProc = Get-CimInstance Win32_Process -Filter "ProcessId = $ownerPid" -ErrorAction SilentlyContinue
                    if ($ownerProc -and ($ownerProc.ExecutablePath -like "$escapedRoot*" -or $ownerProc.CommandLine -like "*$escapedRoot*")) {
                        try { Stop-Process -Id $ownerPid -Force -ErrorAction SilentlyContinue } catch {}
                    }
                }
            } catch {}
        }
        Remove-Item $portFile -Force -ErrorAction SilentlyContinue
    }

    Start-Sleep -Milliseconds 800
    Write-Host "[✓] Existing workspace server stopped safely. All files unlocked for update." -ForegroundColor Green
}

function Start-PaperdanaServer {
    Write-Host ""
    Write-Host "========================================" -ForegroundColor Green
    Write-Host "  Update complete! Restarting server...  " -ForegroundColor Green
    Write-Host "========================================" -ForegroundColor Green

    Start-Sleep -Seconds 1
    
    $parentDir = Split-Path -Parent $repoRoot
    $isDevWorkspace = (((Split-Path -Leaf $repoRoot) -eq "app") -and (Test-Path (Join-Path $parentDir "dev")) -and (Test-Path (Join-Path $parentDir ".venv\Scripts\python.exe")))
    $venvPython = if ($isDevWorkspace) { Join-Path $parentDir ".venv\Scripts\python.exe" } else { Join-Path $repoRoot ".venv\Scripts\python.exe" }
    $trayScript = Join-Path $repoRoot "backend\tray_app.py"
    $reqFile = Join-Path $repoRoot "requirements.txt"

    if ((Test-Path $venvPython) -and (Test-Path $reqFile)) {
        Write-Host "[*] Syncing Python dependencies from requirements.txt..." -ForegroundColor Yellow
        & $venvPython -m pip install -r $reqFile --quiet 2>$null
        if ($LASTEXITCODE -eq 0) {
            try {
                $venvDirPath = Split-Path -Parent (Split-Path -Parent $venvPython)
                $reqHashPath = Join-Path $venvDirPath ".requirements.sha256"
                $newReqHash = (Get-FileHash -Path $reqFile -Algorithm SHA256).Hash.ToUpperInvariant()
                [System.IO.File]::WriteAllText($reqHashPath, $newReqHash, (New-Object System.Text.UTF8Encoding($false)))
            } catch {}
        }
    }

    $launcherExe = Join-Path $parentDir "Paperdana.exe"
    if (((Split-Path -Leaf $repoRoot) -ieq "app") -and (Test-Path $launcherExe)) {
        Write-Host "[*] Launching Paperdana desktop app via $launcherExe..." -ForegroundColor Cyan
        $launcherArgs = @("--local")
        if ($NoBrowser) { $launcherArgs += "--no-browser" }
        Start-Process -FilePath $launcherExe -ArgumentList $launcherArgs -WorkingDirectory $parentDir
    } elseif ((Test-Path $venvPython) -and (Test-Path $trayScript)) {
        Write-Host "[*] Launching Paperdana tray app via $venvPython..." -ForegroundColor Cyan
        Start-Process -FilePath $venvPython -ArgumentList "`"$trayScript`" --restart" -WorkingDirectory $repoRoot -WindowStyle Hidden
    } else {
        $runScript = Join-Path $repoRoot "scripts\run_paperdana.ps1"
        if (Test-Path $runScript) {
            $psArgs = "-NoProfile -ExecutionPolicy Bypass -File `"$runScript`" -NonInteractive"
            if ($NoBrowser) { $psArgs += " -NoBrowser" }
            Start-Process powershell.exe -ArgumentList $psArgs -WorkingDirectory $repoRoot -WindowStyle Hidden
        }
    }
    
    Write-Host "[+] Server restart command initiated." -ForegroundColor Green
    Start-Sleep -Seconds 2
}

# ----------------------------------------------------
# 1. Read Local Version
# ----------------------------------------------------
$localVersionFile = Join-Path $repoRoot "backend\version.py"
$localInfo = @{ Version = "0.0.0"; Build = "" }
if (Test-Path $localVersionFile) {
    $localContent = Get-Content $localVersionFile -Raw -Encoding UTF8
    $localInfo = Get-VersionInfoFromString $localContent
}

# ----------------------------------------------------
# 2. Locate Git Executable
# ----------------------------------------------------
$gitExe = $null
$cmd = Get-Command "git" -ErrorAction SilentlyContinue
if ($cmd) {
    $gitExe = $cmd.Source
} else {
    $gitCandidates = @(
        "C:\Program Files\Git\cmd\git.exe",
        "C:\Program Files (x86)\Git\cmd\git.exe",
        (Join-Path $env:LOCALAPPDATA "Programs\Git\cmd\git.exe"),
        (Join-Path $env:PROGRAMFILES "Git\cmd\git.exe")
    )
    foreach ($c in $gitCandidates) {
        if ($c -and (Test-Path $c)) {
            $gitExe = $c
            break
        }
    }
}

if ($gitExe) {
    $gitDir = Split-Path -Parent $gitExe
    $env:PATH = "$gitDir;$env:PATH"
}

# ----------------------------------------------------
# 3. Check Git Repository & Update via Git
# ----------------------------------------------------
$hasGit = Test-Path (Join-Path $repoRoot ".git")

if ($hasGit -and $gitExe) {
    Write-Host "[*] Checking latest version via Git repository..." -ForegroundColor Yellow
    
    $gitAuthArgs = @()
    if ($Token -and ($Token -match '^[A-Za-z0-9_.-]+$')) {
        $pair = "x-access-token:$Token"
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($pair))
        $gitAuthArgs = @("-c", "http.extraHeader=Authorization: Basic $b64")
    }

    # 1. Fetch origin with explicit refspec to ensure refs/remotes/origin/main is updated
    $fetchOk = $false
    for ($attempt = 1; $attempt -le 2; $attempt++) {
        if ($gitAuthArgs.Count -gt 0) {
            & $gitExe $gitAuthArgs fetch origin main:refs/remotes/origin/main --prune 2>$null
            if ($LASTEXITCODE -eq 0) {
                $fetchOk = $true
                break
            }
        }
        & $gitExe fetch origin main:refs/remotes/origin/main --prune 2>$null
        if ($LASTEXITCODE -eq 0) {
            $fetchOk = $true
            break
        }
        & $gitExe fetch origin --prune 2>$null
        if ($LASTEXITCODE -eq 0) {
            $fetchOk = $true
            break
        }
        Start-Sleep -Milliseconds 500
    }

    # 2. Retrieve remote version content from origin/main first, then FETCH_HEAD
    $remoteContent = & $gitExe show origin/main:backend/version.py 2>$null
    if (-not $remoteContent) {
        $remoteContent = & $gitExe show FETCH_HEAD:backend/version.py 2>$null
    }

    if ($remoteContent) {
        $remoteInfo = Get-VersionInfoFromString ($remoteContent -join "`n")
        Show-VersionComparison $localInfo $remoteInfo
        
        $diff = Compare-VersionTuple $localInfo $remoteInfo
        $localCommit = (& $gitExe rev-parse HEAD 2>$null)
        $remoteCommit = (& $gitExe rev-parse origin/main 2>$null)
        if (-not $remoteCommit) { $remoteCommit = (& $gitExe rev-parse FETCH_HEAD 2>$null) }
        $hasNewCommits = ($localCommit -and $remoteCommit -and ($localCommit -ne $remoteCommit))

        if ($diff -gt 0 -or $hasNewCommits) {
            Write-Host "[↑] New update detected! (v$($localInfo.Version) ➔ v$($remoteInfo.Version)) Syncing files..." -ForegroundColor Green
        } elseif ($diff -eq 0 -and -not $hasNewCommits) {
            Write-Host "[✓] You are already on the latest version and build." -ForegroundColor Green
            Write-Host ""
            if ($Force) {
                Write-Host "[*] Force flag specified: continuing re-sync without prompt..." -ForegroundColor Yellow
            } else {
                $choice = Read-Host "    Reinstall / re-sync latest code anyway? (y/N)"
                if ($choice.Trim().ToLower() -notin @("y", "yes")) {
                    Write-Host ""
                    Write-Host "[*] No changes made. Exiting updater..." -ForegroundColor Yellow
                    Start-Sleep -Seconds 1
                    exit 0
                }
                Write-Host "[*] Force syncing to latest code..." -ForegroundColor Yellow
            }
        } else {
            Write-Host "[*] Local version is equal to or ahead of remote repository." -ForegroundColor Cyan
        }
    }

    # Stop running server right before pulling updates
    Stop-PaperdanaServer

    Write-Host "[*] Pulling latest code via Git..." -ForegroundColor Yellow
    $gitSucceeded = $false
    if ($Force) {
        if ($gitAuthArgs.Count -gt 0) {
            & $gitExe $gitAuthArgs fetch origin main --prune 2>$null
            if ($LASTEXITCODE -eq 0) {
                & $gitExe reset --hard FETCH_HEAD 2>$null
                $gitSucceeded = ($LASTEXITCODE -eq 0)
            }
        } else {
            & $gitExe fetch origin main --prune 2>$null
            if ($LASTEXITCODE -eq 0) {
                & $gitExe reset --hard origin/main 2>$null
                $gitSucceeded = ($LASTEXITCODE -eq 0)
            }
        }
    } else {
        if ($gitAuthArgs.Count -gt 0) {
            & $gitExe $gitAuthArgs pull origin main
            $gitSucceeded = ($LASTEXITCODE -eq 0)
        } else {
            & $gitExe pull origin main
            $gitSucceeded = ($LASTEXITCODE -eq 0)
        }
    }
    if ($gitSucceeded) {
        Write-Host "[+] Git update completed successfully!" -ForegroundColor Green
        Start-PaperdanaServer
        exit 0
    } else {
        Write-Host "[-] Git pull failed. Attempting ZIP package update..." -ForegroundColor Yellow
    }
}

# ----------------------------------------------------
# 4. ZIP Package Download Route (Fallback or Non-Git)
# ----------------------------------------------------
$updateRepo = "the-papercompany/Paperdana"
if ($env:PAPERDANA_GITHUB_REPO -and ($env:PAPERDANA_GITHUB_REPO.Trim() -match '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')) {
    $updateRepo = $env:PAPERDANA_GITHUB_REPO.Trim()
} else {
    if (Test-Path $serverConfigFile) {
        try {
            $cfgObj = Get-Content -Path $serverConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
            $customEnabled = $true
            if ($null -ne $cfgObj.PSObject.Properties["use_custom_update_repo"]) {
                $customEnabled = [bool]$cfgObj.use_custom_update_repo
            }
            if ($customEnabled -and $cfgObj.update_repo -and ($cfgObj.update_repo.Trim() -match '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$')) {
                $updateRepo = $cfgObj.update_repo.Trim()
            }
        } catch {}
    }
}
$zipUrl = "https://github.com/$updateRepo/archive/refs/heads/main.zip"
$tempZip = Join-Path $repoRoot "temp_update.zip"
$tempExtract = Join-Path $repoRoot "temp_extract"

if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue }
if (Test-Path $tempZip) { Remove-Item -Force $tempZip -ErrorAction SilentlyContinue }

$downloadSuccess = $false

# Check for saved GitHub Token in parameter, host_config/server_config.json, or environment
$token = $Token
if (-not $token) {
    $token = Get-SavedGithubToken
}
if (-not $token -and $env:GITHUB_TOKEN) {
    $token = $env:GITHUB_TOKEN.Trim()
}

# Peek remote version via GitHub Raw URL with cache-busting
Write-Host "[*] Checking remote version info..." -ForegroundColor Yellow
$cb = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$rawVersionUrl = "https://raw.githubusercontent.com/$updateRepo/main/backend/version.py?_t=$cb"
$remotePyText = $null
try {
    if ($token) {
        $curlVerCfg = "header = `"Authorization: Bearer $token`"`nheader = `"Cache-Control: no-cache, no-store, must-revalidate`"`nheader = `"Pragma: no-cache`""
        $remotePyText = $curlVerCfg | & curl.exe -s -L -K - $rawVersionUrl
    } else {
        $remotePyText = & curl.exe -s -L -H "Cache-Control: no-cache, no-store, must-revalidate" -H "Pragma: no-cache" $rawVersionUrl
    }
} catch {}

if ($remotePyText -and ($remotePyText -match '__version__')) {
    $remoteInfo = Get-VersionInfoFromString ($remotePyText -join "`n")
    Show-VersionComparison $localInfo $remoteInfo
    
    $diff = Compare-VersionTuple $localInfo $remoteInfo
    if ($diff -gt 0) {
        Write-Host "[↑] New update detected! (v$($localInfo.Version) ➔ v$($remoteInfo.Version)) Starting package download..." -ForegroundColor Green
    } elseif ($diff -eq 0) {
        Write-Host "[✓] You are already on the latest version and build." -ForegroundColor Green
        Write-Host ""
        if (-not $Force) {
            $choice = Read-Host "    Reinstall / re-sync latest package anyway? (y/N)"
            if ($choice.Trim().ToLower() -notin @("y", "yes")) {
                Write-Host ""
                Write-Host "[*] No changes made. Exiting updater..." -ForegroundColor Yellow
                Start-Sleep -Seconds 1
                exit 0
            }
        }
    }
}

# 4-0. Official Windows Setup Installer Priority (NAT-03)
# 공식 Setup 설치본(Paperdana.exe 존재)은 ZIP 덮어쓰기 대신 SHA-256 검증된 공식 Setup .exe 경로를 우선 사용한다.
$installParentCheck = (Split-Path -Parent $repoRoot).TrimEnd('\')
$isOfficialSetupInstall = (
    ($updateRepo -ieq "the-papercompany/Paperdana") -and
    (-not $token) -and
    ((Split-Path -Leaf $repoRoot) -ieq "app") -and
    (
        (Test-Path (Join-Path $installParentCheck "Paperdana.exe")) -or
        (Test-Path (Join-Path $installParentCheck "Uninstall-Paperdana.exe")) -or
        (Test-Path (Join-Path $installParentCheck "runtime\python"))
    )
)
if ($isOfficialSetupInstall) {
    Write-Host "[*] Official Windows Setup installation detected. Checking verified Setup installer (downloads.paperdana.com)..." -ForegroundColor Yellow
    try {
        $r2MetaRaw = & curl.exe -fsSL -H "Cache-Control: no-cache" "https://downloads.paperdana.com/latest.json?_t=$cb"
        if ($r2MetaRaw) {
            $r2Meta = ($r2MetaRaw -join "`n") | ConvertFrom-Json
            $r2Ver = ([string]$r2Meta.version).Trim().TrimStart('v', 'V')
            $r2Bld = if ($null -ne $r2Meta.PSObject.Properties["build"]) { ([string]$r2Meta.build).Trim() } else { "" }
            $r2Url = [string]$r2Meta.installer_url
            $r2Sha = ([string]$r2Meta.sha256).Trim().ToLower()
            $r2Proceed = $false
            if ($r2Ver -match '^\d+\.\d+\.\d+$') {
                $r2Info = @{ Version = $r2Ver; Build = $r2Bld }
                Show-VersionComparison $localInfo $r2Info
                $r2Diff = Compare-VersionTuple $localInfo $r2Info
                if ($r2Diff -lt 0) {
                    Write-Host "[✓] Official Setup version (v$r2Ver) is not newer than local (v$($localInfo.Version)). Skipping." -ForegroundColor Green
                    if ($Force -or ($WaitPid -gt 0)) { Start-PaperdanaServer }
                    exit 0
                } elseif ($r2Diff -eq 0 -and -not $Force) {
                    Write-Host "[✓] You are already on the latest official version (v$r2Ver)." -ForegroundColor Green
                    if ($WaitPid -gt 0) { Start-PaperdanaServer }
                    exit 0
                }
                $r2Proceed = $true
            }
            if (
                $r2Proceed -and
                $r2Url -and
                $r2Url.StartsWith("https://downloads.paperdana.com/", [System.StringComparison]::OrdinalIgnoreCase) -and
                $r2Url.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase) -and
                ($r2Sha -match '^[0-9a-f]{64}$')
            ) {
                $tempSetupExe = Join-Path $env:TEMP "Paperdana-Setup-update.exe"
                if (Test-Path $tempSetupExe) { Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue }
                Write-Host "[*] Downloading verified official Setup installer..." -ForegroundColor Yellow
                $r2Code = & curl.exe -s -L -o $tempSetupExe -w "%{http_code}" $r2Url
                if ($r2Code -eq "200" -and (Test-Path $tempSetupExe) -and ((Get-Item $tempSetupExe).Length -gt 1000000)) {
                    $actualSha = (Get-FileHash -Path $tempSetupExe -Algorithm SHA256).Hash.ToLower()
                    if ($actualSha -eq $r2Sha) {
                        Write-Host "[+] SHA-256 verified. Stopping server/launcher and applying silent Setup update..." -ForegroundColor Green
                        Stop-PaperdanaServer
                        Set-Location $env:TEMP
                        $quotedDirArg = "`"/dir=$installParentCheck`""
                        $proc = Start-Process -FilePath $tempSetupExe -ArgumentList @("/silent", "/no-shortcuts", "/no-launch", $quotedDirArg) -Wait -PassThru
                        Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue
                        if ($proc.ExitCode -eq 0) {
                            Write-Host "[+] Official Setup update completed!" -ForegroundColor Green
                            Start-PaperdanaServer
                            exit 0
                        }
                        if (Test-Path $repoRoot) { Set-Location $repoRoot }
                        Write-Host "[-] Silent Setup exited with code $($proc.ExitCode). Falling back to source ZIP path..." -ForegroundColor Yellow
                    } else {
                        Write-Host "[!] Official Setup SHA-256 mismatch! Aborting unverified installer." -ForegroundColor Red
                        Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue
                    }
                } else {
                    if (Test-Path $tempSetupExe) { Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue }
                }
            }
        }
    } catch {
        Write-Host "[-] Official Setup check failed ($($_.Exception.Message)). Falling back to GitHub ZIP..." -ForegroundColor Yellow
    }
}

# 4-A. Download via Token if available (NAT-08: pass token via curl stdin config, never CLI argv)
if ($token) {
    Write-Host "[*] Downloading latest package with saved GitHub token..." -ForegroundColor Yellow
    $apiZipUrl = "https://api.github.com/repos/$updateRepo/zipball/main"
    $curlCfg = "header = `"Authorization: Bearer $token`"`nheader = `"Accept: application/vnd.github+json`""
    $code = $curlCfg | & curl.exe -s -L -K - -o $tempZip -w "%{http_code}" $apiZipUrl
    if ($code -eq "200" -and (Test-Path $tempZip) -and ((Get-Item $tempZip).Length -gt 1000)) {
        $downloadSuccess = $true
    }
}

# 4-B. Try direct download (works when repository is Public)
if (-not $downloadSuccess) {
    Write-Host "[*] Attempting direct download from GitHub..." -ForegroundColor Yellow
    $code = & curl.exe -s -L -o $tempZip -w "%{http_code}" $zipUrl
    if ($code -eq "200" -and (Test-Path $tempZip) -and ((Get-Item $tempZip).Length -gt 1000)) {
        $downloadSuccess = $true
    } else {
        if (Test-Path $tempZip) { Remove-Item -Force $tempZip -ErrorAction SilentlyContinue }
    }
}

# 4-B2. Official Cloudflare R2 Installer Fallback (when GitHub is unavailable on default repo)
if (-not $downloadSuccess -and ($updateRepo -ieq "the-papercompany/Paperdana")) {
    $installParent = (Split-Path -Parent $repoRoot).TrimEnd('\')
    $isInstalledLayout = (
        ((Split-Path -Leaf $repoRoot) -ieq "app") -and
        (
            (Test-Path (Join-Path $installParent "Uninstall-Paperdana.exe")) -or
            (Test-Path (Join-Path $installParent "runtime\python"))
        )
    )
    if ($isInstalledLayout) {
        Write-Host "[*] GitHub unavailable. Checking official R2 mirror (downloads.paperdana.com)..." -ForegroundColor Yellow
        try {
            $r2MetaRaw = & curl.exe -fsSL -H "Cache-Control: no-cache" "https://downloads.paperdana.com/latest.json?_t=$cb"
            if ($r2MetaRaw) {
                $r2Meta = ($r2MetaRaw -join "`n") | ConvertFrom-Json
                $r2Ver = ([string]$r2Meta.version).Trim().TrimStart('v', 'V')
                $r2Bld = if ($null -ne $r2Meta.PSObject.Properties["build"]) { ([string]$r2Meta.build).Trim() } else { "" }
                $r2Url = [string]$r2Meta.installer_url
                $r2Sha = ([string]$r2Meta.sha256).Trim().ToLower()
                $r2Proceed = $false
                if ($r2Ver -match '^\d+\.\d+\.\d+$') {
                    $r2Info = @{ Version = $r2Ver; Build = $r2Bld }
                    Show-VersionComparison $localInfo $r2Info
                    $r2Diff = Compare-VersionTuple $localInfo $r2Info
                    if ($r2Diff -lt 0) {
                        Write-Host "[✓] R2 version (v$r2Ver) is not newer than local (v$($localInfo.Version)). Skipping downgrade." -ForegroundColor Green
                        if ($Force -or ($WaitPid -gt 0)) { Start-PaperdanaServer }
                        exit 0
                    } elseif ($r2Diff -eq 0 -and -not $Force) {
                        Write-Host "[✓] You are already on the latest R2 version (v$r2Ver)." -ForegroundColor Green
                        if ($WaitPid -gt 0) { Start-PaperdanaServer }
                        exit 0
                    }
                    $r2Proceed = $true
                }
                if (
                    $r2Proceed -and
                    $r2Url -and
                    $r2Url.StartsWith("https://downloads.paperdana.com/", [System.StringComparison]::OrdinalIgnoreCase) -and
                    $r2Url.EndsWith(".exe", [System.StringComparison]::OrdinalIgnoreCase) -and
                    ($r2Sha -match '^[0-9a-f]{64}$')
                ) {
                    $tempSetupExe = Join-Path $env:TEMP "Paperdana-Setup-update.exe"
                    if (Test-Path $tempSetupExe) { Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue }
                    Write-Host "[*] Downloading official installer from R2 mirror..." -ForegroundColor Yellow
                    $r2Code = & curl.exe -s -L -o $tempSetupExe -w "%{http_code}" $r2Url
                    if ($r2Code -eq "200" -and (Test-Path $tempSetupExe) -and ((Get-Item $tempSetupExe).Length -gt 1000000)) {
                        $actualSha = (Get-FileHash -Path $tempSetupExe -Algorithm SHA256).Hash.ToLower()
                        if ($actualSha -eq $r2Sha) {
                            Write-Host "[+] SHA-256 verified. Stopping server and applying silent installer update..." -ForegroundColor Green
                            # AUD-P1-02: 실행 중 서버를 먼저 정지하고 CWD를 TEMP로 옮겨 Setup.exe의 app/ 디렉터리 교체 잠금을 방지한다.
                            Stop-PaperdanaServer
                            Set-Location $env:TEMP
                            # AUD-P1-02: PowerShell 5.1 Start-Process -ArgumentList 공백 경로 분리 방지를 위해 내부 큰따옴표로 감싼다.
                            $quotedDirArg = "`"/dir=$installParent`""
                            $proc = Start-Process -FilePath $tempSetupExe -ArgumentList @("/silent", "/no-shortcuts", "/no-launch", $quotedDirArg) -Wait -PassThru
                            Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue
                            if ($proc.ExitCode -eq 0) {
                                Write-Host "[+] R2 installer update completed successfully!" -ForegroundColor Green
                                Start-PaperdanaServer
                                exit 0
                            }
                            if (Test-Path $repoRoot) { Set-Location $repoRoot }
                            Write-Host "[-] R2 silent installer exited with code $($proc.ExitCode)." -ForegroundColor Yellow
                        } else {
                            Write-Host "[!] R2 installer SHA-256 mismatch. Aborting R2 fallback." -ForegroundColor Red
                            Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue
                        }
                    } else {
                        if (Test-Path $tempSetupExe) { Remove-Item -Force $tempSetupExe -ErrorAction SilentlyContinue }
                    }
                }
            }
        } catch {
            Write-Host "[-] R2 fallback failed: $($_.Exception.Message)" -ForegroundColor Yellow
        }
    }
}

# 4-C. If still not found, prompt for solution
if (-not $downloadSuccess) {
    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Yellow
    Write-Host "[!] 업데이트 패키지를 내려받지 못했습니다." -ForegroundColor Yellow
    Write-Host "============================================================" -ForegroundColor Yellow
    Write-Host "인터넷 연결이 끊어졌거나 GitHub 서버에 일시적으로 접속할 수 없습니다." -ForegroundColor White
    Write-Host ""
    Write-Host "안내:" -ForegroundColor Cyan
    Write-Host "  1. 인터넷 연결을 확인한 뒤 다시 시도해 주세요." -ForegroundColor White
    Write-Host "  2. 사설/비공개 저장소로 변경해 사용 중인 경우에만 GitHub 토큰을 아래에 입력하세요." -ForegroundColor White
    Write-Host ""

    $inputToken = ""
    if (-not $Force) {
        $inputToken = Read-Host "비공개 저장소용 GitHub 토큰 (일반 사용자는 그냥 Enter를 눌러 종료)"
    }
    if ($inputToken -and $inputToken.Trim()) {
        $token = $inputToken.Trim()
        Save-GithubToken $token | Out-Null

        $apiZipUrl = "https://api.github.com/repos/$updateRepo/zipball/main"
        $curlRetryCfg = "header = `"Authorization: Bearer $token`"`nheader = `"Accept: application/vnd.github+json`""
        $code = $curlRetryCfg | & curl.exe -s -L -K - -o $tempZip -w "%{http_code}" $apiZipUrl
        if ($code -eq "200" -and (Test-Path $tempZip) -and ((Get-Item $tempZip).Length -gt 1000)) {
            $downloadSuccess = $true
        }
    }
}

if (-not $downloadSuccess) {
    Write-Host ""
    Write-Host "[!] 업데이트가 취소되었습니다. 기존 파일은 변경되지 않았습니다." -ForegroundColor Red
    if ($Force -or ($WaitPid -gt 0)) {
        Start-PaperdanaServer
    }
    if (-not $Force) {
        Read-Host "창을 닫으려면 Enter를 누르세요..."
    }
    exit 1
}

# ----------------------------------------------------
# 5. Extract & Apply Updates (Preserving user data)
# ----------------------------------------------------
# Stop running server right before extracting updates
Stop-PaperdanaServer

Write-Host "[*] Extracting and verifying update package..." -ForegroundColor Yellow
New-Item -ItemType Directory -Path $tempExtract | Out-Null

# M-14 + BE-10: zip 유효성·Zip Slip 사전 검증 및 압축 해제
$zipSlipViolation = $false
try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $extractRootFull = [System.IO.Path]::GetFullPath($tempExtract)
    if (-not $extractRootFull.EndsWith([System.IO.Path]::DirectorySeparatorChar)) {
        $extractRootFull = $extractRootFull + [System.IO.Path]::DirectorySeparatorChar
    }
    $zipArchive = [System.IO.Compression.ZipFile]::OpenRead($tempZip)
    try {
        foreach ($entry in $zipArchive.Entries) {
            $relEntry = $entry.FullName -replace '/', '\'
            $destPath = [System.IO.Path]::GetFullPath((Join-Path $extractRootFull $relEntry))
            if (-not $destPath.StartsWith($extractRootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                $zipSlipViolation = $true
                throw "Zip Slip 경로 탈출 엔트리 감지: $($entry.FullName)"
            }
            if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\')) {
                if (-not (Test-Path $destPath)) { New-Item -ItemType Directory -Force -Path $destPath | Out-Null }
            } else {
                $destParent = Split-Path -Parent $destPath
                if ($destParent -and -not (Test-Path $destParent)) {
                    New-Item -ItemType Directory -Force -Path $destParent | Out-Null
                }
                [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)
            }
        }
    } finally {
        $zipArchive.Dispose()
    }
} catch {
    if ($zipSlipViolation) {
        Write-Host "[!] 보안 오류: $($_.Exception.Message)" -ForegroundColor Red
        if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue }
        if (Test-Path $tempZip) { Remove-Item -Force $tempZip -ErrorAction SilentlyContinue }
        Start-PaperdanaServer
        if (-not $Force) { Read-Host "창을 닫으려면 Enter를 누르세요..." }
        exit 1
    }
    # .NET 해제 실패 시 잔여물을 초기화한 뒤 tar.exe 폴백 시도
    if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue }
    New-Item -ItemType Directory -Force -Path $tempExtract | Out-Null
    tar.exe -xf $tempZip -C $tempExtract 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[!] 업데이트 파일이 손상되었거나 올바른 ZIP 형식이 아닙니다: $($_.Exception.Message)" -ForegroundColor Red
        if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue }
        if (Test-Path $tempZip) { Remove-Item -Force $tempZip -ErrorAction SilentlyContinue }
        Start-PaperdanaServer
        if (-not $Force) {
            Read-Host "창을 닫으려면 Enter를 누르세요..."
        }
        exit 1
    }
}

$extractedRoot = Get-ChildItem -Path $tempExtract -Directory | Select-Object -First 1
if (-not $extractedRoot) {
    # 최상위에 바로 풀린 경우 폴백
    $extractedRoot = Get-Item -Path $tempExtract
}

# M-14: 필수 파일 집합(Sanity check) 검증
$requiredFiles = @("backend\main.py", "backend\version.py", "static\index.html", "requirements.txt")
$missingFiles = @()
foreach ($rel in $requiredFiles) {
    $targetPath = Join-Path $extractedRoot.FullName $rel
    if (-not (Test-Path $targetPath)) {
        $missingFiles += $rel
    }
}
if ($missingFiles.Count -gt 0) {
    Write-Host "[!] 업데이트 패키지에 필수 파일이 누락되어 있습니다: $($missingFiles -join ', ')" -ForegroundColor Red
    Write-Host "[!] 기존 설치를 보호하기 위해 업데이트를 중단합니다." -ForegroundColor Red
    Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue
    Remove-Item -Force $tempZip -ErrorAction SilentlyContinue
    Start-PaperdanaServer
    if (-not $Force) {
        Read-Host "창을 닫으려면 Enter를 누르세요..."
    }
    exit 1
}

# M-14: 적용 예정 버전 감지 및 표시
$incomingVer = Select-String -Path (Join-Path $extractedRoot.FullName "backend\version.py") -Pattern '__version__\s*=\s*"([^"]+)"' |
    ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -First 1
if ($incomingVer) {
    Write-Host "[+] 새 버전 확인 완료: v$incomingVer" -ForegroundColor Green
}

# M-14: 업데이트 적용 전 안전 스냅샷 백업 생성 (최근 3개만 유지)
try {
    $stamp = Get-Date -Format "yyyyMMdd_HHmmss"
    $backupDir = Join-Path (Split-Path -Parent $hostConfigDir) "pre_update_backups"
    if (-not (Test-Path $backupDir)) { New-Item -ItemType Directory -Force -Path $backupDir | Out-Null }
    $preUpdateBackup = Join-Path $backupDir "pre_update_$stamp.zip"
    $backupSources = @()
    if (Test-Path (Join-Path $repoRoot "backend")) { $backupSources += (Join-Path $repoRoot "backend") }
    if (Test-Path (Join-Path $repoRoot "static")) { $backupSources += (Join-Path $repoRoot "static") }
    if ($backupSources.Count -gt 0) {
        Compress-Archive -Path $backupSources -DestinationPath $preUpdateBackup -Force
        Write-Host "[+] 업데이트 전 안전 백업 생성 완료: $preUpdateBackup" -ForegroundColor DarkGray
        Get-ChildItem -Path $backupDir -Filter "pre_update_*.zip" -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTime -Descending |
            Select-Object -Skip 3 |
            Remove-Item -Force -ErrorAction SilentlyContinue
    }
} catch {
    Write-Host "[-] 업데이트 전 백업 생성 경고: $($_.Exception.Message)" -ForegroundColor Yellow
}

Write-Host "[*] 프로그램 파일을 업데이트하는 중입니다 (서재 및 설정 보존)..." -ForegroundColor Yellow
# NAT-03: 공개 저장소 루트의 installer/·.github/ 등 비런타임 항목이 app/로 유입되지 않도록 명시적 화이트리스트만 동기화한다.
$runtimeWhitelistDirs = @("backend", "static", "scripts")
$runtimeWhitelistFiles = @("requirements.txt", "LICENSE", "README.md")

$swappedDirs = @()
$swappedFiles = @()
try {
    foreach ($dirName in $runtimeWhitelistDirs) {
        $srcDir = Join-Path $extractedRoot.FullName $dirName
        $dstDir = Join-Path $repoRoot $dirName
        $bakDir = "$dstDir.update_bak"
        if (Test-Path $srcDir) {
            if (Test-Path $bakDir) {
                Remove-Item -Path $bakDir -Recurse -Force -ErrorAction Stop
            }
            $hadDst = Test-Path $dstDir
            if ($hadDst) {
                Move-Item -Path $dstDir -Destination $bakDir -Force -ErrorAction Stop
            }
            $swappedDirs += @{ Dst = $dstDir; Bak = $bakDir; HadDst = $hadDst }
            Copy-Item -Path $srcDir -Destination $dstDir -Recurse -Force -ErrorAction Stop
        }
    }
    foreach ($fileName in $runtimeWhitelistFiles) {
        $srcFile = Join-Path $extractedRoot.FullName $fileName
        $dstFile = Join-Path $repoRoot $fileName
        $bakFile = "$dstFile.update_bak"
        if (Test-Path $srcFile) {
            if (Test-Path $bakFile) {
                Remove-Item -Path $bakFile -Force -ErrorAction Stop
            }
            $hadDst = Test-Path $dstFile
            if ($hadDst) {
                Copy-Item -Path $dstFile -Destination $bakFile -Force -ErrorAction Stop
            }
            $swappedFiles += @{ Dst = $dstFile; Bak = $bakFile; HadDst = $hadDst }
            Copy-Item -Path $srcFile -Destination $dstFile -Force -ErrorAction Stop
        }
    }
} catch {
    Write-Host "[!] 업데이트 파일 적용 중 오류가 발생하여 이전 상태로 자동 롤백합니다: $($_.Exception.Message)" -ForegroundColor Red
    for ($i = $swappedFiles.Count - 1; $i -ge 0; $i--) {
        $item = $swappedFiles[$i]
        try {
            if ($item.HadDst -and (Test-Path $item.Bak)) {
                Move-Item -Path $item.Bak -Destination $item.Dst -Force -ErrorAction SilentlyContinue
            } elseif (-not $item.HadDst -and (Test-Path $item.Dst)) {
                Remove-Item -Path $item.Dst -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
    for ($i = $swappedDirs.Count - 1; $i -ge 0; $i--) {
        $item = $swappedDirs[$i]
        try {
            if (Test-Path $item.Dst) {
                Remove-Item -Path $item.Dst -Recurse -Force -ErrorAction SilentlyContinue
            }
            if ($item.HadDst -and (Test-Path $item.Bak)) {
                Move-Item -Path $item.Bak -Destination $item.Dst -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }
    Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue
    Remove-Item -Force $tempZip -ErrorAction SilentlyContinue
    Start-PaperdanaServer
    if (-not $Force) { Read-Host "창을 닫으려면 Enter를 누르세요..." }
    exit 1
}
# 성공 확정 후 임시 .update_bak 정리
foreach ($item in $swappedDirs) {
    if (Test-Path $item.Bak) { Remove-Item -Path $item.Bak -Recurse -Force -ErrorAction SilentlyContinue }
}
foreach ($item in $swappedFiles) {
    if (Test-Path $item.Bak) { Remove-Item -Path $item.Bak -Force -ErrorAction SilentlyContinue }
}
# 이전 ZIP 업데이트로 app/ 내부에 오염되었을 수 있는 비런타임 폴더 정리
foreach ($staleDir in @("installer", ".github")) {
    $stalePath = Join-Path $repoRoot $staleDir
    if (((Split-Path -Leaf $repoRoot) -ieq "app") -and (Test-Path $stalePath)) {
        Remove-Item -Path $stalePath -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Remove-Item -Recurse -Force $tempExtract -ErrorAction SilentlyContinue
Remove-Item -Force $tempZip -ErrorAction SilentlyContinue

# Windows '설치된 앱' 표시 버전(DisplayVersion) 동기화
if ($incomingVer) {
    try {
        $regPath = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Paperdana"
        if (Test-Path $regPath) {
            $regLoc = (Get-ItemProperty -Path $regPath -Name InstallLocation -ErrorAction SilentlyContinue).InstallLocation
            $installParent = Split-Path -Parent $repoRoot
            if (-not $regLoc -or ($regLoc.TrimEnd('\') -ieq $installParent.TrimEnd('\'))) {
                Set-ItemProperty -Path $regPath -Name DisplayVersion -Value $incomingVer -ErrorAction SilentlyContinue
            }
        }
    } catch {}
}

Write-Host "[+] 업데이트가 완료되었습니다!" -ForegroundColor Green

# ----------------------------------------------------
# 6. Restart Server & Exit
# ----------------------------------------------------
Start-PaperdanaServer
exit 0
