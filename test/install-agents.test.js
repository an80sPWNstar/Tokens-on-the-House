'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const test = require('node:test');
const assert = require('node:assert/strict');

const { listAgentFiles, sameDir, installAgents, checkAgents } = require('../src/install-agents');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-install-agents-'));

test.after(() => {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
});

test('listAgentFiles on a missing directory returns []', () => {
  const missing = path.join(SANDBOX, 'missing-dir');
  assert.deepEqual(listAgentFiles(missing), []);
});

test('listAgentFiles returns sorted .md basenames only', () => {
  const dir = path.join(SANDBOX, 'agents-list');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'b.md'), 'b');
  fs.writeFileSync(path.join(dir, 'a.md'), 'a');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'notes');
  fs.mkdirSync(path.join(dir, 'subdir'));
  assert.deepEqual(listAgentFiles(dir), ['a.md', 'b.md']);
});

test('sameDir(p, p) is true for an existing directory', () => {
  const dir = path.join(SANDBOX, 'same-dir-1');
  fs.mkdirSync(dir, { recursive: true });
  assert.strictEqual(sameDir(dir, dir), true);
});

test('sameDir(p, q) is false for two different existing directories', () => {
  const p = path.join(SANDBOX, 'same-dir-p');
  const q = path.join(SANDBOX, 'same-dir-q');
  fs.mkdirSync(p, { recursive: true });
  fs.mkdirSync(q, { recursive: true });
  assert.strictEqual(sameDir(p, q), false);
});

test('sameDir with a missing path is false', () => {
  const p = path.join(SANDBOX, 'same-dir-existing');
  const missing = path.join(SANDBOX, 'same-dir-missing');
  fs.mkdirSync(p, { recursive: true });
  assert.strictEqual(sameDir(p, missing), false);
  assert.strictEqual(sameDir(missing, p), false);
});

test('installAgents copies .md files, skips .txt, leaves unrelated files, returns correct counts', () => {
  const repo = path.join(SANDBOX, 'repo-copy');
  const claude = path.join(SANDBOX, 'claude-copy');
  const agentsSrc = path.join(repo, 'agents');
  const agentsDst = path.join(claude, 'agents');
  fs.mkdirSync(agentsSrc, { recursive: true });
  fs.mkdirSync(agentsDst, { recursive: true });
  fs.writeFileSync(path.join(agentsSrc, 'a.md'), 'content a');
  fs.writeFileSync(path.join(agentsSrc, 'b.md'), 'content b');
  fs.writeFileSync(path.join(agentsSrc, 'notes.txt'), 'skip me');
  fs.writeFileSync(path.join(agentsDst, 'keep.md'), 'keep this');

  const messages = [];
  const say = (msg) => messages.push(msg);
  const result = installAgents(repo, claude, say);

  assert.deepEqual(result, { copied: 2, total: 2, linked: false });
  assert.ok(messages.some(m => m.includes('agents installed: 2')));
  assert.strictEqual(fs.readFileSync(path.join(agentsDst, 'a.md'), 'utf8'), 'content a');
  assert.strictEqual(fs.readFileSync(path.join(agentsDst, 'b.md'), 'utf8'), 'content b');
  assert.strictEqual(fs.readFileSync(path.join(agentsDst, 'keep.md'), 'utf8'), 'keep this');
  assert.strictEqual(fs.existsSync(path.join(agentsDst, 'notes.txt')), false);
});

test('installAgents overwrites destination when source changed', () => {
  const repo = path.join(SANDBOX, 'repo-overwrite');
  const claude = path.join(SANDBOX, 'claude-overwrite');
  const agentsSrc = path.join(repo, 'agents');
  const agentsDst = path.join(claude, 'agents');
  fs.mkdirSync(agentsSrc, { recursive: true });
  fs.writeFileSync(path.join(agentsSrc, 'a.md'), 'original');

  const say = () => {};
  installAgents(repo, claude, say);
  assert.strictEqual(fs.readFileSync(path.join(agentsDst, 'a.md'), 'utf8'), 'original');

  fs.writeFileSync(path.join(agentsSrc, 'a.md'), 'updated');
  installAgents(repo, claude, say);
  assert.strictEqual(fs.readFileSync(path.join(agentsDst, 'a.md'), 'utf8'), 'updated');
});

test('installAgents when source agents/ missing returns zeros and warns', () => {
  const repo = path.join(SANDBOX, 'repo-missing-agents');
  const claude = path.join(SANDBOX, 'claude-missing-agents');
  fs.mkdirSync(repo, { recursive: true });

  const messages = [];
  const say = (msg) => messages.push(msg);
  const result = installAgents(repo, claude, say);

  assert.deepEqual(result, { copied: 0, total: 0, linked: false });
  assert.ok(messages.some(m => m.startsWith('WARNING')));
});

test('checkAgents reports missing before install, present after, and modified as missing', () => {
  const repo = path.join(SANDBOX, 'repo-check');
  const claude = path.join(SANDBOX, 'claude-check');
  const agentsSrc = path.join(repo, 'agents');
  const agentsDst = path.join(claude, 'agents');
  fs.mkdirSync(agentsSrc, { recursive: true });
  fs.writeFileSync(path.join(agentsSrc, 'a.md'), 'a content');
  fs.writeFileSync(path.join(agentsSrc, 'b.md'), 'b content');

  const before = checkAgents(repo, claude);
  assert.deepEqual(before, { present: 0, total: 2, missing: ['a.md', 'b.md'] });

  const say = () => {};
  installAgents(repo, claude, say);

  const after = checkAgents(repo, claude);
  assert.deepEqual(after, { present: 2, total: 2, missing: [] });

  fs.writeFileSync(path.join(agentsDst, 'b.md'), 'modified b');
  const modified = checkAgents(repo, claude);
  assert.strictEqual(modified.present, 1);
  assert.deepEqual(modified.missing, ['b.md']);
});

test('end to end: install.js --check in sandbox exits 1 and mentions agents', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-e2e-agents-'));
  try {
    const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'install.js'), '--check'], {
      env: { ...process.env, HOME: sandbox, USERPROFILE: sandbox },
      encoding: 'utf8'
    });
    assert.strictEqual(res.status, 1);
    assert.ok(res.stdout.includes('agents: '));
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});
