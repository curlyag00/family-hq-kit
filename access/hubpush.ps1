# hubpush.ps1 - push to Alex's phone through the hub (roadmap AP.1d, 2026-10-30). The PowerShell client for POST /_hub/push/send.
#
#   . C:\Apps\access\hubpush.ps1
#   $ok = Send-HubPush -Title 'HQ PC health' -Body 'Problem: ...' -Link '/tech/' -Tag 'tech-health' -Source 'health'
#
# Returns $true when a phone was reached or the hub kept it quiet on purpose (-Urgency urgent|normal|low, -App <hub app key>), so the caller can fall back to its old Home Assistant webhook. Never throws.
# -Kind (2026-12-02): an alert kind from Hub\src\alertroutes.js; the hub sends it to whoever Alex ticked for it (default: -To, Alex).
# The account running the script needs to read Hub\data\push-token.txt (SYSTEM and Alex already can).
function Send-HubPush {
    param([Parameter(Mandatory)][string]$Title, [string]$Body = '', [string]$Link = '', [string]$Tag = '',
          [switch]$Quiet, [switch]$Clear, [string]$Source = 'script', [ValidateSet('urgent','normal','low')][string]$Urgency = 'normal', [string]$App = '', [string]$Kind = '', [string]$To = 'alex@example.com',
          [string]$HubUrl = $(if ($env:HUB_URL) { $env:HUB_URL } else { 'http://127.0.0.1:7800' }),
          [string]$TokenFile = $(Join-Path (Split-Path $PSScriptRoot -Parent) 'Hub\data\push-token.txt'))
    if ($env:HUB_PUSH -eq 'off') { return $false }
    try {
        $token = (Get-Content $TokenFile -Raw -ErrorAction Stop).Trim()
        if ($Link.StartsWith('/')) { $Link = 'https://apps.family.example' + $Link }
        $json = @{ to = $To; title = $Title; body = $Body; link = $Link; tag = $Tag; quiet = [bool]$Quiet; clear = [bool]$Clear; source = $Source; urgency = $Urgency; app = $App; kind = $Kind } | ConvertTo-Json -Compress
        $r = Invoke-RestMethod -Method Post -Uri "$HubUrl/_hub/push/send" -Headers @{ 'X-Push-Token' = $token } `
            -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 10
        return (([int]$r.sent -gt 0) -or ([int]$r.held -gt 0) -or ([int]$r.muted -gt 0))   # held / muted = kept quiet on purpose, no fallback buzz
    } catch { return $false }
}
