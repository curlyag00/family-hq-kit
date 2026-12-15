# install-service.ps1 - register/refresh the {{SERVICE}} NSSM service. Idempotent. Run ELEVATED:
#
#   C:\Apps\{{SERVICE}}\deploy\install-service.ps1
#
# Follows the C:\Apps rules for app services (C:\Apps\CLAUDE.md, 2026-10-14): runs as its own virtual account
# NT SERVICE\{{SERVICE}} (not LocalSystem) from the Program Files copy of nssm.exe, and may modify only its own folder.
# A new cross-folder read or write needs its own explicit icacls line below.

$ErrorActionPreference = "Stop"
$Name   = "{{SERVICE}}"
$AppDir = Split-Path $PSScriptRoot -Parent
$Node   = "C:\nvm4w\nodejs\node.exe"
$Logs   = Join-Path $AppDir "logs"
$Nssm   = "C:\Program Files\NSSM\nssm.exe"

New-Item -ItemType Directory -Force $Logs, (Join-Path $AppDir "data") | Out-Null

if (-not (Get-Service $Name -ErrorAction SilentlyContinue)) { nssm install $Name $Node | Out-Null }
nssm set $Name Application    $Node            | Out-Null
nssm set $Name AppParameters  "src\server.js"  | Out-Null
nssm set $Name AppDirectory   $AppDir          | Out-Null
nssm set $Name DisplayName    "{{NAME}}"       | Out-Null
nssm set $Name Description    "{{NAME}}: {{BLURB}} (127.0.0.1:{{PORT}}, reached through the family hub at /{{KEY}}/)" | Out-Null
nssm set $Name AppEnvironmentExtra "PORT={{PORT}}" "NODE_ENV=production" | Out-Null
nssm set $Name Start          SERVICE_AUTO_START | Out-Null
nssm set $Name AppExit        Default Restart  | Out-Null
nssm set $Name AppRestartDelay 5000            | Out-Null
nssm set $Name AppThrottle    10000            | Out-Null
nssm set $Name AppStdout      (Join-Path $Logs "service-out.log") | Out-Null
nssm set $Name AppStderr      (Join-Path $Logs "service-err.log") | Out-Null
nssm set $Name AppRotateFiles 1                | Out-Null
nssm set $Name AppRotateBytes 5000000          | Out-Null
nssm set $Name AppRotateOnline 0               | Out-Null   # 1 hangs NSSM 2.24 in StopPending
sc.exe failure $Name reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null

# Low-rights virtual account. The winget nssm path is a symlink into Alex's profile, which a virtual account cannot start
# ("Access is denied", event 7000), hence the Program Files copy.
sc.exe config $Name binPath= "`"$Nssm`"" | Out-Null
sc.exe sidtype $Name unrestricted | Out-Null
sc.exe config $Name obj= "NT SERVICE\$Name" | Out-Null
icacls $AppDir /grant "NT SERVICE\${Name}:(OI)(CI)M" | Out-Null
# List the grant in nightly-fix\grants.json, so the Tech page notices if it is lost and the nightly fixer puts it back
$GrantList = "C:\Apps\scripts\nightly-fix\grants.json"
$Rel = Split-Path $AppDir -Leaf
$gj = Get-Content $GrantList -Raw | ConvertFrom-Json
if (-not @($gj.grants | Where-Object { $_.path -eq $Rel -and $_.who -eq "NT SERVICE\$Name" }).Count) {
    $gj.grants += [pscustomobject]@{ path = $Rel; who = "NT SERVICE\$Name"; perm = "(OI)(CI)M" }
    [IO.File]::WriteAllText($GrantList, ($gj | ConvertTo-Json -Depth 4) + "`n", (New-Object Text.UTF8Encoding($false)))
}
# Alex may start / stop / restart it unelevated (deploys from phone-started Claude sessions); no config rights
& "C:\Apps\scripts\grant-service-control.ps1" -Name $Name | Out-Null

nssm dump $Name
