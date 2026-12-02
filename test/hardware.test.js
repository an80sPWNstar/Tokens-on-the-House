const test = require('node:test');
const assert = require('node:assert');
const { classifyCard, summarize } = require('../src/hardware');

test('hardware: compute 7.0 is the training floor, and it is inclusive', () => {
  assert.equal(classifyCard({ name: 'V100', memoryMiB: 32768, computeCap: '7.0' }).canTrain, true);
  assert.equal(classifyCard({ name: 'P100', memoryMiB: 16384, computeCap: '6.0' }).canTrain, false);
  assert.equal(classifyCard({ name: 'RTX 3090', memoryMiB: 24576, computeCap: '8.6' }).canTrain, true);
});

test('hardware: pre-Volta cards are told to prefer MoE weights', () => {
  const p100 = classifyCard({ name: 'Tesla P100', memoryMiB: 16384, computeCap: '6.0' });
  assert.ok(p100.notes.some((n) => /MoE/.test(n)), 'the dense-throughput trap must be named');
  const a3090 = classifyCard({ name: 'RTX 3090', memoryMiB: 24576, computeCap: '8.6' });
  assert.ok(!a3090.notes.some((n) => /MoE/.test(n)), 'modern cards get no such warning');
});

test('hardware: unknown compute capability never claims training is possible', () => {
  const c = classifyCard({ name: 'mystery', memoryMiB: 24576, computeCap: null });
  assert.equal(c.canTrain, false);
  assert.ok(c.notes.some((n) => /unknown/.test(n)));
});

test('hardware: a 24 GB card is called out as QLoRA-capable for a 27B', () => {
  const c = classifyCard({ name: 'RTX 3090', memoryMiB: 24576, computeCap: '8.6' });
  assert.ok(c.notes.some((n) => /QLoRA/.test(n)));
});

test('hardware: a machine with no GPU is described as a client', () => {
  const s = summarize([], { present: false });
  assert.ok(s.some((l) => /client, not a host/.test(l)));
});

test('hardware: a loading server is not reported as absent', () => {
  const cards = [{ name: 'RTX 3090', memoryMiB: 24576, computeCap: '8.6', canTrain: true, notes: [] }];
  const s = summarize(cards, { present: true, loading: true, model: null });
  assert.ok(s.some((l) => /not resident yet/.test(l)), 'loading is a distinct state from down');
  assert.ok(!s.some((l) => /no local server/.test(l)));
});

test('hardware: the summary never asserts a model that is not live', () => {
  const cards = [{ name: 'RTX 3090', memoryMiB: 24576, computeCap: '8.6', canTrain: true, notes: [] }];
  const s = summarize(cards, { present: false, loading: false, model: null });
  assert.ok(!s.some((l) => /serving now/.test(l)));
});
