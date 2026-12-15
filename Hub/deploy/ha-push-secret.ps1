# ha-push-secret.ps1 - give Home Assistant the hub's push-door secret (roadmap AP.1d, 2026-10-30). Run ONCE, before deploying
# scripts\ha-configuration.yaml (that file says `!secret push_door_secret`, and `ha core check` fails until /config/secrets.yaml has it).
# Idempotent. Same pattern as SmartHome\deploy\ha-secret.ps1.
#
#   C:\Apps\Hub\deploy\ha-push-secret.ps1
#
# Reads the secret the hub made at start (data\door-secret.txt) and appends one line to /config/secrets.yaml on the HA box over the
# same ssh key the other HA scripts use. It never prints the secret.
$ErrorActionPreference = "Stop"
$File = Join-Path (Split-Path $PSScriptRoot -Parent) "data\door-secret.txt"
if (-not (Test-Path $File)) { throw "No $File yet: deploy and restart the FamilyHub service first (it makes the secret at start)." }
$secret = (Get-Content $File -Raw).Trim()
if ($secret -notmatch '^[0-9a-f]{64}$') { throw "The secret file does not hold a 64-character hex secret." }
$Key = "C:\Users\Alex\.ssh\id_ed25519_haos"
$remote = "grep -q '^push_door_secret:' /config/secrets.yaml 2>/dev/null && echo present || (echo 'push_door_secret: $secret' >> /config/secrets.yaml && echo added)"
$r = ssh -i $Key -o BatchMode=yes root@10.20.4.59 $remote
Write-Host "Home Assistant secrets.yaml: $r"
if ($r -eq "present") { Write-Host "(It was already there. If you rotated the secret, edit that line by hand.)" }
