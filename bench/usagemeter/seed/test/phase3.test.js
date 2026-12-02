import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseLog } from '../src/parse.js';
import { summarize } from '../src/stats.js';
import { renderReport } from '../src/report.js';

const FIXTURE = [
  '{"ts":"a","box":"tesla","type":"review","model":"local","tokens_in":1200,"tokens_out":300,"ms":45000,"ok":true}',
  '{"ts":"b","box":"cloud","type":"classify","model":"haiku","tokens_in":400,"tokens_out":100,"ms":2000,"ok":true}',
  'THIS LINE IS GARBAGE',
  '{"ts":"c","box":"cloud","type":"gate","model":"opus","tokens_in":2000,"tokens_out":1000,"ms":70000,"ok":false}',
  '{"ts":"d","box":"tesla","type":"draft","tokens_in":100,"tokens_out":50,"ms":8000,"ok":true}',
].join('\n');

const EXPECTED =
  'box        calls  ok%    tok_in   tok_out  avg_ms      cost\n' +
  'cloud          2  50%      2400      1100   36000   $0.1057\n' +
  'tesla          2 100%      1300       350   26500   $0.0000\n' +
  'skipped: 1\n';

test('renderReport: verbatim worked example', () => {
  const { records, skipped } = parseLog(FIXTURE);
  assert.equal(renderReport(summarize(records), skipped), EXPECTED);
});

test('renderReport: empty summary still has header and skipped line', () => {
  const out = renderReport({}, 0);
  const lines = out.split('\n');
  assert.equal(lines.length, 3); // header, skipped, '' after trailing \n
  assert.equal(lines[0], 'box        calls  ok%    tok_in   tok_out  avg_ms      cost');
  assert.equal(lines[1], 'skipped: 0');
  assert.equal(lines[2], '');
});

test('renderReport: boxes sorted ascending', () => {
  const mk = () => ({ calls: 1, okCalls: 1, tokensIn: 1, tokensOut: 1, ms: 1, cost: 0, slowCalls: 0, shortCalls: 1 });
  const out = renderReport({ zebra: mk(), alpha: mk() }, 0);
  const lines = out.split('\n');
  assert.ok(lines[1].startsWith('alpha'), lines[1]);
  assert.ok(lines[2].startsWith('zebra'), lines[2]);
});

test('cli: prints report for a real file, exit 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usagemeter-'));
  const file = path.join(dir, 'calls.jsonl');
  fs.writeFileSync(file, FIXTURE);
  const r = spawnSync(process.execPath, ['src/cli.js', file], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, EXPECTED);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cli: unreadable file, exact stderr, exit 1', () => {
  const bogus = path.join(os.tmpdir(), 'usagemeter-does-not-exist-xyz', 'nope.jsonl');
  const r = spawnSync(process.execPath, ['src/cli.js', bogus], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'error: cannot read ' + bogus + '\n');
});
