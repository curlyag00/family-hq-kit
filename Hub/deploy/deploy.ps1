# deploy.ps1 - test, restart the FamilyHub service, health-check.
# No elevation needed: Alex's account may restart the service (checked 2026-11-11). If nssm answers "Access is denied", run it elevated:
#
#   C:\Apps\Hub\deploy\deploy.ps1

$ErrorActionPreference = "Stop"
$ServiceName = "FamilyHub"
$AppDir = Split-Path $PSScriptRoot -Parent
Set-Location $AppDir

if (-not (Test-Path (Join-Path $AppDir "node_modules"))) {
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
    try { if ((Invoke-RestMethod http://127.0.0.1:7800/healthz -TimeoutSec 2).ok) { $ok = $true; break } } catch {}
}
sc.exe query $ServiceName | Select-String STATE
if (-not $ok) { throw "Health check failed - see logs\service-err.log" }

# every app answers through the hub: as the family (private ones should be 403) and as Alex (all 200)
foreach ($k in "house", "chores", "todo", "tech") {
    $fam = curl.exe -s -o NUL -w "%{http_code}" -H "Cf-Access-Authenticated-User-Email: family@example.com" "http://127.0.0.1:7800/$k/"
    $alex = curl.exe -s -o NUL -w "%{http_code}" -H "Cf-Access-Authenticated-User-Email: alex@example.com" "http://127.0.0.1:7800/$k/"
    Write-Host ("  /{0}/ -> family {1}, Alex {2}" -f $k, $fam, $alex)
}
Write-Host "== Deploy complete ==" -ForegroundColor Green
