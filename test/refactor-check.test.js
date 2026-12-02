'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const test = require('node:test');
const assert = require('node:assert');

const refactorCheck = require('../src/refactor-check');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-refactor-check-'));

test.after(() => {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
});

test('lineMultiset counts trimmed lines and ignores blanks', () => {
  const result = refactorCheck.lineMultiset(['a\n  b  \n\n', 'b\n']);
  assert.strictEqual(result.get('a'), 1);
  assert.strictEqual(result.get('b'), 2);
  assert.strictEqual(result.has(''), false);
});

test('multisetDiff reports missing and added lines with counts', () => {
  const before = new Map([['x', 2], ['y', 1]]);
  const after = new Map([['x', 1], ['z', 1]]);
  const diff = refactorCheck.multisetDiff(before, after);
  assert.deepStrictEqual(diff.missing, [
    { line: 'x', count: 1 },
    { line: 'y', count: 1 }
  ]);
  assert.deepStrictEqual(diff.added, [
    { line: 'z', count: 1 }
  ]);
});

test('multisetDiff on identical maps gives empty arrays', () => {
  const map = new Map([['a', 1], ['b', 2]]);
  const diff = refactorCheck.multisetDiff(map, map);
  assert.deepStrictEqual(diff.missing, []);
  assert.deepStrictEqual(diff.added, []);
});

test('topLevelNames finds declarations at column 0 and ignores indented ones', () => {
  const text = [
    'function foo() {}',
    '  async function qux_inner() {}',
    'class Bar {}',
    'const baz = 1;',
    'const { a, b: c, d = 1, ...rest } = require(\'./x\');',
    'let [e, , f] = arr;'
  ].join('\n');
  const names = refactorCheck.topLevelNames(text);
  assert.ok(names.has('foo'));
  assert.ok(names.has('Bar'));
  assert.ok(names.has('baz'));
  assert.ok(names.has('a'));
  assert.ok(names.has('c'));
  assert.ok(names.has('d'));
  assert.ok(names.has('rest'));
  assert.ok(names.has('e'));
  assert.ok(names.has('f'));
  assert.strictEqual(names.has('qux_inner'), false);
  assert.strictEqual(names.has('b'), false);
});

test('usedNames finds uses that are not declarations', () => {
  const text = 'const baz = 1;\nfoo(baz)\n';
  const names = ['foo', 'baz', 'nope'];
  const result = refactorCheck.usedNames(text, names);
  assert.strictEqual(result.get('foo'), 2);
  assert.strictEqual(result.get('baz'), 2);
  assert.strictEqual(result.has('nope'), false);
});

test('namesCheck finds undeclared used names in after files', () => {
  const beforeTexts = [
    'const { x, y } = require(\'./lib\');\nfunction f() { return x + y; }\n'
  ];
  const afterFiles = [
    { path: 'a.js', text: 'const { x } = require(\'./lib\');\nfunction f() { return x + y; }\n' },
    { path: 'b.js', text: 'const { x, y } = require(\'./lib\');\n' }
  ];
  const findings = refactorCheck.namesCheck(beforeTexts, afterFiles);
  assert.strictEqual(findings.length, 1);
  assert.deepStrictEqual(findings[0], { path: 'a.js', name: 'y', line: 2 });
});

test('compareInvocations returns same true for identical output', () => {
  const dir1 = fs.mkdtempSync(path.join(SANDBOX, 'cmp1-'));
  const dir2 = fs.mkdtempSync(path.join(SANDBOX, 'cmp2-'));
  const invocations = [{ cmd: process.execPath, args: ['-e', 'console.log("hi")'] }];
  const results = refactorCheck.compareInvocations(invocations, dir1, dir2, process.env);
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].same, true);
  assert.strictEqual(results[0].firstDiff, null);
});

test('compareInvocations returns same false and firstDiff for different output', () => {
  const dir1 = fs.mkdtempSync(path.join(SANDBOX, 'cmp3-'));
  const dir2 = fs.mkdtempSync(path.join(SANDBOX, 'cmp4-'));
  const invocations = [{ cmd: process.execPath, args: ['-e', 'console.log(process.cwd())'] }];
  const results = refactorCheck.compareInvocations(invocations, dir1, dir2, process.env);
  assert.strictEqual(results.length, 1);
  assert.strictEqual(results[0].same, false);
  assert.ok(results[0].firstDiff.includes('stdout differs'));
});

test('runChecks end to end with pure move and names fail', () => {
  const repoDir = fs.mkdtempSync(path.join(SANDBOX, 'repo-'));
  spawnSync('git', ['init'], { cwd: repoDir });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'init'], { cwd: repoDir });

  const aJsContent = [
    "'use strict';",
    "const { add, sub } = require('./lib');",
    'function plus(x, y) { return add(x, y); }',
    'function minus(x, y) { return sub(x, y); }',
    'module.exports = { plus, minus };'
  ].join('\n');
  const libJsContent = [
    "'use strict';",
    'function add(a, b) { return a + b; }',
    'function sub(a, b) { return a - b; }',
    'module.exports = { add, sub };'
  ].join('\n');

  fs.writeFileSync(path.join(repoDir, 'a.js'), aJsContent);
  fs.writeFileSync(path.join(repoDir, 'lib.js'), libJsContent);
  spawnSync('git', ['add', '.'], { cwd: repoDir });
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-m', 'add files'], { cwd: repoDir });

  // State 1: b.js uses sub without declaring it
  const afterA1 = [
    "'use strict';",
    "const { add, sub } = require('./lib');",
    'function plus(x, y) { return add(x, y); }',
    'module.exports = { plus, minus };'
  ].join('\n');
  const afterB1 = 'function minus(x, y) { return sub(x, y); }';
  fs.writeFileSync(path.join(repoDir, 'a.js'), afterA1);
  fs.writeFileSync(path.join(repoDir, 'b.js'), afterB1);

  const res1 = refactorCheck.runChecks({
    repoDir,
    beforeRef: 'HEAD',
    beforeFiles: ['a.js'],
    afterFiles: ['a.js', 'b.js'],
    testCmd: JSON.stringify(process.execPath) + ' -e 0'
  });

  const rowLineMultiset = res1.rows.find(r => r.check === 'line multiset');
  const rowNames = res1.rows.find(r => r.check === 'names');
  const rowSyntax = res1.rows.find(r => r.check === 'syntax');
  const rowTests = res1.rows.find(r => r.check === 'tests');
  const rowInvocations = res1.rows.find(r => r.check === 'invocations');

  assert.strictEqual(rowLineMultiset.status, 'PASS');
  assert.strictEqual(rowNames.status, 'FAIL');
  assert.ok(rowNames.detail.includes('b.js:1 sub'));
  assert.strictEqual(rowSyntax.status, 'PASS');
  assert.strictEqual(rowTests.status, 'PASS');
  assert.strictEqual(rowInvocations.status, 'SKIPPED');
  assert.strictEqual(res1.ok, false);

  // State 2: a.js uses add without declaring it
  const afterA2 = [
    "'use strict';",
    'function plus(x, y) { return add(x, y); }',
    'module.exports = { plus, minus };'
  ].join('\n');
  const afterB2 = [
    "const { add, sub } = require('./lib');",
    'function minus(x, y) { return sub(x, y); }'
  ].join('\n');
  fs.writeFileSync(path.join(repoDir, 'a.js'), afterA2);
  fs.writeFileSync(path.join(repoDir, 'b.js'), afterB2);

  const res2 = refactorCheck.runChecks({
    repoDir,
    beforeRef: 'HEAD',
    beforeFiles: ['a.js'],
    afterFiles: ['a.js', 'b.js'],
    testCmd: JSON.stringify(process.execPath) + ' -e 0'
  });

  const rowLineMultiset2 = res2.rows.find(r => r.check === 'line multiset');
  const rowNames2 = res2.rows.find(r => r.check === 'names');

  assert.strictEqual(rowLineMultiset2.status, 'PASS');
  assert.strictEqual(rowNames2.status, 'FAIL');
  assert.ok(rowNames2.detail.includes('a.js:2 add'));

  // State 3: line multiset FAIL (require line added)
  const afterA3 = [
    "'use strict';",
    "const { add, sub } = require('./lib');",
    'function plus(x, y) { return add(x, y); }',
    'module.exports = { plus, minus };'
  ].join('\n');
  const afterB3 = [
    "const { add, sub } = require('./lib');",
    'function minus(x, y) { return sub(x, y); }'
  ].join('\n');
  fs.writeFileSync(path.join(repoDir, 'a.js'), afterA3);
  fs.writeFileSync(path.join(repoDir, 'b.js'), afterB3);

  const res3 = refactorCheck.runChecks({
    repoDir,
    beforeRef: 'HEAD',
    beforeFiles: ['a.js'],
    afterFiles: ['a.js', 'b.js'],
    testCmd: JSON.stringify(process.execPath) + ' -e 0'
  });

  const rowLineMultiset3 = res3.rows.find(r => r.check === 'line multiset');
  assert.strictEqual(rowLineMultiset3.status, 'FAIL');
  assert.ok(rowLineMultiset3.detail.includes('added:'));

  // State 3 with failFast
  const res4 = refactorCheck.runChecks({
    repoDir,
    beforeRef: 'HEAD',
    beforeFiles: ['a.js'],
    afterFiles: ['a.js', 'b.js'],
    testCmd: JSON.stringify(process.execPath) + ' -e 0',
    failFast: true
  });

  const rowsAfterFirstFail = res4.rows.slice(1);
  assert.ok(rowsAfterFirstFail.every(r => r.status === 'SKIPPED' && r.detail === 'fail-fast'));

  // State 1 with invocations
  fs.writeFileSync(path.join(repoDir, 'a.js'), afterA1);
  fs.writeFileSync(path.join(repoDir, 'b.js'), afterB1);

  const invPath = path.join(SANDBOX, 'invocations.json');
  fs.writeFileSync(invPath, JSON.stringify([{ cmd: process.execPath, args: ['-e', 'console.log(1)'] }]));

  const res5 = refactorCheck.runChecks({
    repoDir,
    beforeRef: 'HEAD',
    beforeFiles: ['a.js'],
    afterFiles: ['a.js', 'b.js'],
    testCmd: JSON.stringify(process.execPath) + ' -e 0',
    invocationsPath: invPath
  });

  const rowInvocations5 = res5.rows.find(r => r.check === 'invocations');
  assert.strictEqual(rowInvocations5.status, 'PASS');

  const wtList = spawnSync('git', ['worktree', 'list'], { cwd: repoDir, encoding: 'utf8' });
  const wtLines = wtList.stdout.trim().split('\n').filter(l => l.trim());
  assert.strictEqual(wtLines.length, 1);
});

test('formatTable pads columns and truncates detail', () => {
  const rows = [{ check: 'names', status: 'FAIL', detail: 'x'.repeat(200) }];
  const table = refactorCheck.formatTable(rows);
  const lines = table.split('\n');
  assert.strictEqual(lines.length, 1);
  const line = lines[0];
  const parts = line.split(' | ');
  assert.strictEqual(parts.length, 3);
  assert.strictEqual(parts[0].length, 14);
  assert.strictEqual(parts[1].length, 7);
  assert.strictEqual(parts[2].length, 120);
});
