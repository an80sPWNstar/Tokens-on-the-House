import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileRegex, escapeRegex } from '../src/regex.js';

test('test reports whether a match exists anywhere', () => {
  assert.equal(compileRegex('abc').test('xxabcxx'), true);
  assert.equal(compileRegex('abc').test('xxabxx'), false);
  assert.equal(compileRegex('^abc$').test('abc'), true);
  assert.equal(compileRegex('^abc$').test('xabc'), false);
});

test('exec reports index, match text and groups', () => {
  const r = compileRegex('(\\d+)-(\\d+)').exec('order 12-34 done');
  assert.equal(r.index, 6);
  assert.equal(r.match, '12-34');
  assert.deepEqual(r.groups, ['12', '34']);
});

test('exec returns null when nothing matches', () => {
  assert.equal(compileRegex('zzz').exec('abc'), null);
});

test('exec honours a start offset', () => {
  const re = compileRegex('a');
  assert.equal(re.exec('aXa', 0).index, 0);
  assert.equal(re.exec('aXa', 1).index, 2);
  assert.equal(re.exec('aXa', 3), null);
});

test('a group that did not participate is undefined', () => {
  const r = compileRegex('(a)|(b)').exec('b');
  assert.equal(r.groups[0], undefined);
  assert.equal(r.groups[1], 'b');
});

test('groups has one entry per capturing group, always', () => {
  const r = compileRegex('(a)(b)?(c)').exec('ac');
  assert.equal(r.groups.length, 3);
  assert.deepEqual(r.groups, ['a', undefined, 'c']);
});

test('the i flag folds case on both sides', () => {
  assert.equal(compileRegex('abc', 'i').test('ABC'), true);
  assert.equal(compileRegex('ABC', 'i').test('abc'), true);
  assert.equal(compileRegex('[a-z]+', 'i').test('QRS'), true);
  assert.equal(compileRegex('abc').test('ABC'), false);
});

test('the i flag preserves the original text in captures', () => {
  const r = compileRegex('(hello) (world)', 'i').exec('Hello World');
  assert.deepEqual(r.groups, ['Hello', 'World'], 'captures keep original case');
  assert.equal(r.match, 'Hello World');
});

test('an unsupported flag is rejected', () => {
  assert.throws(() => compileRegex('a', 'x'), /unsupported flag/);
  assert.throws(() => compileRegex('a', 'gi!'), /unsupported flag/);
});

test('matchAll returns every non-overlapping match in order', () => {
  const all = compileRegex('\\d+').matchAll('a1 b22 c333');
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((m) => m.match), ['1', '22', '333']);
  assert.deepEqual(all.map((m) => m.index), [1, 4, 8]);
});

test('matchAll carries groups per match', () => {
  const all = compileRegex('(\\w)(\\d)').matchAll('a1 b2');
  assert.deepEqual(all.map((m) => m.groups), [['a', '1'], ['b', '2']]);
});

test('matchAll advances past a zero-width match instead of hanging', () => {
  const all = compileRegex('a*').matchAll('bab');
  assert.ok(all.length >= 3, `expected a match per position, got ${all.length}`);
  assert.deepEqual(all.map((m) => m.index).slice(0, 3), [0, 1, 2]);
});

test('replace substitutes the first match without the g flag', () => {
  assert.equal(compileRegex('a').replace('banana', 'X'), 'bXnana');
  assert.equal(compileRegex('a', 'g').replace('banana', 'X'), 'bXnXnX');
});

test('replace understands $1, $& and $$', () => {
  assert.equal(compileRegex('(\\w+)@(\\w+)').replace('a@b', '$2 at $1'), 'b at a');
  assert.equal(compileRegex('\\d+').replace('n42', '[$&]'), 'n[42]');
  assert.equal(compileRegex('a').replace('a', '$$'), '$');
});

test('a non-participating group inserts nothing', () => {
  assert.equal(compileRegex('(x)?a').replace('a', '[$1]'), '[]');
});

test('replace accepts a function with the JavaScript argument shape', () => {
  const seen = [];
  const out = compileRegex('(\\d)(\\d)', 'g').replace('12 34', (match, g1, g2, index, whole) => {
    seen.push([match, g1, g2, index, whole]);
    return `${g2}${g1}`;
  });
  assert.equal(out, '21 43');
  assert.deepEqual(seen[0], ['12', '1', '2', 0, '12 34']);
  assert.deepEqual(seen[1], ['34', '3', '4', 3, '12 34']);
});

test('split breaks on every match and drops captures', () => {
  assert.deepEqual(compileRegex(',').split('a,b,c'), ['a', 'b', 'c']);
  assert.deepEqual(compileRegex('\\s*,\\s*').split('a , b,c'), ['a', 'b', 'c']);
  assert.deepEqual(compileRegex('(,)').split('a,b'), ['a', 'b'], 'captures are not inserted');
});

test('split honours a limit and handles no match', () => {
  assert.deepEqual(compileRegex(',').split('a,b,c', 2), ['a', 'b']);
  assert.deepEqual(compileRegex(';').split('a,b'), ['a,b']);
});

test('the m flag makes anchors work per line', () => {
  const re = compileRegex('^b', 'm');
  assert.equal(re.test('a\nb'), true);
  assert.equal(compileRegex('^b').test('a\nb'), false);
  const ends = compileRegex('a$', 'm');
  assert.equal(ends.test('a\nb'), true);
});

test('the m flag with g finds one match per line', () => {
  const all = compileRegex('^\\w+', 'gm').matchAll('one\ntwo\nthree');
  assert.deepEqual(all.map((m) => m.match), ['one', 'two', 'three']);
});

test('escapeRegex makes text match literally', () => {
  const raw = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n';
  const re = compileRegex(escapeRegex(raw));
  assert.equal(re.test(raw), true);
  assert.equal(re.exec(`xx${raw}yy`).match, raw);
  assert.equal(compileRegex(escapeRegex('a.c')).test('abc'), false, 'the dot must be literal');
});

test('escapeRegex handles a backslash', () => {
  const raw = 'a\\b';
  assert.equal(compileRegex(escapeRegex(raw)).test(raw), true);
});

test('a realistic log line, parsed by the engine', () => {
  const line = '2026-08-23 22:15:04 WARN  gpu=2 temp=71C';
  const r = compileRegex('^(\\d{4})-(\\d{2})-(\\d{2}) (\\d{2}):(\\d{2}):(\\d{2}) (\\w+)').exec(line);
  assert.ok(r, 'should match the line');
  assert.deepEqual(r.groups, ['2026', '08', '23', '22', '15', '04', 'WARN']);
  const temps = compileRegex('temp=(\\d+)C', 'g').matchAll(line);
  assert.deepEqual(temps.map((m) => m.groups[0]), ['71']);
});
