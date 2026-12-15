<#
  run.ps1 - the overnight runner (2026-12-01). Works docs\OVERNIGHT-QUEUE.md one item per fresh headless Claude run, until the queue is
  empty or the stop time. Start it from an ELEVATED PowerShell and leave the window open:

      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1            # until 07:00
      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1 -Until 09:30
      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1 -Once      # one item, then stop (a supervised test)

  Auto-resume: a run that ends on the usage limit is retried every -WaitMinutes (default 30) until the stop time. Every item ends in a
  commit, so a run cut off part-way leaves a pushed branch the next run continues (prompt.md, step 2).
  The auto-pause plugin is switched OFF for these runs (settings.json beside this file): it would lock the tools and wait for a person.
  Log: C:\Apps\logs\overnight\<date>.log (and each run's raw JSON next to it).

  Dreams (2026-12-10, see C:\Apps\Dreams\CLAUDE.md): an empty queue turns into dream rounds until 06:00 (-Dream: now, -NoDream: never); a start
  on Monday from 17:00 or Tuesday before 20:00 runs the end-of-week build instead of the queue, until Tuesday 21:45 (-EndOfWeek / -NoEndOfWeek).
      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1 -Dream -KeepSessions -Headroom 10   # dream now, from a chat
  A dream round is 2 Opus dreamers at effort high, at most -DreamRounds (2) a night; a cut-off round is salvaged (dreamsalvage.ps1).
  Moonshots (2026-12-11), two steps: pitches first (6-8 XL ideas, one paragraph each), then a concept for a pitch Alex starred:
      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1 -MoonshotPitch -KeepSessions -Headroom 10
      (add -BigPitch for 2-3 bigger pitches at x-high; a night that dreams also pitches once after the dream rounds, -NoNightlyPitch skips it)
      powershell -ExecutionPolicy Bypass -File C:\Apps\scripts\overnight\run.ps1 -Moonshot [-DreamId <id>] -KeepSessions -Headroom 10
#>
param(
  [string]$Until = "07:00",
  [int]$WaitMinutes = 30,
  [int]$ItemHours = 3,
  [string]$Model = "sonnet",
  [string]$BigModel = "opus",
  [switch]$Once,
  [switch]$KeepSessions,
  [int]$Headroom = 0,
  [int]$StartMargin = 15,
  # Weekly line of its own (Alex, 2026-12-10: "go to 95 percent of weekly usage"): a running item stops at -WeekStop% weekly, a new one starts
  # only below -WeekStop minus -WeekMargin. 0 = the same lines as the 5-hour window (-Headroom / -StartMargin).
  [int]$WeekStop = 0,
  [int]$WeekMargin = 5,
  [string[]]$PauseTasks = @("AutoUpdate", "SmokeTest"),
  [string]$PromptFile = "",
  # Dream mode (2026-12-10): when the queue is empty, dream rounds (2 Opus dreamers at effort high, dream-prompt.md) until -DreamUntil,
  # at most -DreamRounds rounds a night (cut-off ones count). Alex, 2026-12-10: 5 dreamers at x-high filled the 5-hour window in 6-12 minutes,
  # twice, and left nothing. -Dream skips the queue and dreams now; -NoDream never dreams.
  [switch]$Dream,
  [switch]$NoDream,
  [string]$DreamUntil = "06:00",
  [int]$DreamRounds = 2,
  # End-of-week build (2026-12-10): started Monday from 17:00 or Tuesday before 20:00, the runner builds ONE starred dream (eow-prompt.md)
  # instead of the queue, until Tuesday 21:45 (Alex's weekly reset is Tuesday 22:00). -EndOfWeek forces it now (a bonus build; give -Until
  # as "yyyy-MM-dd HH:mm" to stop earlier), -NoEndOfWeek works the queue as usual.
  [switch]$EndOfWeek,
  [switch]$NoEndOfWeek,
  [string]$EffortDream = "high",
  # Moonshots (Alex, 2026-12-11: "sky is the limit, within my current infrastructure"; "I don't want to spend tokens on developing a concept I
  # don't like"). Manual only, two steps: -MoonshotPitch = one short run, 6-8 one-paragraph XL pitches (moonshot-pitch-prompt.md); Alex stars
  # some. -Moonshot = ONE Opus agent develops the newest starred pitch (or -DreamId <id>) into a concept: research, design, phases, PLAN.md, at
  # most a static mock-up, no building (moonshot-prompt.md). Never a pitch marked Skip.
  [switch]$MoonshotPitch,
  # -BigPitch (Alex, 2026-12-13: "a bigger moonshot pitch, extra high Opus, 2 to 3 big ideas"): with -MoonshotPitch, 2-3 larger pitches at
  # -EffortMoonshot instead of 6-8 short ones at -EffortDream.
  [switch]$BigPitch,
  # -GiantPitch (Alex, 2026-12-13: "Go even bigger and use up all of the session"): 1-2 pitches a run, years-scale, researched deeply, at
  # -EffortMoonshot. -FillWindow repeats the pitch run (each a new <night>-m<N>.json) until the 5-hour usage reaches the start line or the weekly one.
  [switch]$GiantPitch,
  [switch]$FillWindow,
  # Nightly (Alex, 2026-12-13: "moonshot should run with dreams"): after the dream rounds, one normal pitch batch, once a night. -NoNightlyPitch skips it.
  [switch]$NoNightlyPitch,
  [switch]$Moonshot,
  [string]$DreamId = "",
  [string]$EffortMoonshot = "xhigh"
)
$ErrorActionPreference = "Stop"
$Root = "C:\Apps"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Queue = Join-Path $Root "docs\OVERNIGHT-QUEUE.md"
$LogDir = Join-Path $Root "logs\overnight"
New-Item -ItemType Directory -Force $LogDir | Out-Null
$Log = Join-Path $LogDir ((Get-Date -Format "yyyy-MM-dd") + ".log")

function Write-Log([string]$msg) {
  $line = (Get-Date -Format "yyyy-MM-dd HH:mm:ss") + "  " + $msg
  # Never fatal (2026-12-11): a leftover `tail -F` held the log locked, Add-Content threw under ErrorActionPreference Stop and the moonshot
  # runner died at its headroom stop instead of waiting for the reset. Retry a few times, then carry on without that line.
  for ($i = 0; $i -lt 5; $i++) {
    try { Add-Content -Path $Log -Value $line -Encoding UTF8 -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 400 }
  }
  Write-Host $line
}

function Find-Claude {
  if ($env:CLAUDE_EXE -and (Test-Path $env:CLAUDE_EXE)) { return $env:CLAUDE_EXE }
  $nvm = "C:\Users\Alex\AppData\Local\nvm"
  $vers = Get-ChildItem $nvm -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^v\d+\.\d+\.\d+$' } |
    Sort-Object { [version]($_.Name.Substring(1)) } -Descending
  foreach ($v in $vers) {
    $f = Join-Path $v.FullName "node_modules\@anthropic-ai\claude-code\bin\claude.exe"
    if (Test-Path $f) { return $f }
  }
  $c = Get-Command claude -ErrorAction SilentlyContinue
  if ($c) { return $c.Source }
  throw "claude.exe not found (set CLAUDE_EXE)."
}

function Get-StopTime {
  if ($Until -match '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$') { return [datetime]::ParseExact($Until, "yyyy-MM-dd HH:mm", $null) }
  $t = [datetime]::ParseExact($Until, "HH:mm", $null)
  $stop = (Get-Date).Date.Add($t.TimeOfDay)
  if ($stop -le (Get-Date).AddMinutes(5)) { $stop = $stop.AddDays(1) }   # 07:00 means tomorrow morning when started in the evening
  return $stop
}

function Stop-HeadlessChrome {
  # Leftover test browsers eat the memory the next item needs (see memory note heavy-checks-and-leftover-chrome).
  $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='chromium.exe' OR Name='headless_shell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '--headless' }
  foreach ($p in $procs) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop } catch {} }
  if ($procs) { Write-Log ("closed " + @($procs).Count + " leftover headless Chrome process(es)") }
}

# Kills a process and its children. taskkill writes to stderr when one child has already exited ("could not be terminated"); in
# Windows PowerShell 5.1, "2>&1" on a native command under $ErrorActionPreference = "Stop" makes that a terminating error, which
# crashed the whole runner on 2026-12-02 07:05 right after a headroom stop. So: errors off here, and a direct Kill() as backup.
function Stop-Tree([int]$procId) {
  $old = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { & taskkill.exe /T /F /PID $procId 2>$null | Out-Null } catch {} finally { $ErrorActionPreference = $old }
  try { $pr = Get-Process -Id $procId -ErrorAction Stop; $pr.Kill() } catch {}
}

function Test-Elevated {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Usage as last reported by Claude (stream-json "rate_limit_event": unifiedWindows.five_hour / seven_day, utilization 0..1).
$script:Usage = @{ five = $null; week = $null; fiveReset = $null; weekReset = $null; at = $null }
function Update-Usage($ev) {
  $w = $ev.rate_limit_info.unifiedWindows
  if (-not $w) { return }
  if ($w.five_hour) { $script:Usage.five = [math]::Round(100 * [double]$w.five_hour.utilization); $script:Usage.fiveReset = [DateTimeOffset]::FromUnixTimeSeconds([long]$w.five_hour.resetsAt).LocalDateTime }
  if ($w.seven_day) { $script:Usage.week = [math]::Round(100 * [double]$w.seven_day.utilization); $script:Usage.weekReset = [DateTimeOffset]::FromUnixTimeSeconds([long]$w.seven_day.resetsAt).LocalDateTime }
  $script:Usage.at = Get-Date
}
function Format-Usage { "5-hour $($script:Usage.five)% used, weekly $($script:Usage.week)% used" }

# Starts claude.exe with the prompt on stdin, streams its JSON lines. $onLine gets each parsed event and may return "kill".
function Start-Claude([string]$exe, [string]$cwd, [string]$model, [string]$prompt, [string]$rawFile, [int]$limitSec, [scriptblock]$onLine, [string]$effort = "") {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = "-p --output-format stream-json --verbose --model $model --dangerously-skip-permissions --settings `"$Here\settings.json`""
  if ($effort) { $psi.Arguments += " --effort $effort" }
  $psi.WorkingDirectory = $cwd
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.CreateNoWindow = $true
  $psi.EnvironmentVariables["MCP_CONNECTION_NONBLOCKING"] = "false"
  $p = [System.Diagnostics.Process]::Start($psi)
  $errTask = $p.StandardError.ReadToEndAsync()
  $p.StandardInput.Write($prompt)
  $p.StandardInput.Close()
  $deadline = (Get-Date).AddSeconds($limitSec)
  $result = $null; $why = $null
  $writer = New-Object IO.StreamWriter($rawFile, $false, [Text.Encoding]::UTF8)
  try {
    $read = $p.StandardOutput.ReadLineAsync()
    while ($true) {
      if ($read.Wait(5000)) {
        $line = $read.Result
        if ($null -eq $line) { break }
        $writer.WriteLine($line)
        $ev = $null; try { $ev = $line | ConvertFrom-Json } catch {}
        if ($ev) {
          if ($ev.type -eq "rate_limit_event") { Update-Usage $ev }
          if ($ev.type -eq "result") { $result = $ev }
          if ($onLine) { $w = & $onLine $ev; if ($w) { $why = $w; break } }
        }
        $read = $p.StandardOutput.ReadLineAsync()
      }
      if ((Get-Date) -gt $deadline) { $why = "timeout"; break }
    }
  } finally { $writer.Close() }
  if ($why) { Stop-Tree $p.Id; Start-Sleep -Seconds 2 }
  else { $p.WaitForExit() | Out-Null }
  $err = ""; try { if ($errTask.Wait(5000)) { $err = $errTask.Result } } catch {}
  if ($err) { Add-Content -Path $rawFile -Value ("--- stderr ---`n" + $err) -Encoding UTF8 }
  return @{ result = $result; err = $err; why = $why; exit = $(if ($why) { -1 } else { $p.ExitCode }) }
}

# A tiny run (haiku, empty folder) only to read the current usage before starting an item.
function Get-Usage([string]$exe) {
  $tmp = Join-Path $env:TEMP "overnight-probe"; New-Item -ItemType Directory -Force $tmp | Out-Null
  $raw = Join-Path $LogDir "usage-probe.jsonl"
  Start-Claude $exe $tmp "haiku" "Reply with the single word ok." $raw 120 $null | Out-Null
}

# One headless Claude run. Returns @{ kind = done|stopped|empty|limit|headroom|error|timeout; text = ... }
function Invoke-Item([string]$exe, [string]$prompt, [int]$n, [string]$useModel = $Model, [string]$effort = "", [int]$limitSec = 0) {
  $prompt = "Runner model: $useModel`n`n" + $prompt
  if ($limitSec -le 0) { $limitSec = $ItemHours * 3600 }
  $raw = Join-Path $LogDir ((Get-Date -Format "yyyy-MM-dd_HHmmss") + "_run$n.jsonl")
  $hard = 100 - $Headroom
  $hardWeek = if ($WeekStop -gt 0) { $WeekStop } else { $hard }
  $watch = {
    param($ev)
    if ($Headroom -gt 0 -and $ev.type -eq "rate_limit_event") {
      if (($script:Usage.five -ne $null -and $script:Usage.five -ge $hard) -or ($script:Usage.week -ne $null -and $script:Usage.week -ge $hardWeek)) { return "headroom" }
    }
    if (Test-Path $StopFile) { if (-not $script:StopSeen) { $script:StopSeen = $true; Write-Log "STOP file seen: this item finishes, then the runner stops" } }
    return $null
  }
  $r = Start-Claude $exe $Root $useModel $prompt $raw $limitSec $watch $effort
  if ($r.why -eq "timeout") { Write-Log "run $n hit its $([math]::Round($limitSec / 60)) min limit; process tree killed"; return @{ kind = "timeout"; text = "" } }
  if ($r.why -eq "headroom") {
    Write-Log "run $n stopped part-way to keep $Headroom% headroom ($(Format-Usage)); process tree killed"
    Save-LeftoverChanges "the runner stopped an item part-way to keep usage headroom"
    return @{ kind = "headroom"; text = "" }
  }
  $j = $r.result; $text = ""; $isErr = $false
  if ($j) {
    $text = [string]$j.result; $isErr = [bool]$j.is_error
    if ($j.total_cost_usd) { Write-Log ("run $n cost about `$" + [math]::Round($j.total_cost_usd, 2) + ", " + $j.num_turns + " turns; " + (Format-Usage)) }
  }
  $all = $text + "`n" + $r.err
  # 2026-12-02: the real message is "You've hit your 5-hour limit · resets 3:40am (America/Chicago)" (no "usage"), which the first pattern
  # missed, so three of them in a row stopped the night at 23:53. Match "hit your ... limit" in any wording.
  if ($all -match '(?i)(usage limit|hit your [^.\r\n]{0,40}limit|rate.?limit|limit reached|out of (extra )?usage)' -and ($isErr -or $r.exit -ne 0 -or $text.Length -lt 400)) { return @{ kind = "limit"; text = $all } }
  if ($text -match 'OVERNIGHT-RESULT:\s*(done|stopped|empty|needs-opus)') { return @{ kind = $Matches[1]; text = $text } }
  if ($text -match 'DREAM-RESULT:\s*(done|dry)') { return @{ kind = $Matches[1]; text = $text } }
  if ($text -match 'EOW-RESULT:\s*(continue|done)') { return @{ kind = $Matches[1]; text = $text } }
  return @{ kind = "error"; text = $all }
}

# Uncommitted changes left by a killed run or a closed session: keep them in a stash, never lose or build on them.
function Save-LeftoverChanges([string]$why) {
  Push-Location $Root
  try {
    $dirty = Get-LeftoverStatus $Root   # the queue file is not stashed (queuegit.ps1)
    if ($dirty) {
      $label = "overnight: " + $why + " " + (Get-Date -Format "yyyy-MM-dd HH:mm")
      Invoke-LeftoverStash $Root $label
      Write-Log "uncommitted changes saved as git stash '$label' (git stash list)"
      Add-Content -Path $Queue -Encoding UTF8 -Value "`n- $(Get-Date -Format 'yyyy-MM-dd HH:mm') runner: $why; uncommitted changes saved as git stash '$label'. The next run continues the item from its pushed branch; look at the stash with ``git stash show -p``."
      Save-QueueCommit $Root "Overnight runner: note about leftover changes" | Out-Null
    }
  } finally { Pop-Location }
}

# Before starting an item with -Headroom: are both windows below the "start" line? Returns $null (go), "wait" (sets $script:WaitUntil) or "stop".
function Test-Headroom([string]$exe) {
  if ($Headroom -le 0) { return $null }
  Get-Usage $exe
  if ($script:Usage.five -eq $null -and $script:Usage.week -eq $null) { Write-Log "could not read usage; going ahead"; return $null }
  $startLine = 100 - $Headroom - $StartMargin
  $weekStart = if ($WeekStop -gt 0) { $WeekStop - $WeekMargin } else { $startLine }
  $weekNote = if ($WeekStop -gt 0) { " (weekly: starts below $weekStart%, stops at $WeekStop%)" } else { "" }
  Write-Log ("usage before the next item: " + (Format-Usage) + "; a new item starts only below $startLine%, a running one stops at $(100 - $Headroom)%" + $weekNote)
  if ($script:Usage.week -ne $null -and $script:Usage.week -ge $weekStart) { Write-Log "weekly usage is at the headroom line: stopping (weekly resets $($script:Usage.weekReset))"; return "stop" }
  if ($script:Usage.five -ne $null -and $script:Usage.five -ge $startLine) {
    $script:WaitUntil = $(if ($script:Usage.fiveReset) { $script:Usage.fiveReset.AddMinutes(3) } else { (Get-Date).AddMinutes($WaitMinutes) })
    return "wait"
  }
  return $null
}

# Other Claude Code sessions must not work in C:\Apps during a run (queue rule). Closes:
#   - Remote Control chats: claude.exe with --sdk-url whose parent is the `remote-control` host (the host itself STAYS, so phone access works);
#   - terminal sessions: claude.exe with no --print / -p, not the desktop app (Electron, --type=), not the remote-control host.
# Leaves: the desktop app, the remote-control host, headless -p runs (AssistantRunner). Each is killed with its process tree.
function Close-OtherSessions {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" -ErrorAction SilentlyContinue)
  $hosts = @($all | Where-Object { $_.CommandLine -match '\sremote-control(\s|$)' } | ForEach-Object { $_.ProcessId })
  $targets = @($all | Where-Object {
    $c = [string]$_.CommandLine
    if ($c -match '--type=' -or $c -match '\sremote-control(\s|$)') { return $false }
    if ($c -match '\\WindowsApps\\Claude_' -or [string]$_.ExecutablePath -match '\\WindowsApps\\') { return $false }   # the desktop app's main process
    if ($c -match '--sdk-url') { return ($hosts -contains $_.ParentProcessId) }
    return -not ($c -match '(\s|^)(-p|--print)(\s|$)')
  })
  if (-not $targets.Count) { Write-Log "no other Claude sessions open"; return }
  Write-Log ("closing " + $targets.Count + " other Claude session(s) in 15 s (Ctrl+C to cancel, or start with -KeepSessions): " + (($targets | ForEach-Object { $_.ProcessId }) -join ", "))
  Start-Sleep -Seconds 15
  foreach ($t in $targets) { Stop-Tree $t.ProcessId }
  Start-Sleep -Seconds 3
  Save-LeftoverChanges "a closed session left uncommitted changes"
}

# Scheduled tasks that get in the way of a run (2026-12-01): AutoUpdate (02:30) can upgrade Git mid-commit and restart services; SmokeTest (03:40)
# boots every Node app at once while the runner runs its own smoke test and headless Chrome (low memory hung a test on 2026-11-27). Paused for
# the run, switched back on at the end (also on Ctrl+C). The list is written to a file first, so a window closed some other way is undone at
# the next start.
$PauseList = Join-Path $LogDir "paused-tasks.txt"
function Resume-PausedTasks {
  if (-not (Test-Path $PauseList)) { return }
  foreach ($t in (Get-Content $PauseList | Where-Object { $_.Trim() })) {
    try { Enable-ScheduledTask -TaskName $t -ErrorAction Stop | Out-Null; Write-Log "scheduled task '$t' switched back on" }
    catch { Write-Log "WARNING: could not switch scheduled task '$t' back on: $($_.Exception.Message)" }
  }
  Remove-Item $PauseList -Force
}
function Suspend-Tasks([string[]]$names) {
  $paused = @()
  foreach ($t in $names) {
    $task = Get-ScheduledTask -TaskName $t -ErrorAction SilentlyContinue
    if (-not $task -or $task.State -eq "Disabled") { continue }
    $paused += $t
    Set-Content -Path $PauseList -Value $paused -Encoding UTF8
    try { Disable-ScheduledTask -TaskName $t -ErrorAction Stop | Out-Null; Write-Log "scheduled task '$t' paused for the run" }
    catch { Write-Log "WARNING: could not pause scheduled task '$t': $($_.Exception.Message)" }
  }
}

# A usage-limit answer: sleeps until the reset named in the text ("resets 3:40am", +3 min) or -WaitMinutes. $false = the stop time comes first.
function Wait-Limit($r, [datetime]$stopAt) {
  $wake = (Get-Date).AddMinutes($WaitMinutes)
  if ($r.text -match '(?i)resets\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)') {
    $h = [int]$Matches[1] % 12; if ($Matches[3] -ieq 'pm') { $h += 12 }
    $m = if ($Matches[2]) { [int]$Matches[2] } else { 0 }
    $at = (Get-Date).Date.AddHours($h).AddMinutes($m + 3)
    if ($at -le (Get-Date)) { $at = $at.AddDays(1) }
    if ($at -gt (Get-Date) -and $at -lt (Get-Date).AddHours(6)) { $wake = $at }
  }
  if ($wake -ge $stopAt) { Write-Log "usage limit, and the stop time comes first: stopping"; return $false }
  Write-Log "usage limit: waiting until $($wake.ToString('HH:mm')) and trying again"
  Start-Sleep -Seconds ([int][Math]::Max(60, ($wake - (Get-Date)).TotalSeconds))
  return $true
}

# Dream rounds and the end-of-week build (2026-12-10): one fresh run after another until a final answer, the stop time, the STOP file or
# 3 failed runs in a row. $makePrompt builds each run's prompt (it may read the round number from disk). Returns the number of runs that ended well.
# $maxRuns > 0 caps the runs STARTED (cut-off ones count: each costs usage). $afterRun runs after every run (e.g. salvage a cut-off dream round).
function Invoke-Loop([string]$label, [scriptblock]$makePrompt, [string]$useModel, [string]$effort, [datetime]$stopAt, [string[]]$finalKinds, [string[]]$okKinds, [int]$maxRuns = 0, [scriptblock]$afterRun = $null) {
  $fails = 0; $good = 0; $started = 0
  while ((Get-Date) -lt $stopAt) {
    if ($script:StopSeen -or (Test-Path $StopFile)) { Write-Log "STOP file: stopping"; break }
    if ($maxRuns -gt 0 -and $started -ge $maxRuns) { Write-Log "$label`: $maxRuns run(s) done, the most for one start: stopping"; break }
    $gate = Test-Headroom $exe
    if ($gate -eq "stop") { break }
    if ($gate -eq "wait") {
      if ($script:WaitUntil -ge $stopAt) { Write-Log "5-hour usage is at the headroom line and it resets after the stop time: stopping"; break }
      Write-Log "5-hour usage is at the headroom line: waiting until $($script:WaitUntil.ToString('HH:mm'))"
      while ((Get-Date) -lt $script:WaitUntil -and -not (Test-Path $StopFile)) { Start-Sleep -Seconds 60 }
      continue
    }
    $left = [int]($stopAt - (Get-Date)).TotalSeconds
    if ($left -lt 900) { Write-Log "$label`: under 15 minutes left, not starting another run"; break }
    $script:RunNo++
    $n = $script:RunNo
    $started++
    Write-Log "$label run $n starting"
    try { $r = Invoke-Item $exe (& $makePrompt) $n $useModel $effort ([Math]::Min($ItemHours * 3600, $left)) }
    catch {
      Write-Log "$label run ${n}: runner script error: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
      $r = @{ kind = "error"; text = $_.Exception.Message }
    }
    Stop-HeadlessChrome
    if ($afterRun) { try { & $afterRun $r } catch { Write-Log "$label run ${n}: after-run step failed: $($_.Exception.Message)" } }
    $last = ($r.text -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 2) -join " | "
    Write-Log "$label run $n -> $($r.kind)  ($last)"
    if ($okKinds -contains $r.kind) { $good++; $fails = 0 }
    if ($finalKinds -contains $r.kind) { break }
    if ($r.kind -eq "limit") { if (Wait-Limit $r $stopAt) { continue } else { break } }
    if ($r.kind -eq "headroom") { continue }
    if ($okKinds -notcontains $r.kind) {
      $fails++
      if ($fails -ge 3) { Write-Log "$label`: 3 runs in a row ended without a result: stopping"; break }
      Start-Sleep -Seconds 60
    }
    if ($Once) { break }
  }
  return $good
}

$DreamsData = Join-Path $Root "Dreams\data"
# The night a dream round belongs to: before noon it is still last night.
function Get-NightDate { $d = Get-Date; if ($d.Hour -lt 12) { $d = $d.AddDays(-1) }; return $d.ToString("yyyy-MM-dd") }
function Get-NextAt([string]$hhmm) {
  $t = (Get-Date).Date.Add([datetime]::ParseExact($hhmm, "HH:mm", $null).TimeOfDay)
  if ($t -le (Get-Date)) { $t = $t.AddDays(1) }
  return $t
}
function Test-EowWindow { $d = Get-Date; return (($d.DayOfWeek -eq 'Monday' -and $d.Hour -ge 17) -or ($d.DayOfWeek -eq 'Tuesday' -and $d.Hour -lt 20)) }
function Get-EowStop {
  $d = (Get-Date).Date
  while ($d.DayOfWeek -ne 'Tuesday') { $d = $d.AddDays(1) }
  $t = $d.AddHours(21).AddMinutes(45)
  if ($t -le (Get-Date)) { $t = $t.AddDays(7) }
  return $t
}

function Invoke-Dreams([datetime]$stopAt) {
  $night = Get-NightDate
  $dir = Join-Path $DreamsData "nights"
  New-Item -ItemType Directory -Force $dir | Out-Null
  New-Item -ItemType Directory -Force (Join-Path $Root "_dream") | Out-Null
  $before = @(Get-ChildItem $dir -Filter "*.json" -ErrorAction SilentlyContinue).Count
  $protoRoot = Join-Path $Root "_dream"
  $already = @(Get-ChildItem $dir -Filter "$night-r*.json" -ErrorAction SilentlyContinue).Count
  $maxRounds = [Math]::Max(0, $DreamRounds - $already)
  if ($maxRounds -eq 0) { Write-Log "night $night already has $already dream round(s), the most is $DreamRounds`: no dreaming"; return }
  Write-Log "dreaming for night $night until $($stopAt.ToString('yyyy-MM-dd HH:mm')), at most $maxRounds round(s) (Opus, effort $EffortDream, 2 dreamers a round)"
  $make = {
    $script:DreamRound = @(Get-ChildItem $dir -Filter "$night-r*.json" -ErrorAction SilentlyContinue).Count + 1
    $lenses = Get-DreamLenses $dir
    $body = Get-Content (Join-Path $Here "dream-prompt.md") -Raw -Encoding UTF8
    "Night: $night`nRound: $($script:DreamRound)`nLenses: $($lenses -join ', ')`nStop by: $($stopAt.AddMinutes(-10).ToString('yyyy-MM-dd HH:mm'))`n`n" + $body
  }
  $salvage = {
    param($r)
    $saved = Save-DreamSalvage $dir $protoRoot $night $script:DreamRound
    if ($saved) { Write-Log "dream round $($script:DreamRound) was cut off ($($r.kind)): saved $saved dream(s) from the dreamers' own files" }
  }
  Invoke-Loop "dream" $make $BigModel $EffortDream $stopAt @("dry") @("done", "dry") $maxRounds $salvage | Out-Null
  $new = @(Get-ChildItem $dir -Filter "*.json" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last ([Math]::Max(0, @(Get-ChildItem $dir -Filter "*.json").Count - $before)))
  $count = 0; $protos = 0
  foreach ($f in $new) { try { $j = Get-Content $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json; $count += @($j.dreams).Count; $protos += @($j.dreams | Where-Object { $_.prototype }).Count } catch {} }
  Write-Log "dreaming finished: $($new.Count) round(s), $count dream(s), $protos with a prototype"
  if ($count -gt 0) {
    try {
      . (Join-Path $Root 'access\hubpush.ps1')
      $body = "$count new dream" + $(if ($count -eq 1) { "" } else { "s" }) + $(if ($protos) { ", $protos with a prototype" } else { "" })
      if (Send-HubPush -Title 'Dreams from last night' -Body $body -Link '/dreams/' -Tag 'dreams' -Source 'overnight' -Urgency normal) { Write-Log "dreams push sent: $body" }
    } catch { Write-Log "dreams push failed: $($_.Exception.Message)" }
  }
}

function Get-DreamVerdicts {
  try { return (Get-Content (Join-Path $DreamsData "verdicts.json") -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null }
}
function Get-Verdict($verdicts, [string]$id) {
  if ($verdicts -and $verdicts.PSObject.Properties[$id]) { return [string]$verdicts.$id.verdict } else { return "" }
}

# Moonshot pitches (Alex, 2026-12-11: "I don't want to spend tokens on developing a concept I don't like"): one short run writes 6-8 one-paragraph
# XL pitches to nights\<night>-m<N>.json; Alex stars the ones he wants on the Dreams page.
function Invoke-MoonshotPitch([datetime]$stopAt) {
  $night = Get-NightDate
  $dir = Join-Path $DreamsData "nights"
  New-Item -ItemType Directory -Force $dir | Out-Null
  $num = @(Get-ChildItem $dir -Filter "$night-m*.json" -ErrorAction SilentlyContinue).Count + 1
  $target = Join-Path $dir "$night-m$num.json"
  $effort = if ($BigPitch -or $GiantPitch) { $EffortMoonshot } else { $EffortDream }
  $pitchStop = (Get-Date).AddMinutes($(if ($GiantPitch) { 100 } elseif ($BigPitch) { 75 } else { 45 })); if ($pitchStop -gt $stopAt) { $pitchStop = $stopAt }
  Write-Log "moonshot pitches$(if ($GiantPitch) { ' (GIANT: 1-2)' } elseif ($BigPitch) { ' (BIG: 2-3)' }): $night-m$num until $($pitchStop.ToString('HH:mm')) (Opus, effort $effort)"
  $make = {
    $body = Get-Content (Join-Path $Here "moonshot-pitch-prompt.md") -Raw -Encoding UTF8
    $big = ""
    if ($GiantPitch) {
      $big = "GIANT PITCH MODE (Alex, 2026-12-13: 'Go even bigger'). This overrides the counts and lengths below: write only 1 or 2 pitches, " +
        "each bigger than ANY earlier moonshot, including the 'big' ones in the newest -m files (read them; Alex skipped a public Powder Peaks " +
        "edition and a kids' bank, and wants to grill 'Family HQ watches how it is used'). Years-scale: the defining project of Alex's next few " +
        "years, something that could outlive the house or reach far beyond the family, still built on the HQ PC with nothing to buy. Research " +
        "it properly (prior art, what exists, why it has not been done, the hardest technical risk and how to retire it). 'pitch' is 10-16 " +
        "sentences: the idea, a day in 2028 living with it, the hardest parts, why Alex and why now. 'firstStep' = what the first month gives him; " +
        "'plan' = 6-8 one-line phases; 'sources' = the links you checked. All other rules stand (HQ PC only, nothing to buy, never repeat or " +
        "vary any earlier pitch or dream, one file). Take up to 90 minutes.`n`n"
    } elseif ($BigPitch) {
      $big = "BIG PITCH MODE (Alex, 2026-12-13: 'Give me a bigger moonshot pitch'). This overrides the counts and lengths below: write only 2 or 3 " +
        "pitches, each BIGGER than a normal moonshot (months of building, a new pillar of family life or a thing Alex made that matters beyond " +
        "the house), and each worked out further: 'pitch' is 6-10 sentences (what it is, a day living with it, what makes it hard, why now), " +
        "'firstStep' says what the first month gives him, and 'plan' holds 4-6 one-line phases. A few web searches to check feasibility are " +
        "fine. All other rules stand (HQ PC only, nothing to buy, never repeat or vary any earlier pitch or dream, one file). Take up to 60 minutes.`n`n"
    }
    "Night: $night`nPitch file number: $num`nWrite to: $target`nStop by: $($pitchStop.AddMinutes(-5).ToString('yyyy-MM-dd HH:mm'))`n`n" + $big + $body
  }
  Invoke-Loop "moonshot pitch" $make $BigModel $effort $pitchStop @("done", "dry") @("done", "dry") 1 | Out-Null
  if (Test-Path $target) {
    try {
      $n = @((Get-Content $target -Raw -Encoding UTF8 | ConvertFrom-Json).dreams).Count
      Write-Log "moonshot pitches saved: $n"
      . (Join-Path $Root 'access\hubpush.ps1')
      if (Send-HubPush -Title 'Moonshot pitches' -Body "$n big ideas to star or skip" -Link '/dreams/' -Tag 'dreams-moonshot' -Source 'overnight' -Urgency normal) { Write-Log "moonshot pitches push sent" }
    } catch { Write-Log "moonshot pitch file unreadable: $($_.Exception.Message)" }
  } else { Write-Log "moonshot pitch run wrote no file" }
}

# Moonshot develop: ONE starred pitch (or -DreamId) becomes a full concept: plans\<id>.json + _dream\moonshots\<id>\PLAN.md. Never a pitch
# marked Skip; without -DreamId only a starred moonshot that has no finished plan yet (newest first). Re-running the same id continues it.
function Invoke-MoonshotDevelop([datetime]$stopAt) {
  $dir = Join-Path $DreamsData "nights"
  $plans = Join-Path $DreamsData "plans"
  New-Item -ItemType Directory -Force $plans | Out-Null
  $verdicts = Get-DreamVerdicts
  $pitches = @()
  foreach ($f in @(Get-ChildItem $dir -Filter "*-m*.json" -ErrorAction SilentlyContinue | Sort-Object Name -Descending)) {
    try { foreach ($d in @((Get-Content $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).dreams)) { if ($d.id) { $pitches += [pscustomobject]@{ id = [string]$d.id; title = [string]$d.title; file = $f.FullName } } } } catch {}
  }
  $pick = $null
  if ($DreamId) {
    $pick = $pitches | Where-Object { $_.id -eq $DreamId } | Select-Object -First 1
    if (-not $pick) { Write-Log "moonshot develop: no moonshot pitch with id $DreamId"; return }
  } else {
    $pick = $pitches | Where-Object {
      (Get-Verdict $verdicts $_.id) -eq "star" -and -not ((Test-Path (Join-Path $plans "$($_.id).json")) -and ((Get-Content (Join-Path $plans "$($_.id).json") -Raw -Encoding UTF8 | ConvertFrom-Json).status -eq "done"))
    } | Select-Object -First 1
    if (-not $pick) { Write-Log "moonshot develop: no starred moonshot pitch waiting for a plan (star one on the Dreams page, or give -DreamId)"; return }
  }
  if ((Get-Verdict $verdicts $pick.id) -eq "no") { Write-Log "moonshot develop: $($pick.id) is marked Skip on the Dreams page: not developing it"; return }
  $planFile = Join-Path $plans "$($pick.id).json"
  $folder = Join-Path $Root "_dream\moonshots\$($pick.id)"
  New-Item -ItemType Directory -Force $folder | Out-Null
  Write-Log "moonshot develop: $($pick.id) '$($pick.title)' until $($stopAt.ToString('yyyy-MM-dd HH:mm')) (Opus, effort $EffortMoonshot, one agent)"
  $make = {
    $body = Get-Content (Join-Path $Here "moonshot-prompt.md") -Raw -Encoding UTF8
    "Dream id: $($pick.id)`nPitch file: $($pick.file)`nPlan file: $planFile`nFolder: $folder`nStop by: $($stopAt.AddMinutes(-10).ToString('yyyy-MM-dd HH:mm'))`n`n" + $body
  }
  # One run; a run stopped for headroom or the usage limit gets one more go (it finds the plan file it saved early).
  Invoke-Loop "moonshot develop" $make $BigModel $EffortMoonshot $stopAt @("done", "dry") @("done", "dry") 2 | Out-Null
  if (Test-Path $planFile) {
    try {
      $st = (Get-Content $planFile -Raw -Encoding UTF8 | ConvertFrom-Json).status
      Write-Log "moonshot develop: plan for $($pick.id) is $st"
      . (Join-Path $Root 'access\hubpush.ps1')
      if (Send-HubPush -Title 'Moonshot plan' -Body "$($pick.title): $(if ($st -eq 'done') { 'the plan is ready' } else { 'part of the plan is written' })" -Link '/dreams/' -Tag 'dreams-moonshot' -Source 'overnight' -Urgency normal) { Write-Log "moonshot plan push sent" }
    } catch { Write-Log "moonshot plan file unreadable: $($_.Exception.Message)" }
  } else { Write-Log "moonshot develop wrote no plan file" }
}

function Invoke-EndOfWeek([datetime]$stopAt) {
  # One build per week: an automatic run uses Monday's date, so a runner restarted on Tuesday continues the same build.
  $d = (Get-Date).Date
  if (-not $EndOfWeek) { while ($d.DayOfWeek -ne 'Monday') { $d = $d.AddDays(-1) } }
  $buildDate = $d.ToString("yyyy-MM-dd")
  New-Item -ItemType Directory -Force (Join-Path $DreamsData "builds") | Out-Null
  New-Item -ItemType Directory -Force (Join-Path $Root "_eow") | Out-Null
  Write-Log "end-of-week build $buildDate until $($stopAt.ToString('yyyy-MM-dd HH:mm')) (Opus)"
  $make = {
    $body = Get-Content (Join-Path $Here "eow-prompt.md") -Raw -Encoding UTF8
    "Build date: $buildDate`nStop by: $($stopAt.AddMinutes(-15).ToString('yyyy-MM-dd HH:mm'))`n`n" + $body
  }
  Invoke-Loop "end-of-week" $make $BigModel "" $stopAt @("done") @("continue", "done") | Out-Null
  $report = Join-Path $DreamsData "builds\$buildDate.json"
  if (Test-Path $report) {
    try {
      $j = Get-Content $report -Raw -Encoding UTF8 | ConvertFrom-Json
      Write-Log "end-of-week build: '$($j.title)' is $($j.status), branch $($j.branch)"
      . (Join-Path $Root 'access\hubpush.ps1')
      Send-HubPush -Title 'End-of-week build' -Body "$($j.title): $($j.status). Have a look before you ship it." -Link '/dreams/#builds' -Tag 'dreams-eow' -Source 'overnight' -Urgency normal | Out-Null
    } catch { Write-Log "end-of-week report unreadable: $($_.Exception.Message)" }
  } else { Write-Log "end-of-week build wrote no report" }
}

# ---- main ----
# helpers first: Close-OtherSessions below already needs Get-LeftoverStatus (queuegit.ps1)
. (Join-Path $Here "summary.ps1")
. (Join-Path $Here "queuegit.ps1")
. (Join-Path $Here "dreamsalvage.ps1")
if (-not (Test-Path $Queue)) { throw "Queue file not found: $Queue" }
$StopFile = Join-Path $LogDir "STOP"
if (Test-Path $StopFile) { Remove-Item $StopFile -Force; Write-Log "removed an old STOP file" }
$script:StopSeen = $false
# An earlier runner's Claude run (its window closed or Ctrl+C) may still be working: never run two at once.
while (@(Get-CimInstance Win32_Process -Filter "Name='claude.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'overnight\\settings\.json' }).Count) {
  Write-Log "an earlier runner's Claude run is still working; waiting for it to finish (checks every minute)"
  Start-Sleep -Seconds 60
}
if (-not $KeepSessions) { Close-OtherSessions }
$exe = Find-Claude
if (-not $PromptFile) { $PromptFile = Join-Path $Here "prompt.md" }
$prompt = Get-Content $PromptFile -Raw -Encoding UTF8
$stop = Get-StopTime
$mode = "queue"
if ($MoonshotPitch) { $mode = "moonshot-pitch" }
elseif ($Moonshot -or $DreamId) { $mode = "moonshot" }
elseif ($Dream) { $mode = "dream" }
elseif ($EndOfWeek -or (-not $NoEndOfWeek -and (Test-EowWindow))) {
  $mode = "eow"
  if (-not $PSBoundParameters.ContainsKey('Until')) { $stop = Get-EowStop }
}
Write-Log "mode: $mode"
$queueEmpty = $false
$script:RunNo = 0
if (-not (Test-Elevated)) { Write-Log "WARNING: not elevated; elevated steps will fail and be left for Alex." }
Write-Log "overnight runner started; stop at $($stop.ToString('yyyy-MM-dd HH:mm')); claude = $exe; model = $Model ([opus] items: $BigModel); headroom = $Headroom%"

Resume-PausedTasks
if ($PauseTasks.Count) { Suspend-Tasks $PauseTasks }
$n = 0; $errors = 0; $nDone = 0; $nStopped = 0
$morningBefore = Get-MorningCount (Get-Content $Queue -Raw -Encoding UTF8)
try {
while ($mode -eq "queue" -and (Get-Date) -lt $stop) {
  if ($script:StopSeen -or (Test-Path $StopFile)) { Write-Log "STOP file: stopping"; break }
  $gate = Test-Headroom $exe
  if ($gate -eq "stop") { break }
  if ($gate -eq "wait") {
    if ($script:WaitUntil -ge $stop) { Write-Log "5-hour usage is at the headroom line and it resets after the stop time: stopping"; break }
    Write-Log "5-hour usage is at the headroom line: waiting until $($script:WaitUntil.ToString('HH:mm')) (its reset), then checking again"
    while ((Get-Date) -lt $script:WaitUntil -and -not (Test-Path $StopFile)) { Start-Sleep -Seconds 60 }
    continue
  }
  $n++
  Write-Log "run $n starting"
  # A script error inside one item counts as a failed run (3 in a row stop the night), never ends the runner on the spot.
  try {
    $r = Invoke-Item $exe $prompt $n
    if ($r.kind -eq "needs-opus") {
      Write-Log "run ${n}: the next item is tagged [opus]; starting it again on $BigModel"
      Stop-HeadlessChrome
      $r = Invoke-Item $exe $prompt $n $BigModel
    }
  } catch {
    Write-Log "run ${n}: runner script error: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))"
    Save-LeftoverChanges "a runner script error interrupted an item"
    $r = @{ kind = "error"; text = $_.Exception.Message }
  }
  Stop-HeadlessChrome
  $last = ($r.text -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 3) -join " | "
  Write-Log "run $n -> $($r.kind)  ($last)"
  if ($r.kind -eq "done") { $nDone++ } elseif ($r.kind -eq "stopped") { $nStopped++ }
  if ($r.kind -eq "empty") { Write-Log "queue is empty"; $queueEmpty = $true; break }
  if ($r.kind -eq "limit") {
    $wake = (Get-Date).AddMinutes($WaitMinutes)
    # "resets 3:40am": sleep until then (+3 min) instead of polling every 30 minutes.
    if ($r.text -match '(?i)resets\s+(\d{1,2})(?::(\d{2}))?\s*([ap]m)') {
      $h = [int]$Matches[1] % 12; if ($Matches[3] -ieq 'pm') { $h += 12 }
      $m = if ($Matches[2]) { [int]$Matches[2] } else { 0 }
      $at = (Get-Date).Date.AddHours($h).AddMinutes($m + 3)
      if ($at -le (Get-Date)) { $at = $at.AddDays(1) }
      if ($at -gt (Get-Date) -and $at -lt (Get-Date).AddHours(6)) { $wake = $at }
    }
    $WaitSeconds = [int][Math]::Max(60, ($wake - (Get-Date)).TotalSeconds)
    if ($wake -ge $stop) { Write-Log "usage limit, and the stop time comes first: stopping"; break }
    Write-Log "usage limit: waiting until $($wake.ToString('HH:mm')) and trying again"
    Start-Sleep -Seconds $WaitSeconds
    continue
  }
  if ($r.kind -eq "error" -or $r.kind -eq "timeout") {
    $errors++
    if ($errors -ge 3) { Write-Log "3 runs in a row ended without a result: stopping (see the raw JSON in $LogDir)"; break }
    if ($Once) { Write-Log "-Once: stopping after one attempt"; break }
    Start-Sleep -Seconds 60
    continue
  }
  if ($r.kind -eq "headroom") { continue }
  $errors = 0
  if ($script:StopSeen -or (Test-Path $StopFile)) { Write-Log "STOP file: stopping after this item"; break }
  if ($Once) { Write-Log "-Once: stopping after one item"; break }
}
$script:RunNo = $n
if ($mode -eq "eow") { Invoke-EndOfWeek $stop }
elseif ($mode -eq "moonshot-pitch") {
  while ($true) {
    Invoke-MoonshotPitch $stop
    if (-not $FillWindow -or (Get-Date) -ge $stop -or (Test-Path $StopFile) -or $script:StopSeen) { break }
    if ($Headroom -le 0) { Write-Log "-FillWindow needs -Headroom: one pitch run only"; break }
    $g = Test-Headroom $exe
    if ($g -eq "stop" -or $g -eq "wait") { Write-Log "-FillWindow: usage at the line, no more pitch runs"; break }
  }
}
elseif ($mode -eq "moonshot") { Invoke-MoonshotDevelop $stop }
elseif (($mode -eq "dream" -or $queueEmpty) -and -not $NoDream -and -not (Test-Path $StopFile)) {
  $dreamStop = Get-NextAt $DreamUntil
  if ($dreamStop -gt $stop) { $dreamStop = $stop }
  if ((Get-Date) -lt $dreamStop) { Invoke-Dreams $dreamStop } else { Write-Log "past $DreamUntil`: no dreaming" }
  # Then one moonshot pitch batch a night (Alex, 2026-12-13), unless this night already has one or a STOP came in.
  if (-not $NoNightlyPitch -and -not (Test-Path $StopFile) -and -not $script:StopSeen) {
    $mNight = Get-NightDate
    if (@(Get-ChildItem (Join-Path $DreamsData "nights") -Filter "$mNight-m*.json" -ErrorAction SilentlyContinue).Count) {
      Write-Log "night $mNight already has moonshot pitches: no nightly pitch"
    } elseif ((Get-Date) -lt $dreamStop) { Invoke-MoonshotPitch $dreamStop } else { Write-Log "past $DreamUntil`: no nightly moonshot pitch" }
  }
}
} finally {
  if (Test-Path $StopFile) { Remove-Item $StopFile -Force }
  Resume-PausedTasks
  # One morning-summary push to Alex (normal urgency: quiet hours hold it); nothing for an empty run. Never lets a push problem hide the end.
  try {
    $need = [math]::Max(0, (Get-MorningCount (Get-Content $Queue -Raw -Encoding UTF8)) - $morningBefore)
    $sent = Send-MorningSummary $nDone $nStopped $need
    if ($sent) { Write-Log "morning summary push sent: $sent" } else { Write-Log "no morning summary push ($nDone done, $nStopped stopped)" }
  } catch { Write-Log "morning summary push failed: $($_.Exception.Message)" }
  try { if (Save-QueueCommit $Root "Overnight run: queue file edits") { Write-Log "queue file edits committed" } } catch { Write-Log "queue commit failed: $($_.Exception.Message)" }
  Write-Log "overnight runner finished"
}
