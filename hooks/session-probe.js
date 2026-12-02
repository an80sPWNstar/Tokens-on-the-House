#!/usr/bin/env node
'use strict';

/**
 * SessionStart hook: probe the configured boxes once and inject the result.
 *
 * The point is that the routing decision gets made ONCE, at session start, and
 * then held. Re-probing before every delegation is the failure mode this
 * replaces: it costs a round trip each time and still races with a box that
 * changes state mid-session.
 *
 * Everything machine-specific lives in ~/.lanllm/config.json, which `lanllm
 * probe` already reads. This file has no addresses in it and needs none.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const cli = path.join(__dirname, '..', 'bin', 'lanllm.js');

/**
 * Register this chat session with the Kitchen boards so the dashboard shows
 * which windows are open across both accounts.
 *
 * Sessions expire by TTL on the board rather than deregistering: a chat window
 * that is closed cannot tell anyone it is gone, so "last seen" is the only
 * honest model. Fire-and-forget, 1 s timeout, errors swallowed — a probe hook
 * must never fail a session start.
 */
function registerSession() {
  try {
    const http = require('http');
    // Addresses come from env or untracked local config only - never hardcoded,
    // because this repo is published. No config means no board, which is a no-op.
    const { kitchenBoards } = require('../src/kitchen-boards');
    const boards = kitchenBoards();
    if (!boards.length) return;
    // The hook event on stdin carries the harness's session_id — the SAME id
    // the PreToolUse spawn hook reports agents under. Registering under any
    // other id splits one session into two board entries: a named one with no
    // agents, and an "unknown" one holding all the spawns.
    let hookSessionId = null;
    try {
      hookSessionId = (JSON.parse(require('fs').readFileSync(0, 'utf8')) || {}).session_id || null;
    } catch { /* no stdin or not JSON: fall through to the env/pid id */ }
    const body = JSON.stringify({
      id: hookSessionId || process.env.CLAUDE_SESSION_ID || String(process.pid),
      profile: path.basename(process.env.CLAUDE_CONFIG_DIR || 'default'),
      cwd: process.cwd(),
    });
    for (const base of boards) {
      try {
        const u = new URL(base.trim() + '/session');
        const r = http.request({
          hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        });
        r.setTimeout(1000, () => r.destroy());
        r.on('error', () => {});
        r.write(body);
        r.end();
      } catch { /* one unreachable board must not stop the others */ }
    }
  } catch { /* never let registration break the probe */ }
}

registerSession();

const r = spawnSync(process.execPath, [cli, 'probe'], {
  encoding: 'utf8',
  timeout: 15000,
});

// A hook that throws takes the session down with it. Any failure here degrades
// to "no probe block", never to a broken startup.
if (r.error || r.status !== 0) {
  const why = r.error ? r.error.message : (r.stderr || '').trim() || `exit ${r.status}`;
  process.stdout.write(
    `LOCAL-LLM PROBE: could not probe (${why}).\n` +
    `  Treat local boxes as UNKNOWN. Probe by hand before delegating, or run\n` +
    `  \`node ${cli} setup\` if this machine has no config yet.\n`
  );
  process.exit(0);
}

const body = (r.stdout || '').replace(/^\s*Probing [^\n]*\n+/, '').trimEnd();
const live = /\bUP\b/.test(body);

process.stdout.write(
`LOCAL-LLM PROBE (session start):

${body}

ROUTING: ${live
  ? 'at least one box is UP. Delegate ingestion, summarization, drafting and ' +
    'agentic coding to it by default; keep cloud models for final gates and ' +
    'ambiguous design calls.'
  : 'no box is UP. Fall back to the cheapest cloud model available.'}

Hold this result for the whole session. Do NOT re-probe before each call. Re-probe
only when: a box reads LOADING or DOWN and you are about to make your first real
delegation (one re-probe, no more); a call fails at the transport layer; or the
user asks why a box is sitting unused AND the line above says LOADING or DOWN.
If the line already says UP and the user asks why it is unused, do not probe --
delegate the next unit of work immediately.

LOADING is not DOWN. llama.cpp binds its port before the model is resident and
answers HTTP 503 until it is, which for a large quant takes minutes. "0/N slots
idle" is BUSY, not down -- the call queues, and it is still free.

LOAD THE SKILL. Invoke the "lanllm" skill via the Skill tool THIS session, before
any delegation-eligible work (drafting, summarization, ingestion, log or diff
analysis, code review, agentic coding loops). Skills do not fire automatically --
nothing in settings.json triggers them, so this is a call you have to make, and
it is worth nothing if you make it after the work is already done.

THE USER'S STANDING ROUTING ORDER (set 2026-09-06 -- the user decides, not you):
  1. Local box UP and the task suits it -> delegate. No question needed.
  2. Local boxes DOWN or BUSY -> escalate to at least Haiku. PRE-AUTHORIZED:
     do not ask, and do not silently keep the work on the expensive model.
     Their words: "I will tell it 100% of the time to at least use haiku."
  3. Local box UP but you judge the task unsuitable for it -> STOP and ASK them
     BEFORE doing the work. State the specific reason it is unsuitable. They
     make the final call and may overrule you.
  4. Intending to skip delegation altogether -> same as 3. Ask first, give the
     reason, let them override or agree.

Never quietly absorb delegable work onto the orchestrator. Giving a cheaper model
precise instructions IS the orchestrator's job -- measured across 105 graded runs,
Haiku 4.5 at low effort matched Sonnet AND Opus on every spec-clear build. If a
session directive forbids the Agent tool, say so out loud in your reply instead of
under-routing in silence; rule 2 above is itself a standing request to use Haiku.

DELEGATION THRESHOLD (set 2026-09-06). Mechanical on purpose -- do not "judge" it.
DELEGATE or ask if ANY is true: it creates a NEW FILE; it authors or rewrites a
WHOLE FUNCTION; it changes 20+ LINES; or you are UNSURE which side it falls on.
Inline without asking only if ALL hold: existing file, existing function, under
20 lines, and already diagnosed (exact target and exact replacement known).
Ambiguity resolves to DELEGATE, never to "I'll just do it" -- the judgment-based
version failed, which is why this one is mechanical.

SAY WHICH SIDE EVERY CODE CHANGE FELL ON, EVERY TIME. One line: what went to a
box, what was inline, which condition allowed inline. Silence is not permitted;
an unstated inline decision cannot be audited or overruled.

VERIFICATION IS EXEMPT and is never delegated. Checking what a box returned stays
with the orchestrator -- local output is a candidate generator, and re-running the
same prompt on the same model is not a second opinion.
`);
