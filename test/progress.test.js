'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-progress-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'progress-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { normalizeServer, DEFAULTS } = require('../src/config');
const { delegate, slotPhase } = require('../src/delegate');

// A llama.cpp-like server. While a completion is in flight, /slots reports
// the slot as processing: prefill for the first half of delayMs, then decode
// with a growing n_decoded.
function busyServer({ slots = 1, delayMs = 600 } = {}) {
  let startedAt = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/props') return send(200, { default_generation_settings: { n_ctx: 8192 }, total_slots: slots, model_alias: 'Qwen3.6-27B-Q8_0.gguf', modalities: { vision: false } });
      if (req.url === '/slots') {
        const busy = startedAt !== null;
        const t = busy ? Date.now() - startedAt : 0;
        const decoded = busy && t > delayMs / 2 ? Math.round(t / 10) : 0;
        return send(200, Array.from({ length: slots }, (_, i) => ({
          id: i,
          is_processing: i === 0 && busy,
          n_prompt_tokens_processed: busy ? 100 : 0,
          next_token: [{ n_decoded: i === 0 ? decoded : 0 }],
        })));
      }
      if (req.url === '/tokenize') return send(200, { tokens: [0, 0, 0] });
      if (req.url === '/v1/models') return send(200, { data: [{ id: 'stub-model' }] });
      if (req.url === '/v1/chat/completions') {
        startedAt = Date.now();
        return setTimeout(() => {
          startedAt = null;
          send(200, { choices: [{ message: { content: 'stub answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 } });
        }, delayMs);
      }
      send(404, { error: 'not found' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

function cfg(url, extra = {}) {
  const server = normalizeServer({ url, name: 'busy', backend: 'llamacpp' }, 0, 'test');
  return { ...DEFAULTS, servers: [server], sources: [], configured: true, scanPorts: false, progressMs: 50, ...extra };
}

test('slotPhase reads prefill and decode', { timeout: 20000 }, async () => {
  assert.deepStrictEqual(
    slotPhase([{ is_processing: true, n_prompt_tokens_processed: 40, next_token: [{ n_decoded: 0 }] }]),
    { phase: 'prefill', decoded: 0, prefilled: 40 },
  );
  assert.deepStrictEqual(
    slotPhase([{ is_processing: true, n_prompt_tokens_processed: 40, next_token: [{ n_decoded: 7 }] }]),
    { phase: 'decode', decoded: 7, prefilled: 40 },
  );
  assert.deepStrictEqual(slotPhase([{ is_processing: false }]), { phase: 'waiting', decoded: 0, prefilled: 0 });
});

test('slotPhase names a request that is not ours', { timeout: 20000 }, async () => {
  // Someone else's 4486-token prompt, 300 tokens into its decode, while ours is 187.
  const other = [{ is_processing: true, n_prompt_tokens: 4786, n_prompt_tokens_processed: 4486, next_token: [{ n_decoded: 300 }] }];
  assert.strictEqual(slotPhase(other, 187).phase, 'other');
  // Our own 187-token prompt, 242 tokens in.
  const ours = [{ is_processing: true, n_prompt_tokens: 429, n_prompt_tokens_processed: 4, next_token: [{ n_decoded: 242 }] }];
  assert.strictEqual(slotPhase(ours, 187).phase, 'decode');
  // Without a prompt size nothing is judged.
  assert.strictEqual(slotPhase(other).phase, 'decode');
});

test('slotPhase declines what it cannot attribute', { timeout: 20000 }, async () => {
  assert.strictEqual(slotPhase(null), null);
  assert.strictEqual(slotPhase({}), null);
  assert.strictEqual(slotPhase([{ is_processing: true }, { is_processing: false }]), null);
});

test('a running request reports prefill, then decode', { timeout: 20000 }, async () => {
  const s = await busyServer({ delayMs: 800 });
  try {
    const seen = [];
    await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256, onProgress: (p) => seen.push(p) });
    assert.ok(seen.some((p) => p.phase === 'prefill'), 'expected a prefill report');
    assert.ok(seen.some((p) => p.phase === 'decode' && p.decoded > 0), 'expected a decode report with decoded > 0');
    for (const p of seen) {
      assert.strictEqual(p.box, 'busy', `box should be busy, got ${p.box}`);
      assert.strictEqual(typeof p.seconds, 'number', 'seconds should be a number');
    }
    const firstPrefill = seen.findIndex((p) => p.phase === 'prefill');
    const firstDecode = seen.findIndex((p) => p.phase === 'decode');
    assert.ok(firstPrefill !== -1 && firstDecode !== -1, 'both phases should be present');
    assert.ok(firstDecode > firstPrefill, `first decode (${firstDecode}) must come after first prefill (${firstPrefill})`);
  } finally {
    await s.close();
  }
});

test('no poller without onProgress', { timeout: 20000 }, async () => {
  const s = await busyServer({ delayMs: 300 });
  try {
    await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256 });
  } finally {
    await s.close();
  }
});

test('a multi-slot box gets no progress, and no error', { timeout: 20000 }, async () => {
  const s = await busyServer({ slots: 2, delayMs: 400 });
  try {
    const seen = [];
    await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256, onProgress: (p) => seen.push(p) });
    assert.strictEqual(seen.length, 0);
  } finally {
    await s.close();
  }
});

test('the poller stops when the request ends', { timeout: 20000 }, async () => {
  const s = await busyServer({ delayMs: 300 });
  try {
    const seen = [];
    await delegate(cfg(s.url), { prompt: 'x', maxTokens: 256, onProgress: (p) => seen.push(p) });
    const n = seen.length;
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(seen.length <= n + 1, `expected at most one late poll, got ${seen.length - n} extra`);
  } finally {
    await s.close();
  }
});
