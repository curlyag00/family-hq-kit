# rollback.ps1 - put ONE app folder back to the version recorded in refs/deployed/main (OPS-7, 2026-11-04).
#
#   .\scripts\deploy\rollback.ps1 Chores              dry run: shows what would change, touches nothing
#   .\scripts\deploy\rollback.ps1 Chores -Apply       restore the tracked files, then run Chores\deploy\deploy.ps1 (tests, restart, health check)
#   .\scripts\deploy\rollback.ps1 Chores -Apply -NoDeploy   restore the files only (restart it yourself)
#
# What it touches: files git TRACKS inside <App>\ (git checkout <ref> -- <App>), plus tracked files that were ADDED since the ref
# (git rm). Never data\, .env, logs, node_modules or databases: they are not tracked. Nothing is committed; the restored state
# is left staged so you can review it and commit "Rollback <App>" (that also keeps the next deploy plan honest).
# Refuses when <App> has uncommitted changes (they would be lost) unless -Force. A database migration that has already run is NOT
# undone: if the newer code added a migration, restore the data\backups\ snapshot too (see the app's CLAUDE.md).
# -Root and -Ref exist for the tests (a throwaway repo); the defaults are C:\Apps and refs/deployed/main.
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$App,
    [switch]$Apply,
    [switch]$Force,
    [switch]$NoDeploy,
    [string]$Root = '',
    [string]$Ref = 'refs/deployed/main'
)
$ErrorActionPreference = 'Stop'
if (-not $Root) { $Root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent }   # (not in the param default: $PSScriptRoot is empty there on Windows PowerShell 5.1)

function G { & git.exe -C $Root @args }

if ($App -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "App must be a plain top-level folder name, not '$App'." }
if (-not (Test-Path (Join-Path $Root $App) -PathType Container)) { throw "No folder $App under $Root." }
$tracked = @(G ls-files -- $App)
if (-not $tracked.Count -and -not (G ls-tree -r --name-only $Ref -- $App)) { throw "$App has no tracked files here or at $Ref (is it a separate repo, like Dashboard?)." }

G rev-parse --verify --quiet "$Ref^{commit}" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "$Ref does not exist: this machine has no record of what is deployed (see the deploy skill: git update-ref refs/deployed/main <sha>)." }
$refSha = (G rev-parse --short $Ref).Trim()

$dirty = @(G status --porcelain -- $App)
if ($dirty.Count -and -not $Force) {
    Write-Host "Uncommitted changes in ${App}:" -ForegroundColor Yellow
    $dirty | Select-Object -First 15 | ForEach-Object { Write-Host "  $_" }
    throw "Refusing: a rollback would overwrite them. Commit or stash them, or re-run with -Force."
}

# What differs between the deployed version and the working tree (tracked files only)
$inRef = @(G ls-tree -r --name-only $Ref -- $App)
$added = @($tracked | Where-Object { $inRef -notcontains $_ })                          # tracked now, not at the ref
$changed = @(G diff --name-status $Ref -- $App | Where-Object { $_ -match '^[MD]\s' })   # modified or deleted since the ref
Write-Host "Deployed version: $refSha.  Folder: $App"
if (-not $changed.Count -and -not $added.Count) { Write-Host 'Already at the deployed version: nothing to roll back.' -ForegroundColor Green; return }
$changed | ForEach-Object { Write-Host "  restore  $_" }
$added | ForEach-Object { Write-Host "  remove   $_   (added after the deployed version)" }

if (-not $Apply) { Write-Host "`nDRY RUN: nothing changed. Re-run with -Apply to do it." -ForegroundColor Cyan; return }

G checkout $Ref -- $App
if ($LASTEXITCODE -ne 0) { throw 'git checkout failed.' }
foreach ($f in $added) { G rm -q -f -- $f | Out-Null }
Write-Host "`nRestored $App to $refSha (staged, not committed)." -ForegroundColor Green

if ($NoDeploy) { Write-Host 'Skipped the deploy (-NoDeploy): restart the service yourself.'; return }
$deploy = Join-Path $Root "$App\deploy\deploy.ps1"
if (Test-Path $deploy) { Write-Host "Running $App\deploy\deploy.ps1 ..."; & $deploy }
else { Write-Host "No $App\deploy\deploy.ps1: restart the service by hand (nssm restart <service>)." -ForegroundColor Yellow }
Write-Host "Now review with 'git diff --cached --stat' and commit 'Rollback $App'."
