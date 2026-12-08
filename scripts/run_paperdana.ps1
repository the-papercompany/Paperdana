param(
    [switch]$NoBrowser = $false,
    [switch]$NonInteractive = $false
)

$ErrorActionPreference = "Continue"

function Show-StartupError ([string]$Message, [string]$LogPath = "") {
    Write-Host "[!] $Message" -ForegroundColor Red
    if ($LogPath -and (Test-Path $LogPath)) {
        Write-Host ""
        Write-Host "--- Error Log (paperdana_error.log) ---" -ForegroundColor Yellow
        Get-Content $LogPath
        Write-Host "---------------------------------------" -ForegroundColor Yellow
    }
    if ($NonInteractive -or -not [Environment]::UserInteractive) {
        try {
            Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue
            $detail = ""
            if ($LogPath -and (Test-Path $LogPath)) {
                $detail = "`n`n" + ((Get-Content $LogPath -Raw -ErrorAction SilentlyContinue).Trim())
            }
            [System.Windows.Forms.MessageBox]::Show(
                ($Message + $detail),
                "Paperdana 시작 오류",
                [System.Windows.Forms.MessageBoxButtons]::OK,
                [System.Windows.Forms.MessageBoxIcon]::Error
            ) | Out-Null
        } catch {}
    } else {
        Write-Host ""
        Read-Host "Press Enter to exit..."
    }
}

$baseDir = Split-Path -Parent $PSScriptRoot
Set-Location $baseDir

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

$hostConfigDir = Resolve-HostConfigDir $baseDir
if (-not (Test-Path $hostConfigDir)) {
    New-Item -ItemType Directory -Path $hostConfigDir -Force -ErrorAction SilentlyContinue | Out-Null
}

$trayApp = Join-Path $baseDir "backend\tray_app.py"
$parentDir = Split-Path -Parent $baseDir
$isDevWorkspace = (((Split-Path -Leaf $baseDir) -eq "app") -and (Test-Path (Join-Path $parentDir "dev")) -and (Test-Path (Join-Path $parentDir ".venv\Scripts\python.exe")))
$venvDir = if ($isDevWorkspace) { Join-Path $parentDir ".venv" } else { Join-Path $baseDir ".venv" }
$venvPython = Join-Path $venvDir "Scripts\python.exe"

# 1. Check existing virtual environment
$selectedPython = $null
$useHiddenWindow = $false

$reqFile = Join-Path $baseDir "requirements.txt"
$reqHashFile = Join-Path $venvDir ".requirements.sha256"
$currentReqHash = ""
if (Test-Path $reqFile) {
    $currentReqHash = (Get-FileHash -Path $reqFile -Algorithm SHA256).Hash
}

if (Test-Path $venvPython) {
    $testResult = & $venvPython -c "print('OK')" 2>$null
    if ($testResult -eq "OK") {
        $savedReqHash = ""
        if (Test-Path $reqHashFile) {
            $savedReqHash = (Get-Content $reqHashFile -Raw -ErrorAction SilentlyContinue).Trim()
        }
        $docxCheck = & $venvPython -c "import docx; print('OK')" 2>$null
        if ($docxCheck -ne "OK" -or ($currentReqHash -and $savedReqHash -ne $currentReqHash)) {
            Write-Host "[*] Updating dependencies from requirements.txt..." -ForegroundColor Yellow
            & $venvPython -m ensurepip --default-pip 2>$null
            & $venvPython -m pip install -r $reqFile --quiet 2>$null
            if ($LASTEXITCODE -eq 0 -and $currentReqHash) {
                Set-Content -Path $reqHashFile -Value $currentReqHash -Force -ErrorAction SilentlyContinue
            }
        }
        # Use python.exe with Hidden window to bypass Smart App Control blocking windowless pythonw.exe
        $selectedPython = $venvPython
        $useHiddenWindow = $true
    } else {
        Write-Host "[*] Rebuilding environment for this PC..." -ForegroundColor Yellow
        Remove-Item $venvDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}

# 2. Bootstrap portable environment if needed
if (-not $selectedPython) {
    Write-Host "================================================================" -ForegroundColor Cyan
    Write-Host "  Paperdana - Environment Setup" -ForegroundColor Cyan
    Write-Host "================================================================" -ForegroundColor Cyan
    Write-Host "  Setting up environment (first run only, approx 10-15s)..." -ForegroundColor Yellow
    Write-Host ""

    $uvExe = Join-Path $baseDir "uv.exe"
    if (-not (Test-Path $uvExe)) {
        Write-Host "[1/3] Downloading portable engine..." -ForegroundColor Yellow
        $uvZip = Join-Path $baseDir "uv.zip"
        $uvVersion = "0.13.9"
        $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "aarch64" } else { "x86_64" }
        $uvExpectedSha256 = if ($arch -eq "aarch64") {
            "72eed595983a4d7d22d79f21065b0f4479cc7e5c7a89104bb410c8f47559a878"
        } else {
            "edd61f7f5728a56cc62455386661860bdfc7bab65872f39b0c25bdcc1d8e1beb"
        }
        $uvUrl = "https://github.com/astral-sh/uv/releases/download/$uvVersion/uv-$arch-pc-windows-msvc.zip"
        curl.exe -L -s -o $uvZip $uvUrl
        if (Test-Path $uvZip) {
            $actualSha = (Get-FileHash -Path $uvZip -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($actualSha -eq $uvExpectedSha256) {
                tar.exe -xf $uvZip
            } else {
                Write-Host "[!] uv download SHA-256 mismatch! Expected $uvExpectedSha256, got $actualSha." -ForegroundColor Red
            }
            Remove-Item $uvZip -Force -ErrorAction SilentlyContinue
        }
    }

    if (Test-Path $uvExe) {
        Write-Host "[2/3] Setting up Python 3.12..." -ForegroundColor Yellow
        & $uvExe venv $venvDir --python 3.12
        Write-Host "[3/3] Installing dependencies..." -ForegroundColor Yellow
        & $uvExe pip install --python $venvPython -r $reqFile
        if ($LASTEXITCODE -eq 0 -and $currentReqHash) {
            Set-Content -Path $reqHashFile -Value $currentReqHash -Force -ErrorAction SilentlyContinue
        }
        $selectedPython = $venvPython
        $useHiddenWindow = $true

        # Auto-cleanup temporary installer
        Remove-Item (Join-Path $baseDir "uv*.exe") -Force -ErrorAction SilentlyContinue
    } else {
        $sysPython = Get-Command python -ErrorAction SilentlyContinue
        if ($sysPython) {
            Write-Host "[*] Using system Python to create venv..." -ForegroundColor Yellow
            python -m venv $venvDir
            & (Join-Path $venvDir "Scripts\pip.exe") install -r $reqFile
            if ($LASTEXITCODE -eq 0 -and $currentReqHash) {
                Set-Content -Path $reqHashFile -Value $currentReqHash -Force -ErrorAction SilentlyContinue
            }
            $selectedPython = $venvPython
            $useHiddenWindow = $true
        } else {
            Show-StartupError "Paperdana 실행 환경 구성에 실패했습니다. 인터넷 연결을 확인한 뒤 다시 시도해 주세요."
            exit 1
        }
    }
}

# 3. Check if Paperdana is already running in THIS installation
$portFile = Join-Path $hostConfigDir "paperdana.port"
$targetPort = 8282
if (Test-Path $portFile) {
    $saved = (Get-Content $portFile -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($saved -match "^\d+$") { $targetPort = [int]$saved }
}

$escapedBase = [WildcardPattern]::Escape($baseDir.TrimEnd('\'))
$runningProc = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    ($_.CommandLine -like "*tray_app.py*") -and
    ($_.ExecutablePath -like "$escapedBase*" -or $_.CommandLine -like "*$escapedBase*")
}

function Open-PaperdanaUrl ([string]$Url, [string]$PyExe, [string]$AppDir) {
    if ($PyExe -and (Test-Path $PyExe)) {
        try {
            & $PyExe -c "import sys; sys.path.insert(0, sys.argv[1]); from backend.services.app_launcher import open_paperdana_window; open_paperdana_window(sys.argv[2])" $AppDir $Url 2>$null
            if ($LASTEXITCODE -eq 0) { return }
        } catch {}
    }
    Start-Process $Url
}

if ($runningProc) {
    Write-Host "[*] Paperdana is already running in background!" -ForegroundColor Green
    if (-not $NoBrowser) {
        Write-Host "Opening Paperdana: http://localhost:$targetPort" -ForegroundColor Cyan
        Open-PaperdanaUrl "http://localhost:$targetPort" $selectedPython $baseDir
    }
    Start-Sleep -Seconds 1
    exit 0
}

# Remove stale port file before starting fresh server so polling waits for the new instance
if (Test-Path $portFile) {
    Remove-Item $portFile -Force -ErrorAction SilentlyContinue
}

# 4. Start Paperdana Tray App
Write-Host "================================================================" -ForegroundColor Cyan
Write-Host "  Paperdana - Starting Server..." -ForegroundColor Cyan
Write-Host "================================================================" -ForegroundColor Cyan

$errLog = Join-Path $hostConfigDir "paperdana_error.log"
if (Test-Path $errLog) { Remove-Item $errLog -Force -ErrorAction SilentlyContinue }

# Launch using python.exe with WindowStyle Hidden (avoids Smart App Control blocking windowless pythonw.exe)
if ($useHiddenWindow) {
    Start-Process -FilePath $selectedPython -ArgumentList "`"$trayApp`"" -WorkingDirectory $baseDir -WindowStyle Hidden
} else {
    Start-Process -FilePath $selectedPython -ArgumentList "`"$trayApp`"" -WorkingDirectory $baseDir
}

# 5. Wait for server response on active port
Write-Host "[*] Waiting for server response" -NoNewline
$serverReady = $false
$activePort = $targetPort

for ($i = 0; $i -lt 35; $i++) {
    Start-Sleep -Milliseconds 400
    if (Test-Path $portFile) {
        $saved = (Get-Content $portFile -ErrorAction SilentlyContinue | Select-Object -First 1)
        if ($saved -match "^\d+$") { $activePort = [int]$saved }
    }
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $client.Connect("127.0.0.1", $activePort)
        $client.Close()
        $serverReady = $true
        break
    } catch {
        Write-Host "." -NoNewline
    }
}
Write-Host ""

if ($serverReady) {
    Write-Host "Success! Paperdana is running on port $activePort in the system tray." -ForegroundColor Green
    if (-not $NoBrowser) {
        Write-Host "Opening Paperdana: http://localhost:$activePort" -ForegroundColor Green
        Open-PaperdanaUrl "http://localhost:$activePort" $selectedPython $baseDir
    }
    Start-Sleep -Seconds 2
    exit 0
} else {
    Show-StartupError "Paperdana 서버가 응답하지 않아 시작에 실패했습니다." $errLog
    exit 1
}
