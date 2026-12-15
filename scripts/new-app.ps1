# new-app.ps1 - create a new family app that meets the standard from the first minute (roadmap B.1 phase 4, 2026-10-19).
#
#   C:\Apps\scripts\new-app.ps1 -Name "Garden Log" -Port 8813 -Accent grass -Blurb "Plant care and watering." -Push
#
# Run from an ELEVATED PowerShell (it installs a Windows service and restarts the hub). What it does, in order, stopping at
# the first problem:
#   1. validates every input (nothing is written yet)           -> scripts\new-app\generate.js --dry
#   2. writes the app from templates into C:\Apps\<Service>      -> generate.js   (Express + SQLite, the shared look, /healthz,
#                                                                   /api/today, /api/agent, tests, a nightly DB snapshot, icons)
#   3. npm install + the new app's own tests
#   4. registers it in the hub registry, top bar, accent, Tech page, secrets probe, app audit, hub deploy -> register.js
#   5. installs the service (own virtual account, Program Files nssm, folder grant) and waits for /healthz
#   6. restarts the hub so the new tile and top-bar button appear
#   7. ONE commit in the C:\Apps monorepo: the app folder and every registry edit together (+ git push with -Push)
#   8. runs scripts\app-audit.ps1 -App <Name>: it must come out with nothing bad
# Then it tells you what is left.
#
# Switches: -SkipRegister (steps 4 and 6 only skipped), -NoInstall (no service, no hub restart), -Push.
# Accent: one of ice ball orange red purple pink mint fuchsia sky grass gold copper rose oak (the design system's palette).
# Reverse it with scripts\remove-app.ps1 -Name "<Name>" (service, folder and registry lines).

param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][int]$Port,
    [Parameter(Mandatory)][string]$Blurb,
    [string]$Accent = 'sky',
    [string]$Icon,
    [switch]$Push,
    [switch]$SkipRegister,
    [switch]$NoInstall
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Dir  = Join-Path $PSScriptRoot 'new-app'
if (-not $Icon) { $Icon = [char]::ConvertFromUtf32(0x1F9E9) }   # a puzzle piece; set -Icon to any single emoji

function Step($n, $text) { Write-Host ("`n== {0}. {1}" -f $n, $text) -ForegroundColor Cyan }
function Run($exe, $argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { throw "$exe failed (exit $LASTEXITCODE)" }
}

if (-not $NoInstall) {
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $admin) { throw 'Run this from an ELEVATED PowerShell (it installs a service and restarts the hub), or use -NoInstall.' }
}

# The files register.js edits. They must have no uncommitted changes of their own, or step 7 would sweep those into the
# new app's commit: then step 7 commits nothing and says so.
$RegistryFiles = @('Hub/src/apps.js', 'Hub/deploy/deploy.ps1', 'shared/nav.js', 'shared/tokens.css',
    'scripts/health-collect.ps1', 'scripts/secrets-probe.ps1', 'scripts/app-audit.ps1', '.gitignore')
$ErrorActionPreference = 'Continue'
$preDirty = @(git -C $Root status --porcelain -- $RegistryFiles 2>$null | Where-Object { $_ })
$ErrorActionPreference = 'Stop'

$common = @('--name', $Name, '--port', $Port, '--accent', $Accent, '--blurb', $Blurb, '--icon', $Icon, '--root', $Root)

Step 1 'Checking the inputs'
$plan = (& node (Join-Path $Dir 'generate.js') @common '--dry' '1') | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $plan) { throw 'Input check failed (see the message above).' }
Write-Host ("   {0}: key '{1}', service '{2}', port {3}, folder {4}" -f $plan.name, $plan.key, $plan.service, $plan.port, $plan.out)

Step 2 'Writing the app'
$gen = (& node (Join-Path $Dir 'generate.js') @common) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $gen) { throw 'Generating the app failed.' }
Write-Host ("   {0} files in {1}" -f @($gen.files).Count, $gen.out)
$AppDir = $gen.out

Step 3 'Installing dependencies and running the new app''s own tests'
Push-Location $AppDir
try {
    Run 'npm' @('install', '--omit=dev', '--no-audit', '--no-fund')
    $t = cmd /c 'npm test 2>&1'
    $t | Select-String '^# (pass|fail)' | ForEach-Object { Write-Host ('   ' + $_.Line) }
    if ($LASTEXITCODE -ne 0) { throw 'The new app''s tests fail: not registering or installing. The folder is left for you to look at.' }
} finally { Pop-Location }

if (-not $SkipRegister) {
    Step 4 'Registering it (hub registry, top bar, accent, Tech page, secrets probe, app audit, hub deploy)'
    & node (Join-Path $Dir 'register.js') --root $Root --name $Name --key $plan.key --service $plan.service --port $Port --accent $Accent --icon $Icon --blurb $Blurb
    if ($LASTEXITCODE -ne 0) { throw 'Registration stopped on a missing anchor (see above). Nothing else was changed after that file.' }
}

if (-not $NoInstall) {
    Step 5 'Installing and starting the service'
    & (Join-Path $AppDir 'deploy\install-service.ps1') | Out-Null
    nssm start $plan.service | Out-Null
    $ok = $false
    foreach ($i in 1..20) {
        Start-Sleep -Seconds 1
        try { if ((Invoke-RestMethod "http://127.0.0.1:$Port/healthz" -TimeoutSec 2).ok) { $ok = $true; break } } catch {}
    }
    sc.exe query $plan.service | Select-String STATE | ForEach-Object { Write-Host ('   ' + $_.Line.Trim()) }
    if (-not $ok) { throw "The service did not answer on port $Port - see $AppDir\logs\service-err.log" }
    Write-Host '   healthy'

    if (-not $SkipRegister) {
        Step 6 'Restarting the hub so the tile and top-bar button appear'
        & (Join-Path $Root 'Hub\deploy\deploy.ps1') 2>&1 | Select-String 'pass|fail|complete' | ForEach-Object { Write-Host ('   ' + $_.Line.Trim()) }
    }
}

Step 7 'Git (one commit in the C:\Apps monorepo: the app and its registry lines)'
# Windows PowerShell 5.1 turns ANY text git writes to stderr (even the harmless "LF will be replaced by CRLF" warning) into a
# terminating error under 'Stop', so this step checks exit codes itself instead.
$ErrorActionPreference = 'Continue'
$committed = $false
try {
    $rel = Split-Path $AppDir -Leaf
    $paths = @("$rel/") + $RegistryFiles
    if ($SkipRegister) {
        Write-Host "   NOT committed: with -SkipRegister the folder is not in the root .gitignore allowlist yet (register.js adds !/$rel/)." -ForegroundColor Yellow
    } elseif ($preDirty.Count) {
        Write-Host '   NOT committed: these registry files already had uncommitted changes before this run, so one commit would mix them in:' -ForegroundColor Yellow
        $preDirty | ForEach-Object { Write-Host "      $_" -ForegroundColor Yellow }
    } else {
        git -C $Root add -- $paths 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'git add failed' }
        git -C $Root commit -q -m "Add $Name (scaffolded by scripts\new-app.ps1)`n`nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.example>" -- $paths 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'git commit failed' }
        $committed = $true
        Write-Host "   committed $rel\ and the registry edits in one commit"
        if ($Push) {
            $r = git -C $Root push -q 2>&1
            if ($LASTEXITCODE -ne 0) { throw "git push failed: $($r | Select-Object -Last 2)" }
            Write-Host '   pushed to your-github-name/parker-apps'
        } else { Write-Host '   not pushed (add -Push, or git -C C:\Apps push)' }
    }
} finally { $ErrorActionPreference = 'Stop' }

Step 8 'Auditing it against the standard'
& (Join-Path $PSScriptRoot 'app-audit.ps1') -App $Name

Write-Host "`nDone. What is left:" -ForegroundColor Green
if (-not $committed) { Write-Host "  - Review and commit the app folder and the registry edits yourself (git -C $Root status)." }
Write-Host "  - Open https://apps.family.example/$($plan.key)/ ."
Write-Host "  - Replace the example 'items' with the real thing and rewrite $AppDir\CLAUDE.md."
