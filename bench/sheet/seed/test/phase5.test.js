import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellRefs, dependencyGraph, evaluateSheet, recalc } from '../src/recalc.js';
import { createSheet, setCell } from '../src/sheet.js';
import { ERRORS } from '../src/eval.js';

test('cellRefs lists dependencies once, in first-appearance order', () => {
  assert.deepEqual(cellRefs('SUM(A1:A3) + A1 + B7'), ['A1', 'A2', 'A3', 'B7']);
  assert.deepEqual(cellRefs('B1+A1'), ['B1', 'A1']);
  assert.deepEqual(cellRefs('a1+b2'), ['A1', 'B2']);
});

test('a formula with no references has no dependencies', () => {
  assert.deepEqual(cellRefs('1+2'), []);
  assert.deepEqual(cellRefs('CONCAT("a","b")'), []);
});

test('an unreadable formula has no knowable dependencies', () => {
  assert.deepEqual(cellRefs('1+'), []);
  assert.deepEqual(cellRefs('"x'), []);
});

test('dependencyGraph records both directions', () => {
  const s = createSheet({ A1: 1, A2: 2, B1: '=A1+A2', C1: '=B1*2' });
  const { deps, dependents } = dependencyGraph(s);
  assert.deepEqual(deps.B1, ['A1', 'A2']);
  assert.deepEqual(deps.C1, ['B1']);
  assert.equal(deps.A1, undefined, 'a plain value has no deps');
  assert.deepEqual(dependents.A1, ['B1']);
  assert.deepEqual(dependents.B1, ['C1']);
});

test('plain values evaluate to themselves, numeric strings stay strings', () => {
  const s = createSheet({ A1: 5, A2: 'text', A3: '12' });
  const v = evaluateSheet(s);
  assert.equal(v.A1, 5);
  assert.equal(v.A2, 'text');
  assert.equal(v.A3, '12');
});

test('formulas see final values, whatever the key order', () => {
  const s = createSheet({ C1: '=B1+1', B1: '=A1+1', A1: 1 });
  const v = evaluateSheet(s);
  assert.equal(v.A1, 1);
  assert.equal(v.B1, 2);
  assert.equal(v.C1, 3);
});

test('a deep chain resolves in one pass', () => {
  const s = createSheet({ A1: 1 });
  for (let i = 2; i <= 30; i++) setCell(s, `A${i}`, `=A${i - 1}+1`);
  const v = evaluateSheet(s);
  assert.equal(v.A30, 30);
});

test('a reference to an empty cell reads as empty, not an error', () => {
  const s = createSheet({ A1: '=Z99+1', A2: '=Z99&"x"' });
  const v = evaluateSheet(s);
  assert.equal(v.A1, 1);
  assert.equal(v.A2, 'x');
});

test('a self-reference is a cycle of one', () => {
  const s = createSheet({ A1: '=A1+1' });
  assert.equal(evaluateSheet(s).A1, ERRORS.CYCLE);
});

test('a two-cell cycle marks both members', () => {
  const s = createSheet({ A1: '=B1', B1: '=A1' });
  const v = evaluateSheet(s);
  assert.equal(v.A1, ERRORS.CYCLE);
  assert.equal(v.B1, ERRORS.CYCLE);
});

test('a longer cycle marks every member', () => {
  const s = createSheet({ A1: '=B1', B1: '=C1', C1: '=A1' });
  const v = evaluateSheet(s);
  for (const ref of ['A1', 'B1', 'C1']) assert.equal(v[ref], ERRORS.CYCLE, ref);
});

test('cells downstream of a cycle are poisoned, the rest are fine', () => {
  const s = createSheet({
    A1: '=B1', B1: '=A1',      // the cycle
    C1: '=A1+1',               // depends on the cycle
    D1: '=C1+1',               // depends on that
    E1: 5, F1: '=E1*2',        // untouched
  });
  const v = evaluateSheet(s);
  assert.equal(v.A1, ERRORS.CYCLE);
  assert.equal(v.C1, ERRORS.CYCLE);
  assert.equal(v.D1, ERRORS.CYCLE);
  assert.equal(v.E1, 5);
  assert.equal(v.F1, 10);
});

test('a range that covers a cycle member poisons the reader', () => {
  const s = createSheet({ A1: '=A2', A2: '=A1', B1: '=SUM(A1:A2)' });
  assert.equal(evaluateSheet(s).B1, ERRORS.CYCLE);
});

test('aggregates over a range see computed values', () => {
  const s = createSheet({ A1: 1, A2: '=A1+1', A3: '=A2+1', B1: '=SUM(A1:A3)' });
  assert.equal(evaluateSheet(s).B1, 6);
});

test('recalc applies an edit and returns the new sheet values', () => {
  const s = createSheet({ A1: 1, B1: '=A1*10' });
  const v1 = recalc(s, 'A1', 5);
  assert.equal(v1.A1, 5);
  assert.equal(v1.B1, 50);
  const v2 = recalc(s, 'B1', '=A1+1');
  assert.equal(v2.B1, 6);
});

test('recalc can introduce and then remove a cycle', () => {
  const s = createSheet({ A1: 1, B1: '=A1+1' });
  const bad = recalc(s, 'A1', '=B1');
  assert.equal(bad.A1, ERRORS.CYCLE);
  assert.equal(bad.B1, ERRORS.CYCLE);
  const good = recalc(s, 'A1', 3);
  assert.equal(good.A1, 3);
  assert.equal(good.B1, 4);
});

test('errors flow downstream without becoming cycles', () => {
  const s = createSheet({ A1: '=1/0', B1: '=A1+1', C1: '=B1&"x"' });
  const v = evaluateSheet(s);
  assert.equal(v.A1, ERRORS.DIV0);
  assert.equal(v.B1, ERRORS.DIV0);
  assert.equal(v.C1, ERRORS.DIV0);
});
