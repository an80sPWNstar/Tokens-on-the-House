const test = require('node:test');
const assert = require('node:assert');
const stats = require('./stats');

test('percentile empty array returns null', () => {
  assert.strictEqual(stats.percentile([], 50), null);
});

test('percentile p out of range throws RangeError', () => {
  assert.throws(() => stats.percentile([1, 2, 3], -1), RangeError);
  assert.throws(() => stats.percentile([1, 2, 3], 101), RangeError);
});

test('percentile nearest rank boundaries', () => {
  const values = [10, 20, 30, 40, 50];
  assert.strictEqual(stats.percentile(values, 0), 10);
  assert.strictEqual(stats.percentile(values, 100), 50);
  assert.strictEqual(stats.percentile(values, 50), 30);
});

test('percentile does not mutate input array', () => {
  const values = [3, 1, 2];
  const original = [...values];
  stats.percentile(values, 50);
  assert.deepStrictEqual(values, original);
});

test('movingAverage result length and values', () => {
  const values = [1, 2, 3, 4];
  assert.deepStrictEqual(stats.movingAverage(values, 2), [1.5, 2.5, 3.5]);
  assert.deepStrictEqual(stats.movingAverage(values, 4), [2.5]);
});

test('movingAverage returns empty array when window larger than values', () => {
  assert.deepStrictEqual(stats.movingAverage([1, 2], 3), []);
});

test('movingAverage invalid window throws TypeError', () => {
  assert.throws(() => stats.movingAverage([1, 2], 0), TypeError);
  assert.throws(() => stats.movingAverage([1, 2], -1), TypeError);
  assert.throws(() => stats.movingAverage([1, 2], 1.5), TypeError);
  assert.throws(() => stats.movingAverage([1, 2], '2'), TypeError);
});

test('movingAverage does not mutate input array', () => {
  const values = [1, 2, 3];
  const original = [...values];
  stats.movingAverage(values, 2);
  assert.deepStrictEqual(values, original);
});