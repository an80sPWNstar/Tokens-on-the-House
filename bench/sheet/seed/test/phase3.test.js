import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  colToIndex, indexToCol, parseRef, formatRef, expandRange, createSheet, setCell, getRaw,
} from '../src/sheet.js';

test('column letters map to 0-based indices', () => {
  assert.equal(colToIndex('A'), 0);
  assert.equal(colToIndex('Z'), 25);
  assert.equal(colToIndex('AA'), 26);
  assert.equal(colToIndex('AZ'), 51);
  assert.equal(colToIndex('BA'), 52);
  assert.equal(colToIndex('ZZ'), 701);
  assert.equal(colToIndex('AAA'), 702);
});

test('colToIndex is case-insensitive', () => {
  assert.equal(colToIndex('a'), 0);
  assert.equal(colToIndex('aa'), 26);
  assert.equal(colToIndex('bA'), 52);
});

test('indexToCol is the inverse and returns uppercase', () => {
  assert.equal(indexToCol(0), 'A');
  assert.equal(indexToCol(25), 'Z');
  assert.equal(indexToCol(26), 'AA');
  assert.equal(indexToCol(701), 'ZZ');
  assert.equal(indexToCol(702), 'AAA');
});

test('the round trip holds for a thousand columns', () => {
  for (let i = 0; i <= 1000; i++) {
    assert.equal(colToIndex(indexToCol(i)), i, `round trip at ${i}`);
  }
});

test('parseRef splits letters and digits into 0-based coordinates', () => {
  assert.deepEqual(parseRef('A1'), { col: 0, row: 0 });
  assert.deepEqual(parseRef('B3'), { col: 1, row: 2 });
  assert.deepEqual(parseRef('AA10'), { col: 26, row: 9 });
  assert.deepEqual(parseRef('b3'), { col: 1, row: 2 });
});

test('parseRef refuses what is not a reference', () => {
  for (const bad of ['A0', 'A', '1', '', 'A1B', '1A', 'A1:B2', '$A$1']) {
    assert.equal(parseRef(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
});

test('formatRef inverts parseRef', () => {
  assert.equal(formatRef(1, 2), 'B3');
  assert.equal(formatRef(0, 0), 'A1');
  assert.equal(formatRef(26, 9), 'AA10');
  for (const ref of ['A1', 'B3', 'AA10', 'ZZ100']) {
    const { col, row } = parseRef(ref);
    assert.equal(formatRef(col, row), ref, `round trip ${ref}`);
  }
});

test('expandRange walks the rectangle row-major', () => {
  assert.deepEqual(expandRange('A1', 'B2'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(expandRange('A1', 'A3'), ['A1', 'A2', 'A3']);
  assert.deepEqual(expandRange('A1', 'C1'), ['A1', 'B1', 'C1']);
  assert.deepEqual(expandRange('B2', 'B2'), ['B2']);
});

test('expandRange normalises the corners', () => {
  assert.deepEqual(expandRange('B2', 'A1'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(expandRange('A2', 'B1'), ['A1', 'B1', 'A2', 'B2']);
  assert.deepEqual(expandRange('b2', 'a1'), ['A1', 'B1', 'A2', 'B2']);
});

test('createSheet copies the cells it is given', () => {
  const seed = { A1: 1 };
  const s = createSheet(seed);
  assert.deepEqual(s.cells, { A1: 1 });
  seed.A2 = 2;
  assert.equal(s.cells.A2, undefined, 'the sheet must not alias the caller object');
  assert.deepEqual(createSheet().cells, {});
});

test('setCell stores uppercased and returns the sheet', () => {
  const s = createSheet();
  assert.equal(setCell(s, 'a1', 5), s);
  assert.equal(s.cells.A1, 5);
  setCell(s, 'B2', '=A1+1');
  assert.equal(s.cells.B2, '=A1+1');
});

test('getRaw reads through any case, and null when empty', () => {
  const s = createSheet({ A1: 7 });
  assert.equal(getRaw(s, 'A1'), 7);
  assert.equal(getRaw(s, 'a1'), 7);
  assert.equal(getRaw(s, 'ZZ99'), null);
});

test('storing empty deletes the cell', () => {
  const s = createSheet({ A1: 1, A2: 2, A3: 3 });
  setCell(s, 'A1', null);
  setCell(s, 'A2', undefined);
  setCell(s, 'A3', '');
  assert.deepEqual(s.cells, {});
  assert.equal(getRaw(s, 'A1'), null);
});

test('a zero is a value, not an empty cell', () => {
  const s = createSheet();
  setCell(s, 'A1', 0);
  assert.equal(getRaw(s, 'A1'), 0);
  assert.ok('A1' in s.cells, 'zero must survive storage');
});
