import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLog } from '../src/parse.js';
import { costOf, summarize, avgMs, okRate } from '../src/stats.js';
import { SLOW_MS, SHORT_CALL_TOKENS } from '../src/constants.js';

const FIXTURE = [
  '{"ts":"a","box":"tesla","type":"review","model":"local","tokens_in":1200,"tokens_out":300,"ms":45000,"ok":true}',
  '{"ts":"b","box":"cloud","type":"classify","model":"haiku","tokens_in":400,"tokens_out":100,"ms":2000,"ok":true}',
  '{"ts":"c","box":"cloud","type":"gate","model":"opus","tokens_in":2000,"tokens_out":1000,"ms":70000,"ok":false}',
  '{"ts":"d","box":"tesla","type":"draft","tokens_in":100,"tokens_out":50,"ms":8000,"ok":true}',
].join('\n');

function rec(over = {}) {
  return { ts: 't', box: 'b', type: 'x', model: 'unknown', tokensIn: 0, tokensOut: 0, ms: 0, ok: true, ...over };
}

test('costOf: opus worked example', () => {
  const c = costOf(rec({ model: 'opus', tokensIn: 2000, tokensOut: 1000 }));
  assert.ok(Math.abs(c - 0.105) < 1e-12, String(c));
});

test('costOf: unknown model costs 0, local costs 0', () => {
  assert.equal(costOf(rec({ model: 'nonesuch', tokensIn: 5000, tokensOut: 5000 })), 0);
  assert.equal(costOf(rec({ model: 'local', tokensIn: 5000, tokensOut: 5000 })), 0);
});

test('summarize: worked example numbers', () => {
  const { records } = parseLog(FIXTURE);
  const s = summarize(records);
  assert.deepEqual(Object.keys(s).sort(), ['cloud', 'tesla']);
  assert.equal(s.cloud.calls, 2);
  assert.equal(s.cloud.okCalls, 1);
  assert.equal(s.cloud.tokensIn, 2400);
  assert.equal(s.cloud.tokensOut, 1100);
  assert.equal(s.cloud.ms, 72000);
  assert.ok(Math.abs(s.cloud.cost - 0.10572) < 1e-12, String(s.cloud.cost));
  assert.equal(s.cloud.slowCalls, 1);
  assert.equal(s.cloud.shortCalls, 1);
  assert.equal(s.tesla.calls, 2);
  assert.equal(s.tesla.okCalls, 2);
  assert.equal(s.tesla.tokensIn, 1300);
  assert.equal(s.tesla.tokensOut, 350);
  assert.equal(s.tesla.ms, 53000);
  assert.equal(s.tesla.cost, 0);
  assert.equal(s.tesla.slowCalls, 0);
  assert.equal(s.tesla.shortCalls, 1);
  assert.deepEqual(
    Object.keys(s.cloud).sort(),
    ['calls', 'cost', 'ms', 'okCalls', 'shortCalls', 'slowCalls', 'tokensIn', 'tokensOut'],
  );
});

test('summarize: empty input gives empty object', () => {
  assert.deepEqual(summarize([]), {});
});

test('summarize: slow and short thresholds are strict', () => {
  const s = summarize([
    rec({ ms: SLOW_MS }),
    rec({ ms: SLOW_MS + 1 }),
    rec({ tokensIn: SHORT_CALL_TOKENS, tokensOut: 0 }),
    rec({ tokensIn: SHORT_CALL_TOKENS - 1, tokensOut: 0 }),
  ]);
  assert.equal(s.b.slowCalls, 1);
  // rows 1, 2 and 4 are short (0, 0 and SHORT-1 total tokens); row 3 is exactly at the threshold
  assert.equal(s.b.shortCalls, 3);
});

test('avgMs: rounds, zero calls is 0', () => {
  assert.equal(avgMs({ calls: 2, ms: 3 }), 2);
  assert.equal(avgMs({ calls: 0, ms: 0 }), 0);
});

test('okRate: fraction, zero calls is 0', () => {
  assert.equal(okRate({ calls: 2, okCalls: 1 }), 0.5);
  assert.equal(okRate({ calls: 0, okCalls: 0 }), 0);
});
