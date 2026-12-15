# app-audit.ps1 - does every family app meet the standard? (roadmap B.1, 2026-10-18)
#
# READ ONLY. Checks each app service in $Apps below against what a new app gets from the checklist in
# CLAUDE.md ("A new app starts as LocalSystem ..." etc.), and what the household assistant will need.
#
#   .\app-audit.ps1              table, one block per app; exit code 1 if anything is "bad"
#   .\app-audit.ps1 -Json        JSON (the Tech page's daily "App conformance" row reads this)
#   .\app-audit.ps1 -NoGit       skip the git checks (the Tech page runs it as SYSTEM, which cannot read Alex's repos)
#   .\app-audit.ps1 -App Trips   one app only (name as in the table)
#
# Levels: ok | warn (should fix) | bad (broken or unsafe) | todo (not built yet: /api/agent) | n/a
# Needs no elevation. HTTP checks go straight to each app's loopback port with Alex's Access email.
# Keep the $Apps table in step with Hub\src\apps.js, shared\nav.js and CLAUDE.md's app/port map.

param([switch]$Json, [switch]$NoGit, [string]$App)

$ErrorActionPreference = 'Continue'
# CR-11 (2026-12-07): Alex's address comes from the one people file (the 'private' person), never written here, so this script can run
# inside a Claude session (its privacy hook refuses a script that holds the address).
$Alex = ((Get-Content 'C:\Apps\access\people.json' -Raw -Encoding UTF8 | ConvertFrom-Json).people | Where-Object { $_.level -eq 'private' } | Select-Object -First 1).email
if (-not $Alex) { throw "No 'private' person in C:\Apps\access\people.json" }

# name, service, folder, port, hub key (family hub app, else ''), today path ('' = none), sport (Picks sport app)
$Apps = @(
    @{ n = 'Hub';        s = 'FamilyHub';       f = 'C:\Apps\Hub';             p = 7800; k = '';         t = '' },
    @{ n = 'House';      s = 'House';           f = 'C:\Apps\House';           p = 7801; k = 'house';    t = '/api/today' },
    @{ n = 'Chores'; s = 'Chores'; f = 'C:\Apps\Chores'; p = 7802; k = 'chores'; t = '/api/today' },
    @{ n = 'Todo'; s = 'Todo'; f = 'C:\Apps\Todo'; p = 7803; k = 'todo'; t = '/api/today' },
    $null   # <<< new apps go above this line (scripts\new-app\register.js)
)
$Apps = @($Apps | Where-Object { $_ })
if ($App) { $Apps = @($Apps | Where-Object { $_.n -eq $App }); if (-not $Apps) { throw "No app named '$App'" } }

# Picks sports sleep out of season (Manual + Stopped is correct, not a failure).
$SleepOk = @('PicksSports', 'NHLPicks', 'CFBPicks', 'NFLPicks', 'NBAPicks', 'WNBAPicks', 'MLBPicks', 'MCBBPicks', 'SoccerPicks')

$healthText = Get-Content 'C:\Apps\scripts\health-collect.ps1' -Raw -ErrorAction SilentlyContinue
$probeText = Get-Content 'C:\Apps\scripts\secrets-probe.ps1' -Raw -ErrorAction SilentlyContinue
$appsJs = Get-Content 'C:\Apps\Hub\src\apps.js' -Raw -ErrorAction SilentlyContinue
$navJs = Get-Content 'C:\Apps\shared\nav.js' -Raw -ErrorAction SilentlyContinue
# CR-9 (2026-12-14): apps on the signed viewer (access\viewer.js) treat this script's plain email as no viewer while access\viewer.json
# says enforce, so their Today feed answers 401 / 403 here. That is the lock working, not a broken feed (the hub signs its Today calls).
# Step 3 (2026-12-14): viewer.json has per-app "modes"; an app listed as enforce there (or every app while "mode" is enforce) counts.
$SignedViewerApps = @()
try {
    $vwCfg = Get-Content 'C:\Apps\access\viewer.json' -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($n in 'Grades', 'Tracks', 'Binder') {
        $m = if ($vwCfg.modes -and $vwCfg.modes.($n.ToLower())) { $vwCfg.modes.($n.ToLower()) } else { $vwCfg.mode }
        if ($m -eq 'enforce') { $SignedViewerApps += $n }
    }
} catch {}
$viewerEnforced = $SignedViewerApps.Count -gt 0

# Signed viewer (2026-12-14): sign this script's calls like the hub does (access\sign-viewer.js, hub key), so the apps stop counting the
# daily audit as "unsigned" on the Tech row. Re-signed every 50 s (a signature lives 60 s); no readable key = the plain email as before.
$script:VwSig = ''; $script:VwAt = [datetime]::MinValue
function ViewerArgs {
    if (((Get-Date) - $script:VwAt).TotalSeconds -gt 50) {
        $nodeExe = if (Test-Path 'C:\nvm4w\nodejs\node.exe') { 'C:\nvm4w\nodejs\node.exe' } else { 'node' }   # the one stable Node path
        $script:VwSig = (& $nodeExe 'C:\Apps\access\sign-viewer.js' 2>$null) -join ''
        $script:VwAt = Get-Date
    }
    $a = @('-H', "Cf-Access-Authenticated-User-Email: $Alex")
    if ($script:VwSig) { $a += @('-H', "X-Parker-Viewer: $($script:VwSig)") }
    return $a
}

function Code([string]$url, [string]$method = 'GET') {
    $va = ViewerArgs
    $c = & curl.exe -s -o NUL -m 4 -w '%{http_code}' -X $method @va $url 2>$null
    if ($c) { [int]$c } else { 0 }
}

# An app "has agent tools" only if /api/agent returns JSON with a tools array (an app that answers every URL
# with its web page, like Ledger, returns 200 for anything).
function AgentTools([string]$url) {
    try {
        $va = ViewerArgs
        $body = & curl.exe -s -m 4 @va $url 2>$null
        $j = $body | ConvertFrom-Json -ErrorAction Stop
        if ($j.tools) { return @($j.tools).Count }
    } catch {}
    return 0
}

$services = @{}
Get-CimInstance Win32_Service | ForEach-Object { $services[$_.Name] = $_ }
# Since 2026-10-30 all Picks sports run inside ONE service, PicksSports (C:\Apps\Picks-Sports). While it exists, the sports are
# audited against it (service, account, folder grant); an asleep sport is a stopped server inside it, not a stopped service.
$oneProcess = [bool]$services['PicksSports']
$asleepSports = @()
try { $asleepSports = @((Get-Content 'C:\Apps\Picks\data\seasons.json' -Raw | ConvertFrom-Json).PSObject.Properties.Name) } catch {}
if ($oneProcess) { foreach ($x in $Apps) { if ($x.sport) { $x.s = 'PicksSports' } } }

$results = foreach ($a in $Apps) {
    $rows = New-Object System.Collections.Generic.List[object]
    function Add-Check([string]$name, [string]$level, [string]$detail) { $rows.Add([pscustomobject]@{ check = $name; level = $level; detail = $detail }) }
    $svc = $services[$a.s]
    $running = $false

    # 1 service state
    if (-not $svc) { Add-Check 'Service' 'bad' "service $($a.s) not found" }
    else {
        $running = $svc.State -eq 'Running'
        if ($running) { Add-Check 'Service' 'ok' "running, $($svc.StartMode)" }
        elseif ($SleepOk -contains $a.s -and $svc.StartMode -eq 'Manual') { Add-Check 'Service' 'ok' 'asleep for the off-season (Manual + Stopped)' }
        else { Add-Check 'Service' 'bad' "$($svc.State), $($svc.StartMode)" }

        # 2 account, 3 nssm path
        $want = "NT SERVICE\$($a.s)"
        if ($svc.StartName -eq $want) { Add-Check 'Account' 'ok' $want } else { Add-Check 'Account' 'bad' "runs as $($svc.StartName), want $want" }
        if ($svc.PathName -match 'C:\\Program Files\\NSSM\\nssm\.exe') { Add-Check 'NSSM copy' 'ok' 'Program Files' }
        else { Add-Check 'NSSM copy' 'bad' "ImagePath $($svc.PathName)" }
    }

    if ($oneProcess -and $a.sport -and $running -and ($asleepSports -contains $a.n.ToLower())) {
        $running = $false
        Add-Check 'Asleep' 'ok' 'off-season: its server is stopped inside PicksSports'
    }

    # 4 folder ACL (its own account modifies its own folder)
    if (Test-Path $a.f) {
        try {
            $ace = (Get-Acl $a.f).Access | Where-Object { $_.IdentityReference.Value -eq "NT SERVICE\$($a.s)" -and $_.AccessControlType -eq 'Allow' }
            if ($ace -and ($ace.FileSystemRights -match 'Modify|FullControl')) { Add-Check 'Folder grant' 'ok' "NT SERVICE\$($a.s) can modify" }
            else { Add-Check 'Folder grant' 'bad' "no Modify grant for NT SERVICE\$($a.s) on $($a.f)" }
        } catch { Add-Check 'Folder grant' 'warn' "could not read ACL: $($_.Exception.Message)" }
    } else { Add-Check 'Folder grant' 'bad' "$($a.f) not found" }

    # 5 git + 6 notes
    if ($NoGit) { Add-Check 'Git' 'n/a' 'skipped (-NoGit)' }
    elseif (Test-Path (Join-Path $a.f '.git')) {
        # its own repo (only the wall Dashboard since the 2026-10-22 monorepo)
        $remote = (& git -C $a.f remote get-url origin 2>$null)
        $dirty = @(& git -C $a.f status --porcelain 2>$null).Count
        $ahead = 0
        if ($remote) { $ahead = [int](& git -C $a.f rev-list --count '@{u}..HEAD' 2>$null) }
        if (-not $remote) { Add-Check 'Git' 'warn' 'repo has no remote' }
        elseif ($dirty -gt 0 -or $ahead -gt 0) { Add-Check 'Git' 'warn' "$dirty uncommitted file(s), $ahead unpushed commit(s)" }
        else { Add-Check 'Git' 'ok' 'clean and pushed' }
    } elseif (@(& git -C 'C:\Apps' ls-files -- $a.f 2>$null | Select-Object -First 1).Count) {
        # a folder of the C:\Apps monorepo (your-github-name/parker-apps); unpushed commits are counted for the whole repo
        $dirty = @(& git -C 'C:\Apps' status --porcelain -- $a.f 2>$null).Count
        $ahead = [int](& git -C 'C:\Apps' rev-list --count '@{u}..HEAD' 2>$null)
        if ($dirty -gt 0 -or $ahead -gt 0) { Add-Check 'Git' 'warn' "$dirty uncommitted file(s) here, $ahead unpushed commit(s) in the monorepo" }
        else { Add-Check 'Git' 'ok' 'clean and pushed (monorepo)' }
    } else { Add-Check 'Git' 'warn' 'not in git (not a monorepo folder: add !/<folder>/ to C:\Apps\.gitignore)' }
    if (Test-Path (Join-Path $a.f 'CLAUDE.md')) { Add-Check 'CLAUDE.md' 'ok' 'present' } else { Add-Check 'CLAUDE.md' 'warn' 'missing' }

    # 7 answers, 8 Today, 9 agent
    $base = "http://127.0.0.1:$($a.p)"
    if ($running) {
        $root = Code "$base/"
        if ($root -ge 200 -and $root -lt 500) { Add-Check 'Answers' 'ok' "GET / -> $root" } else { Add-Check 'Answers' 'bad' "GET / -> $root" }
        if ($a.t) {
            $c = Code "$base$($a.t)"
            if ($c -eq 200) { Add-Check 'Today feed' 'ok' "$($a.t) 200" }
            elseif ($viewerEnforced -and ($SignedViewerApps -contains $a.n) -and ($c -eq 401 -or $c -eq 403)) { Add-Check 'Today feed' 'ok' "$($a.t) -> $c to an unsigned caller (signed viewer enforced; the hub signs)" } else { Add-Check 'Today feed' 'bad' "$($a.t) -> $c" }
        } elseif ($a.k) { Add-Check 'Today feed' 'n/a' 'no feed by design (not on Today)' }
        if ($a.noagent) { Add-Check 'Agent tools' 'n/a' 'this is the assistant itself' }
        else {
            $n = AgentTools "$base/api/agent"
            if ($n -gt 0) { Add-Check 'Agent tools' 'ok' "$n tool(s) in /api/agent" } else { Add-Check 'Agent tools' 'todo' 'no /api/agent tool list yet' }
        }
        if ($a.k) {
            $c = Code "$base/_shared/family.css"
            if ($c -eq 200) { Add-Check 'Shared look' 'ok' '_shared/family.css 200' } else { Add-Check 'Shared look' 'warn' "_shared/family.css -> $c" }
        }
    } elseif ($SleepOk -contains $a.s) { Add-Check 'Agent tools' 'todo' 'asleep: not checked' }

    # 10 hub + nav registration
    if ($a.k) {
        if ($appsJs -match "key:\s*`"$($a.k)`"") { Add-Check 'Hub registry' 'ok' "apps.js key $($a.k)" } else { Add-Check 'Hub registry' 'bad' "no apps.js entry for $($a.k)" }
        if ($navJs -match "`"/$($a.k)/`"") { Add-Check 'Top bar' 'ok' 'in nav.js' } else { Add-Check 'Top bar' 'warn' 'not in nav.js' }
    }

    # 11 Tech page + secrets probe coverage
    $svcWord = [regex]::Escape($a.s)
    if ($healthText -match "(?i)$svcWord" -or $healthText -match "\b$($a.p)\b") { Add-Check 'Tech page row' 'ok' 'service/port checked' } else { Add-Check 'Tech page row' 'warn' 'not in health-collect.ps1' }
    if ($probeText -match "\b$($a.p)\b") { Add-Check 'Secrets probe' 'ok' "port $($a.p) probed daily" } else { Add-Check 'Secrets probe' 'warn' "port $($a.p) not in secrets-probe.ps1" }

    # 12 own database snapshot (apps with a SQLite file need one: a plain-file copy of a live DB can be torn)
    $dbs = @(Get-ChildItem (Join-Path $a.f 'data') -Filter *.db -File -ErrorAction SilentlyContinue)
    if ($dbs.Count -eq 0) { Add-Check 'DB snapshot' 'n/a' 'no SQLite database' }
    else {
        $dirs = @((Join-Path $a.f 'data\backups'), (Join-Path $a.f 'data\snapshots'), "D:\Backups\$($a.n)", "D:\Backups\$($a.s)", "D:\Backups\$(Split-Path $a.f -Leaf)")
        $newest = $null
        foreach ($d in $dirs) { if (Test-Path $d) { $x = Get-ChildItem $d -File -Recurse -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($x -and (-not $newest -or $x.LastWriteTime -gt $newest.LastWriteTime)) { $newest = $x } } }
        if (-not $newest) { Add-Check 'DB snapshot' 'warn' 'has a database but no snapshot folder found' }
        else {
            $age = [math]::Round(((Get-Date) - $newest.LastWriteTime).TotalDays, 1)
            if ($age -le 3) { Add-Check 'DB snapshot' 'ok' "newest $age day(s) old" } else { Add-Check 'DB snapshot' 'warn' "newest is $age days old" }
        }
    }

    [pscustomobject]@{
        app = $a.n; service = $a.s; port = $a.p
        bad = @($rows | Where-Object level -eq 'bad').Count
        warn = @($rows | Where-Object level -eq 'warn').Count
        todo = @($rows | Where-Object level -eq 'todo').Count
        checks = $rows
    }
}

if ($Json) { $results | ConvertTo-Json -Depth 5; if (@($results | Where-Object bad -gt 0).Count) { exit 1 } else { exit 0 } }

$mark = @{ ok = 'ok  '; warn = 'WARN'; bad = 'BAD '; todo = 'todo'; 'n/a' = ' -  ' }
foreach ($r in $results) {
    $head = '{0}  (service {1}, port {2})  bad {3}, warn {4}, todo {5}' -f $r.app, $r.service, $r.port, $r.bad, $r.warn, $r.todo
    Write-Host $head -ForegroundColor $(if ($r.bad) { 'Red' } elseif ($r.warn) { 'Yellow' } else { 'Green' })
    foreach ($c in $r.checks) {
        if ($c.level -eq 'ok' -or $c.level -eq 'n/a') { continue }   # only what needs attention
        Write-Host ('   {0} {1,-14} {2}' -f $mark[$c.level], $c.check, $c.detail)
    }
}
$totBad = ($results | Measure-Object bad -Sum).Sum; $totWarn = ($results | Measure-Object warn -Sum).Sum
Write-Host ''
Write-Host ("{0} apps: {1} bad, {2} warn, {3} still without /api/agent" -f @($results).Count, $totBad, $totWarn, (@($results | Where-Object todo -gt 0).Count))
if ($totBad) { exit 1 }
