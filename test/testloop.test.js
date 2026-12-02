'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Environment first, requires second — same trap as qa.test.js: src/jobs.js
// resolves its paths at module load, and a late homedir patch writes stub
// jobs into the real ~/.lanllm.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-testloop-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'testloop-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { runCodeLoop, dispatchTool, MAX_IDLE_TEST_RUNS, END_IDLE_TEST_RUNS } = require('../src/toolloop');
const { normalizeServer, DEFAULTS } = require('../src/config');
const { startStub } = require('./stub-server');

function loopConfig(stubUrl) {
  const server = normalizeServer({ url: stubUrl, name: 'stub', backend: 'llamacpp' }, 0, 'test');
  return { ...DEFAULTS, servers: [server], sources: [], configured: true };
}

function toolCallMsg(calls, usage = { prompt_tokens: 100, completion_tokens: 50 }) {
  return {
    status: 200,
    payload: {
      choices: [{
        message: {
          content: '',
          tool_calls: calls.map((c, i) => ({
            id: `call_${i}`,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.args) },
          })),
        },
        finish_reason: 'tool_calls',
      }],
      usage,
    },
  };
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

// A test command that counts its own executions in runs.txt.
const COUNTING_CMD = `node -e "require('fs').appendFileSync('runs.txt','x'); process.exit(1)"`;
const runsIn = (ws) => (fs.existsSync(path.join(ws, 'runs.txt')) ? fs.readFileSync(path.join(ws, 'runs.txt'), 'utf8').length : 0);

function ctxFor(ws) {
  return {
    ws,
    protect: [],
    state: { writes: [], testRuns: [], stageIdx: 0, idleTestRuns: 0, lastTest: null },
    testCmd: COUNTING_CMD,
    testTimeoutMs: 30000,
    onEvent: () => {},
    elapsed: () => 0,
  };
}

test('the constants are 1 and 8', { timeout: 60000 }, () => {
  assert.strictEqual(MAX_IDLE_TEST_RUNS, 1);
  assert.strictEqual(END_IDLE_TEST_RUNS, 8);
});

test('repeat runs with nothing written are answered from the last result', { timeout: 60000 }, () => {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
  const ctx = ctxFor(ws);
  const results = [];
  for (let i = 0; i < 5; i++) {
    results.push(dispatchTool(ctx, 'run_tests', {}));
  }
  assert.strictEqual(runsIn(ws), 1);
  assert.ok(!('repeated' in results[0]), 'result 0 should not have repeated');
  for (let i = 1; i < 5; i++) {
    const r = results[i];
    assert.strictEqual(r.repeated, true, `result ${i} should be repeated`);
    const parsed = JSON.parse(r.content);
    assert.strictEqual(parsed.passed, false, `result ${i} passed should be false`);
    assert.match(parsed.note, /Nothing was written/);
  }
});

test('a write resets the count', { timeout: 60000 }, () => {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
  const ctx = ctxFor(ws);
  for (let i = 0; i < 4; i++) {
    dispatchTool(ctx, 'run_tests', {});
  }
  assert.strictEqual(runsIn(ws), 1);
  dispatchTool(ctx, 'write_file', { path: 'a.txt', content: 'x' });
  const last = dispatchTool(ctx, 'run_tests', {});
  assert.strictEqual(runsIn(ws), 2);
  assert.ok(!('repeated' in last), 'last result should not be repeated');
  assert.strictEqual(ctx.state.idleTestRuns, 1);
});

test('a different test command is re-run, not answered from cache', { timeout: 60000 }, () => {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
  const ctx = ctxFor(ws);
  for (let i = 0; i < 4; i++) {
    dispatchTool(ctx, 'run_tests', {});
  }
  assert.strictEqual(runsIn(ws), 1);
  ctx.testCmd = COUNTING_CMD + ' ';
  const last = dispatchTool(ctx, 'run_tests', {});
  assert.strictEqual(runsIn(ws), 2);
  assert.ok(!('repeated' in last), 'different cmd should not be repeated');
});

test('the loop ends test_loop when the model only runs tests', { timeout: 60000 }, async () => {
  const stub = await startStub({ nCtx: 65536, slots: 1, model: 'Qwen3.6-test', completions: () => toolCallMsg([{ name: 'run_tests', args: {} }]) });
  try {
    const ws = makeWorkspace();
    const job = await runCodeLoop(loopConfig(stub.url), { specs: ['implement impl.js exporting 42'], workspace: ws, testCmds: ['node check.js'], protect: ['check.js'], maxTokens: 512, maxTurns: 40 });
    assert.strictEqual(job.loop.endedBy, 'test_loop');
    const chatReqs = stub.requests.filter((r) => r.path === '/v1/chat/completions').length;
    assert.strictEqual(chatReqs, END_IDLE_TEST_RUNS);
    assert.strictEqual(job.loop.testRuns.length, MAX_IDLE_TEST_RUNS);
  } finally {
    await stub.close();
  }
});

test('a loop that writes between runs is not cut off', { timeout: 60000 }, async () => {
  const stub = await startStub({ nCtx: 65536, slots: 1, model: 'Qwen3.6-test', completions: (body, attempt) => {
    if (attempt <= 9) {
      return toolCallMsg([{ name: 'write_file', args: { path: 'scratch.txt', content: String(attempt) } }, { name: 'run_tests', args: {} }]);
    }
    return toolCallMsg([{ name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } }, { name: 'stage_done', args: { summary: 'done' } }]);
  }});
  try {
    const ws = makeWorkspace();
    const job = await runCodeLoop(loopConfig(stub.url), { specs: ['implement impl.js exporting 42'], workspace: ws, testCmds: ['node check.js'], protect: ['check.js'], maxTokens: 512, maxTurns: 40 });
    assert.strictEqual(job.loop.endedBy, 'done');
  } finally {
    await stub.close();
  }
});

test('a refused write is named in refusedWrites and the file is untouched', { timeout: 60000 }, async () => {
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) {
        return toolCallMsg([
          { name: 'write_file', args: { path: 'NOTES.md', content: 'model text\n' } }
        ]);
      }
      return toolCallMsg([
        { name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } },
        { name: 'stage_done', args: { summary: 'done' } }
      ]);
    }
  });
  try {
    const ws = makeWorkspace();
    const notesPath = path.join(ws, 'NOTES.md');
    fs.writeFileSync(notesPath, 'user edits, not committed\n');
    const events = [];
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      allowWrite: ['impl.js'],
      maxTokens: 512,
      maxTurns: 40,
      onEvent: e => events.push(e)
    });
    assert.strictEqual(job.loop.endedBy, 'done');
    assert.strictEqual(job.loop.refusedWrites.length, 1);
    const rw = job.loop.refusedWrites[0];
    assert.strictEqual(rw.file, 'NOTES.md');
    const prefix = "outside this task's file list: ";
    assert.ok(rw.reason.startsWith(prefix), rw.reason);
    const notesContent = fs.readFileSync(notesPath, 'utf8');
    assert.strictEqual(notesContent, 'user edits, not committed\n');
    const refusedEvents = events.filter(e => e.type === 'refused');
    assert.strictEqual(refusedEvents.length, 1);
    assert.strictEqual(refusedEvents[0].file, 'NOTES.md');
    assert.ok(refusedEvents[0].reason.startsWith(prefix), refusedEvents[0].reason);
  } finally {
    await stub.close();
  }
});

test('a protected write is recorded with its reason, and a clean run records none', { timeout: 60000 }, async () => {
  // First run: protected file write
  const stub1 = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) {
        return toolCallMsg([
          { name: 'write_file', args: { path: 'check.js', content: 'process.exit(0)\n' } }
        ]);
      }
      return toolCallMsg([
        { name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } },
        { name: 'stage_done', args: { summary: 'done' } }
      ]);
    }
  });
  try {
    const ws1 = makeWorkspace();
    const job1 = await runCodeLoop(loopConfig(stub1.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws1,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      allowWrite: ['impl.js', 'check.js'],
      maxTokens: 512,
      maxTurns: 40
    });
    assert.strictEqual(job1.loop.endedBy, 'done');
    assert.strictEqual(job1.loop.refusedWrites.length, 1);
    const rw1 = job1.loop.refusedWrites[0];
    assert.strictEqual(rw1.file, 'check.js');
    const protPrefix = 'protected file, do not modify: ';
    assert.ok(rw1.reason.startsWith(protPrefix), rw1.reason);
  } finally {
    await stub1.close();
  }

  // Second run: no refusals
  const stub2 = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      return toolCallMsg([
        { name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } },
        { name: 'stage_done', args: { summary: 'done' } }
      ]);
    }
  });
  try {
    const ws2 = makeWorkspace();
    const job2 = await runCodeLoop(loopConfig(stub2.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws2,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      maxTokens: 512,
      maxTurns: 40
    });
    assert.strictEqual(job2.loop.endedBy, 'done');
    assert.deepStrictEqual(job2.loop.refusedWrites, []);
  } finally {
    await stub2.close();
  }
});
