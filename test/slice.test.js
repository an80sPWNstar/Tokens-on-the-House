'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { slice, estimateTokens } = require('../src/slice');

function checkInvariants(text, slices) {
  assert.strictEqual(slices.map((s) => s.content).join(''), text, 'concatenation must reproduce input');
  if (!slices.length) return;
  assert.strictEqual(slices[0].startLine, 1);
  for (let i = 1; i < slices.length; i++) {
    assert.strictEqual(slices[i].startLine, slices[i - 1].endLine + 1, 'contiguous line ranges');
  }
}

test('estimateTokens is ceil(chars/4)', () => {
  assert.strictEqual(estimateTokens(''), 0);
  assert.strictEqual(estimateTokens('abcd'), 1);
  assert.strictEqual(estimateTokens('abcde'), 2);
});

test('empty input gives no slices', () => {
  assert.deepStrictEqual(slice(''), []);
});

test('a small file is one slice with exact line range', () => {
  const text = 'a\nb\nc';
  const out = slice(text);
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual(out[0], { content: text, startLine: 1, endLine: 3 });
  const withNl = slice('a\nb\n');
  assert.deepStrictEqual(withNl, [{ content: 'a\nb\n', startLine: 1, endLine: 2 }]);
});

test('splits fall on top-level block boundaries', () => {
  const text = 'function a() {\n  x\n}\n\nfunction b() {\n  y\n}\n';
  // blocks: lines 1-4 (22 chars, 6 tokens) and lines 5-7 (21 chars, 6 tokens)
  const out = slice(text, { maxTokens: 6 });
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[0].startLine, 1);
  assert.strictEqual(out[0].endLine, 4);
  assert.strictEqual(out[1].startLine, 5);
  assert.strictEqual(out[1].endLine, 7);
  checkInvariants(text, out);
  // both blocks together are 43 chars = 11 tokens: fits at 11
  const one = slice(text, { maxTokens: 11 });
  assert.strictEqual(one.length, 1);
  checkInvariants(text, one);
});

test('an oversized block is hard-split by lines', () => {
  const text = 'top\n' + '  ' + 'a'.repeat(30) + '\n' + '  ' + 'b'.repeat(30) + '\n';
  // one block (70 chars, 18 tokens); at maxTokens 9 it hard-splits per line
  const out = slice(text, { maxTokens: 9 });
  assert.strictEqual(out.length, 3);
  assert.deepStrictEqual(out.map((s) => [s.startLine, s.endLine]), [[1, 1], [2, 2], [3, 3]]);
  checkInvariants(text, out);
});

test('a single line over the limit becomes its own slice', () => {
  const text = 'x'.repeat(100) + '\nshort\n';
  const out = slice(text, { maxTokens: 2 });
  assert.strictEqual(out[0].startLine, 1);
  assert.strictEqual(out[0].endLine, 1);
  assert.strictEqual(out[0].content, 'x'.repeat(100) + '\n');
  checkInvariants(text, out);
});

test('leading blank and indented lines belong to the first block', () => {
  const text = '\n  x\ntop\n';
  const out = slice(text, { maxTokens: 1 });
  assert.deepStrictEqual(out.map((s) => [s.startLine, s.endLine]), [[1, 1], [2, 2], [3, 3]]);
  checkInvariants(text, out);
});

test('opts.estimate replaces the default estimator', () => {
  const text = 'aa bb\ncc dd\nee ff\n';
  const words = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);
  const out = slice(text, { maxTokens: 2, estimate: words });
  assert.strictEqual(out.length, 3);
  checkInvariants(text, out);
  // default estimator sees 18 chars = 5 tokens: one slice at the default cap
  assert.strictEqual(slice(text).length, 1);
});

test('maxTokens is validated', () => {
  for (const bad of [0, -1, 1.5, '3', NaN, Infinity, null]) {
    assert.throws(() => slice('x', { maxTokens: bad }), RangeError, 'maxTokens ' + String(bad));
  }
});

test('invariants and boundary quality on a large synthetic file', () => {
  let text = '';
  for (let i = 0; i < 40; i++) {
    text += `function f${i}() {\n  return ${i} + ${i};\n}\n\n`;
  }
  const out = slice(text, { maxTokens: 20 });
  assert.ok(out.length > 1);
  checkInvariants(text, out);
  const lines = text.split('\n');
  for (const s of out) {
    // no oversized blocks here, so every slice must respect the cap...
    assert.ok(estimateTokens(s.content) <= 20, 'slice over cap');
    // ...and every slice must start at a column-0, non-blank line
    const first = lines[s.startLine - 1];
    assert.ok(first !== '' && !/^\s/.test(first), 'bad boundary: ' + JSON.stringify(first));
  }
  // deterministic
  assert.strictEqual(JSON.stringify(slice(text, { maxTokens: 20 })), JSON.stringify(out));
});

test('an oversized line inside a larger block does not duplicate content', () => {
  const text = 'top\n' + '  ' + 'y'.repeat(200) + '\n' + '  z\n' + 'next\n';
  const out = slice(text, { maxTokens: 5 });
  // the concatenation and contiguity invariants catch both duplication and
  // overlapping line ranges around the hard-split single-line slice
  checkInvariants(text, out);
  const big = out.find((s) => s.content.includes('y'.repeat(200)));
  assert.deepStrictEqual([big.startLine, big.endLine], [2, 2]);
});

test('a block STARTING with an oversized line does not duplicate content either', () => {
  const text = 'X'.repeat(100) + '\n  y\n';
  const out = slice(text, { maxTokens: 2 });
  checkInvariants(text, out);
  assert.deepStrictEqual(out.map((s) => [s.startLine, s.endLine]), [[1, 1], [2, 2]]);
});

test('consecutive oversized lines each become their own slice, nothing repeated', () => {
  const text = 'A'.repeat(60) + '\n' + '  ' + 'B'.repeat(60) + '\n' + '  c\n';
  const out = slice(text, { maxTokens: 3 });
  checkInvariants(text, out);
  assert.deepStrictEqual(out.map((s) => [s.startLine, s.endLine]), [[1, 1], [2, 2], [3, 3]]);
});

test('no trailing newline is preserved by the concatenation invariant', () => {
  const text = 'a\nb';
  const out = slice(text, { maxTokens: 1 });
  checkInvariants(text, out);
  assert.strictEqual(out[out.length - 1].content.endsWith('b'), true);
});
