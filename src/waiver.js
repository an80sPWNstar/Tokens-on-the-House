'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { sessionId } = require('./jobs');

/**
 * Waivers: a recorded reason why the current task is unfit for local.
 *
 * The hook passes a paid subagent when either strictness allows it or a
 * fresh waiver exists. The waiver is the "and the skill recorded a reason"
 * half of that rule — `lanllm unfit "prompt is 40k tokens"` writes one, and
 * for a while the hook stops challenging.
 *
 * Time-limited rather than consume-once: a task that fans out five paid
 * subagents has one reason, not five, and a hook that demands five
 * incantations fails the phase gate ("runs at deny without becoming an
 * obstacle"). Session-scoped like job records, and for the same reason.
 */

const WAIVERS_DIR = path.join(os.homedir(), '.lanllm', 'waivers');
const DEFAULT_TTL_MS = 10 * 60 * 1000;

function waiverPath(session = sessionId()) {
  return path.join(WAIVERS_DIR, `${session.replace(/[^\w.-]/g, '_')}.json`);
}

function recordUnfit(reason, { session = sessionId(), ttlMs = DEFAULT_TTL_MS } = {}) {
  const text = String(reason || '').trim();
  if (!text) throw new Error('a waiver needs a reason — that is the whole point of it');
  const waiver = { reason: text, at: Date.now(), expiresAt: Date.now() + ttlMs, session };
  fs.mkdirSync(WAIVERS_DIR, { recursive: true });
  const file = waiverPath(session);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(waiver, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return waiver;
}

/** The current waiver, or null. Expired waivers are treated as absent. */
function activeWaiver({ session = sessionId() } = {}) {
  try {
    const w = JSON.parse(fs.readFileSync(waiverPath(session), 'utf8'));
    if (w.expiresAt && w.expiresAt > Date.now()) return w;
  } catch {
    // no waiver file, or a truncated one — both mean "no waiver"
  }
  return null;
}

function clearWaiver({ session = sessionId() } = {}) {
  try {
    fs.unlinkSync(waiverPath(session));
    return true;
  } catch {
    return false;
  }
}

module.exports = { recordUnfit, activeWaiver, clearWaiver, WAIVERS_DIR, DEFAULT_TTL_MS };
