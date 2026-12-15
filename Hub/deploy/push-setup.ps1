# push-setup.ps1 - the machine-level part of "every phone notification goes through the hub" (roadmap AP.1d, 2026-10-30).
# Idempotent. Run ELEVATED, once after deploying the hub (and again after adding a new caller below):
#
#   C:\Apps\Hub\deploy\push-setup.ps1
#
# 1. Read grant on Hub\data\push-token.txt (the hub's shared token) for every service that pushes through the hub: Grammy (AP.1b),
#    Deals and PicksHub (AP.1d). Scheduled tasks that run as Alex or SYSTEM (Tech page, UPS watch, Trips runner) need nothing.
# 2. Windows Firewall rule "Hub push door (8825)": TCP 8825 inbound from the Home Assistant VM (10.20.4.59) only. The door
#    (Hub\src\pushdoor.js) also checks the sender address and a shared secret, because the allow-by-program rule for node.exe
#    would otherwise override a port rule. Remove with: Remove-NetFirewallRule -DisplayName "Hub push door (8825)"
# 3. Prints what to do next for Home Assistant (the secret goes in with ha-push-secret.ps1, not elevated).
$ErrorActionPreference = "Stop"
$Token = "C:\Apps\Hub\data\push-token.txt"   # a file path, not a secret (deploy-scan: ok)
if (-not (Test-Path $Token)) { throw "No $Token yet: restart the FamilyHub service once (it makes the token on first use)." }
foreach ($svc in "Grammy", "Deals", "PicksHub") {
    if (Get-Service $svc -ErrorAction SilentlyContinue) {
        icacls $Token /grant "NT SERVICE\${svc}:R" | Out-Null
        Write-Host "read grant on the hub token: NT SERVICE\$svc"
    } else { Write-Host "(no service $svc here, skipped)" }
}
$Rule = "Hub push door (8825)"
if (-not (Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $Rule -Direction Inbound -Protocol TCP -LocalPort 8825 -RemoteAddress 10.20.4.59 -Action Allow -Profile Any | Out-Null
    Write-Host "firewall rule added: $Rule"
} else { Write-Host "firewall rule already there: $Rule" }
Write-Host ""
Write-Host "Next: C:\Apps\Hub\deploy\ha-push-secret.ps1 (not elevated), then deploy the three HA files (see Hub\CLAUDE.md, 'Phone pushes')."
