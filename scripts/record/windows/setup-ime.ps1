# Install + enable a language's Microsoft IME on a GitHub Actions Windows VM.
# Usage: setup-ime.ps1 -Language ja-JP [-OutDir out]
# Strategy: Features on Demand first (Language.IME + Language.Basic are much
# smaller than a full language pack), Install-Language only as fallback.
# Every slow operation runs in a job with a hard timeout so a stuck Windows
# Update / DISM call cannot eat the whole workflow; diagnostics still reach
# the output branch. Exit 0 if the IME TIP is registered at the end, else 1
# (the workflow still attempts recording either way).
param(
    [string]$Language = 'ja-JP',
    [string]$OutDir = 'out'
)
$ErrorActionPreference = 'Continue'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$logPath = Join-Path $OutDir "setup-ime-$Language.log"
Start-Transcript -Path $logPath -Force | Out-Null

function Log([string]$Message) {
    Write-Output "[$(Get-Date -Format 'HH:mm:ss')] $Message"
}

# Known Microsoft IME InputTips (verified against the registry below).
$inputTips = @{
    'ja-JP' = '0411:{03B5835F-F03C-411B-9CE2-AA23E1171E36}{A76C93D9-5523-4E90-AAFA-4DB112F9AC76}'
    'ko-KR' = '0412:{A9F4C536-56B1-4B4B-B9A6-6C9D2F1F1F1F}{B60329E2-FF57-411B-B94C-B39C2E6B8E2E}'
    'zh-CN' = '0804:{81D4E9C9-1D3B-41BC-9E6C-4B40BF79E35E}{FA550B04-5AD7-411F-A5AC-CA038EC515D7}'
}
# ko/zh GUIDs above are best-effort; the real tips are read back from
# Get-WinUserLanguageList after install and those win.

$langIds = @{ 'ja-JP' = '0411'; 'ko-KR' = '0412'; 'zh-CN' = '0804' }
function Test-TipPresent {
    # A TIP counts as present if the known GUID is registered OR any TIP
    # has a language profile for this language. On the windows-latest
    # image the Microsoft IME TIPs are pre-registered even though the
    # Language.IME capability reports NotPresent, and the IME works
    # without installing a language pack (run 50797929673).
    $tipGuid = ($inputTips[$Language] -split '[{}]')[1]
    if ($tipGuid -and (Test-Path "HKLM:\SOFTWARE\Microsoft\CTF\TIP\{$tipGuid}")) {
        return $true
    }
    $langId = $langIds[$Language]
    if (-not $langId) { return $false }
    foreach ($tip in Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\CTF\TIP' -ErrorAction SilentlyContinue) {
        if (Test-Path "$($tip.PSPath)\LanguageProfile\0x0000$langId") {
            Log "TIP with $Language profile: $($tip.PSChildName)"
            return $true
        }
    }
    return $false
}

function Show-State {
    param([string]$Label, [switch]$Capabilities)
    Log "=== $Label ==="
    Get-CimInstance Win32_OperatingSystem |
        Format-List Caption, Version, BuildNumber | Out-String | Write-Output
    try {
        Get-WinUserLanguageList | ForEach-Object {
            Log ("LanguageTag={0} InputMethodTips={1}" -f $_.LanguageTag, ($_.InputMethodTips -join ','))
        }
    } catch { Log "Get-WinUserLanguageList failed: $($_.Exception.Message)" }
    try { Log ("DefaultInputMethodOverride: " + (Get-WinDefaultInputMethodOverride)) }
    catch { Log "Get-WinDefaultInputMethodOverride failed: $($_.Exception.Message)" }
    if ($Capabilities) {
        # Enumerating online capabilities is slow; only when asked, and only
        # the ones we care about.
        foreach ($cap in $script:capabilities) {
            try {
                $state = (Get-WindowsCapability -Online -Name $cap -ErrorAction Stop).State
                Log "$cap state: $state"
            } catch { Log "Get-WindowsCapability $cap failed: $($_.Exception.Message)" }
        }
    }
    Log "IME TIP present: $(Test-TipPresent)"
    Get-Process ctfmon, TextInputHost -ErrorAction SilentlyContinue |
        Format-Table ProcessName, Id -AutoSize | Out-String | Write-Output
}

# Run a scriptblock in a background job with a hard timeout.
function Invoke-WithTimeout {
    param(
        [string]$Label,
        [scriptblock]$ScriptBlock,
        [object[]]$ArgumentList = @(),
        [int]$TimeoutSec = 420
    )
    Log "START $Label (timeout ${TimeoutSec}s)"
    $job = Start-Job -ScriptBlock $ScriptBlock -ArgumentList $ArgumentList
    $finished = Wait-Job -Job $job -Timeout $TimeoutSec
    if (-not $finished) {
        Log "TIMEOUT $Label after ${TimeoutSec}s; stopping job"
        Stop-Job -Job $job -ErrorAction SilentlyContinue
        Receive-Job -Job $job -ErrorAction SilentlyContinue | Out-String | Write-Output
        Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
        return $false
    }
    Receive-Job -Job $job -ErrorAction SilentlyContinue | Out-String | Write-Output
    $state = $job.State
    Remove-Job -Job $job -Force -ErrorAction SilentlyContinue
    Log "DONE $Label (job state $state)"
    return ($state -eq 'Completed')
}

$script:capabilities = @(
    "Language.IME~~~$Language~0.0.1.0"
    "Language.Basic~~~$Language~0.0.1.0"
)
if ($Language -eq 'ja-JP') { $script:capabilities += 'Language.Fonts.Jpan~~~und-JPAN~0.0.1.0' }
if ($Language -eq 'ko-KR') { $script:capabilities += 'Language.Fonts.Kore~~~und-KORE~0.0.1.0' }
if ($Language -eq 'zh-CN') { $script:capabilities += 'Language.Fonts.Hans~~~und-HANS~0.0.1.0' }

Show-State 'before install' -Capabilities

if (-not (Test-TipPresent)) {
    # Features on Demand download from Windows Update; on WSUS-managed
    # images that fails (0x800f0954) unless repair content may come
    # directly from Microsoft. Set that policy and make sure the update
    # services are running.
    try {
        $servicing = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Servicing'
        New-Item -Path $servicing -Force | Out-Null
        Set-ItemProperty -Path $servicing -Name 'RepairContentServerSource' -Value 2 -Type DWord
        Log 'RepairContentServerSource=2 set'
    } catch { Log "Servicing policy failed: $($_.Exception.Message)" }
    foreach ($svc in @('wuauserv', 'TrustedInstaller', 'BITS')) {
        try {
            $service = Get-Service $svc -ErrorAction Stop
            Log "service $svc status=$($service.Status) startType=$($service.StartType)"
            if ($service.Status -ne 'Running') { Start-Service $svc -ErrorAction Stop }
        } catch { Log "service $svc failed: $($_.Exception.Message)" }
    }

    foreach ($cap in $script:capabilities) {
        if (Test-TipPresent -and $cap -notmatch 'Fonts') {
            Log "TIP already present; skipping $cap"
            continue
        }
        Invoke-WithTimeout -Label "Add-WindowsCapability $cap" -TimeoutSec 420 `
            -ArgumentList @($cap) -ScriptBlock {
                param($name)
                $ErrorActionPreference = 'Continue'
                try {
                    $state = (Get-WindowsCapability -Online -Name $name -ErrorAction Stop).State
                    Write-Output "$name state before: $state"
                    if ($state -ne 'Installed') {
                        Add-WindowsCapability -Online -Name $name -ErrorAction Stop |
                            Format-List | Out-String | Write-Output
                    }
                    $state = (Get-WindowsCapability -Online -Name $name -ErrorAction Stop).State
                    Write-Output "$name state after: $state"
                } catch {
                    Write-Output "Add-WindowsCapability $name failed: $($_.Exception.Message)"
                }
            } | Out-Null
        Log "TIP present after ${cap}: $(Test-TipPresent)"
    }
}

Show-State 'after capabilities'

if (-not (Test-TipPresent)) {
    # Fallback: full language pack install.
    Invoke-WithTimeout -Label "Install-Language $Language" -TimeoutSec 600 `
        -ArgumentList @($Language) -ScriptBlock {
            param($lang)
            $ErrorActionPreference = 'Continue'
            if (Get-Command Install-Language -ErrorAction SilentlyContinue) {
                try {
                    Install-Language -Language $lang -ErrorAction Stop
                    Write-Output 'Install-Language finished.'
                } catch {
                    Write-Output "Install-Language failed: $($_.Exception.Message)"
                }
            } else {
                Write-Output 'Install-Language not available.'
            }
        } | Out-Null
    Show-State 'after Install-Language'
}

# Make the language first in the user list (keep en-US second) so new
# processes start with this input method, and set the default override.
try {
    $list = New-WinUserLanguageList $Language
    $list.Add('en-US')
    Set-WinUserLanguageList $list -Force
    Log 'Set-WinUserLanguageList done.'
} catch {
    Log "Set-WinUserLanguageList failed: $($_.Exception.Message)"
}

# Read back the actual InputMethodTips Windows registered; prefer a tip that
# is not a plain keyboard layout (contains a GUID) for the override.
$actualTip = $null
try {
    $entry = Get-WinUserLanguageList | Where-Object { $_.LanguageTag -eq $Language } | Select-Object -First 1
    if ($entry) {
        Log "Registered tips for ${Language}: $($entry.InputMethodTips -join ', ')"
        # Prefer the known Microsoft IME tip when several are registered
        # (e.g. zh-CN also lists Wubi); otherwise first GUID tip.
        $knownGuid = ($inputTips[$Language] -split '[{}]')[1]
        $actualTip = $entry.InputMethodTips |
            Where-Object { $knownGuid -and $_ -match [regex]::Escape($knownGuid) } |
            Select-Object -First 1
        if (-not $actualTip) {
            $actualTip = $entry.InputMethodTips | Where-Object { $_ -match '\{' } | Select-Object -First 1
        }
    }
} catch { Log "Reading tips failed: $($_.Exception.Message)" }
if (-not $actualTip) { $actualTip = $inputTips[$Language] }
if ($actualTip) {
    try {
        Set-WinDefaultInputMethodOverride -InputTip $actualTip
        Log "Set-WinDefaultInputMethodOverride $actualTip done."
    } catch {
        Log "Set-WinDefaultInputMethodOverride failed: $($_.Exception.Message)"
    }
}

# Restart ctfmon so the newly registered TIP is picked up.
try {
    Stop-Process -Name ctfmon -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 1
    Start-Process "$env:SystemRoot\System32\ctfmon.exe"
    Log 'ctfmon restarted.'
} catch { Log "ctfmon restart failed: $($_.Exception.Message)" }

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
    tipPresent = [bool](Test-TipPresent)
}
$envFacts | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $OutDir 'env.json')
Log "env.json: $($envFacts | ConvertTo-Json -Compress)"
if ($env:GITHUB_ENV) {
    "RECORD_OS_LABEL=$osLabel" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
    "RECORD_OS_SLUG=$osSlug" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
}

$tipPresent = Test-TipPresent
Log "IME TIP present: $tipPresent"
Stop-Transcript | Out-Null
if ($Language -eq 'ja-JP' -and -not $tipPresent) { exit 1 }
exit 0
