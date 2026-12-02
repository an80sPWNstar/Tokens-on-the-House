'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');

// Environment first: src/jobs.js and src/lease.js resolve paths at module load.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-wire-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'wire-suite';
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

test('two concurrent delegations on a one-slot box take turns', async (t) => {
  const s = await slowServer({ slots: 1 });
  try {
    const [r1, r2] = await Promise.all([
      delegate(cfg(s.url), { prompt: 'one', maxTokens: 256 }),
      delegate(cfg(s.url), { prompt: 'two', maxTokens: 256 })
    ]);
    assert.ok(r1);
    assert.ok(r2);
    assert.strictEqual(s.stats.completions, 2);
    assert.strictEqual(s.stats.maxInFlight, 1);
  } finally {
    await s.close();
  }
});

test('a two-slot box runs two at once', async (t) => {
  const s = await slowServer({ slots: 2 });
  try {
    const [r1, r2] = await Promise.all([
      delegate(cfg(s.url), { prompt: 'one', maxTokens: 256 }),
      delegate(cfg(s.url), { prompt: 'two', maxTokens: 256 })
    ]);
    assert.ok(r1);
    assert.ok(r2);
    assert.strictEqual(s.stats.maxInFlight, 2);
  } finally {
    await s.close();
  }
});

test('the second caller hears it is queued', async (t) => {
  const s = await slowServer({ slots: 1 });
  try {
    const q = [];
    const [r1, r2] = await Promise.all([
      delegate(cfg(s.url), { prompt: 'one', maxTokens: 256 }),
      delegate(cfg(s.url), { prompt: 'two', maxTokens: 256, onQueue: (x) => q.push(x) })
    ]);
    assert.ok(r1);
    assert.ok(r2);
    assert.ok(q.length >= 1);
    assert.strictEqual(q[0].box, 'slow');
    assert.strictEqual(q[0].ahead, 1);
  } finally {
    await s.close();
  }
});

test('the lease is released after success', async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 10 });
  try {
    await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256 });
    assert.strictEqual(lease.holders(s.url).length, 0);
  } finally {
    await s.close();
  }
});

test('the lease is released after a failure', async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 10, status: 500 });
  try {
    await assert.rejects(delegate(cfg(s.url), { prompt: 'x', maxTokens: 256 }));
    assert.strictEqual(lease.holders(s.url).length, 0);
  } finally {
    await s.close();
  }
});

test('a client that exits normally leaves no ticket', async (t) => {
  const s = await slowServer();
  try {
    const script = `
      const lease = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'lease.js'))});
      lease.acquire(${JSON.stringify(s.url)}, { pollMs: 20 }).then(() => process.exit(0));
    `;
    const r = spawnSync(process.execPath, ['-e', script], { env: { ...process.env }, encoding: 'utf8' });
    assert.strictEqual(r.status, 0);
    assert.strictEqual(lease.holders(s.url).length, 0);
  } finally {
    await s.close();
  }
});

test('the code loop waits for a held lease and says so', async (t) => {
  const s = await slowServer({ slots: 1, delayMs: 10 });
  try {
    const held = await lease.acquire(s.url, { pollMs: 20 });
    const ws = fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
    fs.writeFileSync(path.join(ws, 'check.js'), 'process.exit(1);\n');
    
    const events = [];
    const p = runCodeLoop(cfg(s.url), { 
      specs: ['write impl.js'], 
      workspace: ws, 
      testCmds: ['node check.js'], 
      protect: ['check.js'], 
      maxTokens: 256, 
      maxTurns: 4, 
      onEvent: (e) => events.push(e) 
    });

    await sleep(1200);
    assert.strictEqual(s.stats.completions, 0);
    assert.ok(events.some((e) => e.type === 'queued' && e.ahead === 1));

    held.release();
    await p;
    assert.ok(s.stats.completions >= 1);
    assert.strictEqual(lease.holders(s.url).length, 0);
  } finally {
    await s.close();
  }
});
