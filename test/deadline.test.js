'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

// Environment first: src/jobs.js and src/lease.js resolve paths at module load.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-deadline-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'deadline-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { normalizeServer, DEFAULTS } = require('../src/config');
const { delegate } = require('../src/delegate');
const { runCodeLoop } = require('../src/toolloop');
const lease = require('../src/lease');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A llama.cpp-like server whose completions take `delayMs` and which counts
// how many completions are in flight at once.
function slowServer({ slots = 1, delayMs = 300, status = 200 } = {}) {
  const stats = { inFlight: 0, maxInFlight: 0, completions: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/props') return send(200, { default_generation_settings: { n_ctx: 8192 }, total_slots: slots, model_alias: 'Qwen3.6-27B-Q8_0.gguf', modalities: { vision: false } });
      if (req.url === '/slots') return send(200, Array.from({ length: slots }, (_, i) => ({ id: i, is_processing: false })));
      if (req.url === '/tokenize') return send(200, { tokens: [0, 0, 0] });
      if (req.url === '/v1/models') return send(200, { data: [{ id: 'stub-model' }] });
      if (req.url === '/v1/chat/completions') {
        stats.completions += 1;
        stats.inFlight += 1;
        stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
        return setTimeout(() => {
          stats.inFlight -= 1;
          if (status !== 200) return send(status, { error: { message: 'stub failure' } });
          send(200, { choices: [{ message: { content: 'stub answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } });
        }, delayMs);
      }
      send(404, { error: 'not found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({ url, stats, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

function cfg(url) {
  const server = normalizeServer({ url, name: 'slow', backend: 'llamacpp' }, 0, 'test');
  return { ...DEFAULTS, servers: [server], sources: [], configured: true, scanPorts: false };
}

// Two boxes in one config, A first. With nothing queued they tie, and the
// tie goes to A.
function cfg2(urlA, urlB) {
  const a = normalizeServer({ url: urlA, name: 'boxa', backend: 'llamacpp' }, 0, 'test');
  const b = normalizeServer({ url: urlB, name: 'boxb', backend: 'llamacpp' }, 1, 'test');
  return { ...DEFAULTS, servers: [a, b], sources: [], configured: true, scanPorts: false };
}

const BIN = path.join(__dirname, '..', 'bin', 'lanllm.js');

test('lease.acquire gives up at its deadline and leaves the queue', { timeout: 20000 }, async (t) => {
  const u = 'http://10.0.0.1:8080';
  const held = await lease.acquire(u, { pollMs: 20 });
  try {
    await assert.rejects(lease.acquire(u, { pollMs: 20, deadlineAt: Date.now() + 200 }), (err) => err.code === 'lease-deadline' && err.ahead === 1);
    assert.strictEqual(lease.holders(u).length, 1);
  } finally {
    held.release();
  }
});

test('a delegation queued past its deadline fails fast with code deadline', { timeout: 20000 }, async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 10 });
  try {
    const held = await lease.acquire(s.url, { pollMs: 20 });
    try {
      const t0 = Date.now();
      await assert.rejects(delegate(cfg(s.url), { prompt: 'x', maxTokens: 256, deadlineMs: 400 }), (err) => err.code === 'deadline' && /queued/.test(err.message));
      assert.ok(Date.now() - t0 < 5000);
      assert.strictEqual(s.stats.completions, 0);
      assert.strictEqual(lease.holders(s.url).length, 1);
    } finally {
      held.release();
    }
  } finally {
    await s.close();
  }
});

test('a slow answer past the deadline is dropped and the lease released', { timeout: 20000 }, async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 4000 });
  try {
    const t0 = Date.now();
    await assert.rejects(delegate(cfg(s.url), { prompt: 'x', maxTokens: 256, deadlineMs: 800 }), (err) => err.code === 'deadline');
    assert.ok(Date.now() - t0 < 3500);
    assert.strictEqual(lease.holders(s.url).length, 0);
  } finally {
    await s.close();
  }
});

test('no deadline, no change', { timeout: 20000 }, async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 10 });
  try {
    const r = await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256 });
    assert.ok(r);
    assert.strictEqual(s.stats.completions, 1);
  } finally {
    await s.close();
  }
});

test('routing prefers the box without a local queue', { timeout: 20000 }, async (t) => {
  const a = await slowServer({ slots: 1, delayMs: 10 });
  const b = await slowServer({ slots: 1, delayMs: 10 });
  try {
    const held = await lease.acquire(a.url, { pollMs: 20 });
    try {
      await delegate(cfg2(a.url, b.url), { prompt: 'x', maxTokens: 256, deadlineMs: 5000 });
      assert.strictEqual(b.stats.completions, 1);
      assert.strictEqual(a.stats.completions, 0);
    } finally {
      held.release();
    }
  } finally {
    await a.close();
    await b.close();
  }
});

test('with nothing queued the tie still goes to the first box', { timeout: 20000 }, async (t) => {
  const a = await slowServer({ slots: 1, delayMs: 10 });
  const b = await slowServer({ slots: 1, delayMs: 10 });
  try {
    await delegate(cfg2(a.url, b.url), { prompt: 'x', maxTokens: 256 });
    assert.strictEqual(a.stats.completions, 1);
    assert.strictEqual(b.stats.completions, 0);
  } finally {
    await a.close();
    await b.close();
  }
});

test('--box is never re-routed', { timeout: 20000 }, async (t) => {
  const a = await slowServer({ slots: 1, delayMs: 10 });
  const b = await slowServer({ slots: 1, delayMs: 10 });
  try {
    const held = await lease.acquire(a.url, { pollMs: 20 });
    try {
      await assert.rejects(delegate(cfg2(a.url, b.url), { prompt: 'x', maxTokens: 256, boxName: 'boxa', deadlineMs: 400 }), (err) => err.code === 'deadline');
      assert.strictEqual(b.stats.completions, 0);
    } finally {
      held.release();
    }
  } finally {
    await a.close();
    await b.close();
  }
});

test('lanllm run rejects a bad --deadline', { timeout: 20000 }, async (t) => {
  for (const arg of ['--deadline=abc', '--deadline=0', '--deadline']) {
    const r = spawnSync(process.execPath, [BIN, 'run', '--prompt=hi', arg], { env: { ...process.env }, encoding: 'utf8' });
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /--deadline takes a number/);
  }
});
