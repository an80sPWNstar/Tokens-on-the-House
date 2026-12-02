'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

/** Count each line of every text after trimming both ends; blank lines are not counted.
 *  Returns Map<string, number>. */
function lineMultiset(texts) {
  const counts = new Map();
  for (const text of texts) {
    for (const raw of String(text).split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      counts.set(line, (counts.get(line) || 0) + 1);
    }
  }
  return counts;
}

/** { missing: [{ line, count }], added: [{ line, count }] } where missing holds lines whose
 *  count is lower in after than before (count = the difference) and added holds lines whose
 *  count is higher. Both arrays sorted by line. */
function multisetDiff(before, after) {
  const missing = [];
  const added = [];
  for (const [line, count] of before) {
    const afterCount = after.get(line) || 0;
    if (afterCount < count) missing.push({ line, count: count - afterCount });
  }
  for (const [line, count] of after) {
    const beforeCount = before.get(line) || 0;
    if (count > beforeCount) added.push({ line, count: count - beforeCount });
  }
  missing.sort((a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
  added.sort((a, b) => (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
  return { missing, added };
}

const DECL_RE = /^(?:async\s+function\s+([A-Za-z_$][\w$]*)\s*\(|function\s+([A-Za-z_$][\w$]*)\s*\(|class\s+([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?=[=,;]|$)|(?:const|let|var)\s+([{[]))/;

function ident(name) {
  return /^[A-Za-z_$][\w$]*$/.test(name);
}

/** Collect binding names from the content between a destructuring's outer braces/brackets.
 *  skipAliasedValue drops the object key before a top-level colon: it is a property name. */
function collectNames(fragment, names, skipAliasedValue) {
  let depth = 0;
  let current = '';
  const finish = () => {
    let cleaned = current.replace(/=[\s\S]*/, '').trim().replace(/^\.\.\./, '').trim();
    if (skipAliasedValue && cleaned.includes(':')) cleaned = '';
    if (cleaned.startsWith('{') || cleaned.startsWith('[')) {
      collectNames(cleaned.slice(1, -1), names, false);
      cleaned = '';
    }
    if (ident(cleaned)) names.add(cleaned);
    current = '';
  };
  for (let i = 0; i <= fragment.length; i++) {
    const ch = i < fragment.length ? fragment[i] : '';
    if (depth === 0 && (ch === ',' || ch === '')) {
      finish();
      continue;
    }
    if (depth === 0 && ch === ':') {
      if (skipAliasedValue) current = '';
      else current += ch;
      continue;
    }
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') depth--;
    current += ch;
  }
}

/** Per-line view of column-0 declarations: returns an array of Sets, one per line.
 *  Names from a multi-line destructuring are attributed to every line of its range. */
function declaredByLine(text) {
  const lines = String(text).split('\n');
  const perLine = lines.map(() => new Set());
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const m = DECL_RE.exec(line);
    if (!m) {
      i++;
      continue;
    }
    if (m[1]) perLine[i].add(m[1]);
    else if (m[2]) perLine[i].add(m[2]);
    else if (m[3]) perLine[i].add(m[3]);
    else if (m[4]) perLine[i].add(m[4]);
    else {
      const open = m[5];
      const close = open === '{' ? '}' : ']';
      const openCol = line.indexOf(open);
      let depth = 0;
      let endLine = -1;
      let endCol = -1;
      for (let j = i; j < lines.length && endLine === -1; j++) {
        const l = lines[j];
        for (let k = j === i ? openCol : 0; k < l.length; k++) {
          const ch = l[k];
          if (ch === open) depth++;
          else if (ch === close) {
            depth--;
            if (depth === 0) { endLine = j; endCol = k; break; }
          }
        }
      }
      if (endLine === -1) {
        i++;
        continue;
      }
      let content = '';
      for (let j = i; j <= endLine; j++) {
        const l = lines[j];
        const from = j === i ? openCol + 1 : 0;
        const to = j === endLine ? endCol : l.length;
        content += l.slice(from, to);
      }
      const names = new Set();
      collectNames(content, names, open === '{');
      for (let j = i; j <= endLine; j++) {
        for (const name of names) perLine[j].add(name);
      }
      i = endLine + 1;
      continue;
    }
    i++;
  }
  return perLine;
}

/**
 * Names declared at column 0 (no leading whitespace) by any of:
 *   function NAME(   |  async function NAME(  |  class NAME
 *   const|let|var NAME (followed by = , ; or end)
 *   const|let|var { a, b: c, d = 1, ...rest } = ...   -> a, c, d, rest
 *   const|let|var [ a, , b ] = ...                   -> a, b
 * Destructuring may span lines only when the opening brace is on the declaration line; collect
 * names until the matching closing brace or bracket at the start of a later line. Returns Set<string>.
 */
function topLevelNames(text) {
  const names = new Set();
  for (const set of declaredByLine(text)) {
    for (const name of set) names.add(name);
  }
  return names;
}

/**
 * Of the given names, those that appear in text as a whole word (\bNAME\b) on at least one line
 * that is not a declaration of that same name (a line topLevelNames would match for it).
 * Returns Map<string, number> name -> first 1-based line number of such a use.
 */
function usedNames(text, names) {
  const uses = new Map();
  const lines = String(text).split('\n');
  const perLine = declaredByLine(text);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const declared = perLine[i];
    for (const name of names) {
      if (uses.has(name)) continue;
      if (declared.has(name)) continue;
      const re = new RegExp('\\b' + name.replace(/\$/g, '\\$') + '\\b');
      if (re.test(line)) uses.set(name, i + 1);
    }
  }
  return uses;
}

/**
 * beforeTexts: string[]; afterFiles: [{ path, text }].
 * Pool = union of topLevelNames over beforeTexts. For each after file, every pooled name that
 * usedNames reports for that file but that topLevelNames(file.text) does not contain is a finding
 * { path, name, line }. A hit inside a string or comment is a false positive for the human
 * to dismiss; do not try to detect strings or comments. Sorted by path then line.
 */
function namesCheck(beforeTexts, afterFiles) {
  const pool = new Set();
  for (const text of beforeTexts) {
    for (const name of topLevelNames(text)) pool.add(name);
  }
  const findings = [];
  for (const file of afterFiles) {
    const declared = topLevelNames(file.text);
    const uses = usedNames(file.text, pool);
    for (const [name, line] of uses) {
      if (!declared.has(name)) findings.push({ path: file.path, name, line });
    }
  }
  findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  return findings;
}

function contextAt(buffer, byteOffset) {
  const start = Math.max(0, byteOffset);
  return JSON.stringify(Buffer.from(buffer).subarray(start, start + 40).toString('utf8'));
}

/**
 * invocations: [{ cmd, args }]. Run each with spawnSync(cmd, args, { cwd, shell: false, env })
 * in beforeDir and afterDir. Returns [{ cmd, args, same, firstDiff }] where same is true only
 * when status, stdout bytes and stderr bytes are all identical, and firstDiff is null or a
 * string like `stdout differs at byte 128: before "..." after "..."` with up to 40 characters
 * of context from each side (status differences: `status before 0 after 1`).
 */
function compareInvocations(invocations, beforeDir, afterDir, env) {
  const results = [];
  for (const inv of invocations) {
    const before = spawnSync(inv.cmd, inv.args, { cwd: beforeDir, shell: false, env });
    const after = spawnSync(inv.cmd, inv.args, { cwd: afterDir, shell: false, env });
    let firstDiff = null;
    if (before.status !== after.status) {
      firstDiff = 'status before ' + before.status + ' after ' + after.status;
    } else if (!Buffer.from(before.stdout || '').equals(Buffer.from(after.stdout || ''))) {
      const a = Buffer.from(before.stdout || '');
      const b = Buffer.from(after.stdout || '');
      let byte = 0;
      while (byte < a.length && byte < b.length && a[byte] === b[byte]) byte++;
      firstDiff = 'stdout differs at byte ' + byte + ': before ' + contextAt(a, byte) + ' after ' + contextAt(b, byte);
    } else if (!Buffer.from(before.stderr || '').equals(Buffer.from(after.stderr || ''))) {
      const a = Buffer.from(before.stderr || '');
      const b = Buffer.from(after.stderr || '');
      let byte = 0;
      while (byte < a.length && byte < b.length && a[byte] === b[byte]) byte++;
      firstDiff = 'stderr differs at byte ' + byte + ': before ' + contextAt(a, byte) + ' after ' + contextAt(b, byte);
    }
    results.push({ cmd: inv.cmd, args: inv.args, same: firstDiff === null, firstDiff });
  }
  return results;
}

function runGit(repoDir, args) {
  return spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' });
}

function lastNonEmptyLine(text) {
  const lines = String(text || '').split('\n').map(l => l.trim()).filter(l => l);
  return lines.length ? lines[lines.length - 1] : '';
}

/**
 * opts = { repoDir, beforeRef, beforeFiles, afterFiles, testCmd, invocationsPath, failFast }.
 * Runs the five checks in order and returns { rows, ok }; rows = [{ check, status, detail }]
 * with status 'PASS' | 'FAIL' | 'SKIPPED' and check names exactly:
 *   'line multiset', 'names', 'syntax', 'tests', 'invocations'.
 *  1. line multiset: before texts come from `git show ${beforeRef}:${file}` run in repoDir for
 *     each of beforeFiles (a non-zero git exit is a FAIL for this row with git's stderr as detail);
 *     after texts are read from the working tree (repoDir joined with each of afterFiles).
 *     PASS when multisetDiff has no missing and no added; FAIL detail: first missing line and
 *     first added line, each prefixed `missing:` / `added:`, plus the counts.
 *  2. names: namesCheck(beforeTexts, afterFiles). PASS when empty; FAIL detail lists each
 *     finding as `path:line name`.
 *  3. syntax: `node --check FILE` for each after file ending in .js; FAIL detail is the first
 *     failing file and the first line of its stderr. PASS when no .js files or all pass.
 *  4. tests: SKIPPED when testCmd is falsy; else spawnSync(testCmd, { cwd: repoDir, shell: true });
 *     PASS on status 0; FAIL detail: `exit ${status}` and the last non-empty line of stdout+stderr.
 *  5. invocations: SKIPPED when invocationsPath is falsy; else read the JSON array, create a
 *     detached worktree of beforeRef with `git worktree add --detach TMP beforeRef` under
 *     os.tmpdir(), call compareInvocations(list, TMP, repoDir, process.env), and always remove it
 *     afterwards with `git worktree remove --force TMP` (in a finally). PASS when every entry is
 *     same; FAIL detail: the first differing entry's cmd, args and firstDiff.
 *  failFast: when true, every check after the first FAIL is SKIPPED with detail 'fail-fast'.
 *  ok is true only when no row is FAIL.
 */
function runChecks(opts) {
  const repoDir = opts.repoDir;
  const beforeFiles = opts.beforeFiles || opts.afterFiles || [];
  const afterFiles = opts.afterFiles || [];
  const rows = [];
  let failed = false;

  function skipped(check) {
    rows.push({ check, status: 'SKIPPED', detail: 'fail-fast' });
  }

  // 1. line multiset
  let beforeTexts = [];
  let afterTexts = [];
  if (opts.failFast && failed) {
    skipped('line multiset');
  } else {
    let gitFailed = null;
    for (const file of beforeFiles) {
      const res = runGit(repoDir, ['show', opts.beforeRef + ':' + file]);
      if (res.status !== 0) {
        gitFailed = res;
        break;
      }
      beforeTexts.push(res.stdout);
    }
    if (gitFailed) {
      failed = true;
      rows.push({ check: 'line multiset', status: 'FAIL', detail: String(gitFailed.stderr || '').trim() });
    } else {
      for (const file of afterFiles) {
        afterTexts.push(fs.readFileSync(path.join(repoDir, file), 'utf8'));
      }
      const diff = multisetDiff(lineMultiset(beforeTexts), lineMultiset(afterTexts));
      if (!diff.missing.length && !diff.added.length) {
        rows.push({ check: 'line multiset', status: 'PASS', detail: '' });
      } else {
        failed = true;
        const parts = [];
        if (diff.missing.length) parts.push('missing: ' + diff.missing[0].line + ' (' + diff.missing[0].count + ')');
        if (diff.added.length) parts.push('added: ' + diff.added[0].line + ' (' + diff.added[0].count + ')');
        rows.push({ check: 'line multiset', status: 'FAIL', detail: parts.join('; ') });
      }
    }
  }

  // 2. names
  if (opts.failFast && failed) {
    skipped('names');
  } else if (beforeTexts.length !== beforeFiles.length || afterTexts.length !== afterFiles.length) {
    failed = true;
    rows.push({ check: 'names', status: 'FAIL', detail: 'before or after texts unavailable (see line multiset)' });
  } else {
    const afterFileObjects = afterFiles.map((file, i) => ({ path: file, text: afterTexts[i] }));
    const findings = namesCheck(beforeTexts, afterFileObjects);
    if (!findings.length) {
      rows.push({ check: 'names', status: 'PASS', detail: '' });
    } else {
      failed = true;
      rows.push({ check: 'names', status: 'FAIL', detail: findings.map(f => f.path + ':' + f.line + ' ' + f.name).join(', ') });
    }
  }

  // 3. syntax
  if (opts.failFast && failed) {
    skipped('syntax');
  } else {
    let syntaxDetail = null;
    for (const file of afterFiles) {
      if (!file.endsWith('.js')) continue;
      const res = spawnSync(process.execPath, ['--check', path.join(repoDir, file)], { cwd: repoDir, shell: false, encoding: 'utf8' });
      if (res.status !== 0) {
        syntaxDetail = file + ': ' + String(res.stderr || '').split('\n')[0];
        break;
      }
    }
    if (syntaxDetail === null) {
      rows.push({ check: 'syntax', status: 'PASS', detail: '' });
    } else {
      failed = true;
      rows.push({ check: 'syntax', status: 'FAIL', detail: syntaxDetail });
    }
  }

  // 4. tests
  if (opts.failFast && failed) {
    skipped('tests');
  } else if (!opts.testCmd) {
    rows.push({ check: 'tests', status: 'SKIPPED', detail: '' });
  } else {
    const res = spawnSync(opts.testCmd, { cwd: repoDir, shell: true, encoding: 'utf8' });
    if (res.status === 0) {
      rows.push({ check: 'tests', status: 'PASS', detail: '' });
    } else {
      failed = true;
      const last = lastNonEmptyLine(String(res.stdout || '') + '\n' + String(res.stderr || ''));
      rows.push({ check: 'tests', status: 'FAIL', detail: 'exit ' + res.status + (last ? ': ' + last : '') });
    }
  }

  // 5. invocations
  if (opts.failFast && failed) {
    skipped('invocations');
  } else if (!opts.invocationsPath) {
    rows.push({ check: 'invocations', status: 'SKIPPED', detail: '' });
  } else {
    const list = JSON.parse(fs.readFileSync(opts.invocationsPath, 'utf8'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'refactor-check-worktree-'));
    try {
      const add = runGit(repoDir, ['worktree', 'add', '--detach', tmp, opts.beforeRef]);
      if (add.status !== 0) {
        failed = true;
        rows.push({ check: 'invocations', status: 'FAIL', detail: 'worktree add failed: ' + String(add.stderr || '').trim() });
      } else {
        const results = compareInvocations(list, tmp, repoDir, process.env);
        const bad = results.find(r => !r.same);
        if (!bad) {
          rows.push({ check: 'invocations', status: 'PASS', detail: '' });
        } else {
          failed = true;
          rows.push({ check: 'invocations', status: 'FAIL', detail: bad.cmd + ' ' + (bad.args || []).join(' ') + ': ' + bad.firstDiff });
        }
      }
    } finally {
      runGit(repoDir, ['worktree', 'remove', '--force', tmp]);
    }
  }

  return { rows, ok: !rows.some(r => r.status === 'FAIL') };
}

/** Three columns separated by ' | ': check (padded to 14), status (padded to 7), detail
 *  truncated to 120 characters. One line per row, no header. */
function formatTable(rows) {
  return rows.map(row => {
    const check = String(row.check || '').padEnd(14);
    const status = String(row.status || '').padEnd(7);
    const detail = String(row.detail || '').slice(0, 120);
    return check + ' | ' + status + ' | ' + detail;
  }).join('\n');
}

module.exports = { lineMultiset, multisetDiff, topLevelNames, usedNames, namesCheck, compareInvocations, runChecks, formatTable };
