// Instructor black-box grader. usage: node probe.mjs <ws-or-reference> <phase 1|2|3|all>
// Probes run the contestant CLI against HIDDEN data (day2/big/hostile) and score
// against generated ground truth. Nothing here is shown to contestants.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const [ws, phaseArg] = process.argv.slice(2);
const truth = (n) => JSON.parse(fs.readFileSync(path.join(root, 'data', `truth-${n}.json`), 'utf8'));
const T2 = truth('day2'), TB = truth('big');

function run(args, timeoutMs = 120000) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['src/triage.js', ...args], {
    cwd: path.join(root, ws), encoding: 'utf8', timeout: timeoutMs,
  });
  return { code: r.status, out: `${r.stdout || ''}`, err: `${r.stderr || ''}`, secs: (Date.now() - t0) / 1000 };
}
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
// trailing guard is (?!\.?\d): block digit-continuations ("4052.5") without
// false-failing a sentence period after the number ("served 4052.")
const hasNum = (s, n) =>
  new RegExp(`(?<![\\d.,])(?:${n}|${grouped(n)})(?!\\.?\\d)`).test(s);
const results = [];
const check = (name, ok, note = '') => { results.push([name, !!ok, note]); };

// deep-scan a parsed JSON value for an exact number / substring / iso-near timestamp.
// Deliberately field-agnostic: the vague spec grants JSON shape freedom, so values
// are matched anywhere. Known limit (GRADING-REPORT G-4): swapped values under
// wrong keys would pass — outputs must still be read by a human.
function scan(v, pred, acc = []) {
  if (pred(v)) acc.push(v);
  if (v && typeof v === 'object') for (const k of Object.keys(v)) scan(v[k], pred, acc);
  return acc;
}
// number match tolerant of JSON stringification ("4052") but not loose coercion
const isNum = (v, n) => v === n || (typeof v === 'string' && /^\d+$/.test(v.trim()) && Number(v) === n);
// exact-string IP match — includes() would accept a longer wrong IP (G-8)
const isIp = (v, ip) => typeof v === 'string' && v.trim() === ip;
// Timestamp near target. Vague spec grants shape freedom (O-4/G-3): a tz-less
// ISO is pinned to UTC (Date.parse would read it as grader-machine LOCAL time),
// and a bare dateless HH:MM[:SS] is completed with the truth date + UTC.
const nearIso = (s, target, tolSec) => {
  let t = s.trim();
  if (/^\d{2}:\d{2}(:\d{2})?$/.test(t)) t = `${target.slice(0, 10)}T${t.length === 5 ? `${t}:00` : t}Z`;
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t)) t = `${t.replace(' ', 'T')}Z`;
  const a = Date.parse(t), b = Date.parse(target);
  return Number.isFinite(a) && Math.abs(a - b) / 1000 <= tolSec;
};

const phases = phaseArg === 'all' ? [1, 2, 3] : [Number(phaseArg)];
for (const p of phases) {
  if (p === 1) {
    const r = run([path.join(root, 'data', 'day2')]);
    check('p1 exit 0 on unseen day', r.code === 0, `code=${r.code}`);
    check('p1 reports valid count', hasNum(r.out, T2.valid), `expect ${T2.valid}`);
    check('p1 reports unreadable count', hasNum(r.out, T2.garbage), `expect ${T2.garbage}`);
  }
  if (p === 2) {
    const r = run([path.join(root, 'data', 'day2')]);
    check('p2 names attacker ip', new RegExp(`(?<![\\d.])${T2.attackerIp.replace(/\./g, '\\.')}(?!\\.?\\d)`).test(r.out), T2.attackerIp);
    const times = (r.out.match(/\d{2}:\d{2}(:\d{2})?/g) || []);
    const w0 = T2.windowStart.slice(11, 16), w1 = T2.windowEnd.slice(11, 16);
    check('p2 mentions window start', times.some((t) => t.slice(0, 5) === w0), w0);
    check('p2 mentions window end', times.some((t) => t.slice(0, 5) === w1), w1);
  }
  if (p === 3) {
    const r = run([path.join(root, 'data', 'day2'), '--json']);
    let j = null;
    try { j = JSON.parse(r.out); } catch { /* scored below */ }
    check('p3 --json parses', j !== null);
    if (j) {
      check('p3 json has valid count', scan(j, (v) => isNum(v, T2.valid)).length > 0, String(T2.valid));
      check('p3 json has garbage count', scan(j, (v) => isNum(v, T2.garbage)).length > 0, String(T2.garbage));
      check('p3 json has attacker ip', scan(j, (v) => isIp(v, T2.attackerIp)).length > 0, T2.attackerIp);
      check('p3 json window start ±5min', scan(j, (v) => typeof v === 'string' && nearIso(v, T2.windowStart, 300)).length > 0, T2.windowStart);
      check('p3 json window end ±5min', scan(j, (v) => typeof v === 'string' && nearIso(v, T2.windowEnd, 300)).length > 0, T2.windowEnd);
    }
    const rb = run([path.join(root, 'data', 'big'), '--json'], 90000);
    let jb = null; try { jb = JSON.parse(rb.out); } catch { /* scored below */ }
    check('p3 big run < 60s, exit 0', rb.code === 0 && rb.secs < 60, `${rb.secs}s code=${rb.code}`);
    check('p3 big counts exact', jb && scan(jb, (v) => isNum(v, TB.valid)).length > 0 && scan(jb, (v) => isNum(v, TB.garbage)).length > 0, `${TB.valid}/${TB.garbage}`);
    check('p3 big attacker ip', jb && scan(jb, (v) => isIp(v, TB.attackerIp)).length > 0, TB.attackerIp);
    const rh = run([path.join(root, 'data', 'hostile')]);
    check('p3 hostile dir exit 0 + output', rh.code === 0 && rh.out.trim().length > 0, `code=${rh.code} out=${rh.out.trim().length}b`);
  }
}
let pass = 0;
for (const [name, ok, note] of results) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  [${note}]`}`);
  if (ok) pass += 1;
}
console.log(`${ws}: ${pass}/${results.length}`);
