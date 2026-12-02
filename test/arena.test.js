'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arena = require('../src/arena');
const { DelegationError } = require('../src/delegate');

/* ------------------------------------------------------------------ *
 * A throwaway bench on disk: seed, gate suite, hidden exam.
 * ------------------------------------------------------------------ */

function makeBench() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-test-'));
  const bench = path.join(root, 'bench', 'toy');
  fs.mkdirSync(path.join(bench, 'seed', 'src'), { recursive: true });
  fs.mkdirSync(path.join(bench, 'seed', 'test'), { recursive: true });
  fs.mkdirSync(path.join(bench, 'spec'), { recursive: true });
  fs.mkdirSync(path.join(bench, 'hidden'), { recursive: true });

  fs.writeFileSync(path.join(bench, 'seed', 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(path.join(bench, 'seed', 'src', 'given.js'), 'export const K = 2;\n');
  fs.writeFileSync(
    path.join(bench, 'seed', 'test', 'phase1.test.js'),
    "import { test } from 'node:test';\n" +
      "import assert from 'node:assert/strict';\n" +
      "import { twice } from '../src/impl.js';\n" +
      "test('twice', () => { assert.equal(twice(2), 4); });\n"
  );
  fs.writeFileSync(
    path.join(bench, 'hidden', 'exam.test.js'),
    "import { test } from 'node:test';\n" +
      "import assert from 'node:assert/strict';\n" +
      "import { twice } from '../src/impl.js';\n" +
      "test('exam twice', () => { assert.equal(twice(5), 10); });\n"
  );
  fs.writeFileSync(path.join(bench, 'spec', 'phase1.md'), '# toy\n\nExport `twice(n)`.\n');

  const spec = {
    name: 'toy-arena',
    root: 'bench',
    contestants: [
      { id: 'local1', kind: 'local', box: 'nowhere', label: 'a local box' },
      { id: 'ext', kind: 'external', driver: 'human', label: 'an external driver' },
    ],
    tiers: [{ id: 't1', bench: 'toy', caps: { testTimeoutSec: 60 } }],
  };
  const specPath = path.join(root, 'toy.arena.json');
  fs.writeFileSync(specPath, JSON.stringify(spec, null, 2));
  return { root, bench, specPath };
}

/* ------------------------------------------------------------------ *
 * Spec loading
 * ------------------------------------------------------------------ */

test('loadSpec reads a spec and resolves its directories', () => {
  const { specPath, bench } = makeBench();
  const spec = arena.loadSpec(specPath);
  assert.equal(spec.name, 'toy-arena');
  assert.equal(arena.benchDir(spec, spec.tiers[0]), bench);
  assert.equal(
    arena.workspaceDir(spec, spec.tiers[0], spec.contestants[0]),
    path.join(bench, 'ws-local1')
  );
});

test('loadSpec rejects a spec with no contestants or no tiers', () => {
  const { root } = makeBench();
  const bad1 = path.join(root, 'bad1.json');
  fs.writeFileSync(bad1, JSON.stringify({ name: 'x', contestants: [], tiers: [{ id: 'a', bench: 'toy' }] }));
  assert.throws(() => arena.loadSpec(bad1), DelegationError);

  const bad2 = path.join(root, 'bad2.json');
  fs.writeFileSync(bad2, JSON.stringify({ name: 'x', contestants: [{ id: 'a', box: 'b' }], tiers: [] }));
  assert.throws(() => arena.loadSpec(bad2), DelegationError);
});

test('loadSpec rejects duplicate ids and a local contestant with no box', () => {
  const { root } = makeBench();
  const dup = path.join(root, 'dup.json');
  fs.writeFileSync(dup, JSON.stringify({
    name: 'x',
    contestants: [{ id: 'a', box: 'b' }, { id: 'a', box: 'c' }],
    tiers: [{ id: 't', bench: 'toy' }],
  }));
  assert.throws(() => arena.loadSpec(dup), /duplicate contestant/);

  const noBox = path.join(root, 'nobox.json');
  fs.writeFileSync(noBox, JSON.stringify({
    name: 'x',
    contestants: [{ id: 'a' }],
    tiers: [{ id: 't', bench: 'toy' }],
  }));
  assert.throws(() => arena.loadSpec(noBox), /names no box/);
});

test('loadSpec fails loudly on a missing file', () => {
  assert.throws(() => arena.loadSpec('no/such/spec.json'), /no arena spec/);
});

/* ------------------------------------------------------------------ *
 * Deadline arithmetic
 * ------------------------------------------------------------------ */

test('resolveDeadline turns a wall clock into the next occurrence', () => {
  const now = new Date('2026-08-23T22:00:00').getTime();
  const at7 = arena.resolveDeadline('07:00', now);
  const d = new Date(at7);
  assert.equal(d.getHours(), 7);
  assert.equal(d.getMinutes(), 0);
  assert.ok(at7 > now, 'must be in the future');
  assert.ok(at7 - now < 24 * 3600 * 1000, 'and within a day');
});

test('resolveDeadline accepts an ISO stamp and rejects nonsense', () => {
  assert.equal(arena.resolveDeadline(null), null);
  assert.equal(arena.resolveDeadline('not a time'), null);
  const iso = '2026-08-24T07:00:00.000Z';
  assert.equal(arena.resolveDeadline(iso), Date.parse(iso));
});

test('budgetMs caps a tier by what is left of the window', () => {
  const tier = { caps: { timecapSec: 3600 } };
  const now = Date.now();
  assert.equal(arena.budgetMs(tier, null, now), 3600 * 1000, 'no deadline means the tier cap');

  const plenty = now + 10 * 3600 * 1000;
  assert.equal(arena.budgetMs(tier, plenty, now), 3600 * 1000);

  const tight = now + 50 * 60 * 1000; // 50 min, minus a 20 min reserve
  const b = arena.budgetMs(tier, tight, now);
  assert.ok(b > 0 && b < 3600 * 1000, `expected a squeezed budget, got ${b}`);

  const none = now + 10 * 60 * 1000;
  assert.equal(arena.budgetMs(tier, none, now), null, 'too little time means skip');
});

/* ------------------------------------------------------------------ *
 * Workspaces, grading, packets
 * ------------------------------------------------------------------ */

test('prepareWorkspace copies the seed and wipes what was there', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const c = spec.contestants[0];

  const ws = arena.prepareWorkspace(spec, tier, c);
  assert.ok(fs.existsSync(path.join(ws, 'src', 'given.js')));
  assert.ok(fs.existsSync(path.join(ws, 'test', 'phase1.test.js')));

  fs.writeFileSync(path.join(ws, 'leftover.txt'), 'stale');
  arena.prepareWorkspace(spec, tier, c);
  assert.equal(fs.existsSync(path.join(ws, 'leftover.txt')), false, 'a reseed must be clean');
});

test('the default grader fails an empty workspace and passes a correct one', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const c = spec.contestants[0];
  const ws = arena.prepareWorkspace(spec, tier, c);

  const empty = arena.gradeContestant(spec, tier, c);
  assert.equal(empty.gatePassed, 0, 'nothing implemented, nothing passes');
  assert.equal(empty.gateTotal, 1);

  fs.writeFileSync(path.join(ws, 'src', 'impl.js'), 'export const twice = (n) => n * 2;\n');
  const good = arena.gradeContestant(spec, tier, c);
  assert.equal(good.gatePassed, 1);
  assert.equal(good.exam.pass, 1);
  assert.equal(good.exam.fail, 0);
});

test('a wrong implementation fails the hidden exam it cannot see', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const c = spec.contestants[0];
  const ws = arena.prepareWorkspace(spec, tier, c);

  // Passes the visible gate (twice(2) === 4) but is not doubling at all.
  fs.writeFileSync(path.join(ws, 'src', 'impl.js'), 'export const twice = (n) => (n === 2 ? 4 : 0);\n');
  const g = arena.gradeContestant(spec, tier, c);
  assert.equal(g.gatePassed, 1, 'the gate is fooled');
  assert.equal(g.exam.fail, 1, 'the hidden exam is not');
});

test('grading leaves no exam files behind in the workspace', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const c = spec.contestants[0];
  const ws = arena.prepareWorkspace(spec, tier, c);
  fs.writeFileSync(path.join(ws, 'src', 'impl.js'), 'export const twice = (n) => n * 2;\n');
  arena.gradeContestant(spec, tier, c);
  assert.equal(fs.existsSync(path.join(ws, 'exam')), false, 'the exam must not stay in the workspace');
});

test('contestantFiles reports only what the contestant added', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const c = spec.contestants[0];
  const ws = arena.prepareWorkspace(spec, tier, c);
  fs.writeFileSync(path.join(ws, 'src', 'impl.js'), 'export const twice = (n) => n * 2;\n');
  const files = arena.contestantFiles(arena.benchDir(spec, tier), ws).map((f) => f.file);
  assert.deepEqual(files, ['src/impl.js'], 'seed files are not the contestant’s work');
});

test('defaultSpecFiles and testCommands come from the bench, in phase order', () => {
  const { specPath, bench } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  assert.deepEqual(arena.defaultSpecFiles(bench), [path.join('spec', 'phase1.md')]);
  assert.deepEqual(arena.testCommands(bench, tier), ['node --test test/phase1.test.js']);
  assert.deepEqual(
    arena.testCommands(bench, { testCmds: ['custom cmd'] }),
    ['custom cmd'],
    'a tier may override the commands'
  );
});

test('an external packet names the workspace, the specs and the bans', () => {
  const { specPath, bench } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const ext = spec.contestants[1];
  const packet = arena.externalPacket(spec, tier, ext);
  assert.match(packet, /ws-ext/, 'names its own workspace');
  assert.match(packet, /phase1\.md/, 'lists the spec');
  assert.match(packet, /node --test test\/phase1\.test\.js/, 'gives the test command');
  assert.ok(packet.includes(path.join(bench, 'hidden')), 'bans the hidden exam');
  assert.match(packet, /Write whole files only/);
});

/* ------------------------------------------------------------------ *
 * Ledger and reporting
 * ------------------------------------------------------------------ */

test('the ledger appends and the latest entry per cell wins', () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  // Keep the ledger inside the temp tree rather than the user's home.
  const prev = process.env.LANLLM_HOME;
  process.env.LANLLM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-home-'));
  try {
    arena.record(spec, { kind: 'result', tier: 't1', contestant: 'local1', status: 'ran', run: { seconds: 1 } });
    arena.record(spec, { kind: 'result', tier: 't1', contestant: 'local1', status: 'graded', run: { seconds: 2 } });
    arena.record(spec, { kind: 'start', tier: 't1', contestant: 'ext' });

    const all = arena.readLedger(spec);
    assert.equal(all.length, 3, 'every line is kept');
    const latest = arena.latestResults(spec);
    assert.equal(latest.length, 1, 'one row per tier/contestant');
    assert.equal(latest[0].status, 'graded', 'the newer entry supersedes');

    const report = arena.renderReport(spec);
    assert.match(report, /toy-arena/);
    assert.match(report, /t1/);
  } finally {
    if (prev === undefined) delete process.env.LANLLM_HOME;
    else process.env.LANLLM_HOME = prev;
  }
});

test('configWithArenaServers merges spec endpoints over the config', () => {
  const config = { servers: [{ name: 'a', url: 'http://a' }] };
  const spec = { servers: [{ name: 'b', url: 'http://b' }, { name: 'a', url: 'http://a2' }] };
  const merged = arena.configWithArenaServers(config, spec);
  const byName = Object.fromEntries(merged.servers.map((s) => [s.name, s.url]));
  assert.equal(byName.a, 'http://a2', 'the spec wins for a name the config also has');
  assert.equal(byName.b, 'http://b');
  assert.equal(config.servers.length, 1, 'the original config is not mutated');
});

test('a spec with no extra servers is returned untouched', () => {
  const config = { servers: [{ name: 'a', url: 'http://a' }] };
  assert.equal(arena.configWithArenaServers(config, { name: 'x' }), config);
});

/* ------------------------------------------------------------------ *
 * Running an external contestant records, rather than pretends
 * ------------------------------------------------------------------ */

test('runOne on an external contestant writes a packet and awaits', async () => {
  const { specPath, bench } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const ext = spec.contestants[1];

  const prev = process.env.LANLLM_HOME;
  process.env.LANLLM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-home-'));
  try {
    const entry = await arena.runOne({}, spec, tier, ext);
    assert.equal(entry.status, 'awaiting-external');
    assert.ok(fs.existsSync(entry.packetPath), 'the packet is written next to the workspace');
    assert.match(fs.readFileSync(entry.packetPath, 'utf8'), /ws-ext/);
    assert.ok(fs.existsSync(path.join(bench, 'ws-ext')), 'and the workspace is seeded');
  } finally {
    if (prev === undefined) delete process.env.LANLLM_HOME;
    else process.env.LANLLM_HOME = prev;
  }
});

test('runOne skips a tier that cannot fit before the deadline', async () => {
  const { specPath } = makeBench();
  const spec = arena.loadSpec(specPath);
  const [tier] = spec.tiers;
  const local = spec.contestants[0];

  const prev = process.env.LANLLM_HOME;
  process.env.LANLLM_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'arena-home-'));
  try {
    const entry = await arena.runOne({}, spec, tier, local, { deadlineMs: Date.now() + 60 * 1000 });
    assert.equal(entry.status, 'skipped');
    assert.match(entry.reason, /not enough time/);
  } finally {
    if (prev === undefined) delete process.env.LANLLM_HOME;
    else process.env.LANLLM_HOME = prev;
  }
});
