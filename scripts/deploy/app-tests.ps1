# app-tests.ps1 - run an app's `npm test` for its deploy script and say WHICH test failed and WHY (CR-15, 2026-12-08).
#
#   & (Join-Path $AppDir "..\scripts\deploy\app-tests.ps1") -AppDir $AppDir     # throws "Tests failed - not deploying" on a failure
#
# Prints the pass / fail totals, then each failing test's name, file:line and error (from test-report.js, a node:test reporter
# added through NODE_OPTIONS, so package.json is untouched) and the five slowest test files. The full TAP output goes to
# <app>\logs\deploy-test.log (git-ignored like every logs\ folder). Used by Games and every app made by new-app.ps1.
param([Parameter(Mandatory)] [string]$AppDir)

$ErrorActionPreference = "Stop"
$logs = Join-Path $AppDir "logs"
New-Item -ItemType Directory -Force $logs | Out-Null
$log = Join-Path $logs "deploy-test.log"
$events = Join-Path $logs "deploy-test-events.jsonl"
Remove-Item $events -ErrorAction SilentlyContinue
$reporter = (Join-Path $PSScriptRoot "test-report.js")
$reporterUrl = "file:///" + ($reporter -replace '\\', '/')

$oldOptions = $env:NODE_OPTIONS
$env:NODE_OPTIONS = "--test-reporter=tap --test-reporter-destination=stdout --test-reporter=$reporterUrl --test-reporter-destination=$events"
Push-Location $AppDir
try {
    $out = cmd /c "npm test 2>&1"
    $code = $LASTEXITCODE
} finally {
    Pop-Location
    $env:NODE_OPTIONS = $oldOptions
}
$out | Set-Content -Path $log -Encoding utf8
$out | Select-String "^# (pass|fail)"
if (Test-Path $events) {
    node $reporter $events
} elseif ($code -ne 0) {
    # No events file (npm itself failed, or the test command is not node --test): show the tail of the output instead.
    $out | Select-Object -Last 30
}
if ($code -ne 0) {
    Write-Host "Full test output: $log" -ForegroundColor Yellow
    throw "Tests failed - not deploying"
}
