# setup-smoke-task.ps1 - register scheduled task SmokeTest (OPS-12). ELEVATED, idempotent. S4U as Alex (needs Alex's node + read of C:\Apps), daily 03:40.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'nightly.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Daily -At 3:40
$trigger.StartBoundary = ([datetime]$trigger.StartBoundary).ToString('s')   # no UTC offset: clock time, follows daylight saving (AUD-5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId 'HQ-PC\Alex' -LogonType S4U -RunLevel Limited
Register-ScheduledTask -TaskName 'SmokeTest' -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'Cross-app smoke test (C:\Apps\scripts\smoke\nightly.ps1) -> Hub\data\smoke.json, shown on the Tech page' -Force | Out-Null
Write-Host 'SmokeTest registered (daily 03:40). Run now: Start-ScheduledTask SmokeTest'
