$ErrorActionPreference = "Stop"

$SourceDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtId = "com.local.offlinesubtitles"
$TargetDir = Join-Path $env:APPDATA "Adobe\CEP\extensions\$ExtId"

function Find-PythonExe {
    $cmd = Get-Command python -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source -and ($cmd.Source -notlike "*WindowsApps\python.exe")) {
        return $cmd.Source
    }
    foreach ($ver in @("Python312", "Python311", "Python310")) {
        $p = Join-Path $env:LOCALAPPDATA "Programs\Python\$ver\python.exe"
        if (Test-Path $p) { return $p }
        $pAll = "C:\Program Files\$ver\python.exe"
        if (Test-Path $pAll) { return $pAll }
    }
    return ""
}

function Find-FfmpegExe {
    $bundled = Join-Path $SourceDir "bin\ffmpeg.exe"
    if (Test-Path $bundled) { return $bundled }
    $cmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { return $cmd.Source }
    $winget = Get-ChildItem -Path (Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Packages") -Filter "ffmpeg.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($winget) { return $winget.FullName }
    return ""
}

Write-Host "=== Installing Hassam Extension for Adobe Premiere Pro ===" -ForegroundColor Cyan

# 1. Locate or install Python 3.11
$PythonPath = Find-PythonExe
if (-not $PythonPath) {
    Write-Host "Python not found. Trying to install Python 3.11 via winget..." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install -e --id Python.Python.3.11 --accept-package-agreements --accept-source-agreements
        $PythonPath = Find-PythonExe
    }
}
if (-not $PythonPath) {
    Write-Warning "Python 3.11+ was not found. Install Python 3.11 from python.org, then re-run this installer."
} else {
    Write-Host "Python: $PythonPath"
    $hasFw = $false
    try {
        & $PythonPath -c "import faster_whisper, numpy" 2>$null
        if ($LASTEXITCODE -eq 0) { $hasFw = $true }
    } catch {}
    if (-not $hasFw) {
        Write-Host "Installing faster-whisper and numpy..." -ForegroundColor Yellow
        & $PythonPath -m pip install --upgrade faster-whisper numpy
    }

    # Enable NVIDIA GPU acceleration if NVIDIA GPU is present and cuBLAS 12 is missing
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        $hasCudaDll = $false
        try {
            $chk = & $PythonPath (Join-Path $SourceDir "python\transcribe.py") --check | ConvertFrom-Json
            if ($chk.cuda_available) { $hasCudaDll = $true }
        } catch {}
        if (-not $hasCudaDll) {
            $gpuChoice = Read-Host "NVIDIA GPU detected! Install CUDA runtime packages (~1.2 GB) for 5-10x faster GPU subtitles? (Y/N)"
            if ($gpuChoice -match "^[Yy]") {
                & $PythonPath -m pip install --upgrade nvidia-cublas-cu12 nvidia-cudnn-cu12
            }
        }
    }
}

# 2. Locate or install FFmpeg
$FfmpegPath = Find-FfmpegExe
if (-not $FfmpegPath) {
    Write-Host "FFmpeg not found. Trying to install FFmpeg via winget..." -ForegroundColor Yellow
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
        $FfmpegPath = Find-FfmpegExe
    }
}
if (-not $FfmpegPath) {
    Write-Warning "FFmpeg was not found. Install FFmpeg (winget install Gyan.FFmpeg) or place ffmpeg.exe in bin\."
} else {
    Write-Host "FFmpeg: $FfmpegPath"
}

# 3. Copy any bundled offline models into HuggingFace cache if included
$BundledModels = Join-Path $SourceDir "models"
if (Test-Path $BundledModels) {
    $HfCache = Join-Path $env:USERPROFILE ".cache\huggingface\hub"
    New-Item -ItemType Directory -Path $HfCache -Force | Out-Null
    Copy-Item -Path (Join-Path $BundledModels "*") -Destination $HfCache -Recurse -Force
    Write-Host "Copied bundled offline models to $HfCache" -ForegroundColor Green
}

# 4. Save resolved paths into config.json
$ConfigObj = @{
    pythonPath = $PythonPath
    ffmpegPath = $FfmpegPath
}
$ConfigJson = $ConfigObj | ConvertTo-Json -Depth 3
Set-Content -Path (Join-Path $SourceDir "config.json") -Value $ConfigJson -Encoding UTF8

# 5. Copy extension files to Adobe CEP extensions folder
if (Test-Path $TargetDir) {
    Remove-Item -Path $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

$ItemsToCopy = @("CSXS", "css", "js", "jsx", "python", "bin", "index.html", ".debug", "config.json")
foreach ($Item in $ItemsToCopy) {
    $Src = Join-Path $SourceDir $Item
    if (Test-Path $Src) {
        Copy-Item -Path $Src -Destination $TargetDir -Recurse -Force
    }
}
Write-Host "Installed extension to: $TargetDir" -ForegroundColor Green

# 6. Enable PlayerDebugMode for CSXS 10, 11, and 12 (Premiere Pro 2022-2026+)
foreach ($Ver in @("10", "11", "12")) {
    $RegPath = "HKCU:\Software\Adobe\CSXS.$Ver"
    if (-not (Test-Path $RegPath)) {
        New-Item -Path $RegPath -Force | Out-Null
    }
    New-ItemProperty -Path $RegPath -Name "PlayerDebugMode" -Value "1" -PropertyType String -Force | Out-Null
}
Write-Host "Enabled PlayerDebugMode for CSXS.10, CSXS.11, and CSXS.12." -ForegroundColor Green

# 7. Check cached models and offer one-time model download if none are cached
if ($PythonPath) {
    $CheckOut = & $PythonPath (Join-Path $SourceDir "python\transcribe.py") --check
    Write-Host "Runtime check: $CheckOut"
    $Status = $CheckOut | ConvertFrom-Json
    if ($Status.cached_models.Count -eq 0) {
        $Choice = Read-Host "No Whisper models cached yet. Download 'large-v3-turbo' (~1.5 GB, best for UK English + Roman Urdu) or 'small' (~460 MB)? Type T for turbo, S for small, or N to skip"
        if ($Choice -match "^[Tt]") {
            & $PythonPath (Join-Path $SourceDir "python\transcribe.py") --download-model large-v3-turbo
        } elseif ($Choice -match "^[Ss]") {
            & $PythonPath (Join-Path $SourceDir "python\transcribe.py") --download-model small
        }
    } else {
        Write-Host ("Cached offline models ready: " + ($Status.cached_models -join ", ")) -ForegroundColor Green
    }
}

Write-Host ""
Write-Host "Done! Restart Premiere Pro, then open: Window > Extensions > Offline Subtitles" -ForegroundColor Cyan
