# install-service.ps1 - register/refresh the House NSSM service. Idempotent.
# Run from an ELEVATED PowerShell:
#
#   C:\Apps\House\deploy\install-service.ps1

$ErrorActionPreference = "Stop"
$Name   = "House"
$AppDir = Split-Path $PSScriptRoot -Parent
$Node   = "C:\nvm4w\nodejs\node.exe"   # nvm4w symlink, same node the other NSSM apps use
$Logs   = Join-Path $AppDir "logs"

New-Item -ItemType Directory -Force $Logs | Out-Null

if (-not (Get-Service $Name -ErrorAction SilentlyContinue)) {
    nssm install $Name $Node | Out-Null
}
nssm set $Name Application    $Node                         | Out-Null
nssm set $Name AppParameters  "src\server.js"               | Out-Null
nssm set $Name AppDirectory   $AppDir                       | Out-Null
nssm set $Name DisplayName    "House"                       | Out-Null
nssm set $Name Description    "House upkeep/appliance/project app (127.0.0.1:7801 behind the family tunnel; read-only due-feed on 0.0.0.0:8805 for Home Assistant)" | Out-Null
nssm set $Name AppEnvironmentExtra "PORT=7801" "FEED_PORT=8805" "NODE_ENV=production" | Out-Null
nssm set $Name Start          SERVICE_AUTO_START            | Out-Null
nssm set $Name ObjectName     LocalSystem                   | Out-Null

# Restart on any exit, after 5s; NSSM throttles if it dies within 10s of starting.
nssm set $Name AppExit        Default Restart               | Out-Null
nssm set $Name AppRestartDelay 5000                         | Out-Null
nssm set $Name AppThrottle    10000                         | Out-Null

nssm set $Name AppStdout      (Join-Path $Logs "service-out.log") | Out-Null
nssm set $Name AppStderr      (Join-Path $Logs "service-err.log") | Out-Null
nssm set $Name AppRotateFiles 1                             | Out-Null
nssm set $Name AppRotateBytes 5000000                       | Out-Null
# Keep 0: AppRotateOnline=1 made NSSM 2.24 hang in StopPending (Glances, 2026-09-30).
nssm set $Name AppRotateOnline 0                            | Out-Null

# Belt and braces: SCM-level recovery in case nssm.exe itself dies.
sc.exe failure $Name reset= 86400 actions= restart/5000/restart/5000/restart/60000 | Out-Null

nssm dump $Name
