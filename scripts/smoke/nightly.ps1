# nightly.ps1 - OPS-12 (2026-11-04): run the cross-app smoke test against what is on disk (C:\Apps) and write Hub\data\smoke.json
# for the Tech page row "Cross-app smoke test". Read-only toward the apps (temp data, random loopback ports; see README.md).
# --no-install: never run `npm ci` in a live app folder. Scheduled by scripts\smoke\setup-smoke-task.ps1 (daily 03:40).
$ErrorActionPreference = 'Continue'
$root = Split-Path (Split-Path $PSScriptRoot)
$node = 'C:\nvm4w\nodejs\node.exe'
$t0 = Get-Date
$out = & $node (Join-Path $PSScriptRoot 'run.js') --no-install 2>&1 | ForEach-Object { "$_" }
$code = $LASTEXITCODE
$failed = @($out | Where-Object { $_ -match '^FAIL ' } | ForEach-Object { $_ -replace '^FAIL ', '' } | Select-Object -First 12)
$summary = ($out | Where-Object { $_ -match '^(all \d+ checks passed|\d+ FAILED of \d+)' } | Select-Object -Last 1)
@{ at = (Get-Date).ToString('o'); ok = ($code -eq 0); code = $code; seconds = [int]((Get-Date) - $t0).TotalSeconds; summary = "$summary"; failed = $failed } |
    ConvertTo-Json -Depth 4 | Set-Content -Path (Join-Path $root 'Hub\data\smoke.json') -Encoding UTF8
# Audit M4 (2026-11-12): then every app's own unit tests, one at a time (units.js writes Hub\data\unit-tests.json for its Tech row).
# Its result does not change this task's exit code: the smoke row and the unit-test row each report their own.
& $node (Join-Path $PSScriptRoot 'units.js') 2>&1 | Out-Null
exit $code
