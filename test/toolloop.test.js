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

const { runCodeLoop, containPath, isProtected, runTestCmd, TEST_OUTPUT_CAP } = require('../src/toolloop');
const { buildBody, resolveQuirks } = require('../src/quirks');
const { DelegationError } = require('../src/delegate');
const { normalizeServer, DEFAULTS } = require('../src/config');
const { startStub } = require('./stub-server');

/* ------------------------------------------------------------------ *
 * Containment and protection
 * ------------------------------------------------------------------ */

test('containPath refuses escapes and resolves inside paths', () => {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
  assert.strictEqual(containPath(ws, '../evil.txt'), null);
  assert.strictEqual(containPath(ws, '../../etc/passwd'), null);
  assert.strictEqual(containPath(ws, 'a/../../evil.txt'), null);
  const ok = containPath(ws, 'src\\lib\\a.js');
  assert.ok(ok.full.startsWith(path.resolve(ws)));
  assert.strictEqual(ok.rel, 'src/lib/a.js');
  // The workspace itself is inside.
  assert.ok(containPath(ws, '.'));
});

test('isProtected covers .git always, exact files, and directory prefixes', () => {
  assert.strictEqual(isProtected('.git/config', []), true);
  assert.strictEqual(isProtected('tests/test_a.py', ['tests']), true);
  assert.strictEqual(isProtected('tests/test_a.py', ['tests/']), true);
  assert.strictEqual(isProtected('spec.md', ['spec.md']), true);
  assert.strictEqual(isProtected('src/a.js', ['tests', 'spec.md']), false);
  // Prefix means path segment, not substring: protecting "test" must not
  // protect "testdata".
  assert.strictEqual(isProtected('testdata/x.js', ['test']), false);
});

test('runTestCmd: exit code is the verdict, output is tail-capped', () => {
  const ws = fs.mkdtempSync(path.join(SANDBOX, 'tc-'));
  const pass = runTestCmd('node -e "process.exit(0)"', ws, 30000);
  assert.strictEqual(pass.passed, true);
  const fail = runTestCmd('node -e "console.error(\'boom\'); process.exit(1)"', ws, 30000);
  assert.strictEqual(fail.passed, false);
  assert.match(fail.output, /boom/);
  const noisy = runTestCmd(
    'node -e "console.log(\'x\'.repeat(10000) + \'TAIL-MARKER\'); process.exit(1)"',
    ws,
    30000
  );
  assert.ok(noisy.output.length <= TEST_OUTPUT_CAP);
  assert.match(noisy.output, /TAIL-MARKER/);
});

test('a long failing output keeps every failing test name', () => {
  const { capTestOutput, TEST_OUTPUT_CAP } = require('../src/toolloop');
  const lines = [];
  for (let i = 0; i < 40; i++) {
    lines.push(`✖ test number ${i} (1ms)`);
    lines.push('  AssertionError: ' + 'y'.repeat(200));
  }
  lines.push('ℹ fail 40');
  const out = capTestOutput(lines.join('\n'));
  assert.ok(out.length <= TEST_OUTPUT_CAP);
  assert.match(out, /failing \(40\):/);
  assert.match(out, /✖ test number 0 /);
  assert.match(out, /ℹ fail 40/);
  const short = capTestOutput('all good');
  assert.strictEqual(short, 'all good');
});

/* ------------------------------------------------------------------ *
 * buildBody with a prebuilt conversation
 * ------------------------------------------------------------------ */

test('buildBody uses prebuilt messages as-is and skips profile suffixes and schemas', () => {
  const quirks = resolveQuirks('qwen3.6');
  const history = [
    { role: 'user', content: 'the brief' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: '{"content":"x"}' },
  ];
  const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object' } } }];
  // review has a responseSchema; with a prebuilt history it must NOT attach —
  // the loop owns its contract and constrained decoding would break tool calls.
  const { body } = buildBody({
    messages: history,
    backend: 'llamacpp',
    profile: 'review',
    maxTokens: 8192,
    quirks,
    tools,
  });
  assert.deepStrictEqual(body.messages, history);
  assert.strictEqual(body.response_format, undefined);
  assert.strictEqual(body.tools.length, 1);
  // Sampling and quirks still apply.
  assert.strictEqual(body.temperature, 0);
  assert.deepStrictEqual(body.chat_template_kwargs, { enable_thinking: true, reasoning_effort: 'medium' });
});

/* ------------------------------------------------------------------ *
 * The loop against a scripted server
 * ------------------------------------------------------------------ */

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

test('loop: write -> run_tests -> stage_done, verified against the real test command', async () => {
  const ws = makeWorkspace();
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) return toolCallMsg([{ name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } }]);
      if (attempt === 2) return toolCallMsg([{ name: 'run_tests', args: {} }]);
      return toolCallMsg([{ name: 'stage_done', args: { summary: 'implemented impl.js' } }]);
    },
  });
  try {
    const events = [];
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      maxTokens: 512,
      onEvent: (e) => events.push(e),
    });
    assert.strictEqual(job.state, 'done');
    assert.strictEqual(job.loop.endedBy, 'done');
    assert.deepStrictEqual(job.loop.stagesCompleted, [0]);
    assert.strictEqual(job.loop.invalidCalls, 0);
    assert.strictEqual(job.loop.writes.length, 1);
    assert.strictEqual(job.loop.writes[0].file, 'impl.js');
    assert.strictEqual(fs.readFileSync(path.join(ws, 'impl.js'), 'utf8'), 'module.exports = 42;\n');
    assert.strictEqual(job.loop.stageSummaries[0], 'implemented impl.js');
    assert.ok(events.some((e) => e.type === 'stage_done' && e.verified));
    // The model's run_tests call actually ran and passed.
    assert.deepStrictEqual(job.loop.testRuns.map((t) => t.passed), [true]);
  } finally {
    await stub.close();
  }
});

test('loop: a premature stage_done is rejected by the real tests, then accepted after the fix', async () => {
  const ws = makeWorkspace();
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) return toolCallMsg([{ name: 'stage_done', args: { summary: 'done (it is not)' } }]);
      if (attempt === 2) return toolCallMsg([{ name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } }]);
      return toolCallMsg([{ name: 'stage_done', args: { summary: 'now it is done' } }]);
    },
  });
  try {
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      maxTokens: 512,
    });
    assert.strictEqual(job.state, 'done');
    const dones = job.loop.events.filter((e) => 'stage_done' in e);
    assert.deepStrictEqual(dones.map((e) => e.verified), [false, true]);
    // The rejected claim went back to the model as failures, not as success.
    const req = stub.requests.filter((r) => r.path === '/v1/chat/completions')[1];
    const toolMsg = req.body.messages.filter((m) => m.role === 'tool').pop();
    assert.match(toolMsg.content, /"verified":false/);
  } finally {
    await stub.close();
  }
});

test('loop: escapes and protected files are refused at the tool layer', async () => {
  const ws = makeWorkspace();
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) {
        return toolCallMsg([
          { name: 'write_file', args: { path: '../evil.txt', content: 'x' } },
          { name: 'write_file', args: { path: '.git/config', content: 'x' } },
          { name: 'write_file', args: { path: 'check.js', content: 'sabotaged' } },
          { name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } },
        ]);
      }
      return toolCallMsg([{ name: 'stage_done', args: { summary: 'done' } }]);
    },
  });
  try {
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      protect: ['check.js'],
      maxTokens: 512,
    });
    assert.strictEqual(job.state, 'done');
    assert.strictEqual(job.loop.invalidCalls, 3);
    assert.strictEqual(fs.existsSync(path.join(path.dirname(ws), 'evil.txt')), false);
    assert.strictEqual(fs.existsSync(path.join(ws, '.git', 'config')), false);
    // The protected test file survived the sabotage attempt.
    assert.match(fs.readFileSync(path.join(ws, 'check.js'), 'utf8'), /process\.exit/);
    // Only the legitimate write was recorded.
    assert.deepStrictEqual(job.loop.writes.map((w) => w.file), ['impl.js']);
  } finally {
    await stub.close();
  }
});

test('loop: an empty reply with finish_reason length flips thinking off and retries the turn', async () => {
  const ws = makeWorkspace();
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test', // matches the qwen3 quirk: enable_thinking true
    completions: (body, attempt) => {
      if (attempt === 1) {
        // the thinking trap: budget spent on reasoning, empty content
        return {
          status: 200,
          payload: {
            choices: [{ message: { content: '', reasoning_content: 'hmm '.repeat(100) }, finish_reason: 'length' }],
            usage: { prompt_tokens: 100, completion_tokens: 512 },
          },
        };
      }
      if (attempt === 2) return toolCallMsg([{ name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } }]);
      return toolCallMsg([{ name: 'stage_done', args: { summary: 'done' } }]);
    },
  });
  try {
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      // over THINKING_MIN_TOKENS, so buildBody's floor guard stays out of the
      // way and thinking starts ON — this test is about the mid-run flip
      maxTokens: 8192,
    });
    assert.strictEqual(job.state, 'done');
    // the retried request carries enable_thinking: false...
    const reqs = stub.requests.filter((r) => r.path === '/v1/chat/completions');
    assert.strictEqual(reqs[0].body.chat_template_kwargs.enable_thinking, true);
    assert.strictEqual(reqs[1].body.chat_template_kwargs.enable_thinking, false);
    // ...with the SAME conversation (the empty turn was not appended)
    assert.strictEqual(reqs[0].body.messages.length, reqs[1].body.messages.length);
    assert.ok(job.notes.some((n) => /thinking disabled mid-run/.test(n)));
    // and it did not count as a stall
    assert.ok(!job.loop.events.some((e) => 'no_tool_call' in e));
  } finally {
    await stub.close();
  }
});

test('loop: three prose-only replies end the run as stalled', async () => {
  const ws = makeWorkspace();
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: () => ({
      status: 200,
      payload: {
        choices: [{ message: { content: 'I would suggest considering the following...' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      },
    }),
  });
  try {
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['implement impl.js exporting 42'],
      workspace: ws,
      testCmds: ['node check.js'],
      maxTokens: 512,
    });
    assert.strictEqual(job.state, 'failed');
    assert.strictEqual(job.loop.endedBy, 'stalled');
    assert.strictEqual(job.loop.llmCalls, 3);
    assert.match(job.error, /stalled/);
  } finally {
    await stub.close();
  }
});

test('loop: multi-stage — stage 2 brief is delivered only after stage 1 verifies', async () => {
  const ws = makeWorkspace();
  fs.writeFileSync(
    path.join(ws, 'check2.js'),
    "const v = require('./impl2.js'); process.exit(v === 'two' ? 0 : 1);\n"
  );
  const stub = await startStub({
    nCtx: 65536,
    slots: 1,
    model: 'Qwen3.6-test',
    completions: (body, attempt) => {
      if (attempt === 1) return toolCallMsg([{ name: 'write_file', args: { path: 'impl.js', content: 'module.exports = 42;\n' } }]);
      if (attempt === 2) return toolCallMsg([{ name: 'stage_done', args: { summary: 'stage one' } }]);
      if (attempt === 3) return toolCallMsg([{ name: 'write_file', args: { path: 'impl2.js', content: "module.exports = 'two';\n" } }]);
      return toolCallMsg([{ name: 'stage_done', args: { summary: 'stage two' } }]);
    },
  });
  try {
    const job = await runCodeLoop(loopConfig(stub.url), {
      specs: ['stage one: impl.js exports 42', 'stage two: impl2.js exports "two"'],
      workspace: ws,
      testCmds: ['node check.js', 'node check2.js'],
      maxTokens: 512,
    });
    assert.strictEqual(job.state, 'done');
    assert.deepStrictEqual(job.loop.stagesCompleted, [0, 1]);
    assert.deepStrictEqual(job.loop.stageSummaries, ['stage one', 'stage two']);
    // The next brief rode back in the stage_done tool result.
    const req3 = stub.requests.filter((r) => r.path === '/v1/chat/completions')[2];
    const toolMsg = req3.body.messages.filter((m) => m.role === 'tool').pop();
    assert.match(toolMsg.content, /stage two: impl2\.js/);
  } finally {
    await stub.close();
  }
});

test('loop: mismatched spec/test-cmd counts and a missing workspace are refused up front', async () => {
  await assert.rejects(
    runCodeLoop({ ...DEFAULTS, servers: [], sources: [] }, {
      specs: ['a', 'b', 'c'],
      workspace: SANDBOX,
      testCmds: ['x', 'y'],
    }),
    (err) => err instanceof DelegationError && /3 spec\(s\) but 2 test command\(s\)/.test(err.message)
  );
  await assert.rejects(
    runCodeLoop({ ...DEFAULTS, servers: [], sources: [] }, {
      specs: ['a'],
      workspace: path.join(SANDBOX, 'does-not-exist'),
      testCmds: ['x'],
    }),
    (err) => err instanceof DelegationError && /workspace is not a directory/.test(err.message)
  );
});
