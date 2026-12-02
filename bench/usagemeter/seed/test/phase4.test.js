import test from 'node:test';
import assert from 'node:assert/strict';
import { busiestWindow, peakConcurrency } from '../src/window.js';

const T = (offsetMs) => new Date(Date.parse('2026-08-27T00:00:00.000Z') + offsetMs).toISOString();
const rec = (offsetMs, ms, tin, tout) => ({
  ts: T(offsetMs), box: 'b', type: 'x', model: 'unknown',
  tokensIn: tin, tokensOut: tout, ms, ok: true,
});

const WORKED = [rec(0, 100, 5, 5), rec(50, 100, 10, 10), rec(100, 50, 15, 15)];

test('busiestWindow: worked example', () => {
  assert.deepEqual(busiestWindow(WORKED, 100), {
    start: '2026-08-27T00:00:00.050Z', tokens: 50, calls: 2,
  });
});

test('busiestWindow: empty records is null', () => {
  assert.equal(busiestWindow([], 100), null);
});

test('busiestWindow: window end is exclusive', () => {
  // second record sits exactly at t0 + windowMs of the first -> excluded
  const rs = [rec(0, 1, 10, 0), rec(100, 1, 10, 0)];
  const w = busiestWindow(rs, 100);
  assert.equal(w.tokens, 10);
  assert.equal(w.calls, 1);
  assert.equal(w.start, T(0)); // tie on tokens -> earlier anchor wins
});

test('busiestWindow: tie broken by earlier anchor epoch', () => {
  const rs = [rec(500, 1, 7, 0), rec(0, 1, 7, 0)];
  assert.equal(busiestWindow(rs, 10).start, T(0));
});

test('busiestWindow: unsorted input handled', () => {
  const rs = [WORKED[2], WORKED[0], WORKED[1]];
  const w = busiestWindow(rs, 100);
  assert.equal(w.tokens, 50);
  assert.equal(w.start, T(50));
});

test('peakConcurrency: worked example', () => {
  assert.deepEqual(peakConcurrency(WORKED), {
    peak: 2, at: Date.parse('2026-08-27T00:00:00.050Z'),
  });
});

test('peakConcurrency: empty and zero-duration records', () => {
  assert.deepEqual(peakConcurrency([]), { peak: 0, at: null });
  assert.deepEqual(peakConcurrency([rec(0, 0, 1, 1), rec(5, 0, 1, 1)]), { peak: 0, at: null });
});

test('peakConcurrency: end-before-start at the same timestamp', () => {
  const rs = [rec(0, 100, 1, 0), rec(100, 100, 1, 0)];
  assert.deepEqual(peakConcurrency(rs), { peak: 1, at: Date.parse(T(0)) });
});

test('peakConcurrency: unsorted input, first time peak is reached', () => {
  // peak of 2 occurs twice: [10,20) overlap and [30,40) overlap; first is at +10
  const rs = [rec(30, 10, 1, 0), rec(0, 20, 1, 0), rec(10, 10, 1, 0), rec(25, 15, 1, 0)];
  // intervals: [30,40) [0,20) [10,20) [25,40)
  assert.deepEqual(peakConcurrency(rs), { peak: 2, at: Date.parse(T(10)) });
});
