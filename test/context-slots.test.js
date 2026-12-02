'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-ctx-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'ctx-suite';
if (os.homedir() !== SANDBOX) throw new Error('refusing to run outside the sandbox');

const test = require('node:test');
const assert = require('node:assert');
const { startStub } = require('./stub-server');
const { readCaps } = require('../src/backends');

test('llama.cpp: per-slot n_ctx from /slots wins over /props', async () => {
  const { url, close } = await startStub({ nCtx: 999999, slots: 2, slotNctx: 262144 });
  try {
    const caps = await readCaps(url, 'llamacpp');
    assert.strictEqual(caps.contextPerRequest, 262144);
    assert.strictEqual(caps.contextPooled, 524288);
    assert.strictEqual(caps.slots, 2);
    assert.ok(caps.notes.some(n => /read from \/slots/.test(n)));
  } finally {
    await close();
  }
});

test('llama.cpp: without per-slot n_ctx, /props is divided by slots', async () => {
  const { url, close } = await startStub({ nCtx: 65536, slots: 2 });
  try {
    const caps = await readCaps(url, 'llamacpp');
    assert.strictEqual(caps.contextPerRequest, 32768);
    assert.strictEqual(caps.contextPooled, 65536);
    assert.ok(caps.notes.some(n => /pooled/.test(n)));
  } finally {
    await close();
  }
});
