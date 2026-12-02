import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAt, search } from '../src/vm.js';
import { compile, countGroups } from '../src/compile.js';
import { parsePattern } from '../src/parse.js';

/** Compile once, then match — the shape every test below uses. */
function build(src) {
  const ast = parsePattern(src);
  return { prog: compile(ast), n: countGroups(ast) };
}
const at = (src, text, start = 0) => {
  const { prog, n } = build(src);
  return runAt(prog, text, start, n);
};
const find = (src, text, from = 0) => {
  const { prog, n } = build(src);
  return search(prog, text, from, n);
};
const span = (r) => (r ? [r.start, r.end] : null);
const text = (t, r) => (r ? t.slice(r.start, r.end) : null);

test('a literal matches at the given position only', () => {
  assert.deepEqual(span(at('abc', 'abc')), [0, 3]);
  assert.equal(at('abc', 'xabc'), null);
  assert.deepEqual(span(at('abc', 'xabc', 1)), [1, 4]);
});

test('search scans forward for the leftmost match', () => {
  assert.deepEqual(span(find('abc', 'xxabc')), [2, 5]);
  assert.equal(find('abc', 'xxab'), null);
  assert.deepEqual(span(find('a', 'bab', 2)), null);
});

test('dot matches one character but not the end of input', () => {
  assert.deepEqual(span(at('a.c', 'abc')), [0, 3]);
  assert.equal(at('a.c', 'ac'), null);
});

test('classes match membership, negation excludes', () => {
  assert.deepEqual(span(at('[abc]', 'b')), [0, 1]);
  assert.equal(at('[abc]', 'd'), null);
  assert.deepEqual(span(at('[^abc]', 'd')), [0, 1]);
  assert.equal(at('[^abc]', 'a'), null);
  assert.deepEqual(span(at('[a-f]', 'e')), [0, 1]);
});

test('the digit and word escapes work through the whole pipeline', () => {
  assert.deepEqual(span(at('\\d\\d', '42')), [0, 2]);
  assert.equal(at('\\d', 'x'), null);
  assert.deepEqual(span(at('\\w+', 'a_1')), [0, 3]);
  assert.deepEqual(span(at('\\s', ' ')), [0, 1]);
  assert.deepEqual(span(at('\\S', 'x')), [0, 1]);
});

test('a greedy star takes everything it can', () => {
  assert.deepEqual(span(at('a*', 'aaa')), [0, 3]);
  assert.deepEqual(span(at('a*', 'bbb')), [0, 0], 'and can match nothing');
});

test('a greedy star gives back when the rest needs it', () => {
  assert.deepEqual(span(at('a*a', 'aaa')), [0, 3]);
  assert.deepEqual(span(at('a*b', 'aaab')), [0, 4]);
  assert.deepEqual(span(at('.*c', 'abcabc')), [0, 6], 'greedy dot takes the LAST c');
});

test('a lazy star takes as little as possible', () => {
  assert.deepEqual(span(at('a*?', 'aaa')), [0, 0]);
  assert.deepEqual(span(at('.*?c', 'abcabc')), [0, 3], 'lazy dot stops at the first c');
  assert.deepEqual(span(at('a+?', 'aaa')), [0, 1]);
});

test('plus needs at least one', () => {
  assert.deepEqual(span(at('a+', 'aaa')), [0, 3]);
  assert.equal(at('a+', 'b'), null);
});

test('optional matches zero or one', () => {
  assert.deepEqual(span(at('ab?c', 'abc')), [0, 3]);
  assert.deepEqual(span(at('ab?c', 'ac')), [0, 2]);
});

test('counted repeats honour their bounds', () => {
  assert.deepEqual(span(at('a{3}', 'aaaa')), [0, 3]);
  assert.equal(at('a{3}', 'aa'), null);
  assert.deepEqual(span(at('a{2,4}', 'aaaaa')), [0, 4], 'greedy up to the max');
  assert.deepEqual(span(at('a{2,4}?', 'aaaaa')), [0, 2], 'lazy down to the min');
  assert.deepEqual(span(at('a{2,}', 'aaaaa')), [0, 5]);
});

test('alternation is leftmost-first, not longest', () => {
  assert.deepEqual(span(at('a|ab', 'ab')), [0, 1], 'the first option wins even though ab is longer');
  assert.deepEqual(span(at('ab|a', 'ab')), [0, 2]);
  assert.deepEqual(span(at('cat|dog', 'dog')), [0, 3]);
});

test('alternation backtracks into a later option when the first fails overall', () => {
  assert.deepEqual(span(at('(a|ab)c', 'abc')), [0, 3], 'must try ab after a fails to reach c');
});

test('anchors constrain where a match may sit', () => {
  assert.deepEqual(span(find('^a', 'abc')), [0, 1]);
  assert.equal(find('^b', 'abc'), null);
  assert.deepEqual(span(find('c$', 'abc')), [2, 3]);
  assert.equal(find('a$', 'abc'), null);
  assert.deepEqual(span(find('^abc$', 'abc')), [0, 3]);
});

test('captures record their span', () => {
  const r = at('(b)', 'b');
  assert.deepEqual(r.caps, [{ start: 0, end: 1 }]);
  const two = at('(a)(b)', 'ab');
  assert.deepEqual(two.caps, [{ start: 0, end: 1 }, { start: 1, end: 2 }]);
});

test('a group that never participates stays null', () => {
  const r = at('(a)|(b)', 'b');
  assert.equal(r.caps[0], null);
  assert.deepEqual(r.caps[1], { start: 0, end: 1 });
});

test('nested captures both record', () => {
  const r = at('((a)b)', 'ab');
  assert.deepEqual(r.caps[0], { start: 0, end: 2 });
  assert.deepEqual(r.caps[1], { start: 0, end: 1 });
});

test('a repeated group keeps its last participation', () => {
  const t = 'aa';
  const r = at('(a)+', t);
  assert.deepEqual(span(r), [0, 2]);
  assert.equal(text(t, r.caps[0]), 'a');
  assert.deepEqual(r.caps[0], { start: 1, end: 2 }, 'the second iteration wins');
});

test('captures survive backtracking correctly', () => {
  const t = 'abcbcd';
  const r = at('a(bc)+d', t);
  assert.deepEqual(span(r), [0, 6]);
  assert.deepEqual(r.caps[0], { start: 3, end: 5 });
});

test('non-capturing groups take no capture slot', () => {
  const r = at('(?:a)(b)', 'ab');
  assert.equal(r.caps.length, 1);
  assert.deepEqual(r.caps[0], { start: 1, end: 2 });
});

test('an empty-body repeat terminates instead of looping forever', () => {
  const r = at('(a*)*', 'aaa');
  assert.ok(r, 'must return a match rather than hang');
  assert.deepEqual(span(r), [0, 3]);
  const r2 = at('(?:)*', 'x');
  assert.deepEqual(span(r2), [0, 0]);
});

test('a zero-width match is a real match', () => {
  assert.deepEqual(span(find('a*', 'bbb')), [0, 0]);
  assert.deepEqual(span(find('', 'abc')), [0, 0]);
  assert.deepEqual(span(find('a*', 'bbb', 2)), [2, 2]);
});

test('search finds a match that only works later in the string', () => {
  assert.deepEqual(span(find('\\d+', 'abc 123 def')), [4, 7]);
  assert.deepEqual(span(find('[a-z]+$', 'abc 123 def')), [8, 11]);
});

test('a realistic pattern end to end', () => {
  const t = 'user: alex_1, host: p100';
  const r = find('([a-z_]+): ([a-z0-9_]+)', t);
  assert.deepEqual(span(r), [0, 13]);
  assert.equal(text(t, r.caps[0]), 'user');
  assert.equal(text(t, r.caps[1]), 'alex_1');
});

test('runAt does not hand back a shared capture array', () => {
  const { prog, n } = build('(a)');
  const a = runAt(prog, 'a', 0, n);
  a.caps[0].start = 99;
  const b = runAt(prog, 'a', 0, n);
  assert.deepEqual(b.caps[0], { start: 0, end: 1 }, 'a later match must be unaffected');
});
