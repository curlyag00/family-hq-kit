# setup-health-task.ps1 - register scheduled task HealthCheck (2026-10-09). Elevated; idempotent.
#
# Runs health-collect.ps1 every 5 minutes as SYSTEM (SYSTEM can read every service, task and log
# it checks, and runs whether or not anyone is logged in). Output: C:\Apps\Hub\data\health.json.

$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'health-collect.ps1'
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 5)
$boot = New-ScheduledTaskTrigger -AtStartup
$boot.Delay = 'PT3M'
# Battery flags: the UPS (2026-10-16) makes Windows see a battery; the Tech page must keep running in an outage.
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4) -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
Register-ScheduledTask -TaskName 'HealthCheck' -Action $action -Trigger $trigger, $boot -Settings $settings -Principal $principal `
    -Description 'HQ PC health snapshot for apps.family.example/health/ (C:\Apps\scripts\health-collect.ps1)' -Force | Out-Null
Start-ScheduledTask -TaskName 'HealthCheck'
Write-Host 'HealthCheck registered and started.'
