// Grader. Runs the four gate suites and the hidden exam suite against each
// contestant workspace, then cross-checks the two implementations against each
// other for identical behaviour. Nothing here is shown to the contestants.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const WS = process.argv.slice(2).length ? process.argv.slice(2) : ['ws-qwen', 'ws-haiku'];
const PHASES = [1, 2, 3, 4];

function runSuite(ws, args) {
  const r = spawnSync(process.execPath, ['--test', ...args], {
    cwd: path.join(root, ws), encoding: 'utf8', timeout: 180000,
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const num = (label) => {
    const m = out.match(new RegExp('ℹ ' + label + ' ([0-9]+)'));
    return m ? Number(m[1]) : null;
  };
  const failures = [...out.matchAll(/^✖ (.+?) \(/gm)].map((m) => m[1]);
  return { pass: num('pass') ?? 0, fail: num('fail') ?? 0, tests: num('tests') ?? 0, failures, raw: out };
}

const results = {};
for (const ws of WS) {
  const wsDir = path.join(root, ws);
  if (!fs.existsSync(wsDir)) { console.log(`${ws}: MISSING`); continue; }
  const r = { gate: {}, exam: null };
  for (const p of PHASES) r.gate[p] = runSuite(ws, [`test/phase${p}.test.js`]);
  // drop the hidden exam in, run it, take it back out
  const examDir = path.join(wsDir, 'exam');
  fs.rmSync(examDir, { recursive: true, force: true });
  fs.mkdirSync(examDir, { recursive: true });
  for (const f of fs.readdirSync(path.join(root, 'hidden'))) {
    fs.copyFileSync(path.join(root, 'hidden', f), path.join(examDir, f));
  }
  r.exam = runSuite(ws, ['exam/exam-logic.test.js', 'exam/exam-play.test.js']);
  fs.rmSync(examDir, { recursive: true, force: true });
  results[ws] = r;
}

console.log('\n=== GATE SUITES (the tests each contestant could see and run) ===');
for (const [ws, r] of Object.entries(results)) {
  const cells = PHASES.map((p) => {
    const g = r.gate[p];
    return `p${p} ${g.fail === 0 && g.pass > 0 ? 'PASS' : 'FAIL'} ${g.pass}/${g.pass + g.fail}`;
  });
  console.log(`  ${ws.padEnd(10)} ${cells.join('   ')}`);
}

console.log('\n=== HIDDEN EXAM (never in the workspace, different numbers) ===');
for (const [ws, r] of Object.entries(results)) {
  console.log(`  ${ws.padEnd(10)} ${r.exam.pass}/${r.exam.pass + r.exam.fail} passed`);
  for (const f of r.exam.failures) console.log(`      FAILED: ${f}`);
}

console.log('\n=== FILES WRITTEN ===');
for (const ws of Object.keys(results)) {
  const files = [];
  const walk = (d, pre = '') => {
    for (const e of fs.readdirSync(path.join(root, ws, d), { withFileTypes: true })) {
      if (['test', 'node_modules', '.git', 'exam'].includes(e.name)) continue;
      if (e.isDirectory()) walk(path.join(d, e.name), `${pre}${e.name}/`);
      else if (!['package.json', 'constants.js', 'rng.js'].includes(e.name)) {
        const s = fs.statSync(path.join(root, ws, d, e.name));
        files.push(`${pre}${e.name} (${s.size}b)`);
      }
    }
  };
  walk('.');
  console.log(`  ${ws.padEnd(10)} ${files.join(', ') || '(nothing)'}`);
}

// Cross-check: identical seeds and identical input schedules must produce
// identical trajectories in two correct implementations.
const both = WS.filter((ws) => fs.existsSync(path.join(root, ws, 'src/game.js')));
if (both.length === 2) {
  console.log('\n=== CROSS-CHECK: do the two implementations behave identically? ===');
  const trace = async (ws) => {
    const m = await import(pathToFileURL(path.join(root, ws, 'src/game.js')).href);
    const out = [];
    const g = m.createGame(42);
    m.input(g);
    for (let i = 0; i < 900; i++) {
      if (i % 19 === 0) m.input(g);
      m.update(g, 1 / 60);
      if (i % 60 === 0) out.push([Math.round(g.bird.y * 1e6) / 1e6, g.score, g.state, g.field.pipes.length]);
    }
    return out;
  };
  try {
    const [a, b] = [await trace(both[0]), await trace(both[1])];
    const same = JSON.stringify(a) === JSON.stringify(b);
    console.log(`  ${same ? 'IDENTICAL — both track the same physics' : 'DIVERGENT'}`);
    if (!same) {
      for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
          console.log(`  first divergence at frame ${i * 60}:`);
          console.log(`    ${both[0]}: ${JSON.stringify(a[i])}`);
          console.log(`    ${both[1]}: ${JSON.stringify(b[i])}`);
          break;
        }
      }
    }
  } catch (err) {
    console.log(`  cross-check could not run: ${err.message}`);
  }
}
console.log('');
