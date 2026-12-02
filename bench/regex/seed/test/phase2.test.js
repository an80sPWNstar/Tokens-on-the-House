import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compile, countGroups } from '../src/compile.js';
import { parsePattern } from '../src/parse.js';

const prog = (src) => compile(parsePattern(src));
const ops = (src) => prog(src).map((i) => i.op);

test('a program always ends with a single match', () => {
  for (const src of ['a', 'ab', 'a|b', 'a*', '(a)', '']) {
    const p = prog(src);
    assert.equal(p[p.length - 1].op, 'match', `${src} must end in match`);
    assert.equal(p.filter((i) => i.op === 'match').length, 1, `${src} has one match`);
  }
});

test('literals compile in order', () => {
  const p = prog('abc');
  assert.deepEqual(p.slice(0, 3), [
    { op: 'char', value: 'a' }, { op: 'char', value: 'b' }, { op: 'char', value: 'c' },
  ]);
});

test('any and class carry through', () => {
  assert.deepEqual(prog('.')[0], { op: 'any' });
  assert.deepEqual(prog('[ab]')[0], {
    op: 'class', negated: false, items: [{ char: 'a' }, { char: 'b' }],
  });
});

test('anchors compile to assertions', () => {
  assert.deepEqual(ops('^a$'), ['bol', 'char', 'eol', 'match']);
});

test('countGroups counts capturing groups only', () => {
  assert.equal(countGroups(parsePattern('a')), 0);
  assert.equal(countGroups(parsePattern('(a)')), 1);
  assert.equal(countGroups(parsePattern('(a)(b)')), 2);
  assert.equal(countGroups(parsePattern('((a))')), 2);
  assert.equal(countGroups(parsePattern('(?:a)')), 0);
  assert.equal(countGroups(parsePattern('(?:(a))')), 1);
  assert.equal(countGroups(parsePattern('(a)|(b)')), 2);
});

test('a capturing group brackets its body with save 2n and 2n+1', () => {
  const p = prog('(a)');
  assert.deepEqual(p[0], { op: 'save', slot: 2 });
  assert.deepEqual(p[1], { op: 'char', value: 'a' });
  assert.deepEqual(p[2], { op: 'save', slot: 3 });
});

test('the second group uses slots 4 and 5', () => {
  const p = prog('(a)(b)');
  const slots = p.filter((i) => i.op === 'save').map((i) => i.slot);
  assert.deepEqual(slots, [2, 3, 4, 5]);
});

test('slots 0 and 1 are the VM’s, never emitted', () => {
  for (const src of ['(a)', '(a)(b)', '((a))', '(a)*']) {
    const slots = prog(src).filter((i) => i.op === 'save').map((i) => i.slot);
    assert.ok(!slots.includes(0) && !slots.includes(1), `${src} must not emit slot 0 or 1`);
  }
});

test('a non-capturing group emits no save at all', () => {
  assert.ok(!prog('(?:ab)').some((i) => i.op === 'save'));
});

test('a greedy star prefers entering the body', () => {
  const p = prog('a*');
  const sp = p.findIndex((i) => i.op === 'split');
  assert.notEqual(sp, -1, 'a star needs a split');
  const s = p[sp];
  assert.equal(p[s.x].op, 'char', 'x is the body for a greedy repeat');
  assert.equal(s.y > s.x, true, 'y skips past the body');
});

test('a lazy star prefers the exit', () => {
  const p = prog('a*?');
  const s = p.find((i) => i.op === 'split');
  assert.notEqual(p[s.x].op, 'char', 'x must be the exit for a lazy repeat');
  assert.equal(p[s.y].op, 'char', 'y is the body');
});

test('a plus runs the body once before the split', () => {
  const p = prog('a+');
  assert.equal(p[0].op, 'char', 'the body is mandatory first');
  assert.ok(p.some((i) => i.op === 'split'), 'and then loops');
});

test('an optional compiles to one split and one body copy', () => {
  const p = prog('a?');
  assert.equal(p.filter((i) => i.op === 'char').length, 1);
  assert.equal(p.filter((i) => i.op === 'split').length, 1);
});

test('a counted repeat expands to that many copies', () => {
  assert.equal(prog('a{3}').filter((i) => i.op === 'char').length, 3);
  assert.equal(prog('a{3}').filter((i) => i.op === 'split').length, 0, 'exact counts need no split');
  const p24 = prog('a{2,4}');
  assert.equal(p24.filter((i) => i.op === 'char').length, 4, 'two mandatory plus two optional');
  assert.equal(p24.filter((i) => i.op === 'split').length, 2);
});

test('an open-ended counted repeat is copies plus a star', () => {
  const p = prog('a{2,}');
  assert.equal(p.filter((i) => i.op === 'char').length, 3, 'two mandatory plus the star body');
  assert.equal(p.filter((i) => i.op === 'split').length, 1);
});

test('alternation prefers earlier options', () => {
  const p = prog('a|b');
  const s = p.find((i) => i.op === 'split');
  assert.ok(s, 'alternation needs a split');
  assert.equal(p[s.x].op, 'char');
  assert.equal(p[s.x].value, 'a', 'the first option is tried first');
  assert.equal(p[s.y].value, 'b');
});

test('three-way alternation chains splits and jumps past the rest', () => {
  const p = prog('a|b|c');
  assert.equal(p.filter((i) => i.op === 'split').length, 2);
  assert.ok(p.filter((i) => i.op === 'jmp').length >= 2);
  for (const i of p) {
    if (i.op === 'jmp') assert.ok(i.to > 0 && i.to < p.length, `jmp target ${i.to} in range`);
    if (i.op === 'split') {
      assert.ok(i.x >= 0 && i.x < p.length, `split x ${i.x} in range`);
      assert.ok(i.y >= 0 && i.y < p.length, `split y ${i.y} in range`);
    }
  }
});

test('every jump and split target stays inside the program', () => {
  for (const src of ['(a|b)*c', 'a{2,4}?b', '(?:ab|cd)+', '^(a)(b)*c?$']) {
    const p = prog(src);
    for (const [n, i] of p.entries()) {
      if (i.op === 'jmp') assert.ok(i.to >= 0 && i.to < p.length, `${src} jmp at ${n}`);
      if (i.op === 'split') {
        assert.ok(i.x >= 0 && i.x < p.length, `${src} split.x at ${n}`);
        assert.ok(i.y >= 0 && i.y < p.length, `${src} split.y at ${n}`);
      }
    }
  }
});

test('an empty pattern compiles to just a match', () => {
  assert.deepEqual(prog(''), [{ op: 'match' }]);
});
