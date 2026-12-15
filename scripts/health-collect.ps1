# health-collect.ps1 - one health snapshot of the PC for the hub's Tech page (/tech/).
#
# Run every 5 minutes by the scheduled task HealthCheck (SYSTEM; set up by setup-health-task.ps1).
# Writes <repo>\Hub\data\health.json, which the hub serves at /_hub/health and the Tech page draws.
# Checks: each app's Windows service and its /healthz, free space on every fixed disk, and memory.
# scripts\new-app\register.js adds a new app's line above the "# <<< new apps" line.

$ErrorActionPreference = 'Continue'
$Root    = Split-Path $PSScriptRoot -Parent
$OutDir  = Join-Path $Root 'Hub\data'
$OutFile = Join-Path $OutDir 'health.json'
New-Item -ItemType Directory -Force $OutDir | Out-Null
$now = Get-Date

$groups = [ordered]@{}
function Add-Item($group, $name, $status, $detail) {
    if (-not $groups.Contains($group)) { $groups[$group] = New-Object System.Collections.ArrayList }
    [void]$groups[$group].Add([ordered]@{ name = $name; status = $status; detail = $detail; ha = $false })
}
function Get-Http($url) {
    try { return [int](Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5).StatusCode }
    catch { if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode } else { return 0 } }
}

# group, label, Windows service, health URL, page-only
$checks = @(
    @('Family apps', 'Hub',     'FamilyHub', 'http://127.0.0.1:7800/healthz', $false),
    @('Family apps', 'House',   'House',     'http://127.0.0.1:7801/healthz', $false),
    @('Family apps', 'Chores',  'Chores',    'http://127.0.0.1:7802/healthz', $false),
    @('Family apps', 'Todo',    'Todo',      'http://127.0.0.1:7803/healthz', $false),
    # <<< new apps go above this line
    @()
)
foreach ($c in $checks) {
    if (-not $c.Count) { continue }
    $grp, $label, $svc, $url, $ha = $c
    $bad = @()
    if ($svc) {
        $s = Get-Service $svc -ErrorAction SilentlyContinue
        if (-not $s) { $bad += 'service missing' } elseif ($s.Status -ne 'Running') { $bad += "service $($s.Status)" }
    }
    if ($url) {
        $code = Get-Http $url
        if ($code -lt 200 -or $code -ge 500) { $bad += $(if ($code) { "HTTP $code" } else { 'not answering' }) }
    }
    if ($bad) { Add-Item $grp $label 'bad' ($bad -join ', ') } else { Add-Item $grp $label 'ok' 'up' }
}

# disks: amber under 15% free, red under 5%
try {
    foreach ($d in Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop) {
        if (-not $d.Size) { continue }
        $pct = [math]::Round(100 * $d.FreeSpace / $d.Size)
        $st = if ($pct -lt 5) { 'bad' } elseif ($pct -lt 15) { 'warn' } else { 'ok' }
        Add-Item 'Machine' "Disk $($d.DeviceID)" $st ("{0}% free ({1:N0} GB)" -f $pct, ($d.FreeSpace / 1GB))
    }
} catch { Add-Item 'Machine' 'Disks' 'warn' 'could not read the disks' }

# memory: amber under 10% free
$os = $null
try {
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
    $pct = [math]::Round(100 * $os.FreePhysicalMemory / $os.TotalVisibleMemorySize)
    Add-Item 'Machine' 'Memory' $(if ($pct -lt 10) { 'warn' } else { 'ok' }) ("{0}% free" -f $pct)
} catch { Add-Item 'Machine' 'Memory' 'warn' 'could not read memory' }

# ------------------------------------------------------------------ write
$all = foreach ($g in $groups.Keys) { $groups[$g] }
$out = [ordered]@{
    at       = $now.ToString('o')
    ok       = -not ($all | Where-Object status -eq 'bad')
    counts   = [ordered]@{ ok = @($all | Where-Object status -eq 'ok').Count; warn = @($all | Where-Object status -eq 'warn').Count; bad = @($all | Where-Object status -eq 'bad').Count }
    groups   = @(foreach ($g in $groups.Keys) { [ordered]@{ name = $g; items = @($groups[$g]) } })
    expiries = @()
    alerts   = $false
    machine_events = [ordered]@{ boot = $(if ($os) { $os.LastBootUpTime.ToString('o') } else { $null }); updates = @() }
}
$tmp = "$OutFile.tmp"
$out | ConvertTo-Json -Depth 6 | Set-Content -Path $tmp -Encoding utf8
Move-Item $tmp $OutFile -Force
