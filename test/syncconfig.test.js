'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const test = require('node:test');
const assert = require('node:assert');

const { discoverConfigs, planSync } = require('../src/syncconfig');

const tmpDirs = [];

function makeHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-sync-'));
  tmpDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('discoverConfigs finds .claude, .claude-orca* dirs with settings.json, and swap profiles', () => {
  const home = makeHome();
  fs.mkdirSync(path.join(home, '.claude'));
  fs.mkdirSync(path.join(home, '.claude-orca'));
  fs.writeFileSync(path.join(home, '.claude-orca', 'settings.json'), '{}');
  fs.mkdirSync(path.join(home, '.claude-orca-x'));
  fs.writeFileSync(path.join(home, '.claude-orca-x', 'settings.json'), '{}');
  fs.mkdirSync(path.join(home, '.claude-orca-empty'));
  const p1 = path.join(home, '.claude-swap-backup', 'sessions', 'p1');
  fs.mkdirSync(p1, { recursive: true });
  fs.writeFileSync(path.join(p1, 'settings.json'), '{}');

  const configs = discoverConfigs(home);
  assert.deepStrictEqual(configs.map((c) => c.name), ['.claude', '.claude-orca', '.claude-orca-x', 'p1']);
  assert.strictEqual(configs.filter((c) => c.isMaster).length, 1);
  assert.strictEqual(configs[0].isMaster, true);
  for (const c of configs.slice(1)) {
    assert.strictEqual(c.isMaster, false);
  }
});

test('discoverConfigs on an empty home returns []', () => {
  const home = makeHome();
  assert.deepStrictEqual(discoverConfigs(home), []);
});

test('planSync reports a master skill missing in a .claude-orca target', () => {
  const home = makeHome();
  const master = path.join(home, '.claude');
  fs.mkdirSync(path.join(master, 'skills', 'demo'), { recursive: true });
  fs.writeFileSync(path.join(master, 'skills', 'demo', 'SKILL.md'), '# demo');
  fs.writeFileSync(path.join(master, 'settings.json'), JSON.stringify({ hooks: {} }));
  const target = path.join(home, '.claude-orca');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'settings.json'), '{}');

  const plan = planSync(discoverConfigs(home));
  assert.ok(plan.skills.length > 0);
});
