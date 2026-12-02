'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const test = require('node:test');
const assert = require('node:assert');

const { dispatchTool, runStageChecks } = require('../src/toolloop');

function workspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-units-'));
}

function ctxFor(ws, extra = {}) {
  const events = [];
  return {
    ws,
    protect: [],
    state: { writes: [], testRuns: [], stageIdx: 0 },
    testCmd: 'node -e "process.exit(0)"',
    testTimeoutMs: 30000,
    onEvent: (e) => events.push(e),
    elapsed: () => 0,
    events,
    ...extra,
  };
}

const parse = (r) => JSON.parse(r.content);

test('write_file writes inside the workspace and records it', () => {
  const ws = workspace();
  const ctx = ctxFor(ws);
  const r = dispatchTool(ctx, 'write_file', { path: 'a/b.txt', content: 'hi' });
  assert.strictEqual(r.invalid, false);
  assert.strictEqual(fs.readFileSync(path.join(ws, 'a', 'b.txt'), 'utf8'), 'hi');
  assert.strictEqual(ctx.state.writes.length, 1);
  const file = ctx.state.writes[0].file;
  assert.ok(file === 'a/b.txt' || file === 'a\\b.txt', `expected 'a/b.txt' or 'a\\b.txt', got '${file}'`);
  assert.strictEqual(ctx.events[0].type, 'write');
});

test('write_file refuses a path that escapes the workspace', () => {
  const ws = workspace();
  const ctx = ctxFor(ws);
  const uniqueName = `../escape-${Date.now()}.txt`;
  const r = dispatchTool(ctx, 'write_file', { path: uniqueName, content: 'x' });
  assert.strictEqual(r.invalid, true);
  const parsed = parse(r);
  assert.match(parsed.error, /escapes/);
  assert.strictEqual(fs.existsSync(path.join(ws, uniqueName)), false);
});

test('write_file refuses a protected file', () => {
  const ws = workspace();
  const ctx = ctxFor(ws, { protect: ['check.js'] });
  const r = dispatchTool(ctx, 'write_file', { path: 'check.js', content: 'x' });
  assert.strictEqual(r.invalid, true);
  const parsed = parse(r);
  assert.match(parsed.error, /protected/);
  assert.strictEqual(fs.existsSync(path.join(ws, 'check.js')), false);
});

test('write_file refuses non-string content', () => {
  const ws = workspace();
  const ctx = ctxFor(ws);
  const r = dispatchTool(ctx, 'write_file', { path: 'x.txt', content: 42 });
  assert.strictEqual(r.invalid, true);
  const parsed = parse(r);
  assert.match(parsed.error, /string/);
});

// 2026-11-02: a missing path resolved to the workspace itself and writeFileSync threw EISDIR, killing the loop.
test('write_file refuses a missing path or a directory instead of crashing', () => {
  const ws = workspace();
  fs.mkdirSync(path.join(ws, 'sub'));
  const ctx = ctxFor(ws);
  for (const p of [undefined, '', '.', 'sub']) {
    const r = dispatchTool(ctx, 'write_file', { path: p, content: 'x' });
    assert.strictEqual(r.invalid, true, 'path ' + p);
    assert.match(parse(r).error, /file path/);
  }
  assert.strictEqual(ctx.state.writes.length, 0);
});

test('read_file and list_dir', () => {
  const ws = workspace();
  fs.writeFileSync(path.join(ws, 'one.txt'), '1');
  fs.mkdirSync(path.join(ws, 'sub'));
  
  const ctx = ctxFor(ws);
  
  const rRead = dispatchTool(ctx, 'read_file', { path: 'one.txt' });
  assert.strictEqual(rRead.invalid, false);
  assert.strictEqual(parse(rRead).content, '1');
  
  const rMissing = dispatchTool(ctx, 'read_file', { path: 'missing.txt' });
  assert.strictEqual(rMissing.invalid, true);
  
  const rList = dispatchTool(ctx, 'list_dir', {});
  assert.strictEqual(rList.invalid, false);
  assert.deepStrictEqual(parse(rList).entries, ['one.txt', 'sub/']);
});

test('run_tests runs ctx.testCmd and records the result', () => {
  const ws = workspace();
  const ctx = ctxFor(ws, { testCmd: 'node -e "process.exit(1)"' });
  const r = dispatchTool(ctx, 'run_tests', {});
  assert.strictEqual(r.invalid, false);
  assert.strictEqual(parse(r).passed, false);
  assert.strictEqual(ctx.state.testRuns.length, 1);
  assert.ok(ctx.events.some((e) => e.type === 'tests'));
});

test('an unknown tool is invalid', () => {
  const ws = workspace();
  const ctx = ctxFor(ws);
  const r = dispatchTool(ctx, 'rm_rf', {});
  assert.strictEqual(r.invalid, true);
  const parsed = parse(r);
  assert.match(parsed.error, /unknown tool/);
});

test('runStageChecks passes when every stage passes', () => {
  const ws = workspace();
  const result = runStageChecks({ ws, testCmds: ['node -e "process.exit(0)"'], stageIdx: 2, testTimeoutMs: 30000 });
  assert.deepStrictEqual(result, { ok: true });
});

test('runStageChecks stops at the first failing stage', () => {
  const ws = workspace();
  const result = runStageChecks({ ws, testCmds: ['node -e "process.exit(0)"', 'node -e "process.exit(3)"'], stageIdx: 1, testTimeoutMs: 30000 });
  assert.strictEqual(result.ok, false);
  assert.ok(result.failures !== undefined);
});

test('runStageChecks only checks stages up to stageIdx', () => {
  const ws = workspace();
  const result = runStageChecks({ ws, testCmds: ['node -e "process.exit(0)"', 'node -e "process.exit(3)"'], stageIdx: 0, testTimeoutMs: 30000 });
  assert.deepStrictEqual(result, { ok: true });
});
