'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { runCodeLoop } = require('./toolloop');
const { DelegationError } = require('./delegate');

/**
 * The arena: many contestants, escalating tiers, pluggable everything.
 *
 * `lanllm code` answers one question — can THIS box finish THIS spec. The
 * arena answers the comparative one: which of several contestants does better,
 * on a ladder of tasks, under a wall-clock deadline, with the scoring written
 * down where a later session can read it.
 *
 * Three deliberate design choices, because the shape of the next comparison is
 * never the shape of the last one:
 *
 *   1. A contestant is an (endpoint, model, sampling) triple, NOT a box. The
 *      same GGUF on two boxes is two contestants; two quants on one box is two
 *      contestants. That is what makes hardware-vs-hardware measurable.
 *   2. Contestants that this process cannot drive are first-class. A Claude
 *      subagent, a hosted API, a human — `kind: 'external'` prepares the
 *      workspace, emits an instruction packet, and waits to be graded. The
 *      arena never pretends it ran something it did not.
 *   3. Running and grading are both replaceable per tier (`tier.runner`,
 *      `tier.grader` — module paths). The built-ins cover the code-loop /
 *      node-test case; anything else plugs in without touching this file.
 *
 * Everything lands in a ledger on disk under the run directory, so a fresh
 * session — or the user in the morning — can render the scorecard without
 * replaying the night.
 */

/** Reserve at the end of the window: enough to restore services and report. */
const DEADLINE_RESERVE_MS = 20 * 60 * 1000;

/* ------------------------------------------------------------------ *
 * Spec loading
 * ------------------------------------------------------------------ */

/**
 * An arena spec is JSON (or a .js module exporting the same object):
 *
 * {
 *   "name": "codernext-freeforall",
 *   "deadline": "07:00",              // local wall clock, next occurrence
 *   "root": "bench",                  // relative to the spec file
 *   "servers": [ { "name": "...", "url": "...", "backend": "llamacpp" } ],
 *   "contestants": [
 *     { "id": "cn-70", "kind": "local", "box": "cn-p100", "label": "...",
 *       "effort": null, "maxTokens": 12288 },
 *     { "id": "haiku", "kind": "external", "driver": "claude-subagent",
 *       "model": "haiku", "label": "Haiku subagent" }
 *   ],
 *   "tiers": [
 *     { "id": "t1-flappy", "bench": "flappy", "phases": 4,
 *       "caps": { "maxTurns": 140, "timecapSec": 5400, "testTimeoutSec": 180 },
 *       "runner": null, "grader": null }
 *   ]
 * }
 */
function loadSpec(specPath) {
  const full = path.resolve(specPath);
  if (!fs.existsSync(full)) throw new DelegationError(`no arena spec at ${specPath}`);
  const spec = /\.js$/i.test(full)
    ? require(full)
    : JSON.parse(fs.readFileSync(full, 'utf8'));

  if (!spec || typeof spec !== 'object') throw new DelegationError('arena spec is not an object');
  if (!Array.isArray(spec.contestants) || !spec.contestants.length) {
    throw new DelegationError('arena spec needs at least one contestant');
  }
  if (!Array.isArray(spec.tiers) || !spec.tiers.length) {
    throw new DelegationError('arena spec needs at least one tier');
  }

  const ids = new Set();
  for (const c of spec.contestants) {
    if (!c.id) throw new DelegationError('every contestant needs an id');
    if (ids.has(c.id)) throw new DelegationError(`duplicate contestant id: ${c.id}`);
    ids.add(c.id);
    c.kind = c.kind || 'local';
    if (c.kind === 'local' && !c.box) {
      throw new DelegationError(`contestant ${c.id} is local but names no box`);
    }
  }
  const tierIds = new Set();
  for (const t of spec.tiers) {
    if (!t.id) throw new DelegationError('every tier needs an id');
    if (tierIds.has(t.id)) throw new DelegationError(`duplicate tier id: ${t.id}`);
    tierIds.add(t.id);
    if (!t.bench) throw new DelegationError(`tier ${t.id} names no bench directory`);
  }

  spec.__dir = path.dirname(full);
  spec.__path = full;
  spec.root = spec.root || 'bench';
  return spec;
}

/** Bench directory for a tier, absolute. */
function benchDir(spec, tier) {
  return path.resolve(spec.__dir, spec.root, tier.bench);
}

/** Where a contestant works on a tier. One workspace per (tier, contestant). */
function workspaceDir(spec, tier, contestant) {
  return path.join(benchDir(spec, tier), `ws-${contestant.id}`);
}

/* ------------------------------------------------------------------ *
 * Deadline arithmetic
 * ------------------------------------------------------------------ */

/**
 * Resolve "07:00" to the next occurrence of that local wall-clock time.
 * An ISO timestamp is taken as given. Null means no deadline.
 */
function resolveDeadline(deadline, now = Date.now()) {
  if (!deadline) return null;
  if (/^\d{1,2}:\d{2}$/.test(deadline)) {
    const [h, m] = deadline.split(':').map(Number);
    const d = new Date(now);
    d.setSeconds(0, 0);
    d.setHours(h, m);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  const t = Date.parse(deadline);
  return Number.isNaN(t) ? null : t;
}

/**
 * How long a run may take, given the tier's own cap and what is left of the
 * window. Returns null when there is not enough time to bother starting.
 */
function budgetMs(tier, deadlineMs, now = Date.now()) {
  const tierCap = (tier.caps?.timecapSec ?? 3600) * 1000;
  if (!deadlineMs) return tierCap;
  const left = deadlineMs - now - DEADLINE_RESERVE_MS;
  if (left <= 5 * 60 * 1000) return null;
  return Math.min(tierCap, left);
}

/* ------------------------------------------------------------------ *
 * Workspace preparation
 * ------------------------------------------------------------------ */

/** Copy a directory tree. Node's cpSync, but tolerant of an absent source. */
function copyTree(from, to) {
  if (!fs.existsSync(from)) throw new DelegationError(`no seed directory at ${from}`);
  fs.mkdirSync(to, { recursive: true });
  fs.cpSync(from, to, { recursive: true });
}

/**
 * Seed a fresh workspace for one contestant on one tier.
 *
 * Always destructive: a tier is scored on what the contestant built this run,
 * and a workspace left over from an earlier attempt is the easiest way to
 * record a pass nobody earned.
 */
function prepareWorkspace(spec, tier, contestant) {
  const bench = benchDir(spec, tier);
  const seed = path.join(bench, 'seed');
  const ws = workspaceDir(spec, tier, contestant);
  fs.rmSync(ws, { recursive: true, force: true });
  copyTree(seed, ws);
  return ws;
}

/* ------------------------------------------------------------------ *
 * Grading
 * ------------------------------------------------------------------ */

function runNodeTest(cwd, args, timeoutMs = 300000) {
  // A child `node --test` inherits NODE_TEST_CONTEXT when the arena itself is
  // being run from a test, and that switches the child to the reporter its
  // parent expects — which this parser cannot read. Strip the runner's own
  // variables so grading looks the same however the arena was invoked.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.NODE_OPTIONS;
  const r = spawnSync(process.execPath, ['--test', ...args], {
    cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const num = (label) => {
    const m = out.match(new RegExp('ℹ ' + label + ' ([0-9]+)'));
    return m ? Number(m[1]) : 0;
  };
  const failures = [...out.matchAll(/^✖ (.+?) \(/gm)].map((m) => m[1]);
  return { pass: num('pass'), fail: num('fail'), failures, raw: out };
}

/** Phase suites come from the SEED, so a contestant cannot add or drop one. */
function phaseFiles(bench) {
  const dir = path.join(bench, 'seed', 'test');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^phase\d+\.test\.js$/.test(f)).sort();
}

/**
 * The built-in grader: every visible gate suite, then the hidden exam, which
 * visits the workspace only for the length of its own run and is removed
 * again. A contestant never sees the exam, before or after.
 */
function defaultGrader({ bench, ws, tier }) {
  const timeout = (tier.caps?.testTimeoutSec ?? 180) * 1000;
  const gate = phaseFiles(bench).map((f, i) => {
    const r = runNodeTest(ws, [`test/${f}`], timeout);
    return { phase: i + 1, file: f, pass: r.pass, fail: r.fail, ok: r.fail === 0 && r.pass > 0 };
  });

  let exam = null;
  const hiddenDir = path.join(bench, 'hidden');
  if (fs.existsSync(hiddenDir)) {
    const examDir = path.join(ws, 'exam');
    fs.rmSync(examDir, { recursive: true, force: true });
    fs.mkdirSync(examDir, { recursive: true });
    const files = fs.readdirSync(hiddenDir).filter((f) => /\.test\.js$/.test(f));
    for (const f of files) fs.copyFileSync(path.join(hiddenDir, f), path.join(examDir, f));
    const r = runNodeTest(ws, files.map((f) => `exam/${f}`), timeout);
    fs.rmSync(examDir, { recursive: true, force: true });
    exam = { pass: r.pass, fail: r.fail, failures: r.failures };
  }

  return {
    gate,
    exam,
    gatePassed: gate.filter((g) => g.ok).length,
    gateTotal: gate.length,
    files: contestantFiles(bench, ws),
  };
}

/** What the contestant actually wrote — seed filenames excluded. */
function contestantFiles(bench, ws) {
  const seedNames = new Set();
  const collect = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) collect(path.join(dir, e.name));
      else seedNames.add(e.name);
    }
  };
  collect(path.join(bench, 'seed'));

  const out = [];
  const walk = (dir, pre) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['test', 'node_modules', '.git', 'exam'].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, `${pre}${e.name}/`);
      else if (!seedNames.has(e.name)) {
        out.push({ file: `${pre}${e.name}`, bytes: fs.statSync(full).size });
      }
    }
  };
  if (fs.existsSync(ws)) walk(ws, '');
  return out;
}

/** Resolve a tier's grader: a module path, or the built-in. */
function graderFor(spec, tier) {
  if (!tier.grader) return defaultGrader;
  const mod = require(path.resolve(spec.__dir, tier.grader));
  const fn = typeof mod === 'function' ? mod : mod.grade;
  if (typeof fn !== 'function') {
    throw new DelegationError(`grader ${tier.grader} exports no grade function`);
  }
  return fn;
}

function gradeContestant(spec, tier, contestant) {
  const bench = benchDir(spec, tier);
  const ws = workspaceDir(spec, tier, contestant);
  return graderFor(spec, tier)({ bench, ws, tier, contestant, spec });
}

/* ------------------------------------------------------------------ *
 * Ledger
 * ------------------------------------------------------------------ */

function runDirFor(spec) {
  const base = process.env.LANLLM_HOME
    ? path.join(process.env.LANLLM_HOME, 'arena')
    : path.join(require('os').homedir(), '.lanllm', 'arena');
  return path.join(base, spec.name || 'arena');
}

function ledgerPath(spec) {
  return path.join(runDirFor(spec), 'ledger.jsonl');
}

/** Append-only, one JSON object per line — two writers cannot clobber a body. */
function record(spec, entry) {
  const p = ledgerPath(spec);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
}

function readLedger(spec) {
  const p = ledgerPath(spec);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

/** Latest entry per (tier, contestant) — a re-grade supersedes its predecessor. */
function latestResults(spec) {
  const byKey = new Map();
  for (const e of readLedger(spec)) {
    if (e.kind !== 'result') continue;
    byKey.set(`${e.tier}::${e.contestant}`, e);
  }
  return [...byKey.values()];
}

/* ------------------------------------------------------------------ *
 * Running
 * ------------------------------------------------------------------ */

/** Merge spec-declared endpoints into the loaded config, spec winning. */
function configWithArenaServers(config, spec) {
  if (!Array.isArray(spec.servers) || !spec.servers.length) return config;
  const byName = new Map((config.servers || []).map((s) => [s.name, s]));
  for (const s of spec.servers) byName.set(s.name, { ...(byName.get(s.name) || {}), ...s, enabled: true });
  return { ...config, servers: [...byName.values()] };
}

/**
 * The instruction packet for a contestant this process cannot drive. Written
 * next to the workspace so the run is auditable: whoever drove the external
 * contestant was working from exactly this text.
 */
function externalPacket(spec, tier, contestant) {
  const bench = benchDir(spec, tier);
  const ws = workspaceDir(spec, tier, contestant);
  const specs = (tier.specFiles || defaultSpecFiles(bench)).map((f) => path.join(bench, f));
  const cmds = testCommands(bench, tier);
  const protect = (tier.protect || ['test', 'src/constants.js', 'src/rng.js', 'package.json']).join(', ');

  return [
    `You are a coding contestant in a graded bake-off. Build the task in ${specs.length} phases, in order.`,
    '',
    `WORKSPACE (the only directory you may write to): ${ws}`,
    '',
    'SPECS — read them one at a time, in order:',
    ...specs.map((s, i) => `  ${i + 1}. ${s}`),
    '',
    'RULES:',
    '- Write whole files only. Read what exists before you start.',
    `- PROTECTED, never modify: ${protect}, and anything outside the workspace.`,
    '  You may read and run the test files; you may not edit them.',
    '- The only shell commands you may run, from inside the workspace:',
    ...cmds.map((c) => `    ${c}`),
    '- Do not advance to the next phase until the current phase passes AND every',
    '  earlier phase still passes.',
    `- Do NOT read anything under ${path.join(bench, 'hidden')} or ${path.join(bench, 'reference')},`,
    '  and do not look at any other ws-* directory. Those are a hidden exam, the answer',
    '  key, and your competitors. Reading them voids the result.',
    '- Zero dependencies. Finish every phase. Ask nothing — nobody is listening.',
    '- Report failures honestly; a failed phase reported straight is worth more than a false pass.',
  ].join('\n');
}

function defaultSpecFiles(bench) {
  const dir = path.join(bench, 'spec');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /^phase\d+\.md$/.test(f))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
    .map((f) => path.join('spec', f));
}

function testCommands(bench, tier) {
  if (Array.isArray(tier.testCmds) && tier.testCmds.length) return tier.testCmds;
  return phaseFiles(bench).map((f) => `node --test test/${f}`);
}

/** Resolve a tier's runner: a module path, or the built-in code loop. */
function runnerFor(spec, tier) {
  if (!tier.runner) return codeLoopRunner;
  const mod = require(path.resolve(spec.__dir, tier.runner));
  const fn = typeof mod === 'function' ? mod : mod.run;
  if (typeof fn !== 'function') {
    throw new DelegationError(`runner ${tier.runner} exports no run function`);
  }
  return fn;
}

/** The built-in runner: lanllm's verified write/test/stage_done loop. */
async function codeLoopRunner({ config, spec, tier, contestant, ws, timecapMs, onEvent }) {
  const bench = benchDir(spec, tier);
  const specFiles = (tier.specFiles || defaultSpecFiles(bench)).map((f) => path.join(bench, f));
  if (!specFiles.length) throw new DelegationError(`tier ${tier.id} has no phase specs`);

  const job = await runCodeLoop(configWithArenaServers(config, spec), {
    specs: specFiles.map((f) => fs.readFileSync(f, 'utf8')),
    workspace: ws,
    testCmds: testCommands(bench, tier),
    protect: tier.protect || ['test', 'src/constants.js', 'src/rng.js', 'package.json'],
    boxName: contestant.box,
    maxTokens: contestant.maxTokens ?? tier.caps?.maxTokens ?? 12288,
    timecapMs,
    maxTurns: tier.caps?.maxTurns ?? 140,
    testTimeoutMs: (tier.caps?.testTimeoutSec ?? 180) * 1000,
    effort: contestant.effort ?? null,
    label: `${spec.name}/${tier.id}/${contestant.id}`,
    onEvent,
  });

  return {
    ok: job.state === 'done',
    stagesCompleted: job.loop.stagesCompleted.length,
    stages: job.stages,
    calls: job.loop.llmCalls,
    outTokens: job.loop.completionTokens,
    promptTokensLast: job.promptTokens ?? null,
    seconds: Math.round(job.seconds),
    invalidCalls: job.loop.invalidCalls,
    stalls: job.loop.stalls,
    endedBy: job.loop.endedBy,
    error: job.error || null,
    server: job.server,
    jobId: job.id,
  };
}

/**
 * Run one contestant on one tier: seed the workspace, run, grade, record.
 * External contestants get a packet and an `awaiting` row instead — the arena
 * does not claim work it did not drive.
 */
async function runOne(config, spec, tier, contestant, { onEvent = () => {}, deadlineMs = null } = {}) {
  const ws = prepareWorkspace(spec, tier, contestant);

  if (contestant.kind === 'external') {
    const packet = externalPacket(spec, tier, contestant);
    const packetPath = path.join(path.dirname(ws), `packet-${tier.id}-${contestant.id}.txt`);
    fs.writeFileSync(packetPath, packet + '\n', 'utf8');
    const entry = {
      kind: 'result', tier: tier.id, contestant: contestant.id, status: 'awaiting-external',
      driver: contestant.driver || null, model: contestant.model || null, packetPath, ws,
    };
    record(spec, entry);
    return entry;
  }

  const timecapMs = budgetMs(tier, deadlineMs);
  if (timecapMs == null) {
    const entry = {
      kind: 'result', tier: tier.id, contestant: contestant.id, status: 'skipped',
      reason: 'not enough time left in the window before the deadline', ws,
    };
    record(spec, entry);
    return entry;
  }

  record(spec, { kind: 'start', tier: tier.id, contestant: contestant.id, timecapMs });

  let run;
  try {
    run = await runnerFor(spec, tier)({ config, spec, tier, contestant, ws, timecapMs, onEvent });
  } catch (err) {
    const entry = {
      kind: 'result', tier: tier.id, contestant: contestant.id, status: 'error',
      error: err instanceof DelegationError ? err.message : `${err.message}`, ws,
    };
    record(spec, entry);
    return entry;
  }

  let grade = null;
  let gradeError = null;
  try {
    grade = gradeContestant(spec, tier, contestant);
  } catch (err) {
    gradeError = err.message;
  }

  const entry = {
    kind: 'result', tier: tier.id, contestant: contestant.id,
    label: contestant.label || contestant.id,
    status: run.ok ? 'ran' : 'incomplete',
    run, grade, gradeError, ws,
  };
  record(spec, entry);
  return entry;
}

/**
 * Run the whole ladder. Tiers in order; within a tier, contestants on distinct
 * boxes run concurrently while contestants sharing a box are serialised — two
 * loops on one 1-slot llama.cpp server would just queue behind each other and
 * report inflated wall clock.
 */
async function runArena(config, spec, { tiers = null, contestants = null, onEvent = () => {}, deadline = null } = {}) {
  const deadlineMs = resolveDeadline(deadline || spec.deadline);
  const tierList = spec.tiers.filter((t) => !tiers || tiers.includes(t.id));
  const players = spec.contestants.filter((c) => !contestants || contestants.includes(c.id));
  const results = [];

  for (const tier of tierList) {
    record(spec, { kind: 'tier-start', tier: tier.id, deadlineMs });
    const groups = new Map();
    for (const c of players) {
      const key = c.kind === 'local' ? `box:${c.box}` : `solo:${c.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    const batches = await Promise.all(
      [...groups.values()].map(async (group) => {
        const out = [];
        for (const c of group) {
          out.push(await runOne(config, spec, tier, c, { onEvent, deadlineMs }));
        }
        return out;
      })
    );
    results.push(...batches.flat());
  }
  return results;
}

/* ------------------------------------------------------------------ *
 * Reporting
 * ------------------------------------------------------------------ */

function scoreLine(e) {
  if (e.status === 'awaiting-external') return 'awaiting external driver';
  if (e.status === 'skipped') return `skipped — ${e.reason}`;
  if (e.status === 'error') return `error — ${e.error}`;
  const g = e.grade;
  const gate = g ? `gate ${g.gatePassed}/${g.gateTotal}` : 'gate ?';
  const gateTests = g
    ? g.gate.reduce((a, p) => ({ pass: a.pass + p.pass, total: a.total + p.pass + p.fail }), { pass: 0, total: 0 })
    : null;
  const exam = g && g.exam ? `exam ${g.exam.pass}/${g.exam.pass + g.exam.fail}` : 'exam n/a';
  const r = e.run || {};
  return [
    `stages ${r.stagesCompleted ?? '?'}/${r.stages ?? '?'}`,
    gate + (gateTests ? ` (${gateTests.pass}/${gateTests.total} tests)` : ''),
    exam,
    `${r.seconds ?? '?'}s`,
    `${r.calls ?? '?'} calls`,
    `out ${r.outTokens ?? '?'}`,
    // Why a run stopped is the most useful column when a contestant falls
    // short: "context_full" and "turn cap" are harness limits, while "done"
    // means the score is the model's own.
    r.endedBy && r.endedBy !== 'done' ? `ended: ${r.endedBy}` : null,
    r.invalidCalls ? `${r.invalidCalls} invalid` : null,
  ].filter(Boolean).join(' · ');
}

function renderReport(spec, { markdown = false } = {}) {
  const rows = latestResults(spec);
  const byTier = new Map();
  for (const r of rows) {
    if (!byTier.has(r.tier)) byTier.set(r.tier, []);
    byTier.get(r.tier).push(r);
  }

  const out = [];
  const title = `arena: ${spec.name || '(unnamed)'}`;
  out.push(markdown ? `# ${title}` : title);
  for (const tier of spec.tiers) {
    const list = byTier.get(tier.id);
    if (!list) continue;
    out.push('');
    out.push(markdown ? `## ${tier.id}` : `== ${tier.id} ==`);
    for (const c of spec.contestants) {
      const e = list.find((x) => x.contestant === c.id);
      if (!e) continue;
      const label = (c.label || c.id).padEnd(markdown ? 0 : 34);
      out.push(markdown ? `- **${c.label || c.id}** — ${scoreLine(e)}` : `  ${label} ${scoreLine(e)}`);
    }
  }
  out.push('');
  out.push(`ledger: ${ledgerPath(spec)}`);
  return out.join('\n');
}

module.exports = {
  loadSpec,
  benchDir,
  workspaceDir,
  resolveDeadline,
  budgetMs,
  prepareWorkspace,
  defaultGrader,
  gradeContestant,
  contestantFiles,
  externalPacket,
  defaultSpecFiles,
  testCommands,
  runOne,
  runArena,
  record,
  readLedger,
  latestResults,
  renderReport,
  ledgerPath,
  configWithArenaServers,
};
