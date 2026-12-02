'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-allowwrite-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'allowwrite-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { dispatchTool, isAllowed, commonBrief } = require('../src/toolloop');

function ctxFor(ws, extra = {}) {
  return {
    ws,
    protect: [],
    state: { writes: [], testRuns: [], stageIdx: 0, idleTestRuns: 0, lastTest: null },
    testCmd: 'node -e "process.exit(0)"',
    testTimeoutMs: 30000,
    onEvent: () => {},
    elapsed: () => 0,
    ...extra,
  };
}

function newWs() {
  return fs.mkdtempSync(path.join(SANDBOX, 'ws-'));
}

// 1. isAllowed tests
test('isAllowed matches exact file, directory prefixes, case, backslashes, empty/undefined', () => {
  // exact file match
  assert.strictEqual(isAllowed('a.js', ['a.js']), true);
  // directory prefix without trailing slash
  assert.strictEqual(isAllowed('src/a.js', ['src']), true);
  // directory prefix with trailing slash
  assert.strictEqual(isAllowed('src/a.js', ['src/']), true);
  // not matched when prefix is only a prefix of a different segment
  assert.strictEqual(isAllowed('srcx/a.js', ['src']), false);
  // case-insensitive match
  assert.strictEqual(isAllowed('SRC/A.js', ['src/a.js']), true);
  // backslash entry matches forward-slash path
  assert.strictEqual(isAllowed('src/lib/x.js', ['src\\lib']), true);
  // empty array allows everything
  assert.strictEqual(isAllowed('anything.js', []), true);
  // undefined allowWrite allows everything
  assert.strictEqual(isAllowed('anything.js', undefined), true);
});

// 2. allowed write succeeds
test('write_file succeeds for allowed path', async () => {
  const ws = newWs();
  const ctx = ctxFor(ws, { allowWrite: ['allowed/'] });
  const relPath = 'allowed/file.txt';
  const content = JSON.stringify({ ok: true });
  const result = await dispatchTool(ctx, 'write_file', { path: relPath, content });
  assert.strictEqual(result.invalid, false);
  const parsed = JSON.parse(result.content);
  assert.strictEqual(parsed.ok, true);
  const absPath = path.join(ws, relPath);
  const onDisk = fs.readFileSync(absPath, 'utf8');
  assert.strictEqual(onDisk, content);
});

// 3. write outside allowlist is refused
test('write_file refuses path outside allowlist', async () => {
  const ws = newWs();
  const ctx = ctxFor(ws, { allowWrite: ['allowed/'] });
  const relPath = 'outside/file.txt';
  const content = JSON.stringify({ ok: true });
  const result = await dispatchTool(ctx, 'write_file', { path: relPath, content });
  assert.strictEqual(result.invalid, true);
  const parsed = JSON.parse(result.content);
  const prefix = "outside this task's file list: ";
  assert.ok(parsed.error.startsWith(prefix), parsed.error);
  const absPath = path.join(ws, relPath);
  assert.ok(!fs.existsSync(absPath), 'file should not exist');
});

// 4. pre-existing file outside list is untouched
test('write_file does not overwrite existing file outside allowlist', async () => {
  const ws = newWs();
  const relPath = 'notes.txt';
  const original = 'user edits, not committed';
  fs.writeFileSync(path.join(ws, relPath), original, 'utf8');
  const ctx = ctxFor(ws, { allowWrite: ['allowed/'] });
  const newContent = JSON.stringify({ ok: true });
  const result = await dispatchTool(ctx, 'write_file', { path: relPath, content: newContent });
  assert.strictEqual(result.invalid, true);
  const parsed = JSON.parse(result.content);
  const prefix = "outside this task's file list: ";
  assert.ok(parsed.error.startsWith(prefix), parsed.error);
  const after = fs.readFileSync(path.join(ws, relPath), 'utf8');
  assert.strictEqual(after, original);
});

// 5. protect beats allowlist
test('protect list overrides allowWrite', async () => {
  const ws = newWs();
  const ctx = ctxFor(ws, { allowWrite: ['tests/'], protect: ['tests/'] });
  const relPath = 'tests/a.test.js';
  const content = JSON.stringify({ ok: true });
  const result = await dispatchTool(ctx, 'write_file', { path: relPath, content });
  assert.strictEqual(result.invalid, true);
  const parsed = JSON.parse(result.content);
  const prefix = 'protected file, do not modify: ';
  assert.ok(parsed.error.startsWith(prefix), parsed.error);
  const absPath = path.join(ws, relPath);
  assert.ok(!fs.existsSync(absPath), 'protected file should not be created');
});

// 6. missing allowWrite allows all writes
test('write_file succeeds when allowWrite is missing', async () => {
  const ws = newWs();
  const ctx = ctxFor(ws); // no allowWrite property
  const relPath = 'any/new.js';
  const content = JSON.stringify({ ok: true });
  const result = await dispatchTool(ctx, 'write_file', { path: relPath, content });
  assert.strictEqual(result.invalid, false);
  const parsed = JSON.parse(result.content);
  assert.strictEqual(parsed.ok, true);
  const absPath = path.join(ws, relPath);
  const onDisk = fs.readFileSync(absPath, 'utf8');
  assert.strictEqual(onDisk, content);
});

// 7. commonBrief includes or omits allowWrite line
test('commonBrief formats allowWrite list correctly', () => {
  const briefWith = commonBrief({
    testCmd: '',
    protect: [],
    stages: [],
    allowWrite: ['a.js', 'src/'],
  });
  assert.ok(briefWith.includes('- You may write only: a.js, src/'), briefWith);

  const briefWithout = commonBrief({
    testCmd: '',
    protect: [],
    stages: [],
    // allowWrite omitted
  });
  assert.ok(!briefWithout.includes('You may write only'), briefWithout);
});
