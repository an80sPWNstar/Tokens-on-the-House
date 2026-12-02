#!/usr/bin/env node
'use strict';

/**
 * Claude Code PreToolUse hook for the Agent/Task tool.
 *
 * Register in settings.json (lanllm setup prints this):
 *
 *   { "hooks": { "PreToolUse": [ { "matcher": "Agent|Task",
 *       "hooks": [ { "type": "command", "command": "node <repo>/bin/lanllm-hook.js" } ] } ] } }
 *
 * FAIL-OPEN, always. A bug here must degrade to "the hook did nothing", never
 * to "nobody can spawn a subagent". A stranger installed this to be nudged,
 * not to have their Agent tool taken hostage by an exception.
 */

const fs = require('fs');

/**
 * Tell the Orchestrator's Kitchen boards that a subagent was spawned, so the
 * dashboard can show who is doing what across profiles and chat windows.
 *
 * Fire-and-forget by construction: no await, 1 s timeout, every error swallowed.
 * This hook is fail-open, and visibility is never worth blocking a spawn for.
 */
const { kitchenBoards } = require('../src/kitchen-boards');

function notifyKitchen(input) {
  try {
    const http = require('http');
    // Addresses come from the environment or the untracked local config only.
    // This repo is published, so a LAN address must never be hardcoded here;
    // no config simply means no board to notify, which is a no-op.
    const boards = kitchenBoards();
    if (!boards.length) return;
    const ti = input.tool_input || {};
    const post = (route, obj) => {
      const body = JSON.stringify(obj);
      for (const base of boards) {
        try {
          const u = new URL(base.trim() + route);
          const r = http.request({
            hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
          });
          r.setTimeout(1000, () => r.destroy());
          r.on('error', () => {});
          r.write(body);
          r.end();
        } catch { /* one bad board must not stop the others */ }
      }
    };
    // Re-register the session with every spawn, not only at SessionStart: a
    // board restart wipes its in-memory roster, and a session known only from
    // its /agent posts would render as profile "unknown" forever.
    post('/session', {
      id: input.session_id || 'unknown',
      profile: require('path').basename(process.env.CLAUDE_CONFIG_DIR || 'default'),
      cwd: input.cwd || process.cwd(),
    });
    post('/agent', {
      sessionId: input.session_id || 'unknown',
      agentType: ti.subagent_type || input.tool_name || 'agent',
      description: ti.description || '',
      model: ti.model || '',
    });
  } catch { /* never let telemetry break a spawn */ }
}

async function main() {
  let input = {};
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return; // unreadable stdin — not our call to block
  }

  const { SUBAGENT_TOOL, decideHook, toHookOutput } = require('../src/hook');
  if (!SUBAGENT_TOOL.test(input.tool_name || '')) return;

  // Record the spawn before any strictness/waiver logic can return early:
  // the board should show every subagent, not only the ones lanllm challenges.
  notifyKitchen(input);

  const { loadConfig } = require('../src/config');
  const config = loadConfig();
  // Nothing configured means nothing to challenge with — a fresh install must
  // not nag before setup has ever run.
  if (config.strictness === 'off' || !config.servers.length) return;

  // The CLI writes waivers under LANLLM_SESSION (or "shared"); Claude Code
  // hands the hook its own session_id on stdin. Check every identity this
  // session might have written under — a waiver missed on a naming mismatch
  // makes the hook exactly the obstacle the gate forbids.
  const { activeWaiver } = require('../src/waiver');
  const { sessionId } = require('../src/jobs');
  const candidates = [...new Set([input.session_id, sessionId(), 'shared'].filter(Boolean))];
  let waiver = null;
  for (const session of candidates) {
    waiver = activeWaiver({ session });
    if (waiver) break;
  }

  const { probeAllCached } = require('../src/probe');
  const probes = waiver ? [] : await probeAllCached(config);

  const decision = decideHook(input, config, { probes, waiver });

  if (decision.recordPaid) {
    const { recordPaid } = require('../src/jobs');
    recordPaid({ promptTokens: decision.promptTokens || 0 });
  }

  const out = toHookOutput(decision);
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

main().catch((err) => {
  // Fail-open: report on stderr for debugging, let the call through.
  console.error(`[lanllm-hook] error (allowing the call): ${err.message}`);
  process.exitCode = 0;
});
