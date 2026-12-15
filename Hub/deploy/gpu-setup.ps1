# gpu-setup.ps1 - the HQ PC's half of the desktop GPU jobs (2026-12-14, docs\infra\desktop-gpu.md). Idempotent. Run ELEVATED,
# after deploying the hub, and again with -Mac once setup-desktop.ps1 on GAMING-PC has printed the desktop's MAC address:
#
#   C:\Apps\Hub\deploy\gpu-setup.ps1                                   # firewall rule; shows the token to paste on the desktop
#   C:\Apps\Hub\deploy\gpu-setup.ps1 -Mac AA-BB-CC-DD-EE-FF            # also writes Hub\data\gpu.json (Wake-on-LAN)
#   C:\Apps\Hub\deploy\gpu-setup.ps1 -Desktop 10.20.4.40 -Mac ...    # if the eero reservation is not 10.20.4.38 (10.20.4.33 is the Apple TV)
#
# 1. Windows Firewall rule "Hub GPU door (8834)": TCP 8834 inbound from the desktop only. The door (Hub\src\gpu.js) also checks the
#    sender address and the token, because the allow-by-program rule for node.exe would otherwise override a port rule.
#    Remove with: Remove-NetFirewallRule -DisplayName "Hub GPU door (8834)"
# 2. Hub\data\gpu.json { mac, broadcast, desktop }: the hub wakes the desktop with it and admits its address at the door.
# 3. Copies the door token (Hub\data\gpu-token.txt) to the clipboard for setup-desktop.ps1's prompt; it is never printed.
#    -TimerWake instead of -Mac: the desktop is on Wi-Fi and wakes itself at 01:05 (task ParkerGPUWake); gpu.json { wake: "timer", desktop }.
param([string]$Desktop = '10.20.4.38', [string]$Mac = '', [string]$Broadcast = '10.20.7.255', [switch]$TimerWake)   # the LAN is 10.20.4.0/22: its broadcast is .7.255
$ErrorActionPreference = "Stop"
$Data = "C:\Apps\Hub\data"
$Token = Join-Path $Data "gpu-token.txt"   # a file path, not a secret (deploy-scan: ok)
if ($Desktop -notmatch '^\d{1,3}(\.\d{1,3}){3}$') { throw "-Desktop should be the desktop's IPv4 address, not $Desktop" }
$Rule = "Hub GPU door (8834)"
$r = Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue
if ($r) {
    Set-NetFirewallRule -DisplayName $Rule -RemoteAddress $Desktop
    Write-Host "firewall rule there, now admits only $Desktop`: $Rule"
} else {
    New-NetFirewallRule -DisplayName $Rule -Direction Inbound -Protocol TCP -LocalPort 8834 -RemoteAddress $Desktop -Action Allow -Profile Any | Out-Null
    Write-Host "firewall rule added: $Rule ($Desktop only)"
}
if ($Mac) {
    if ($Mac -notmatch '^([0-9A-Fa-f]{2}[-:]?){5}[0-9A-Fa-f]{2}$') { throw "-Mac should look like AA-BB-CC-DD-EE-FF, not $Mac" }
    [ordered]@{ mac = $Mac.ToUpper(); broadcast = $Broadcast; desktop = $Desktop } | ConvertTo-Json | Set-Content -Encoding ASCII (Join-Path $Data "gpu.json")
    Write-Host "wrote $Data\gpu.json (the hub reads it on its next minute; no restart)"
} elseif ($TimerWake) {
    [ordered]@{ wake = 'timer'; desktop = $Desktop } | ConvertTo-Json | Set-Content -Encoding ASCII (Join-Path $Data "gpu.json")
    Write-Host "wrote $Data\gpu.json (Wi-Fi: the desktop wakes itself at 01:05; no Wake-on-LAN packets)"
}
if (Test-Path $Token) {
    Get-Content -Raw $Token | Set-Clipboard
    Write-Host "the GPU door token is on the clipboard: paste it into setup-desktop.ps1's prompt on the desktop (over Remote Desktop or a USB stick, never chat or mail)"
} else { Write-Host "No $Token yet: restart the FamilyHub service once (the hub makes it at start)." }
Write-Host ""
Write-Host "Check: http://127.0.0.1:7800/_hub/gpu/status from this machine, and the Tech page row 'Desktop GPU'."
