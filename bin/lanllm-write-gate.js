#!/usr/bin/env node
'use strict';

/**
 * Claude Code PreToolUse hook for the file-authoring tools.
 *
 * Register in settings.json:
 *
 *   { "hooks": { "PreToolUse": [ { "matcher": "Write|Edit|NotebookEdit",
 *       "hooks": [ { "type": "command", "command": "node <repo>/bin/lanllm-write-gate.js" } ] } ] } }
 *
 * FAIL-OPEN, always. A bug here must degrade to "the hook did nothing", never
 * to "nobody can edit a file". A gate that can wedge the editor is worse than
 * the routing mistake it exists to catch.
 */

const fs = require('fs');

async function main() {
  const raw = fs.readFileSync(0, 'utf8') || '{}';
  let input;
  try {
    input = JSON.parse(raw);
  } catch (e) {
    return;
  }

  const { WRITE_TOOLS, decideWriteGate } = require('../src/write-gate');
  if (!WRITE_TOOLS.test(input.tool_name || '')) return;

  const { loadConfig } = require('../src/config');
  const config = loadConfig();
  if (config.strictness === 'off' || !config.servers.length) return;

  const ti = input.tool_input || {};
  const targetPath = ti.file_path || ti.notebook_path;
  let fileExists = null;
  if (targetPath) {
    try {
      fileExists = fs.existsSync(targetPath);
    } catch (e) {
      fileExists = null;
    }
  }

  const { activeWaiver } = require('../src/waiver');
  const { sessionId } = require('../src/jobs');
  const candidates = [...new Set([input.session_id, sessionId(), 'shared'].filter(Boolean))];
  let waiver = null;
  for (const candidate of candidates) {
    const w = activeWaiver({ session: candidate });
    if (w) {
      waiver = w;
      break;
    }
  }

  const { probeAllCached } = require('../src/probe');
  const probes = waiver ? [] : await probeAllCached(config);

  const decision = decideWriteGate(input, config, { probes, waiver, fileExists });

  const { toHookOutput } = require('../src/hook');
  const out = toHookOutput(decision);
  if (out) process.stdout.write(JSON.stringify(out) + '\n');
}

main().catch((err) => {
  // Fail-open: report on stderr for debugging, let the call through.
  console.error(`[lanllm-write-gate] error (allowing the call): ${err.message}`);
  process.exitCode = 0;
});
