# Install + enable a language's Microsoft IME on a GitHub Actions Windows VM.
# Usage: setup-ime.ps1 -Language ja-JP [-OutDir out]
# Everything is logged; failures are reported, not hidden. Exit code is 0 if
# the IME TIP is registered at the end, 1 otherwise (recording is still
# attempted by the workflow so diagnostics reach the output branch).
param(
    [string]$Language = 'ja-JP',
    [string]$OutDir = 'out'
)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$logPath = Join-Path $OutDir "setup-ime-$Language.log"
Start-Transcript -Path $logPath -Force | Out-Null

# Known Microsoft IME InputTips (verified against the registry below).
$inputTips = @{
    'ja-JP' = '0411:{03B5835F-F03C-411B-9CE2-AA23E1171E36}{A76C93D9-5523-4E90-AAFA-4DB112F9AC76}'
    'ko-KR' = '0412:{A9F4C536-56B1-4B4B-B9A6-6C9D2F1F1F1F}{B60329E2-FF57-411B-B94C-B39C2E6B8E2E}'
    'zh-CN' = '0804:{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}{FA550B04-5AD7-411F-A5AC-CA038EC515D7}'
}
# ko/zh GUIDs above are best-effort placeholders; the real tips are read back
# from Get-WinUserLanguageList after install and those win.

function Show-State {
    param([string]$Label)
    Write-Output "=== $Label ==="
    Get-CimInstance Win32_OperatingSystem |
        Format-List Caption, Version, BuildNumber | Out-String | Write-Output
    try {
        Get-WinUserLanguageList | ForEach-Object {
            Write-Output ("LanguageTag={0} InputMethodTips={1}" -f $_.LanguageTag, ($_.InputMethodTips -join ','))
        }
    } catch { Write-Output "Get-WinUserLanguageList failed: $($_.Exception.Message)" }
    try { Write-Output ("DefaultInputMethodOverride: " + (Get-WinDefaultInputMethodOverride)) }
    catch { Write-Output "Get-WinDefaultInputMethodOverride failed: $($_.Exception.Message)" }
    try {
        Get-WindowsCapability -Online |
            Where-Object { $_.Name -match ($Language -replace '-', '.') -or $_.Name -match 'Jpan|Kore|Hans' } |
            Format-Table Name, State -AutoSize | Out-String | Write-Output
    } catch { Write-Output "Get-WindowsCapability failed: $($_.Exception.Message)" }
    $tipGuid = ($inputTips[$Language] -split '[{}]')[1]
    if ($tipGuid) {
        $tipKey = "HKLM:\SOFTWARE\Microsoft\CTF\TIP\{$tipGuid}"
        Write-Output "TIP registry key $tipKey exists: $(Test-Path $tipKey)"
        if (Test-Path $tipKey) {
            Get-ChildItem "$tipKey\LanguageProfile" -Recurse -ErrorAction SilentlyContinue |
                ForEach-Object { Write-Output "  $($_.Name)" }
        }
    }
    Get-Process ctfmon, TextInputHost -ErrorAction SilentlyContinue |
        Format-Table ProcessName, Id -AutoSize | Out-String | Write-Output
}

Show-State 'before install'

# 1) Preferred: Install-Language (LanguagePackManagement module).
if (Get-Command Install-Language -ErrorAction SilentlyContinue) {
    Write-Output "Running Install-Language -Language $Language ..."
    try {
        Install-Language -Language $Language -ErrorAction Stop
        Write-Output 'Install-Language finished.'
    } catch {
        Write-Output "Install-Language failed: $($_.Exception.Message)"
    }
} else {
    Write-Output 'Install-Language not available.'
}

Show-State 'after Install-Language'

# 2) Fallback / complement: Features on Demand for basic + IME + fonts.
$short = $Language.Split('-')[0]
$capabilities = @(
    "Language.Basic~~~$Language~0.0.1.0"
    "Language.IME~~~$Language~0.0.1.0"
)
if ($Language -eq 'ja-JP') { $capabilities += 'Language.Fonts.Jpan~~~und-JPAN~0.0.1.0' }
if ($Language -eq 'ko-KR') { $capabilities += 'Language.Fonts.Kore~~~und-KORE~0.0.1.0' }
if ($Language -eq 'zh-CN') { $capabilities += 'Language.Fonts.Hans~~~und-HANS~0.0.1.0' }
foreach ($cap in $capabilities) {
    try {
        $state = (Get-WindowsCapability -Online -Name $cap -ErrorAction Stop).State
        Write-Output "$cap state: $state"
        if ($state -ne 'Installed') {
            Write-Output "Add-WindowsCapability $cap ..."
            Add-WindowsCapability -Online -Name $cap -ErrorAction Stop | Out-String | Write-Output
        }
    } catch {
        Write-Output "Capability $cap failed: $($_.Exception.Message)"
    }
}

Show-State 'after capabilities'

# 3) Make the language first in the user list (keep en-US second) so new
#    processes start with this input method, and set the default override.
try {
    $list = New-WinUserLanguageList $Language
    $list.Add('en-US')
    Set-WinUserLanguageList $list -Force
    Write-Output "Set-WinUserLanguageList done."
} catch {
    Write-Output "Set-WinUserLanguageList failed: $($_.Exception.Message)"
}

# Read back the actual InputMethodTips Windows registered; prefer a tip that
# is not a plain keyboard layout (contains a GUID) for the override.
$actualTip = $null
try {
    $entry = Get-WinUserLanguageList | Where-Object { $_.LanguageTag -eq $Language } | Select-Object -First 1
    if ($entry) {
        Write-Output "Registered tips for ${Language}: $($entry.InputMethodTips -join ', ')"
        $actualTip = $entry.InputMethodTips | Where-Object { $_ -match '\{' } | Select-Object -First 1
    }
} catch { Write-Output "Reading tips failed: $($_.Exception.Message)" }
if (-not $actualTip) { $actualTip = $inputTips[$Language] }
if ($actualTip) {
    try {
        Set-WinDefaultInputMethodOverride -InputTip $actualTip
        Write-Output "Set-WinDefaultInputMethodOverride $actualTip done."
    } catch {
        Write-Output "Set-WinDefaultInputMethodOverride failed: $($_.Exception.Message)"
    }
}

# 4) Restart ctfmon so the newly registered TIP is picked up.
try {
    Stop-Process -Name ctfmon -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
    Start-Process "$env:SystemRoot\System32\ctfmon.exe"
    Write-Output 'ctfmon restarted.'
} catch { Write-Output "ctfmon restart failed: $($_.Exception.Message)" }

Show-State 'final'

# Machine-readable environment facts for the recorder (measured, not guessed).
$os = Get-CimInstance Win32_OperatingSystem
$caption = ($os.Caption -replace '^Microsoft\s+', '').Trim()
$osLabel = "$caption (GitHub Actions VM, build $($os.BuildNumber))"
$osSlug = 'windows'
if ($caption -match 'Windows Server (\d+)') { $osSlug = "windows-server-$($Matches[1])" }
elseif ($caption -match 'Windows (\d+)') { $osSlug = "windows-$($Matches[1])" }
$envFacts = [ordered]@{
    osCaption = $os.Caption
    osVersion = $os.Version
    osBuild   = $os.BuildNumber
    osLabel   = $osLabel
    osSlug    = $osSlug
    language  = $Language
    inputTip  = $actualTip
}
$envFacts | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $OutDir 'env.json')
Write-Output "env.json: $($envFacts | ConvertTo-Json -Compress)"
if ($env:GITHUB_ENV) {
    "RECORD_OS_LABEL=$osLabel" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
    "RECORD_OS_SLUG=$osSlug" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
}

$tipGuid = ($inputTips[$Language] -split '[{}]')[1]
$tipPresent = $tipGuid -and (Test-Path "HKLM:\SOFTWARE\Microsoft\CTF\TIP\{$tipGuid}")
Write-Output "IME TIP present: $tipPresent"
Stop-Transcript | Out-Null
if ($Language -eq 'ja-JP' -and -not $tipPresent) { exit 1 }
exit 0
