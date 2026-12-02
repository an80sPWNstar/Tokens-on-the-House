# SessionStart hook: probe the two LAN llama.cpp boxes once per session.
# stdout is injected into Claude's context; keep it short and unambiguous.
#
# WHY THIS WAS REWRITTEN (2026-07-31): the old version treated ANY failure of
# Invoke-RestMethod as "DOWN". llama.cpp binds its port immediately but answers
# HTTP 503 until the model is resident, and a 27B Q8_0 takes minutes to load.
# Measured that day: llama-server started 10:13:35, this hook ran 10:14:01, and
# reported .100 DOWN. The box was fine -- it was 26 seconds into loading. The
# instruction to hold the probe result for the session then wasted a free box
# for the rest of it. A refused connection and a 503 are completely different
# states and must be reported differently.
#
# Verified under PowerShell 5.1: a 503 throws WebException WITH
# $_.Exception.Response (StatusCode 503); a refused port throws WebException
# with NO Response object. That is the discriminator.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'

# Windows PowerShell 5.1 ONLY. No ternary operator, no null-coalescing, no
# -SkipHttpErrorCheck, no ForEach-Object -Parallel. Assigning from `if` is fine.

# Takes a base URL rather than an IP so the branches can be tested against a
# local stand-in server.
# Returns a pscustomobject: @{ state; model; idle; total; text }
# state is one of 'up', 'loading', 'busy', 'down'.
#   'up'      = HTTP 200 from /v1/models, model resident, at least one free slot
#   'loading' = the server answered with an HTTP error status (503 while the
#               model loads, or any other 5xx) -- it is running, not ready
#   'busy'    = answered 200 but every slot is processing
#   'down'    = no HTTP response at all: connection refused, no route, or timeout
function Probe($base) {
    $r = [pscustomobject]@{ state = 'down'; model = ''; idle = -1; total = -1; text = 'DOWN' }

    try {
        $m = Invoke-RestMethod -Uri "$base/v1/models" -TimeoutSec 4 -ErrorAction Stop
        $r.state = 'up'
    }
    catch {
        $response = $_.Exception.Response
        if ($response) {
            $code = [int]$response.StatusCode
            $r.state = 'loading'
            if ($code -ge 500) {
                $r.text = "LOADING (HTTP $code, model not resident yet)"
            }
            else {
                $r.text = "REACHABLE (HTTP $code from /v1/models -- unexpected, but the server answered)"
            }
            return $r
        }
        else {
            $msg = $_.Exception.Message
            if ($msg.Length -gt 90) { $msg = $msg.Substring(0, 87) + "..." }
            $r.text = "DOWN (no HTTP response: $msg)"
            return $r
        }
    }

    $first = $m.data | Select-Object -First 1
    if ($first -and $first.id) { $r.model = Split-Path -Leaf $first.id } else { $r.model = 'unknown' }

    try {
        $slots = Invoke-RestMethod -Uri "$base/slots" -TimeoutSec 4 -ErrorAction Stop
        $r.total = @($slots).Count
        $r.idle = @($slots | Where-Object { $_.is_processing -ne $true }).Count
    }
    catch {
        # A missing or disabled /slots endpoint must not downgrade the box; an
        # unknown slot count still means usable.
    }

    if ($r.total -eq -1) {
        $r.text = "UP ($($r.model), slot info unavailable)"
    }
    else {
        $r.text = "UP ($($r.model), $($r.idle)/$($r.total) slots idle)"
        if ($r.idle -eq 0) {
            $r.text = $r.text + ", BUSY"
            $r.state = 'busy'
        }
    }

    return $r
}

$hostA = 'box.lan'
$hostB = 'box.lan'
if ($env:LOCAL_LLM_PROBE_A) { $hostA = $env:LOCAL_LLM_PROBE_A }
if ($env:LOCAL_LLM_PROBE_B) { $hostB = $env:LOCAL_LLM_PROBE_B }
if ($hostA -notlike 'http*') { $hostA = "http://${hostA}:8080" }
if ($hostB -notlike 'http*') { $hostB = "http://${hostB}:8080" }

$a = Probe $hostA
$b = Probe $hostB

# A box is usable right now only in state 'up'. 'loading' must never be reported
# as down: it will be usable within minutes, and it does not stop the OTHER box
# from being used immediately.
$aFree = $a.state -eq 'up'
$bFree = $b.state -eq 'up'
$stamp = (Get-Date).ToString('HH:mm:ss')

Write-Output "LOCAL-LLM PROBE (session start ${stamp}):"
Write-Output "  .100 / rtx   (1 slot) = $($a.text)"
Write-Output "  .70  / tesla (1 slot) = $($b.text)"

# ROUTING always describes what is usable RIGHT NOW. A loading box is reported
# separately, so it can never suppress advice about the box that is ready.
if ($aFree -and $bFree) {
    Write-Output "  ROUTING: both usable, 1 slot each -- max 2 parallel calls, one per box. Pick by MODEL not by box (see ~/.claude/standards/local-model-routing.md); the model each box serves is in its status line above."
} elseif ($aFree) {
    $why = if ($b.state -eq 'busy') { 'busy' } elseif ($b.state -eq 'loading') { 'still loading' } else { 'down' }
    Write-Output "  ROUTING: .100 only, 1 concurrent call (.70 is $why). Queue extra work instead of parallelizing."
} elseif ($bFree) {
    $why = if ($a.state -eq 'busy') { 'busy' } elseif ($a.state -eq 'loading') { 'still loading' } else { 'down' }
    Write-Output "  ROUTING: .70 only (.100 is $why). Slow: ~10-17 tok/s decode - keep inputs small, run calls in background."
} elseif ($a.state -eq 'busy' -or $b.state -eq 'busy') {
    Write-Output "  ROUTING: up but all slots busy. A call will queue behind existing work; prefer Haiku subagents for anything time-sensitive."
} elseif ($a.state -eq 'loading' -or $b.state -eq 'loading') {
    Write-Output "  ROUTING: nothing ready YET, but a box is loading and will be. Re-probe before the first delegation rather than falling back to cloud on the strength of this line."
} else {
    Write-Output "  ROUTING: both boxes down -> Haiku subagents, then Opus. Do not attempt local calls."
}

# The whole point of the rewrite: name the loading boxes explicitly, so a held
# result can never be mistaken for a permanent one.
$loadingList = @()
if ($a.state -eq 'loading') { $loadingList += ".100" }
if ($b.state -eq 'loading') { $loadingList += ".70" }
if ($loadingList.Count -gt 0) {
    $which = $loadingList -join ' and '
    Write-Output "  LOADING NOW: $which answered but had no model resident at ${stamp}. This is a MINUTES-long state, not a failure. Re-probe (/v1/models then /slots) before your first delegation; do not hold this as down."
}

Write-Output "  Hold this result for the whole session; do not re-probe per call. Exceptions: a box shown down or loading is worth ONE re-probe before the first real delegation, a transport failure mid-session, or the user asking why a box is unused AND the held line for that box says LOADING or DOWN. If he asks why a box is unused and the line already says UP, do NOT probe -- delegate the next unit of work immediately, then name the routing error."
