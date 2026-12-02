import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/tokenize.js';

const types = (src) => tokenize(src).map((t) => t.type);
const vals = (src) => tokenize(src).map((t) => t.value);

test('numbers in every allowed shape', () => {
  assert.deepEqual(tokenize('12'), [{ type: 'number', value: 12 }]);
  assert.deepEqual(tokenize('3.5'), [{ type: 'number', value: 3.5 }]);
  assert.deepEqual(tokenize('.5'), [{ type: 'number', value: 0.5 }]);
  assert.deepEqual(tokenize('10.'), [{ type: 'number', value: 10 }]);
});

test('a leading minus is an operator, not part of the number', () => {
  assert.deepEqual(types('-3'), ['op', 'number']);
  assert.deepEqual(vals('-3'), ['-', 3]);
});

test('strings use doubled quotes to escape', () => {
  assert.deepEqual(tokenize('"hi"'), [{ type: 'string', value: 'hi' }]);
  assert.deepEqual(tokenize('"x""y"'), [{ type: 'string', value: 'x"y' }]);
  assert.deepEqual(tokenize('""'), [{ type: 'string', value: '' }]);
});

test('an unterminated string is the one hard failure', () => {
  assert.throws(() => tokenize('"oops'), /unterminated string/);
});

test('refs are uppercased', () => {
  assert.deepEqual(tokenize('A1'), [{ type: 'ref', value: 'A1' }]);
  assert.deepEqual(tokenize('bc12'), [{ type: 'ref', value: 'BC12' }]);
});

test('a range is one token, not two refs', () => {
  assert.deepEqual(tokenize('A1:B3'), [{ type: 'range', value: 'A1:B3' }]);
  assert.deepEqual(tokenize('a1:b3'), [{ type: 'range', value: 'A1:B3' }]);
});

test('letters before a paren are a function name', () => {
  assert.deepEqual(types('SUM(A1)'), ['func', 'lparen', 'ref', 'rparen']);
  assert.deepEqual(tokenize('sum(')[0], { type: 'func', value: 'SUM' });
});

test('letters with digits and no paren are a ref, not a function', () => {
  assert.deepEqual(types('A1+2'), ['ref', 'op', 'number']);
});

test('bare letters are a name token', () => {
  assert.deepEqual(tokenize('FOO'), [{ type: 'name', value: 'FOO' }]);
  assert.deepEqual(tokenize('foo'), [{ type: 'name', value: 'FOO' }]);
});

test('multi-character operators win over single ones', () => {
  assert.deepEqual(vals('1<=2'), [1, '<=', 2]);
  assert.deepEqual(vals('1>=2'), [1, '>=', 2]);
  assert.deepEqual(vals('1<>2'), [1, '<>', 2]);
  assert.deepEqual(vals('1<2'), [1, '<', 2]);
  assert.deepEqual(vals('1>2'), [1, '>', 2]);
  assert.deepEqual(vals('1=2'), [1, '=', 2]);
});

test('every single-character operator is recognised', () => {
  for (const op of ['+', '-', '*', '/', '^', '%', '&']) {
    assert.deepEqual(tokenize(`1${op}2`)[1], { type: 'op', value: op }, `op ${op}`);
  }
});

test('whitespace separates but never survives', () => {
  assert.deepEqual(vals('  1  +   2 '), [1, '+', 2]);
  assert.deepEqual(types('SUM( A1 , A2 )'), ['func', 'lparen', 'ref', 'comma', 'ref', 'rparen']);
});

test('parens and commas are their own tokens', () => {
  assert.deepEqual(tokenize('('), [{ type: 'lparen' }]);
  assert.deepEqual(tokenize(')'), [{ type: 'rparen' }]);
  assert.deepEqual(tokenize(','), [{ type: 'comma' }]);
});

test('the worked example from the spec', () => {
  const t = tokenize('SUM(A1:B2, -3.5) <= "x""y"');
  assert.deepEqual(t, [
    { type: 'func', value: 'SUM' },
    { type: 'lparen' },
    { type: 'range', value: 'A1:B2' },
    { type: 'comma' },
    { type: 'op', value: '-' },
    { type: 'number', value: 3.5 },
    { type: 'rparen' },
    { type: 'op', value: '<=' },
    { type: 'string', value: 'x"y' },
  ]);
});

test('an empty body gives no tokens', () => {
  assert.deepEqual(tokenize(''), []);
  assert.deepEqual(tokenize('   '), []);
});
