'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Environment first, requires second — same trap as qa.test.js: src/jobs.js
// resolves its paths at module load, and a late homedir patch writes stub
// jobs into the real ~/.lanllm.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-loop-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'toolloop-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { startStub } = require('./stub-server');
const { normalizeServer, DEFAULTS } = require('../src/config');

const MARKER = 'INTEGRATION-MARKER-7731';

function lmStudioLike() {
  return startStub({
    backend: 'lmstudio', // stub answers 404 on /props, like a non-llama.cpp server
    completions: (body) => ({
      status: 200,
      payload: {
        choices: [{ message: { role: 'assistant', content: '', reasoning_content: 'thinking '.repeat(200) }, finish_reason: 'length' }],
        usage: { prompt_tokens: 20, completion_tokens: body.max_tokens ?? 512, completion_tokens_details: { reasoning_tokens: body.max_tokens ?? 512 } },
      },
    }),
  });
}

function lmsConfig(url) {
  const server = normalizeServer({ url, name: 'lms', backend: 'lmstudio' }, 0, 'test');
  return { ...DEFAULTS, servers: [server], sources: [], configured: true, scanPorts: false };
}

function generationRequests(stub) {
  return stub.requests.filter((r) => r.path === '/v1/chat/completions' && JSON.stringify(r.body?.messages || []).includes(MARKER));
}

function makeWorkspace() {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'loopws-'));
  // Tests pass only when impl.js exists and exports 42 — so a stage_done
  // verification is a real check against the file the loop wrote.
  fs.writeFileSync(
    path.join(ws, 'check.js'),
    "const v = require('./impl.js'); process.exit(v === 42 ? 0 : 1);\n"
  );
  return ws;
}

test('delegate rejects fast with code thinking-uncontrollable', async () => {
  const { delegate, DelegationError } = require('../src/delegate');
  const stub = await lmStudioLike();
  try {
    await assert.rejects(
      delegate(lmsConfig(stub.url), { prompt: `answer briefly ${MARKER}`, profile: 'code', maxTokens: 1024, label: 'thinking-int' }),
      (err) => {
        assert.ok(err instanceof DelegationError);
        assert.strictEqual(err.code, 'thinking-uncontrollable');
        assert.match(err.message, /server/);
        return true;
      }
    );
    const reqs = generationRequests(stub);
    assert.strictEqual(reqs.length, 2);
    assert.strictEqual(reqs[1].body.max_tokens, 2 * reqs[0].body.max_tokens);
    assert.strictEqual(reqs[0].body.chat_template_kwargs, undefined);
    assert.strictEqual(reqs[1].body.chat_template_kwargs, undefined);
  } finally {
    await stub.close();
  }
});

test('delegate leaves no job stuck RUNNING', async () => {
  const { delegate } = require('../src/delegate');
  const stub = await lmStudioLike();
  try {
    await assert.rejects(
      delegate(lmsConfig(stub.url), { prompt: `answer briefly ${MARKER}`, profile: 'code', maxTokens: 1024, label: 'thinking-int-job' })
    );
    const jobs = require('../src/jobs');
    const list = jobs.listJobs({ all: true, limit: 100 }).filter((j) => j.label === 'thinking-int-job');
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].state, 'failed');
    assert.strictEqual(typeof list[0].finishedAt, 'number');
  } finally {
    await stub.close();
  }
});

test('the code loop ends thinking_uncontrollable after one doubled retry, with no nudges', async () => {
  const { runCodeLoop } = require('../src/toolloop');
  const ws = makeWorkspace();
  const stub = await lmStudioLike();
  try {
    const job = await runCodeLoop(lmsConfig(stub.url), {
      specs: [`implement impl.js exporting 42 ${MARKER}`],
      workspace: ws,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      maxTokens: 1024,
    });
    assert.strictEqual(job.loop.endedBy, 'thinking_uncontrollable');
    const reqs = generationRequests(stub);
    assert.strictEqual(reqs.length, 2);
    assert.strictEqual(reqs[1].body.max_tokens, 2 * reqs[0].body.max_tokens);
    assert.strictEqual(reqs[1].body.messages.length, reqs[0].body.messages.length);
    assert.strictEqual(reqs[0].body.chat_template_kwargs, undefined);
    assert.strictEqual(reqs[1].body.chat_template_kwargs, undefined);
    assert.strictEqual(fs.existsSync(path.join(ws, 'impl.js')), false);
  } finally {
    await stub.close();
  }
});

test('it ends fast', async () => {
  const { runCodeLoop } = require('../src/toolloop');
  const ws = makeWorkspace();
  const stub = await lmStudioLike();
  try {
    const start = Date.now();
    await runCodeLoop(lmsConfig(stub.url), {
      specs: [`implement impl.js exporting 42 ${MARKER}`],
      workspace: ws,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      maxTokens: 1024,
    });
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 20000, `took ${elapsed}ms`);
  } finally {
    await stub.close();
  }
});
