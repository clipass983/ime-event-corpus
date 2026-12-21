# Fetch portable AutoHotkey v1 (send-keys.ahk is v1 syntax) without admin.
param([string]$OutDir = 'out')
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$dest = Join-Path $env:RUNNER_TEMP 'autohotkey'
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$zip = Join-Path $dest 'ahk.zip'
$urls = @(
    'https://www.autohotkey.com/download/1.1/AutoHotkey_1.1.37.02.zip'
    'https://github.com/AutoHotkey/AutoHotkey/releases/download/v1.1.37.02/AutoHotkey_1.1.37.02.zip'
)
$ok = $false
foreach ($url in $urls) {
    try {
        Write-Output "Downloading $url"
        Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing -TimeoutSec 120
        Expand-Archive -Path $zip -DestinationPath $dest -Force
        $ok = $true
        break
    } catch {
        Write-Output "Download failed: $($_.Exception.Message)"
    }
}
$exe = Get-ChildItem -Path $dest -Recurse -Filter 'AutoHotkeyU64.exe' -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (-not $exe) {
    $exe = Get-ChildItem -Path $dest -Recurse -Filter 'AutoHotkey*.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch 'Compiler|AU3' } | Select-Object -First 1
}
if (-not $exe) {
    Write-Output 'Portable download failed; trying chocolatey pinned v1.'
    choco install autohotkey --version=1.1.37.02 -y --no-progress
    $candidates = @(
        'C:\Program Files\AutoHotkey\AutoHotkeyU64.exe'
        'C:\Program Files\AutoHotkey\AutoHotkey.exe'
    )
    foreach ($c in $candidates) { if (Test-Path $c) { $exe = Get-Item $c; break } }
}
if (-not $exe) {
    Write-Output 'ERROR: AutoHotkey executable not found.'
    exit 1
}
Write-Output "AutoHotkey: $($exe.FullName) version $($exe.VersionInfo.FileVersion)"
if ($env:GITHUB_ENV) {
    "AHK_EXE=$($exe.FullName)" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
}
exit 0
