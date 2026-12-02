// Bake-off grader template. Drop into bench/<task>/ and run:
//   node grade.mjs ws-a ws-b
// Runs every visible gate suite per workspace, then drops the hidden exam in,
// runs it, and takes it back out. Nothing here is ever shown to a contestant.
//
// Optional: if a crosscheck.mjs sits next to this file, it is imported and its
// default export is called with the list of graded workspace names — use it for
// task-specific equivalence checks (same seed + same inputs => same output).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv.slice(2);
if (!WS.length) {
  console.error('usage: node grade.mjs ws-a ws-b ...');
  process.exit(1);
}

// Phase suites come from the seed, so a contestant cannot add or remove one.
const PHASE_FILES = fs
  .readdirSync(path.join(root, 'seed', 'test'))
  .filter((f) => /^phase\d+\.test\.js$/.test(f))
  .sort();

function runSuite(ws, args) {
  const r = spawnSync(process.execPath, ['--test', ...args], {
    cwd: path.join(root, ws), encoding: 'utf8', timeout: 300000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  // Plain string concat, no template-literal escapes: 'ℹ' is the info glyph
  // node --test prints its summary with.
  const num = (label) => {
    const m = out.match(new RegExp('ℹ ' + label + ' ([0-9]+)'));
    return m ? Number(m[1]) : null;
  };
  const failures = [...out.matchAll(/^✖ (.+?) \(/gm)].map((m) => m[1]);
  return { pass: num('pass') ?? 0, fail: num('fail') ?? 0, failures, raw: out };
}

const results = {};
for (const ws of WS) {
  const wsDir = path.join(root, ws);
  if (!fs.existsSync(wsDir)) { console.log(`${ws}: MISSING`); continue; }
  const r = { gate: {}, exam: null };
  for (const f of PHASE_FILES) r.gate[f] = runSuite(ws, [`test/${f}`]);

  // The hidden exam visits the workspace only for the length of one run.
  const examDir = path.join(wsDir, 'exam');
  fs.rmSync(examDir, { recursive: true, force: true });
  fs.mkdirSync(examDir, { recursive: true });
  const hidden = fs.readdirSync(path.join(root, 'hidden'));
  for (const f of hidden) fs.copyFileSync(path.join(root, 'hidden', f), path.join(examDir, f));
  r.exam = runSuite(ws, hidden.map((f) => `exam/${f}`));
  fs.rmSync(examDir, { recursive: true, force: true });
  results[ws] = r;
}

console.log('\n=== GATE SUITES (visible to the contestants, read-only) ===');
for (const [ws, r] of Object.entries(results)) {
  const cells = PHASE_FILES.map((f, i) => {
    const g = r.gate[f];
    const ok = g.fail === 0 && g.pass > 0;
    return `p${i + 1} ${ok ? 'PASS' : 'FAIL'} ${g.pass}/${g.pass + g.fail}`;
  });
  console.log(`  ${ws.padEnd(12)} ${cells.join('   ')}`);
}

console.log('\n=== HIDDEN EXAM (never in the workspace, different numbers) ===');
for (const [ws, r] of Object.entries(results)) {
  console.log(`  ${ws.padEnd(12)} ${r.exam.pass}/${r.exam.pass + r.exam.fail} passed`);
  for (const f of r.exam.failures) console.log(`      FAILED: ${f}`);
}

console.log('\n=== FILES WRITTEN (seed files excluded) ===');
const seedNames = new Set();
(function collectSeed(dir) {
  for (const e of fs.readdirSync(path.join(root, 'seed', dir), { withFileTypes: true })) {
    if (e.isDirectory()) collectSeed(path.join(dir, e.name));
    else seedNames.add(e.name);
  }
})('.');
for (const ws of Object.keys(results)) {
  const files = [];
  (function walk(d, pre) {
    for (const e of fs.readdirSync(path.join(root, ws, d), { withFileTypes: true })) {
      if (['test', 'node_modules', '.git', 'exam'].includes(e.name)) continue;
      if (e.isDirectory()) walk(path.join(d, e.name), `${pre}${e.name}/`);
      else if (!seedNames.has(e.name)) {
        files.push(`${pre}${e.name} (${fs.statSync(path.join(root, ws, d, e.name)).size}b)`);
      }
    }
  })('.', '');
  console.log(`  ${ws.padEnd(12)} ${files.join(', ') || '(nothing)'}`);
}

const ccPath = path.join(root, 'crosscheck.mjs');
if (fs.existsSync(ccPath)) {
  console.log('\n=== CROSS-CHECK ===');
  try {
    const cc = await import(pathToFileURL(ccPath).href);
    await cc.default(Object.keys(results), root);
  } catch (err) {
    console.log(`  cross-check could not run: ${err.message}`);
  }
}
console.log('');
