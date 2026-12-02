import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePattern } from '../src/parse.js';

const ch = (value) => ({ type: 'char', value });
const seq = (...items) => ({ type: 'seq', items });

test('a single character is a one-item sequence', () => {
  assert.deepEqual(parsePattern('a'), seq(ch('a')));
});

test('an empty pattern is an empty sequence', () => {
  assert.deepEqual(parsePattern(''), seq());
});

test('concatenation keeps source order', () => {
  assert.deepEqual(parsePattern('abc'), seq(ch('a'), ch('b'), ch('c')));
});

test('dot is any', () => {
  assert.deepEqual(parsePattern('a.'), seq(ch('a'), { type: 'any' }));
});

test('anchors are their own nodes', () => {
  assert.deepEqual(parsePattern('^a$'), seq({ type: 'bol' }, ch('a'), { type: 'eol' }));
});

test('a character class keeps items in source order', () => {
  assert.deepEqual(parsePattern('[abc]'), seq({
    type: 'class', negated: false,
    items: [{ char: 'a' }, { char: 'b' }, { char: 'c' }],
  }));
});

test('ranges and negation inside a class', () => {
  assert.deepEqual(parsePattern('[^a-z0]'), seq({
    type: 'class', negated: true,
    items: [{ from: 'a', to: 'z' }, { char: '0' }],
  }));
});

test('a dash at either end of a class is a literal', () => {
  assert.deepEqual(parsePattern('[-a]'), seq({
    type: 'class', negated: false, items: [{ char: '-' }, { char: 'a' }],
  }));
  assert.deepEqual(parsePattern('[a-]'), seq({
    type: 'class', negated: false, items: [{ char: 'a' }, { char: '-' }],
  }));
});

test('the digit escape becomes a class', () => {
  assert.deepEqual(parsePattern('\\d'), seq({
    type: 'class', negated: false, items: [{ from: '0', to: '9' }],
  }));
  assert.deepEqual(parsePattern('\\D'), seq({
    type: 'class', negated: true, items: [{ from: '0', to: '9' }],
  }));
});

test('the word escape has its items in the documented order', () => {
  assert.deepEqual(parsePattern('\\w'), seq({
    type: 'class', negated: false,
    items: [{ from: 'a', to: 'z' }, { from: 'A', to: 'Z' }, { from: '0', to: '9' }, { char: '_' }],
  }));
});

test('the whitespace escape lists six characters in order', () => {
  assert.deepEqual(parsePattern('\\s'), seq({
    type: 'class', negated: false,
    items: [{ char: ' ' }, { char: '\t' }, { char: '\n' }, { char: '\r' }, { char: '\f' }, { char: '\v' }],
  }));
});

test('control escapes are single characters', () => {
  assert.deepEqual(parsePattern('\\n'), seq(ch('\n')));
  assert.deepEqual(parsePattern('\\t'), seq(ch('\t')));
  assert.deepEqual(parsePattern('\\r'), seq(ch('\r')));
});

test('any other escape is the literal character', () => {
  assert.deepEqual(parsePattern('\\.'), seq(ch('.')));
  assert.deepEqual(parsePattern('\\*'), seq(ch('*')));
  assert.deepEqual(parsePattern('\\\\'), seq(ch('\\')));
});

test('escapes work inside a class', () => {
  assert.deepEqual(parsePattern('[\\da]'), seq({
    type: 'class', negated: false, items: [{ from: '0', to: '9' }, { char: 'a' }],
  }));
  assert.deepEqual(parsePattern('[\\]]'), seq({
    type: 'class', negated: false, items: [{ char: ']' }],
  }));
});

test('capturing groups are numbered in source order', () => {
  const ast = parsePattern('(a)(b)');
  assert.deepEqual(ast.items[0], {
    type: 'group', capturing: true, index: 1, body: seq(ch('a')),
  });
  assert.equal(ast.items[1].index, 2);
});

test('nested groups number by opening paren', () => {
  const ast = parsePattern('((a)b)');
  assert.equal(ast.items[0].index, 1);
  assert.equal(ast.items[0].body.items[0].index, 2);
});

test('a non-capturing group takes no number', () => {
  assert.deepEqual(parsePattern('(?:a)'), seq({
    type: 'group', capturing: false, index: null, body: seq(ch('a')),
  }));
});

test('non-capturing groups do not consume a capture number', () => {
  const ast = parsePattern('(?:x)(a)');
  assert.equal(ast.items[1].index, 1);
});

test('alternation splits into ordered options', () => {
  assert.deepEqual(parsePattern('a|b'), {
    type: 'alt', options: [seq(ch('a')), seq(ch('b'))],
  });
  assert.equal(parsePattern('a|b|c').options.length, 3);
});

test('an empty alternative is an empty sequence', () => {
  assert.deepEqual(parsePattern('a|'), {
    type: 'alt', options: [seq(ch('a')), seq()],
  });
});

test('alternation binds looser than concatenation', () => {
  assert.deepEqual(parsePattern('ab|cd'), {
    type: 'alt', options: [seq(ch('a'), ch('b')), seq(ch('c'), ch('d'))],
  });
});

test('the three shorthand quantifiers', () => {
  assert.deepEqual(parsePattern('a*'), seq({
    type: 'repeat', min: 0, max: Infinity, greedy: true, body: ch('a'),
  }));
  assert.deepEqual(parsePattern('a+'), seq({
    type: 'repeat', min: 1, max: Infinity, greedy: true, body: ch('a'),
  }));
  assert.deepEqual(parsePattern('a?'), seq({
    type: 'repeat', min: 0, max: 1, greedy: true, body: ch('a'),
  }));
});

test('counted quantifiers', () => {
  assert.deepEqual(parsePattern('a{3}').items[0], {
    type: 'repeat', min: 3, max: 3, greedy: true, body: ch('a'),
  });
  assert.deepEqual(parsePattern('a{2,}').items[0], {
    type: 'repeat', min: 2, max: Infinity, greedy: true, body: ch('a'),
  });
  assert.deepEqual(parsePattern('a{2,4}').items[0], {
    type: 'repeat', min: 2, max: 4, greedy: true, body: ch('a'),
  });
});

test('a trailing question mark makes a quantifier lazy', () => {
  assert.equal(parsePattern('a*?').items[0].greedy, false);
  assert.equal(parsePattern('a+?').items[0].greedy, false);
  assert.equal(parsePattern('a??').items[0].greedy, false);
  assert.equal(parsePattern('a{2,4}?').items[0].greedy, false);
});

test('a quantifier binds only the preceding element', () => {
  assert.deepEqual(parsePattern('ab*'), seq(ch('a'), {
    type: 'repeat', min: 0, max: Infinity, greedy: true, body: ch('b'),
  }));
});

test('a quantifier can bind a group or a class', () => {
  const g = parsePattern('(ab)+').items[0];
  assert.equal(g.type, 'repeat');
  assert.equal(g.body.type, 'group');
  const c = parsePattern('[ab]{2}').items[0];
  assert.equal(c.body.type, 'class');
});

test('syntax errors are thrown, with a recognisable message', () => {
  for (const bad of ['(a', 'a)', '[abc', '*abc', 'a|*', '+a', 'a{}', 'a{3,2}', '(?:a']) {
    assert.throws(() => parsePattern(bad), /regex syntax/, `should reject ${bad}`);
  }
});
