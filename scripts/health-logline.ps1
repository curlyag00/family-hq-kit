# health-logline.ps1 - dot-sourced by health-collect.ps1 (OPS-15, 2026-11-04). Pure helpers, no side effects.

# One log line made safe to show on the Tech page: emails, long token-looking strings and key=value secrets removed, one line, <= 140 chars.
function Format-LogLine([string]$Line, [int]$Max = 140) {
    if (-not $Line) { return '' }
    $t = $Line -replace '\x1b\[[0-9;]*m', ''                                   # colour codes
    $t = $t -replace '[\r\n\t]+', ' '
    $t = $t -replace '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[email]'
    $t = $t -replace '(?i)\b(token|key|secret|password|passwd|pwd|authorization|bearer|sig|signature)(["'']?\s*[:=]\s*|\s+)["'']?[^\s&"'']{4,}', '$1=[hidden]'
    $t = $t -replace '[A-Za-z0-9+/_=-]{24,}', '[hidden]'                         # long hex / base64 / JWT-ish runs
    $t = ($t -replace '\s{2,}', ' ').Trim()
    if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max - 1) + [string][char]0x2026 }
    return $t
}

# The last non-empty line of the last ~4 KB of a log file, sanitised; $null when the file is missing, empty or older than $MaxAgeDays.
function Get-LastLogLine([string]$Path, [int]$MaxAgeDays = 14) {
    try {
        if (-not $Path -or -not (Test-Path -LiteralPath $Path)) { return $null }
        $fi = Get-Item -LiteralPath $Path -ErrorAction Stop
        if ($fi.Length -le 0 -or ((Get-Date) - $fi.LastWriteTime).TotalDays -gt $MaxAgeDays) { return $null }
        $fs = [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')
        try {
            $n = [int][Math]::Min(4096, $fs.Length); [void]$fs.Seek(-$n, 'End')
            $buf = New-Object byte[] $n; [void]$fs.Read($buf, 0, $n)
        } finally { $fs.Dispose() }
        $text = [System.Text.Encoding]::UTF8.GetString($buf)
        $last = ($text -split "`r?`n" | Where-Object { $_.Trim() } | Select-Object -Last 1)
        if (-not $last) { return $null }
        $clean = Format-LogLine $last
        if (-not $clean) { return $null }
        return [pscustomobject]@{ text = $clean; at = $fi.LastWriteTime.ToString('o') }
    } catch { return $null }
}
