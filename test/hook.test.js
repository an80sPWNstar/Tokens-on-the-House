'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Environment first, requires second — jobs.js, waiver.js and probe.js all
// resolve ~/.lanllm paths at module load. The hook and the wizard write to the
// same places the QA harness once polluted; same trap, same defense.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-hook-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'hook-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');
const { execFile } = require('child_process');

const { startStub } = require('./stub-server');
const { decideHook, toHookOutput } = require('../src/hook');
const { recordUnfit, activeWaiver, clearWaiver } = require('../src/waiver');
const { probeAllCached, probeAll, clearCache, PROBE_CACHE_PATH } = require('../src/probe');
const { normalizeServer, DEFAULTS } = require('../src/config');
const { readTally } = require('../src/jobs');

function config(overrides = {}) {
  return { ...DEFAULTS, servers: [], sources: [], configured: true, ...overrides };
}

/** A live-looking probe result, as selectServer consumes it. */
function liveProbe(over = {}) {
  return {
    name: 'box1',
    url: 'http://127.0.0.1:9',
    alive: true,
    backend: 'llamacpp',
    caps: { model: 'stub', contextPerRequest: 4096, vision: false },
    load: { score: 0, busy: 0, capacity: 2 },
    ...over,
  };
}

const agentCall = (prompt = 'do something') => ({
  tool_name: 'Agent',
  tool_input: { prompt },
  session_id: 'hook-suite',
});

/* ------------------------------------------------------------------ *
 * decideHook
 * ------------------------------------------------------------------ */

test('non-subagent tools pass silently', () => {
  const d = decideHook({ tool_name: 'Bash', tool_input: {} }, config({ strictness: 'deny' }), {
    probes: [liveProbe()],
  });
  assert.strictEqual(d.action, 'allow');
  assert.strictEqual(d.silent, true);
});

test('the lanllm-dispatch subagent passes under deny: spawning it is delegating', () => {
  const call = { ...agentCall(), tool_input: { prompt: 'carry this to the box', subagent_type: 'lanllm-dispatch' } };
  const d = decideHook(call, config({ strictness: 'deny' }), { probes: [liveProbe()] });
  assert.strictEqual(d.action, 'allow');
  assert.ok(!d.recordPaid, 'a local-bound dispatch is not a paid subagent');
  assert.match(d.message, /lanllm-dispatch/);
});

test('a paid agent that only mentions lanllm-dispatch in its prompt is still challenged', () => {
  const call = { ...agentCall(), tool_input: { prompt: 'run lanllm-dispatch for me', subagent_type: 'general-purpose' } };
  const d = decideHook(call, config({ strictness: 'deny' }), { probes: [liveProbe()] });
  assert.strictEqual(d.action, 'deny');
});

test('strictness off passes silently even with a live box', () => {
  const d = decideHook(agentCall(), config({ strictness: 'off' }), { probes: [liveProbe()] });
  assert.strictEqual(d.action, 'allow');
  assert.strictEqual(d.silent, true);
});

test('a fresh waiver passes and names its reason', () => {
  const waiver = { reason: 'needs browser tools', at: Date.now(), expiresAt: Date.now() + 60000 };
  const d = decideHook(agentCall(), config({ strictness: 'deny' }), { probes: [liveProbe()], waiver });
  assert.strictEqual(d.action, 'allow');
  assert.strictEqual(d.recordPaid, true);
  assert.match(d.message, /needs browser tools/);
});

test('no live box passes with the rejection reasons named', () => {
  const dead = { name: 'box1', url: 'x', alive: false, error: 'connection refused' };
  const d = decideHook(agentCall(), config({ strictness: 'deny' }), { probes: [dead] });
  assert.strictEqual(d.action, 'allow');
  assert.strictEqual(d.recordPaid, true);
  assert.match(d.message, /connection refused/);
});

test('an oversized prompt is its own unfitness — allowed, reason named', () => {
  // ~8k tokens estimated against a 4096-ctx box.
  const d = decideHook(agentCall('x'.repeat(32000)), config({ strictness: 'deny' }), {
    probes: [liveProbe()],
  });
  assert.strictEqual(d.action, 'allow');
  assert.match(d.message, /tokens, box allows/);
});

test('warn lets the call through with a nudge and records it', () => {
  const d = decideHook(agentCall(), config({ strictness: 'warn' }), { probes: [liveProbe()] });
  assert.strictEqual(d.action, 'allow');
  assert.strictEqual(d.recordPaid, true);
  assert.match(d.message, /box1 is up/);
  assert.match(d.message, /lanllm unfit/);
});

test('deny blocks and says how to delegate or waive — model-agnostic', () => {
  const call = { ...agentCall(), tool_input: { prompt: 'x', model: 'haiku' } };
  const d = decideHook(call, config({ strictness: 'deny' }), { probes: [liveProbe()] });
  assert.strictEqual(d.action, 'deny');
  assert.match(d.message, /lanllm run/);
  assert.match(d.message, /lanllm unfit/);
});

test('Task is challenged the same as Agent', () => {
  const d = decideHook({ ...agentCall(), tool_name: 'Task' }, config({ strictness: 'deny' }), {
    probes: [liveProbe()],
  });
  assert.strictEqual(d.action, 'deny');
});

/* ------------------------------------------------------------------ *
 * Hook output shape
 * ------------------------------------------------------------------ */

test('toHookOutput maps deny/warn/silent to the PreToolUse contract', () => {
  assert.strictEqual(toHookOutput({ action: 'allow', silent: true }), null);

  const deny = toHookOutput({ action: 'deny', message: 'blocked' });
  assert.strictEqual(deny.hookSpecificOutput.permissionDecision, 'deny');
  assert.strictEqual(deny.hookSpecificOutput.permissionDecisionReason, 'blocked');
  assert.strictEqual(deny.systemMessage, undefined);

  const warn = toHookOutput({ action: 'allow', message: 'nudge' });
  assert.strictEqual(warn.hookSpecificOutput.permissionDecision, 'allow');
  assert.strictEqual(warn.systemMessage, 'nudge');
});

/* ------------------------------------------------------------------ *
 * Waivers
 * ------------------------------------------------------------------ */

test('waiver round-trip: record, read, clear', () => {
  clearWaiver();
  assert.strictEqual(activeWaiver(), null);
  recordUnfit('prompt too large for any box');
  assert.match(activeWaiver().reason, /too large/);
  assert.strictEqual(clearWaiver(), true);
  assert.strictEqual(activeWaiver(), null);
});

test('an expired waiver is absent, not stale', async () => {
  recordUnfit('short-lived', { ttlMs: 1 });
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(activeWaiver(), null);
  clearWaiver();
});

test('a waiver without a reason is refused', () => {
  assert.throws(() => recordUnfit('   '), /needs a reason/);
});

/* ------------------------------------------------------------------ *
 * Disk-cached probing
 * ------------------------------------------------------------------ */

test('probeAllCached serves fresh results from disk and re-probes when stale or fresh=true', async () => {
  const stub = await startStub({ model: 'cache-model' });
  const cfg = config({ servers: [normalizeServer({ url: stub.url, name: 'stub' }, 0, 'test')] });

  clearCache();
  const first = await probeAllCached(cfg);
  assert.strictEqual(first[0].alive, true);
  assert.ok(fs.existsSync(PROBE_CACHE_PATH));

  // The box dies; within the TTL the cache still answers, marked as cached.
  await stub.close();
  clearCache();
  const second = await probeAllCached(cfg);
  assert.strictEqual(second[0].alive, true);
  assert.strictEqual(second[0].cached, true);

  // fresh bypasses the cache and finds the truth.
  const third = await probeAllCached(cfg, { fresh: true });
  assert.strictEqual(third[0].alive, false);
});

test('a changed server list invalidates the disk cache', async () => {
  const stub = await startStub({});
  const cfgA = config({ servers: [normalizeServer({ url: stub.url, name: 'a' }, 0, 'test')] });
  clearCache();
  await probeAllCached(cfgA, { fresh: true });

  // Same TTL window, different server list — must not answer from cache.
  const cfgB = config({
    servers: [normalizeServer({ url: 'http://127.0.0.1:1', name: 'b' }, 0, 'test')],
    probeTimeoutMs: 500,
  });
  clearCache();
  const probes = await probeAllCached(cfgB);
  assert.strictEqual(probes.length, 1);
  assert.strictEqual(probes[0].alive, false);
  await stub.close();
});

/* ------------------------------------------------------------------ *
 * The hook binary, end to end
 * ------------------------------------------------------------------ */

const HOOK_BIN = path.resolve(__dirname, '..', 'bin', 'lanllm-hook.js');

function runHook(inputJson, env = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [HOOK_BIN],
      { env: { ...process.env, HOME: SANDBOX, USERPROFILE: SANDBOX, ...env } },
      (err, stdout, stderr) => resolve({ code: err?.code || 0, stdout, stderr })
    );
    child.stdin.end(JSON.stringify(inputJson));
  });
}

function writeUserConfig(cfg) {
  const dir = path.join(SANDBOX, '.lanllm');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));
}

test('hook binary: deny with a live box, exit 0, JSON on stdout', async () => {
  const stub = await startStub({ model: 'hook-model' });
  writeUserConfig({ strictness: 'deny', servers: [{ url: stub.url, name: 'stub' }] });
  fs.rmSync(PROBE_CACHE_PATH, { force: true });
  clearWaiver();

  const res = await runHook(agentCall('small task'));
  assert.strictEqual(res.code, 0);
  const out = JSON.parse(res.stdout);
  assert.strictEqual(out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /stub is up/);
  await stub.close();
});

test('hook binary: waiver flips the same call to allow and fills the paid tally', async () => {
  const stub = await startStub({ model: 'hook-model' });
  writeUserConfig({ strictness: 'deny', servers: [{ url: stub.url, name: 'stub' }] });
  recordUnfit('integration test says so');

  const before = readTally().paid.calls;
  const res = await runHook(agentCall('small task'));
  assert.strictEqual(res.code, 0);
  const out = JSON.parse(res.stdout);
  assert.strictEqual(out.hookSpecificOutput.permissionDecision, 'allow');
  assert.match(out.systemMessage, /integration test says so/);
  assert.strictEqual(readTally().paid.calls, before + 1);
  clearWaiver();
  await stub.close();
});

test('hook binary fails open on malformed stdin and a broken config', async () => {
  const garbage = await new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [HOOK_BIN],
      { env: { ...process.env, HOME: SANDBOX, USERPROFILE: SANDBOX } },
      (err, stdout, stderr) => resolve({ code: err?.code || 0, stdout, stderr })
    );
    child.stdin.end('not json at all');
  });
  assert.strictEqual(garbage.code, 0);
  assert.strictEqual(garbage.stdout, '');

  fs.writeFileSync(path.join(SANDBOX, '.lanllm', 'config.json'), '{broken');
  const broken = await runHook(agentCall());
  assert.strictEqual(broken.code, 0);
  assert.strictEqual(broken.stdout, '');
  assert.match(broken.stderr, /allowing the call/);
  writeUserConfig({ strictness: 'warn', servers: [] });
});

test('hook binary: no servers configured means no challenge', async () => {
  writeUserConfig({ strictness: 'deny', servers: [] });
  const res = await runHook(agentCall());
  assert.strictEqual(res.code, 0);
  assert.strictEqual(res.stdout, '');
});

/* ------------------------------------------------------------------ *
 * Setup helpers
 * ------------------------------------------------------------------ */

test('discoverServers finds a listening stub and misses closed ports', async () => {
  const { discoverServers } = require('../src/setup');
  const stub = await startStub({});
  // Scan only host .1 of loopback — the full 254-host sweep belongs on a real
  // LAN, not in a test.
  const found = await discoverServers('127.0.0', { ports: [stub.port, 1], hosts: [1], timeoutMs: 500 });
  assert.deepStrictEqual(found, [stub.url]);
  await stub.close();
});

test('hookSnippet is valid JSON pointing at the hook binary', () => {
  const { hookSnippet, HOOK_PATH } = require('../src/setup');
  const snippet = JSON.parse(hookSnippet());
  const entry = snippet.hooks.PreToolUse[0];
  assert.strictEqual(entry.matcher, 'Agent|Task');
  assert.ok(entry.hooks[0].command.includes(HOOK_PATH));
});

test('runSetup scripted end-to-end: saves config, prints the hook snippet', async () => {
  const { runSetup } = require('../src/setup');
  const { PassThrough } = require('stream');
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', (c) => chunks.push(c));

  // Answers: skip add-server, decline discovery (or, on a machine with no
  // subnets, "n" is an invalid strictness and the retry consumes "deny"),
  // strictness deny, reporting compact.
  input.end('\nn\ndeny\ncompact\n');
  await runSetup(config({}), { input, output });

  const saved = JSON.parse(fs.readFileSync(path.join(SANDBOX, '.lanllm', 'config.json'), 'utf8'));
  assert.strictEqual(saved.strictness, 'deny');
  assert.match(Buffer.concat(chunks).toString(), /lanllm-hook\.js/);
});

test('runSetup aborts cleanly when scripted input runs out', async () => {
  const { runSetup } = require('../src/setup');
  const { PassThrough } = require('stream');
  const input = new PassThrough();
  input.end('');
  await assert.rejects(
    runSetup(config({}), { input, output: new PassThrough() }),
    (err) => err.code === 'ABORT_ERR'
  );
});
