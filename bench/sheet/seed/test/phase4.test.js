import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalFormula, ERRORS, isError } from '../src/eval.js';

/** A lookup over a plain object; anything missing is an empty cell. */
const L = (cells) => (ref) => (ref in cells ? cells[ref] : null);
const EMPTY = L({});
const ev = (src, cells = {}) => evalFormula(src, L(cells));

test('ERRORS carries the six error strings', () => {
  assert.equal(ERRORS.DIV0, '#DIV/0!');
  assert.equal(ERRORS.VALUE, '#VALUE!');
  assert.equal(ERRORS.REF, '#REF!');
  assert.equal(ERRORS.NAME, '#NAME?');
  assert.equal(ERRORS.CYCLE, '#CYCLE!');
  assert.equal(ERRORS.PARSE, '#ERROR!');
});

test('isError recognises error strings and nothing else', () => {
  for (const e of Object.values(ERRORS)) assert.equal(isError(e), true, e);
  for (const v of [0, 1, '', 'hello', null, undefined, true, '#OTHER!']) {
    assert.equal(isError(v), false, `${JSON.stringify(v)} is not an error`);
  }
});

test('arithmetic on literals', () => {
  assert.equal(ev('1+2'), 3);
  assert.equal(ev('10-4*2'), 2);
  assert.equal(ev('(1+2)*3'), 9);
  assert.equal(ev('2^3^2'), 512);
  assert.equal(ev('-2^2'), 4);
  assert.equal(ev('7/2'), 3.5);
});

test('percent divides by a hundred', () => {
  assert.equal(ev('50%'), 0.5);
  assert.equal(ev('1+50%'), 1.5);
});

test('division and modulo by zero are errors', () => {
  assert.equal(ev('1/0'), ERRORS.DIV0);
  assert.equal(ev('0/0'), ERRORS.DIV0);
});

test('cell references read through the lookup', () => {
  assert.equal(ev('A1+B1', { A1: 2, B1: 3 }), 5);
  assert.equal(ev('A1', { A1: 'text' }), 'text');
});

test('an empty cell is zero in arithmetic and blank in text', () => {
  assert.equal(ev('A1+1'), 1);
  assert.equal(ev('A1&"x"'), 'x');
});

test('numeric strings coerce, other text does not', () => {
  assert.equal(ev('A1+1', { A1: '12' }), 13);
  assert.equal(ev('A1+1', { A1: 'abc' }), ERRORS.VALUE);
});

test('concatenation stringifies plainly', () => {
  assert.equal(ev('"a"&"b"'), 'ab');
  assert.equal(ev('1.5&"x"'), '1.5x');
  assert.equal(ev('A1&A2', { A1: 1, A2: 2 }), '12');
});

test('comparisons return booleans', () => {
  assert.equal(ev('1<2'), true);
  assert.equal(ev('2<=2'), true);
  assert.equal(ev('2<>2'), false);
  assert.equal(ev('3=3'), true);
  assert.equal(ev('"a"<"b"'), true);
  assert.equal(ev('1<"a"'), true, 'a number sorts before a string');
  assert.equal(ev('"a"<1'), false);
});

test('errors propagate, and the left one wins', () => {
  assert.equal(ev('A1+1', { A1: ERRORS.DIV0 }), ERRORS.DIV0);
  assert.equal(ev('1+A1', { A1: ERRORS.REF }), ERRORS.REF);
  assert.equal(ev('A1+A2', { A1: ERRORS.DIV0, A2: ERRORS.REF }), ERRORS.DIV0);
  assert.equal(ev('SUM(A1,1)', { A1: ERRORS.VALUE }), ERRORS.VALUE);
});

test('unparseable formulas are an error value, never a throw', () => {
  assert.equal(ev('1+'), ERRORS.PARSE);
  assert.equal(ev('(1'), ERRORS.PARSE);
  assert.equal(ev('"unterminated'), ERRORS.PARSE);
});

test('an unknown name or function is #NAME?', () => {
  assert.equal(ev('FOO'), ERRORS.NAME);
  assert.equal(ev('NOSUCHFUNC(1)'), ERRORS.NAME);
});

test('a range where a single value belongs is #VALUE!', () => {
  assert.equal(ev('A1:B2+1', { A1: 1 }), ERRORS.VALUE);
});

test('SUM and PRODUCT flatten ranges and skip non-numbers', () => {
  const cells = { A1: 1, A2: 2, A3: 3, B1: 'x' };
  assert.equal(ev('SUM(A1:A3)', cells), 6);
  assert.equal(ev('SUM(A1:A3,4)', cells), 10);
  assert.equal(ev('SUM(A1:B1)', cells), 1, 'text and empties ignored');
  assert.equal(ev('PRODUCT(A1:A3)', cells), 6);
});

test('COUNT counts numbers, COUNTA counts anything present', () => {
  const cells = { A1: 1, A2: '2', A3: 'x' };
  assert.equal(ev('COUNT(A1:A4)', cells), 2);
  assert.equal(ev('COUNTA(A1:A4)', cells), 3);
});

test('AVERAGE divides by the count, and guards the empty case', () => {
  assert.equal(ev('AVERAGE(A1:A3)', { A1: 1, A2: 2, A3: 3 }), 2);
  assert.equal(ev('AVERAGE(A1:A3)'), ERRORS.DIV0);
});

test('MIN and MAX ignore text, and fall back to zero', () => {
  const cells = { A1: 5, A2: -2, A3: 'x' };
  assert.equal(ev('MIN(A1:A3)', cells), -2);
  assert.equal(ev('MAX(A1:A3)', cells), 5);
  assert.equal(ev('MAX(A9:A10)'), 0);
});

test('ABS and ROUND, with halves going away from zero', () => {
  assert.equal(ev('ABS(-3)'), 3);
  assert.equal(ev('ROUND(2.5)'), 3);
  assert.equal(ev('ROUND(-2.5)'), -3);
  assert.equal(ev('ROUND(2.4)'), 2);
  assert.equal(ev('ROUND(1.2345,2)'), 1.23);
  assert.equal(ev('ROUND(-1.005,2)'), -1.01);
});

test('IF picks a branch and only propagates from that branch', () => {
  assert.equal(ev('IF(1>0,"yes","no")'), 'yes');
  assert.equal(ev('IF(0,"yes","no")'), 'no');
  assert.equal(ev('IF(1>0,"yes")'), 'yes');
  assert.equal(ev('IF(0,"yes")'), false);
  assert.equal(ev('IF(1>0,1,A1)', { A1: ERRORS.DIV0 }), 1, 'untaken branch error is ignored');
  assert.equal(ev('IF(1>0,A1,1)', { A1: ERRORS.DIV0 }), ERRORS.DIV0, 'taken branch propagates');
  assert.equal(ev('IF(A1,1,2)', { A1: ERRORS.REF }), ERRORS.REF, 'condition propagates');
});

test('text functions', () => {
  assert.equal(ev('CONCAT("a",1,"b")'), 'a1b');
  assert.equal(ev('LEN("abcd")'), 4);
  assert.equal(ev('LEN(123)'), 3);
  assert.equal(ev('UPPER("aB")'), 'AB');
  assert.equal(ev('LOWER("aB")'), 'ab');
});

test('boolean functions over flattened arguments', () => {
  assert.equal(ev('NOT(1>2)'), true);
  assert.equal(ev('AND(1>0,2>1)'), true);
  assert.equal(ev('AND(1>0,2<1)'), false);
  assert.equal(ev('OR(1<0,2>1)'), true);
  assert.equal(ev('OR(1<0,2<1)'), false);
});

test('the wrong number of arguments to a known function is #VALUE!', () => {
  assert.equal(ev('ABS(1,2)'), ERRORS.VALUE);
  assert.equal(ev('IF(1)'), ERRORS.VALUE);
  assert.equal(ev('LEN()'), ERRORS.VALUE);
});

test('evalFormula never throws, whatever it is handed', () => {
  for (const src of ['', ')(', '1+*2', 'SUM(', '"x', '@@@', 'A1:B2:C3']) {
    const v = evalFormula(src, EMPTY);
    assert.ok(v !== undefined, `should return something for ${JSON.stringify(src)}`);
  }
});
