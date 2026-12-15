# deploy.ps1 - test, restart the {{SERVICE}} service, health-check.
# No elevation needed: Alex's account may restart the service (checked 2026-11-11). If nssm answers "Access is denied", run it elevated:
#
#   C:\Apps\{{SERVICE}}\deploy\deploy.ps1
#
# Migrations run at service startup (src/db.js), so schema and code always land together. Never run them by hand against
# the live DB (see the Ledger trap in C:\Apps\CLAUDE.md).

$ErrorActionPreference = "Stop"
$ServiceName = "{{SERVICE}}"
$AppDir = Split-Path $PSScriptRoot -Parent
Set-Location $AppDir

if (-not (Test-Path (Join-Path $AppDir "node_modules"))) {
    Write-Host "== npm install ==" -ForegroundColor Cyan
    npm install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
}

Write-Host "== Tests ==" -ForegroundColor Cyan
# Names each failing test with its file and error, lists the five slowest test files, full output in logs\deploy-test.log.
& (Join-Path $AppDir "..\scripts\deploy\app-tests.ps1") -AppDir $AppDir

Write-Host "== Restarting $ServiceName ==" -ForegroundColor Cyan
nssm restart $ServiceName | Out-Null

$ok = $false
foreach ($i in 1..15) {
    Start-Sleep -Seconds 1
    try {
        if ((Invoke-RestMethod http://127.0.0.1:{{PORT}}/healthz -TimeoutSec 2).ok) { $ok = $true; break }
    } catch {}
}
sc.exe query $ServiceName | Select-String STATE
if (-not $ok) { throw "Health check failed - see logs\service-err.log" }
Write-Host "== Deploy complete, healthy ==" -ForegroundColor Green
