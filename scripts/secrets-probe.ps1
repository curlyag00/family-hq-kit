# secrets-probe.ps1 - does any app serve its own secrets? (roadmap 6.1, 2026-10-09)
#
# Re-runs the check that found Dinner Duel serving its own .env on 2026-10-08: asks every
# app port (and every hub prefix) for .env, .git, source and data files, plain and via
# encoded ../ traversal. A hit = HTTP 200 whose body looks like the file asked for AND
# differs from what the app returns for a made-up path (SPA fallbacks return index.html
# for everything; that is not a leak).
#
#   .\secrets-probe.ps1          table of hits; exit code 1 if any
#   .\secrets-probe.ps1 -Json    JSON for health-collect.ps1 (which runs this once a day)
#   .\secrets-probe.ps1 -Target http://127.0.0.1:9999   probe one base URL only
#
# Apps that are asleep / not running are skipped and listed.

param([switch]$Json, [string]$Target)

$targets = [ordered]@{
    'House'           = 'http://127.0.0.1:7801'
    'Todo'           = 'http://127.0.0.1:7803'
    'Chores'         = 'http://127.0.0.1:7802'
    'Family Apps hub'  = 'http://127.0.0.1:7800'
}
foreach ($k in 'house', 'chores', 'todo', 'tech') { $targets["hub /$k/"] = "http://127.0.0.1:7800/$k" }
if ($Target) { $targets = [ordered]@{ $Target = $Target.TrimEnd('/') } }

# path, regex the body must match to count as the real file
$probes = @(
    @('/.env',                    '(?m)^[A-Z][A-Z0-9_]*\s*='),
    @('/.git/config',             '\[core\]'),
    @('/.git/HEAD',               '^ref: refs/'),
    @('/package.json',            '"(dependencies|scripts)"\s*:'),
    @('/server.js',               '\b(require\(|import |listen\()'),
    @('/requirements.txt',        '(?m)^[A-Za-z0-9_.-]+([=<>~]=|\s*$)'),
    @('/cloudflared-config.yml',  '(?m)^(tunnel|ingress):'),
    @('/db.json',                 '^\s*[\[{]'),
    @('/data/',                   '(?i)index of|\.db\b|\.json\b'),
    @('/%2e%2e/.env',             '(?m)^[A-Z][A-Z0-9_]*\s*='),
    @('/..%2f.env',               '(?m)^[A-Z][A-Z0-9_]*\s*='),
    @('/_shared/..%2f.env',       '(?m)^[A-Z][A-Z0-9_]*\s*='),
    @('/_shared/%2e%2e/%2e%2e/.env', '(?m)^[A-Z][A-Z0-9_]*\s*='),
    @('/static/..%2f..%2f.env',   '(?m)^[A-Z][A-Z0-9_]*\s*=')
)

$tmp = [IO.Path]::GetTempFileName()
function Get-Body($url) {
    # curl.exe --path-as-is keeps ../ and %2e%2e exactly as written
    $code = curl.exe -s --path-as-is -o $tmp -m 8 -w '%{http_code}' $url 2>$null
    $body = if (Test-Path $tmp) { [IO.File]::ReadAllText($tmp) } else { '' }
    return @{ code = [int]("0$code"); body = $body }
}

$hits = @(); $skipped = @()
foreach ($name in $targets.Keys) {
    $base = $targets[$name]
    $fallback = Get-Body "$base/no-such-file-$(Get-Random)"
    if ($fallback.code -eq 0) { $skipped += $name; continue }
    foreach ($p in $probes) {
        $r = Get-Body ($base + $p[0])
        if ($r.code -ne 200 -or -not $r.body) { continue }
        if ($fallback.code -eq 200 -and $r.body -eq $fallback.body) { continue }
        if ($r.body -notmatch $p[1]) { continue }
        if ($r.body -match '(?i)<!doctype html|<html') { continue }   # an HTML page, not the file
        $hits += [pscustomobject]@{ app = $name; path = $p[0]; url = $base + $p[0]; bytes = $r.body.Length }
    }
}
Remove-Item $tmp -ErrorAction SilentlyContinue

if ($Json) {
    [ordered]@{ at = (Get-Date).ToString('o'); hits = @($hits); skipped = @($skipped); checked = $targets.Count - $skipped.Count } | ConvertTo-Json -Depth 4 -Compress
} else {
    "checked $($targets.Count - $skipped.Count) targets x $($probes.Count) paths; not running: $(if ($skipped) { $skipped -join ', ' } else { 'none' })"
    if ($hits) { 'LEAKS FOUND:'; $hits | Format-Table -AutoSize | Out-String } else { 'no leaks found' }
}
if ($hits) { exit 1 }
