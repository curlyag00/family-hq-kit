# deploy.ps1 - test, restart the House service, health-check.
# No elevation needed: Alex's account may restart the service (checked 2026-11-11). If nssm answers "Access is denied", run it elevated:
#
#   C:\Apps\House\deploy\deploy.ps1
#
# Migrations run at service startup (src/db.js), so schema and code always
# land together. Never run them by hand against the live DB (see the Ledger
# trap in C:\Apps\CLAUDE.md).

$ErrorActionPreference = "Stop"
$ServiceName = "House"
$AppDir = Split-Path $PSScriptRoot -Parent
Set-Location $AppDir

if (-not (Test-Path (Join-Path $AppDir "node_modules"))) {
    Write-Host "== npm install ==" -ForegroundColor Cyan
    npm install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed" }
}

Write-Host "== Tests ==" -ForegroundColor Cyan
$testOut = cmd /c "npm test 2>&1"
$testExit = $LASTEXITCODE
$testOut | Select-String "^# (pass|fail)"
if ($testExit -ne 0) { $testOut | Select-String "^\s*not ok" }
if ($testExit -ne 0) { throw "Tests failed - not deploying" }

Write-Host "== Restarting $ServiceName ==" -ForegroundColor Cyan
nssm restart $ServiceName | Out-Null

$ok = $false
foreach ($i in 1..15) {
    Start-Sleep -Seconds 1
    try {
        $a = Invoke-RestMethod http://127.0.0.1:7801/healthz -TimeoutSec 2
        $b = Invoke-RestMethod http://127.0.0.1:8805/healthz -TimeoutSec 2
        if ($a.ok -and $b.ok) { $ok = $true; break }
    } catch {}
}
sc.exe query $ServiceName | Select-String STATE
if (-not $ok) { throw "Health check failed - see logs\service-err.log" }
Write-Host "== Deploy complete, app + feed healthy ==" -ForegroundColor Green
