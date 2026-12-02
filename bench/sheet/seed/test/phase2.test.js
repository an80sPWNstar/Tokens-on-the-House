import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '../src/parse.js';

const num = (value) => ({ type: 'num', value });

test('literals and references', () => {
  assert.deepEqual(parse('42'), num(42));
  assert.deepEqual(parse('"hi"'), { type: 'str', value: 'hi' });
  assert.deepEqual(parse('A1'), { type: 'ref', ref: 'A1' });
  assert.deepEqual(parse('a1:b2'), { type: 'range', from: 'A1', to: 'B2' });
  assert.deepEqual(parse('FOO'), { type: 'name', name: 'FOO' });
});

test('addition and multiplication bind by precedence', () => {
  assert.deepEqual(parse('1+2*3'), {
    type: 'binary', op: '+', left: num(1),
    right: { type: 'binary', op: '*', left: num(2), right: num(3) },
  });
});

test('same-precedence operators are left-associative', () => {
  assert.deepEqual(parse('1-2-3'), {
    type: 'binary', op: '-',
    left: { type: 'binary', op: '-', left: num(1), right: num(2) },
    right: num(3),
  });
});

test('exponentiation is right-associative', () => {
  assert.deepEqual(parse('2^3^2'), {
    type: 'binary', op: '^', left: num(2),
    right: { type: 'binary', op: '^', left: num(3), right: num(2) },
  });
});

test('unary minus binds tighter than multiplication and than ^', () => {
  assert.deepEqual(parse('-2*3'), {
    type: 'binary', op: '*',
    left: { type: 'unary', op: '-', arg: num(2) },
    right: num(3),
  });
  assert.deepEqual(parse('-2^2'), {
    type: 'binary', op: '^',
    left: { type: 'unary', op: '-', arg: num(2) },
    right: num(2),
  });
});

test('a unary plus is kept as a node', () => {
  assert.deepEqual(parse('+5'), { type: 'unary', op: '+', arg: num(5) });
});

test('percent is a postfix unary', () => {
  assert.deepEqual(parse('50%'), { type: 'unary', op: '%', arg: num(50) });
  assert.deepEqual(parse('1+50%'), {
    type: 'binary', op: '+', left: num(1),
    right: { type: 'unary', op: '%', arg: num(50) },
  });
});

test('concatenation sits between comparison and addition', () => {
  assert.deepEqual(parse('1&2+3'), {
    type: 'binary', op: '&', left: num(1),
    right: { type: 'binary', op: '+', left: num(2), right: num(3) },
  });
  assert.deepEqual(parse('"a"&"b"&"c"'), {
    type: 'binary', op: '&',
    left: { type: 'binary', op: '&', left: { type: 'str', value: 'a' }, right: { type: 'str', value: 'b' } },
    right: { type: 'str', value: 'c' },
  });
});

test('comparison is the loosest operator', () => {
  assert.deepEqual(parse('1<2+3'), {
    type: 'binary', op: '<', left: num(1),
    right: { type: 'binary', op: '+', left: num(2), right: num(3) },
  });
  assert.deepEqual(parse('1+1=2'), {
    type: 'binary', op: '=',
    left: { type: 'binary', op: '+', left: num(1), right: num(1) },
    right: num(2),
  });
});

test('parentheses override precedence', () => {
  assert.deepEqual(parse('(1+2)*3'), {
    type: 'binary', op: '*',
    left: { type: 'binary', op: '+', left: num(1), right: num(2) },
    right: num(3),
  });
});

test('calls carry their arguments in order', () => {
  assert.deepEqual(parse('SUM(A1,2)'), {
    type: 'call', name: 'SUM',
    args: [{ type: 'ref', ref: 'A1' }, num(2)],
  });
});

test('a call can take no arguments at all', () => {
  assert.deepEqual(parse('NOW()'), { type: 'call', name: 'NOW', args: [] });
});

test('calls nest, and take ranges', () => {
  const ast = parse('IF(SUM(A1:A3)>10,"big","small")');
  assert.equal(ast.type, 'call');
  assert.equal(ast.name, 'IF');
  assert.equal(ast.args.length, 3);
  assert.equal(ast.args[0].type, 'binary');
  assert.equal(ast.args[0].left.type, 'call');
  assert.deepEqual(ast.args[0].left.args[0], { type: 'range', from: 'A1', to: 'A3' });
});

test('broken formulas throw a parse error', () => {
  for (const bad of ['1+', '(1', '1)', 'SUM(', 'SUM(1,', '1 2', '*3', 'A1 A2']) {
    assert.throws(() => parse(bad), /parse error/, `should reject ${bad}`);
  }
});
