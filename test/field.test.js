'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Environment first, requires second — same trap as qa.test.js: src/jobs.js
// resolves its paths at module load, and a late homedir patch writes stub
// jobs into the real ~/.lanllm.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-field-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'field-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const { parseFindings, validateFindings } = require('../src/findings');
const { buildBody, resolveQuirks, promptWarnings, checkInputSize, PROFILES } = require('../src/quirks');
const { delegate, DelegationError } = require('../src/delegate');
const { normalizeServer, loadConfig, DEFAULTS } = require('../src/config');

/**
 * Tests for the 2026-07-31 field-use requirements (DESIGN.md "Measured
 * requirements from field use"). Same caveat as qa.test.js: this proves the
 * mechanisms behave, not that the friction is gone.
 */

/* ------------------------------------------------------------------ *
 * Quote validation
 * ------------------------------------------------------------------ */

function writeTree(files) {
  const root = fs.mkdtempSync(path.join(SANDBOX, 'tree-'));
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  }
  return root;
}

test('parseFindings splits format lines and keeps prose', () => {
  const text = [
    'Reviewed the module.',
    '1. src/a.js:10 -- off-by-one in loop bound -- use <= -- for (let i = 0; i < n; i++) -- confidence(high)',
    '2. src/b.js:UNKNOWN -- stale cache read -- invalidate first -- UNKNOWN -- confidence(low)',
    'no further findings',
  ].join('\n');
  const { findings, prose } = parseFindings(text);
  assert.strictEqual(findings.length, 2);
  assert.strictEqual(findings[0].file, 'src/a.js');
  assert.strictEqual(findings[0].line, 10);
  assert.strictEqual(findings[0].quote, 'for (let i = 0; i < n; i++)');
  assert.strictEqual(findings[0].confidence, 'high');
  assert.strictEqual(findings[1].line, null);
  assert.strictEqual(prose.length, 2);
});

test('validateFindings drops a finding whose quote is not in the file', () => {
  const root = writeTree({ 'src/a.js': 'const real = 1;\nconst alsoReal = 2;\n' });
  const text = [
    '1. src/a.js:1 -- fine -- none -- const real = 1; -- confidence(high)',
    '2. src/a.js:2 -- invented -- none -- const invented = 99; -- confidence(high)',
  ].join('\n');
  const v = validateFindings(text, { baseDir: root });
  assert.strictEqual(v.kept.length, 1);
  assert.strictEqual(v.dropped.length, 1);
  assert.strictEqual(v.dropped[0].reason, 'quote not found in file');
  assert.ok(v.content.includes('const real'));
  assert.ok(!v.content.includes('invented = 99'));
  assert.match(v.summary, /1 kept, 1 dropped/);
});

test('validateFindings is whitespace-insensitive', () => {
  const root = writeTree({ 'a.js': '    if (x   >  1) {\n' });
  const v = validateFindings('1. a.js:1 -- p -- f -- if (x > 1) { -- confidence(low)', { baseDir: root });
  assert.strictEqual(v.kept.length, 1);
});

test('validateFindings keeps UNKNOWN quotes as unverified, never drops them', () => {
  const root = writeTree({ 'a.js': 'x\n' });
  const v = validateFindings('1. a.js:3 -- unclear -- look -- UNKNOWN -- confidence(low)', { baseDir: root });
  assert.strictEqual(v.kept.length, 1);
  assert.strictEqual(v.unverified.length, 1);
  assert.strictEqual(v.dropped.length, 0);
});

test('validateFindings refuses model-supplied paths that escape baseDir', () => {
  const root = writeTree({ 'a.js': 'x\n' });
  const v = validateFindings('1. ../../etc/passwd:1 -- p -- f -- root -- confidence(high)', { baseDir: root });
  assert.strictEqual(v.kept.length, 0);
  assert.strictEqual(v.dropped[0].reason, 'path escapes the review directory');
});

test('validateFindings drops findings citing unreadable files', () => {
  const root = writeTree({ 'a.js': 'x\n' });
  const v = validateFindings('1. missing.js:1 -- p -- f -- x -- confidence(high)', { baseDir: root });
  assert.strictEqual(v.dropped.length, 1);
  assert.match(v.dropped[0].reason, /cannot read/);
});

test('validateFindings reports checked=false when nothing matches the format', () => {
  const v = validateFindings('The code looks fine to me.', { baseDir: SANDBOX });
  assert.strictEqual(v.checked, false);
});

/* ------------------------------------------------------------------ *
 * Input-size guard
 * ------------------------------------------------------------------ */

test('judgment profiles refuse oversized input; mechanical profiles take it', () => {
  assert.strictEqual(checkInputSize('review', 5000).ok, false);
  assert.strictEqual(checkInputSize('critique', 5000).ok, false);
  assert.strictEqual(checkInputSize('review', 2000).ok, true);
  assert.strictEqual(checkInputSize('ingest', 50000).ok, true);
  assert.strictEqual(checkInputSize('code', 50000).ok, true);
});

test('--allow-big-input converts the refusal into a warning', () => {
  const g = checkInputSize('review', 5000, { allowBigInput: true });
  assert.strictEqual(g.ok, true);
  assert.match(g.warning, /sent anyway/);
});

test('delegate refuses an oversized judgment input before probing anything', async () => {
  // No live server behind this entry — reaching route() would fail differently.
  const server = normalizeServer({ url: 'http://127.0.0.1:1', name: 'dead' }, 0, 'test');
  const config = { ...DEFAULTS, servers: [server], sources: [], configured: true };
  await assert.rejects(
    delegate(config, { prompt: 'x'.repeat(20000), profile: 'review', maxTokens: 512 }),
    (err) => err instanceof DelegationError && /degrades above/.test(err.message)
  );
});

/* ------------------------------------------------------------------ *
 * Profile contracts in the body
 * ------------------------------------------------------------------ */

test('review profile constrains decoding on a schema-capable backend', () => {
  const quirks = resolveQuirks('qwen3.6');
  const { body, notes } = buildBody({
    prompt: 'review this',
    system: 'house rules',
    backend: 'llamacpp',
    profile: 'review',
    maxTokens: 8192,
    quirks,
  });
  const sys = body.messages[0].content;
  assert.strictEqual(body.messages[0].role, 'system');
  assert.ok(sys.startsWith('house rules'));
  // Shape is enforced by the decoder, so the prompt must NOT also hand-force it.
  assert.strictEqual(body.response_format.type, 'json_schema');
  assert.strictEqual(body.response_format.json_schema.name, 'review_findings');
  assert.doesNotMatch(sys, /confidence\(high\|low\)/);
  // Semantics a schema cannot express still have to be stated.
  assert.match(sys, /UNKNOWN is an allowed value/);
  assert.match(sys, /character-for-character/);
  assert.doesNotMatch(sys, /\b\d+ findings\b/);
  assert.ok(notes.some((n) => /constrained decoding on/.test(n)));
  // No maxItems: naming a number anchors padding (measured 2026-07-31).
  assert.ok(!('maxItems' in body.response_format.json_schema.schema.properties.findings));
});

test('review profile falls back to the forced line format when the backend cannot constrain', () => {
  const quirks = resolveQuirks('qwen3.6');
  const { body, notes } = buildBody({
    prompt: 'review this',
    system: 'house rules',
    backend: 'ollama',
    profile: 'review',
    maxTokens: 8192,
    quirks,
  });
  const sys = body.messages[0].content;
  assert.ok(!body.response_format);
  assert.match(sys, /confidence\(high\|low\)/);
  assert.match(sys, /src\/cart\.js:88/);
  assert.match(sys, /UNKNOWN is an allowed value/);
  assert.doesNotMatch(sys, /\b\d+ findings\b/);
  assert.ok(notes.some((n) => /cannot constrain decoding/.test(n)));
});

test('codegen profile appends code-only output instruction even without a system prompt', () => {
  const quirks = resolveQuirks('qwen3.6');
  const { body } = buildBody({
    prompt: 'fill the TODOs',
    backend: 'llamacpp',
    profile: 'codegen',
    maxTokens: 8192,
    quirks,
  });
  assert.strictEqual(body.messages[0].role, 'system');
  assert.match(body.messages[0].content, /code only/i);
});

test('review sampling is code-safe: DRY off, temp 0', () => {
  assert.strictEqual(PROFILES.review.params.dry_multiplier, 0);
  assert.strictEqual(PROFILES.review.params.temperature, 0);
  assert.strictEqual(PROFILES.ingest.params.dry_multiplier, 0);
});

test('config accepts every shipped profile name', () => {
  // config.js keeps its own list so `lanllm config` works even when quirks.js
  // is broken; this pins the two lists together.
  for (const name of Object.keys(PROFILES)) {
    const cwd = fs.mkdtempSync(path.join(SANDBOX, 'cfg-'));
    fs.writeFileSync(path.join(cwd, '.lanllm.json'), JSON.stringify({ profile: name }));
    assert.strictEqual(loadConfig(cwd).profile, name);
  }
});

/* ------------------------------------------------------------------ *
 * Prompt-shape warnings
 * ------------------------------------------------------------------ */

test('absence-shaped questions get a warning pointing at rg and UNKNOWN', () => {
  const w = promptWarnings('Which input field does the form auto-grow?');
  assert.ok(w.some((x) => /existence\/where-is/.test(x)));
  assert.strictEqual(promptWarnings('Summarize this log.').length, 0);
});

test('a forced format without UNKNOWN gets a warning; with UNKNOWN it does not', () => {
  const forced = 'Answer in exactly this format: name -- confidence(high|low)';
  assert.ok(promptWarnings(forced).some((x) => /UNKNOWN/.test(x)));
  assert.strictEqual(
    promptWarnings(forced + ' UNKNOWN is an allowed value.').filter((x) => /allowed value/.test(x)).length,
    0
  );
});

test('quote check resolves model-cited paths against the --input-file directory, not just cwd', () => {
  // The model cites the filename it sees in the material (a bare `sync.py`),
  // not the path we read it from. Resolving against cwd alone dropped every
  // finding with "cannot read" whenever lanllm ran from another directory.
  const os = require('node:os');
  const fsx = require('node:fs');
  const pathx = require('node:path');
  const dir = fsx.mkdtempSync(pathx.join(os.tmpdir(), 'lanllm-roots-'));
  const line = 'offset += len(items)';
  fsx.writeFileSync(pathx.join(dir, 'sync.py'), `def f():\n    ${line}\n`);

  const answer = JSON.stringify({
    findings: [
      {
        file: 'sync.py',
        line: '2',
        problem: 'offset advances by the cumulative total',
        fix: 'use len(batch)',
        quote: line,
        confidence: 'high',
      },
    ],
  });

  // cwd alone: nothing to resolve against, so the finding must drop.
  const withoutRoot = validateFindings(answer, { baseDir: pathx.join(dir, 'nope') });
  assert.strictEqual(withoutRoot.kept.length, 0);
  assert.strictEqual(withoutRoot.dropped.length, 1);

  // With the material's directory as a search root, it must be kept.
  const withRoot = validateFindings(answer, { baseDir: pathx.join(dir, 'nope'), searchDirs: [dir] });
  assert.strictEqual(withRoot.kept.length, 1, withRoot.summary);
  assert.strictEqual(withRoot.dropped.length, 0);
  assert.ok(withRoot.structured);

  // A cited path that escapes every root must still never be read.
  const escaping = JSON.stringify({
    findings: [
      { file: '../../../../etc/passwd', line: '1', problem: 'p', fix: 'f', quote: 'root', confidence: 'low' },
    ],
  });
  const esc = validateFindings(escaping, { baseDir: dir, searchDirs: [dir] });
  assert.strictEqual(esc.kept.length, 0);

  fsx.rmSync(dir, { recursive: true, force: true });
});
