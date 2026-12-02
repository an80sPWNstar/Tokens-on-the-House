#!/usr/bin/env node
'use strict';
const path = require('path');
const { runChecks, formatTable } = require('../src/refactor-check');

// Flags, parsed from process.argv.slice(2) with a small loop (no helper module):
//   --before=REF            required
//   --files=a.js,b.js       required: after-tree files, comma separated, relative to --repo
//   --before-files=a.js     optional: before-tree files; default is the same list as --files
//   --test-cmd=CMD          optional
//   --invocations=PATH      optional JSON file, an array of { cmd, args }
//   --fail-fast             optional boolean
//   --repo=DIR              optional, default process.cwd()
// Missing --before or --files: print the usage block above to stderr and exit 2.
// Otherwise print formatTable(rows), then a line `PURE MOVE: yes` or `PURE MOVE: no`,
// and exit 0 when ok, 1 when not.

const USAGE = [
  'usage: refactor-check --before=REF --files=a.js,b.js [--before-files=a.js] [--test-cmd=CMD]',
  '                    [--invocations=PATH] [--fail-fast] [--repo=DIR]',
  '',
  '  --before=REF            required: git ref of the pre-refactor state',
  '  --files=a.js,b.js       required: after-tree files, comma separated, relative to --repo',
  '  --before-files=a.js     optional: before-tree files; default is the same list as --files',
  '  --test-cmd=CMD          optional: shell command that runs the test suite',
  '  --invocations=PATH      optional JSON file, an array of { cmd, args }',
  '  --fail-fast             optional boolean',
  '  --repo=DIR              optional, default process.cwd()'
].join('\n');

const opts = { repoDir: process.cwd(), failFast: false };

for (const arg of process.argv.slice(2)) {
  const eq = arg.indexOf('=');
  const flag = eq === -1 ? arg : arg.slice(0, eq);
  const value = eq === -1 ? null : arg.slice(eq + 1);
  if (flag === '--before') opts.beforeRef = value;
  else if (flag === '--files') opts.afterFiles = value.split(',').map(s => s.trim()).filter(Boolean);
  else if (flag === '--before-files') opts.beforeFiles = value.split(',').map(s => s.trim()).filter(Boolean);
  else if (flag === '--test-cmd') opts.testCmd = value;
  else if (flag === '--invocations') opts.invocationsPath = value;
  else if (flag === '--fail-fast') opts.failFast = true;
  else if (flag === '--repo') opts.repoDir = value;
}

if (!opts.beforeRef || !opts.afterFiles || !opts.afterFiles.length) {
  process.stderr.write(USAGE + '\n');
  process.exit(2);
}

const result = runChecks(opts);
process.stdout.write(formatTable(result.rows) + '\n');
process.stdout.write('PURE MOVE: ' + (result.ok ? 'yes' : 'no') + '\n');
process.exit(result.ok ? 0 : 1);
