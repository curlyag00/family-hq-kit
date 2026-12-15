# remove-app.ps1 - undo new-app.ps1 for a SCAFFOLDED app (roadmap B.1 phase 4, 2026-10-19).
#
#   C:\Apps\scripts\remove-app.ps1 -Name "Garden Log"          # preview only: says what it would do
#   C:\Apps\scripts\remove-app.ps1 -Name "Garden Log" -Yes     # does it (ELEVATED)
#
# Only works on a folder that carries the .scaffold.json marker new-app.ps1 writes, so it can never be pointed at
# House, Trips or any other real app. With -Yes it: stops and deletes the Windows service, removes the app's lines from
# the shared registries (the exact lines new-app.ps1 added), DELETES THE APP FOLDER INCLUDING ITS DATABASE, and restarts the
# hub. It does not commit (it prints the one command that does) and does not touch Cloudflare.

param(
    [Parameter(Mandatory)][string]$Name,
    [switch]$Yes,
    [switch]$WhatIf    # the same as leaving out -Yes: a preview
)
if ($WhatIf) { $Yes = $false }

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Dir  = Join-Path $PSScriptRoot 'new-app'
$service = (($Name.Trim() -split '\s+') | ForEach-Object { $_.Substring(0, 1).ToUpper() + $_.Substring(1) }) -join ''
$AppDir = Join-Path $Root $service
$marker = Join-Path $AppDir '.scaffold.json'

if (-not (Test-Path $marker)) { throw "$AppDir has no .scaffold.json: it was not created by new-app.ps1, so this script will not touch it." }
$m = Get-Content $marker -Raw | ConvertFrom-Json
# Belt and braces: the folder must be exactly C:\Apps\<service>, and the marker must agree.
if ((Split-Path $AppDir -Parent) -ne $Root -or $m.service -ne $service) { throw 'The marker does not match this folder: refusing.' }

Write-Host ("App: {0} (key {1}, service {2}, port {3}), scaffolded {4}" -f $m.name, $m.key, $m.service, $m.port, $m.scaffolded)
Write-Host "Would: stop + delete service '$service'; remove its registry lines; delete $AppDir (with its database); restart the hub."
if (-not $Yes) {
    Write-Host 'Preview only. Add -Yes to do it.' -ForegroundColor Yellow; return
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Run this from an ELEVATED PowerShell.' }

if (Get-Service $service -ErrorAction SilentlyContinue) {
    # nssm writes to stderr when the service is already stopped, which 'Stop' + 2>&1 turns into a terminating error (found 2026-11-11).
    $ErrorActionPreference = 'Continue'
    nssm stop $service 2>$null | Out-Null
    Start-Sleep -Seconds 2
    nssm remove $service confirm 2>$null | Out-Null
    $ErrorActionPreference = 'Stop'
    if (Get-Service $service -ErrorAction SilentlyContinue) { throw "service '$service' is still there after nssm remove." }
    Write-Host "service '$service' removed"
}
& node (Join-Path $Dir 'register.js') --remove 1 --root $Root --name $m.name --key $m.key --service $m.service --port $m.port --accent $m.accent --icon $m.icon --blurb $m.blurb
& node $gc --remove-service $service --folder $service | ForEach-Object { Write-Host "  $_" }
Set-Location $Root   # a shell sitting inside the folder would block its deletion
# The marker goes LAST: if anything blocks the deletion half way, the script can simply be run again.
Get-ChildItem $AppDir -Force | Where-Object Name -ne '.scaffold.json' | Remove-Item -Recurse -Force
Remove-Item -Recurse -Force $AppDir
Write-Host "deleted $AppDir"
& (Join-Path $Root 'Hub\deploy\deploy.ps1') 2>&1 | Select-String 'pass|fail|complete' | ForEach-Object { Write-Host ('   ' + $_.Line.Trim()) }
Write-Host 'Removed. If the app had been committed, commit the removal (the folder and its registry lines) in one go:' -ForegroundColor Green
Write-Host ("  git -C C:\Apps commit -m `"Remove {0}`" -- {1}/ Hub/src/apps.js Hub/deploy/deploy.ps1 shared/nav.js shared/tokens.css scripts/health-collect.ps1 scripts/secrets-probe.ps1 scripts/app-audit.ps1 .gitignore" -f $m.name, $service)
