'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Redirect the home directory BEFORE anything else is required.
 *
 * `src/jobs.js` resolves its paths at module load, so patching `os.homedir`
 * after the requires is too late — the first QA run wrote twenty-one stub jobs
 * into the real `~/.lanllm` and inflated the real tally. Environment first,
 * requires second, and never the other way round.
 */
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-qa-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'qa-suite';
assert_sandboxed();

function assert_sandboxed() {
  if (os.homedir() !== SANDBOX) {
    throw new Error(
      `refusing to run: os.homedir() is ${os.homedir()}, not the sandbox. ` +
        'QA would write into the real ~/.lanllm.'
    );
  }
}

const test = require('node:test');
const assert = require('node:assert');

const { startStub } = require('./stub-server');
const { request, HttpError } = require('../src/http');
const { detectBackend, readCaps, readLoad } = require('../src/backends');
const { probeServer, selectServer, clearCache } = require('../src/probe');
const { buildBody, resolveQuirks, promptWarnings, PROFILES, THINKING_MIN_TOKENS } = require('../src/quirks');
const { delegate, diagnose, parseResponse, DelegationError } = require('../src/delegate');
const { normalizeServer, ConfigError, DEFAULTS } = require('../src/config');
const jobs = require('../src/jobs');
const { formatReport, formatFailure } = require('../src/report');

/**
 * QA harness. Node's own test runner, no dependencies.
 *
 * This does not replace the project gate — real-task validation on real boxes
 * is what proves the friction is gone, and a stub cannot prove that. What it
 * does prove is that the failure paths behave, and those are the paths a real
 * box will not produce on demand: a 400 on an unknown sampler, an empty reply
 * with a full reasoning channel, HTML on the completions path.
 */

function serverEntry(url, extra = {}) {
  return normalizeServer({ url, name: 'stub', ...extra }, 0, 'test');
}

function baseConfig(server) {
  return { ...DEFAULTS, servers: [server], sources: [], configured: true };
}

/* ------------------------------------------------------------------ *
 * http
 * ------------------------------------------------------------------ */

test('http: GET, POST, status codes, non-JSON bodies', async () => {
  const stub = await startStub();
  try {
    const ok = await request(`${stub.url}/v1/models`);
    assert.equal(ok.status, 200);
    assert.ok(ok.json.data);
    assert.ok(ok.latencyMs >= 0);

    const posted = await request(`${stub.url}/tokenize`, { method: 'POST', body: { content: 'a b c' } });
    assert.equal(posted.json.tokens.length, 3);

    await assert.rejects(() => request(`${stub.url}/nope`), (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 404);
      return true;
    });
  } finally {
    await stub.close();
  }
});

test('http: body is JSON-serialized in node with a correct Content-Length', async () => {
  const stub = await startStub();
  try {
    // The original bug this project exists to prevent: quotes, backslashes and
    // newlines mangled by a shell heredoc. Round-trip them intact.
    const nasty = 'quote " backslash \\ newline \n tab \t unicode → 日本語 $(whoami) `id`';
    await request(`${stub.url}/tokenize`, { method: 'POST', body: { content: nasty } });
    const seen = stub.requests.at(-1);
    assert.equal(seen.body.content, nasty);
    assert.equal(Number(seen.headers['content-length']), Buffer.byteLength(JSON.stringify({ content: nasty })));
  } finally {
    await stub.close();
  }
});

test('http: timeout is honoured and distinguishable from a refusal', async () => {
  const slow = require('http').createServer(() => {
    /* never respond — the shape of a long generation */
  });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${slow.address().port}/v1/chat/completions`;
  try {
    await assert.rejects(() => request(url, { timeoutMs: 300 }), /timed out after 300ms/);
  } finally {
    slow.close();
  }

  await assert.rejects(() => request('http://127.0.0.1:9/x', { timeoutMs: 1000 }), /connection refused/);
  await assert.rejects(() => request('http://no-such-host.invalid/x', { timeoutMs: 3000 }), /does not resolve/);
});

test('http: a connection dropped mid-response rejects instead of hanging', async () => {
  // Headers, a partial body, then the socket dies. `end` never fires, so
  // anything waiting on it waits forever — this hung the CLI straight through
  // its own timeout before the response stream got error handling.
  const flaky = require('http').createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '999' });
    res.write('{"partial":');
    setTimeout(() => res.socket.destroy(), 50);
  });
  await new Promise((r) => flaky.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(
      () => request(`http://127.0.0.1:${flaky.address().port}/x`, { timeoutMs: 10000 }),
      /connection dropped mid-response|reset/
    );
  } finally {
    flaky.close();
  }
});

test('http: the deadline fires even while a body is still streaming', async () => {
  // A server that dribbles forever: the request is well past headers, so the
  // timeout cannot rely on connection-level failure to settle the promise.
  const dribble = require('http').createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"a":');
    setInterval(() => res.write(' '), 50).unref();
  });
  await new Promise((r) => dribble.listen(0, '127.0.0.1', r));
  try {
    const started = Date.now();
    await assert.rejects(
      () => request(`http://127.0.0.1:${dribble.address().port}/x`, { timeoutMs: 400 }),
      /timed out after 400ms/
    );
    assert.ok(Date.now() - started < 3000, 'the deadline was actually honoured');
  } finally {
    dribble.close();
  }
});

test('http: no timeout of its own beyond the one asked for', async () => {
  // The undici regression, guarded. A generation that takes longer than any
  // built-in default must survive purely on the caller's deadline.
  const slow = require('http').createServer((req, res) => {
    setTimeout(() => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    }, 1200);
  });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  try {
    const res = await request(`http://127.0.0.1:${slow.address().port}/x`, { timeoutMs: 5000 });
    assert.equal(res.json.ok, true);
    assert.ok(res.latencyMs >= 1000, 'the slow response was actually awaited');
  } finally {
    slow.close();
  }
});

/* ------------------------------------------------------------------ *
 * backends and probing
 * ------------------------------------------------------------------ */

test('backends: llama.cpp pooled context is divided by slot count', async () => {
  const stub = await startStub({ nCtx: 65536, slots: 2 });
  try {
    assert.equal(await detectBackend(stub.url), 'llamacpp');
    const caps = await readCaps(stub.url, 'llamacpp');
    assert.equal(caps.contextPooled, 65536);
    assert.equal(caps.contextPerRequest, 32768);
    assert.ok(caps.notes.some((n) => /pooled/.test(n)));
  } finally {
    await stub.close();
  }
});

test('backends: load reads busy slots, and vision is read from the process', async () => {
  const stub = await startStub({ slots: 4, busy: 3, vision: true });
  try {
    const caps = await readCaps(stub.url, 'llamacpp');
    assert.equal(caps.vision, true);
    const load = await readLoad(stub.url, 'llamacpp', caps);
    assert.equal(load.busy, 3);
    assert.equal(load.capacity, 4);
    assert.equal(load.score, 0.75);
  } finally {
    await stub.close();
  }
});

test('probe: a dead box is data, not an exception, and ranking explains rejections', async () => {
  clearCache();
  const stub = await startStub({ nCtx: 4096, slots: 1 });
  try {
    const alive = await probeServer(serverEntry(stub.url));
    const dead = await probeServer(serverEntry('http://127.0.0.1:9'), { timeoutMs: 800 });
    assert.equal(alive.alive, true);
    assert.equal(dead.alive, false);
    assert.match(dead.error, /refused/);

    const { chosen, rejected } = selectServer([alive, dead], { tokens: 999999 });
    assert.equal(chosen, null);
    assert.equal(rejected.length, 2);
    assert.ok(rejected.some((r) => /allows 4096 per request/.test(r.reason)));
  } finally {
    await stub.close();
  }
});

/* ------------------------------------------------------------------ *
 * config
 * ------------------------------------------------------------------ */

test('config: server entries normalize, and bad ones are rejected loudly', () => {
  const e = normalizeServer({ host: '10.0.0.5' }, 0, 't');
  assert.equal(e.url, 'http://10.0.0.5:8080');
  assert.equal(e.port, 8080);
  assert.equal(e.enabled, true);

  assert.equal(normalizeServer({ url: 'https://box.local:9000/' }, 0, 't').port, 9000);
  assert.throws(() => normalizeServer({}, 0, 't'), ConfigError);
  assert.throws(() => normalizeServer({ url: ':::' }, 0, 't'), ConfigError);
  assert.throws(() => normalizeServer('nope', 0, 't'), ConfigError);
});

/* ------------------------------------------------------------------ *
 * quirks, profiles, body assembly
 * ------------------------------------------------------------------ */

test('quirks: the Qwen thinking flag is applied, and dropped only where unsupported', () => {
  const q = resolveQuirks('Qwen3.6-27B-Q8_0.gguf');
  assert.equal(q.name, 'qwen3');

  // maxTokens 100 is far under the floor, so the guard turns thinking off
  // rather than let the budget vanish into reasoning_content.
  const llama = buildBody({ prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code', maxTokens: 100, quirks: q });
  assert.deepEqual(llama.body.chat_template_kwargs, { enable_thinking: false });
  assert.ok(llama.notes.some((n) => /under the 4096 floor/.test(n)), 'the downgrade is stated');
  assert.equal(llama.body.temperature, 0);
  assert.equal(llama.body.dry_multiplier, 0, 'code profile turns DRY off explicitly, not by omission');

  const ollama = buildBody({ prompt: 'x', model: 'm', backend: 'ollama', profile: 'code', maxTokens: 100, quirks: q });
  assert.equal(ollama.body.chat_template_kwargs, undefined);
  assert.ok(ollama.dropped.some((d) => d.field === 'chat_template_kwargs'));
  assert.ok(ollama.notes.some((n) => /reply comes back empty/.test(n)), 'the consequential drop is stated');
});

test('quirks: thinking survives a budget at or above the floor', () => {
  const q = resolveQuirks('Qwen3.6-35B-A3B-Q8_0.gguf');
  const atFloor = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: THINKING_MIN_TOKENS, quirks: q,
  });
  // MoE templates do not read reasoning_effort — measured 2026-08-26, see
  // bench/agentic-matrix-2026-08-26. Sending it leaves thinking at full depth.
  assert.deepEqual(atFloor.body.chat_template_kwargs, { enable_thinking: true });
  assert.ok(!atFloor.notes.some((n) => /floor/.test(n)), 'no downgrade note when it was not downgraded');

  const below = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: THINKING_MIN_TOKENS - 1, quirks: q,
  });
  assert.equal(below.body.chat_template_kwargs.enable_thinking, false, 'one token under the floor still downgrades');
});

test('quirks: the MoE never gets reasoning_effort, the dense line always does', () => {
  const moe = resolveQuirks('Qwen3.6-35B-A3B-Q8_0.gguf');
  const dense = resolveQuirks('qwen38-q6');
  assert.equal(moe.name, 'qwen3-moe');
  assert.equal(dense.name, 'qwen3');

  const build = (q) => buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: THINKING_MIN_TOKENS, quirks: q,
  }).body.chat_template_kwargs;

  assert.equal(build(moe).reasoning_effort, undefined, 'MoE template ignores it, so it is not sent');
  assert.equal(build(dense).reasoning_effort, 'medium');
});

test('quirks: thinking follows the profile, on for judgment and off for mechanical', () => {
  for (const model of ['Qwen3.6-35B-A3B-Q8_0.gguf', 'qwen38-q6']) {
    const q = resolveQuirks(model);
    const kwargs = (profile) => buildBody({
      prompt: 'x', model: 'm', backend: 'llamacpp', profile,
      maxTokens: THINKING_MIN_TOKENS, quirks: q,
    }).body.chat_template_kwargs;

    assert.equal(kwargs('ingest').enable_thinking, false, `${model}: ingest is mechanical`);
    assert.equal(kwargs('prose').enable_thinking, false, `${model}: prose is mechanical`);
    assert.equal(kwargs('review').enable_thinking, true, `${model}: review is judgment`);
    assert.equal(kwargs('critique').enable_thinking, true, `${model}: critique is judgment`);
    // code/codegen deliberately keep the model default: the tool loop was only
    // ever measured with thinking on.
    assert.equal(kwargs('code').enable_thinking, true, `${model}: code keeps the model default`);
  }
});

test('quirks: turning thinking off also drops reasoning_effort', () => {
  const q = resolveQuirks('qwen38-q6');
  const kwargs = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'ingest',
    maxTokens: THINKING_MIN_TOKENS, quirks: q,
  }).body.chat_template_kwargs;
  assert.deepEqual(kwargs, { enable_thinking: false }, 'no contradictory pair in one request');
});

test('quirks: prose enables DRY, code never does', () => {
  const q = resolveQuirks('llama-3.1-70b');
  const prose = buildBody({ prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'prose', maxTokens: 10, quirks: q });
  assert.equal(prose.body.dry_multiplier, 0.8);
  const code = buildBody({ prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code', maxTokens: 10, quirks: q });
  assert.equal(code.body.dry_multiplier, 0);
});

test('quirks: prose turns DRY off when the prompt carries URLs or file names', () => {
  const q = resolveQuirks('llama-3.1-70b');
  for (const prompt of ['see https://huggingface.co/x/y', 'put model_w4a8.safetensors in place', 'write C:\\models\\a']) {
    const r = buildBody({ prompt, model: 'm', backend: 'llamacpp', profile: 'prose', maxTokens: 10, quirks: q });
    assert.equal(r.body.dry_multiplier, 0, prompt);
  }
  const plain = buildBody({ prompt: 'write a friendly note', model: 'm', backend: 'llamacpp', profile: 'prose', maxTokens: 10, quirks: q });
  assert.equal(plain.body.dry_multiplier, 0.8);
});

test('quirks: user config overrides the shipped table, and a bad pattern does not break the call', () => {
  const overridden = resolveQuirks('Qwen3.6-27B', {
    configQuirks: { qwen: { body: { chat_template_kwargs: { enable_thinking: true } } } },
  });
  assert.equal(overridden.source, 'user');
  assert.equal(overridden.body.chat_template_kwargs.enable_thinking, true);

  const serverWins = resolveQuirks('Qwen3.6-27B', {
    configQuirks: { qwen: { params: { temperature: 0.9 } } },
    serverQuirks: { params: { temperature: 0.1 } },
  });
  assert.equal(serverWins.params.temperature, 0.1);

  // An unclosed group in a user pattern must not take every call down with it.
  assert.doesNotThrow(() => resolveQuirks('anything', { configQuirks: { '([': { body: {} } } }));

  const unknown = resolveQuirks('some-model-nobody-has-heard-of');
  assert.equal(unknown.source, 'default');
  assert.ok(unknown.notes.some((n) => /no quirks entry/.test(n)));
});

test('quirks: an empty server quirks block does not erase config quirks', () => {
  const q = resolveQuirks('Qwen3.6-27B', {
    configQuirks: { qwen: { params: { temperature: 0.42 } } },
    serverQuirks: {},
  });
  assert.equal(q.params.temperature, 0.42);
});

test('quirks: Gemma has no system role, so the system prompt is folded in', () => {
  const built = buildBody({
    prompt: 'P', system: 'S', model: 'g', backend: 'llamacpp', profile: 'code', maxTokens: 10,
    quirks: resolveQuirks('gemma-3-27b-it'),
  });
  assert.equal(built.body.messages.length, 1);
  assert.equal(built.body.messages[0].content, 'S\n\nP');

  const normal = buildBody({
    prompt: 'P', system: 'S', model: 'q', backend: 'llamacpp', profile: 'code', maxTokens: 10,
    quirks: resolveQuirks('qwen3'),
  });
  assert.deepEqual(normal.body.messages.map((m) => m.role), ['system', 'user']);
});

test('quirks: the token ceiling is mandatory', () => {
  const q = resolveQuirks('x');
  for (const bad of [undefined, null, 0, -5, 1.5, '100']) {
    assert.throws(
      () => buildBody({ prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code', maxTokens: bad, quirks: q }),
      /max_tokens must be a positive integer/
    );
  }
  assert.throws(
    () => buildBody({ prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'nope', maxTokens: 10, quirks: q }),
    /unknown sampling profile/
  );
});

test('quirks: a tools array slots in without reshaping the body', () => {
  const built = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code', maxTokens: 10,
    quirks: resolveQuirks('x'),
    tools: [{ type: 'function', function: { name: 'read_file' } }],
  });
  assert.equal(built.body.tools.length, 1);
});

test('quirks: hard-count prompts are warned about, ordinary ones are not', () => {
  assert.equal(promptWarnings('Find 10 bugs in this file').length, 1);
  assert.equal(promptWarnings('Review this file and report what you find').length, 0);
  assert.equal(promptWarnings('').length, 0);
});

/* ------------------------------------------------------------------ *
 * response parsing and diagnosis
 * ------------------------------------------------------------------ */

test('parse: the thinking trap is named, with the fix in the hint', () => {
  assert.throws(
    () => parseResponse({ choices: [{ message: { content: '', reasoning_content: 'thinking…' } }] }, { model: 'q' }),
    (err) => {
      assert.ok(err instanceof DelegationError);
      assert.match(err.message, /whole budget went to reasoning_content/);
      assert.match(err.hint, /enable_thinking/);
      return true;
    }
  );
});

test('parse: junk in the response is a clear error, not a crash', () => {
  for (const junk of [null, undefined, {}, { choices: [] }, '<html>oops</html>']) {
    assert.throws(() => parseResponse(junk, { model: 'q' }), DelegationError);
  }
});

test('parse: hitting the ceiling warns rather than passing silently', () => {
  const r = parseResponse(
    { choices: [{ message: { content: 'abc' }, finish_reason: 'length' }], usage: { prompt_tokens: 4, completion_tokens: 3 } },
    { model: 'q' }
  );
  assert.equal(r.content, 'abc');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /token ceiling/);
  assert.equal(r.usage.completionTokens, 3);
});

test('diagnose: retry only where a retry can help', () => {
  const body = { model: 'm', messages: [], temperature: 0, dry_multiplier: 0.8, max_tokens: 10 };
  assert.equal(diagnose(new HttpError('HTTP 500', { status: 500 }), body).retry, true);
  assert.equal(diagnose(new HttpError('connection reset by the server'), body).retry, true);
  assert.equal(diagnose(new HttpError('HTTP 401', { status: 401 }), body).retry, false);
  assert.equal(diagnose(new HttpError('HTTP 404', { status: 404 }), body).retry, false);
  assert.equal(diagnose(new HttpError('HTTP 413', { status: 413 }), body).retry, false);
  // The identical request would take the identical time.
  assert.equal(diagnose(new HttpError('timed out after 1200000ms: http://x'), body).retry, false);

  const stripped = diagnose(
    new HttpError('HTTP 400', { status: 400, body: { error: { message: 'unknown sampler: dry_multiplier' } } }),
    body
  );
  assert.equal(stripped.changed, 'dry_multiplier');
  assert.equal('dry_multiplier' in stripped.body, false);
  assert.equal(stripped.body.messages, body.messages, 'the rest of the request survives');

  // A substring must not strip a longer field with the same prefix.
  assert.equal(
    diagnose(new HttpError('HTTP 400', { status: 400, body: { error: { message: 'bad value for temp' } } }), body).retry,
    false
  );
  // Core fields are never stripped — removing `messages` would be nonsense.
  assert.equal(
    diagnose(new HttpError('HTTP 400', { status: 400, body: { error: { message: 'messages is required' } } }), body).retry,
    false
  );
});

/* ------------------------------------------------------------------ *
 * jobs
 * ------------------------------------------------------------------ */

test('jobs: records survive the process that made them', () => {
  const job = jobs.createJob({ label: 'x', profile: 'code', server: { name: 's' }, promptTokens: 1 });
  const reread = jobs.readJob(job.id);
  assert.equal(reread.state, 'running');
  assert.equal(reread.label, 'x');

  job.state = 'done';
  job.result = { content: 'hi', usage: { completionTokens: 1 } };
  jobs.saveJob(job);
  assert.equal(jobs.readJob(job.id).state, 'done');
});

test('jobs: an id from the command line cannot walk out of the jobs directory', () => {
  for (const bad of ['../../../etc/passwd', 'job_x/../../y', '', null, 'nonsense']) {
    assert.throws(() => jobs.readJob(bad), /not a job id/);
  }
  assert.equal(jobs.readJob('job_zzzzzz_abcdef'), null, 'a well-formed unknown id is simply absent');
});

test('jobs: a corrupt record does not take the listing down with it', () => {
  const dir = path.join(SANDBOX, '.lanllm', 'jobs', 'qa-suite');
  fs.writeFileSync(path.join(dir, 'job_bad_000000.json'), '{ truncated');
  const list = jobs.listJobs({ limit: 50 });
  assert.ok(list.length > 0);
  assert.ok(list.every((j) => j.id));
});

test('jobs: the tally accumulates and stays labelled as local-only', () => {
  const before = jobs.readTally();
  jobs.recordLocal({ promptTokens: 100, completionTokens: 50, seconds: 2 });
  const after = jobs.readTally();
  assert.equal(after.local.calls, before.local.calls + 1);
  assert.equal(after.local.promptTokens, before.local.promptTokens + 100);

  jobs.recordPaid({ promptTokens: 10, completionTokens: 5 });
  assert.equal(jobs.readTally().paid.calls, 1);

  // Reading must never hand out a reference into module state: mutating one
  // read must not change the next. This failed once, and quietly.
  const a = jobs.readTally();
  a.local.calls = 999;
  assert.notEqual(jobs.readTally().local.calls, 999);
});

/* ------------------------------------------------------------------ *
 * delegate — end to end against the stub
 * ------------------------------------------------------------------ */

test('delegate: the happy path records a complete job', async () => {
  clearCache();
  const stub = await startStub({ nCtx: 8192, slots: 1 });
  try {
    const config = baseConfig(serverEntry(stub.url));
    const job = await delegate(config, { prompt: 'hello there', profile: 'code', label: 'qa' });

    assert.equal(job.state, 'done');
    assert.equal(job.result.content, 'stub answer');
    assert.equal(job.promptTokens, 11, 'the server usage count wins over the local estimate');
    assert.ok(job.seconds >= 0);
    assert.ok(job.genSeconds <= job.seconds, 'generation time excludes routing');
    assert.equal(job.quirks.entry, 'qwen3');

    const sent = stub.requests.find((r) => r.path === '/v1/chat/completions').body;
    assert.equal(sent.stream, false);
    // 8192 of context minus a 2-word prompt and the template allowance. The
    // ceiling is always clipped to what the box can actually still hold.
    assert.equal(sent.max_tokens, 8192 - (2 + 64));
    // Thinking stays on: the ceiling here is well above THINKING_MIN_TOKENS.
    assert.deepEqual(sent.chat_template_kwargs, { enable_thinking: true, reasoning_effort: 'medium' });
    assert.equal(jobs.readJob(job.id).state, 'done');
  } finally {
    await stub.close();
  }
});

test('delegate: the ceiling shrinks to fit the remaining context', async () => {
  clearCache();
  // 2 slots of 1024 = 512 per request. A 40-word prompt plus 64 template
  // tokens leaves roughly 400 — well under the default 8192 ceiling.
  const stub = await startStub({ nCtx: 1024, slots: 2 });
  try {
    const config = baseConfig(serverEntry(stub.url));
    const job = await delegate(config, { prompt: 'word '.repeat(40).trim() });
    const sent = stub.requests.find((r) => r.path === '/v1/chat/completions').body;
    assert.ok(sent.max_tokens < DEFAULTS.maxTokens, 'ceiling was lowered');
    assert.equal(sent.max_tokens, 512 - (40 + 64));
    assert.ok(job.notes.some((n) => /ceiling lowered/.test(n)));
  } finally {
    await stub.close();
  }
});

test('delegate: an oversized prompt is refused before anything is sent', async () => {
  clearCache();
  const stub = await startStub({ nCtx: 200, slots: 1 });
  try {
    const config = baseConfig(serverEntry(stub.url));
    // Rejected at routing: the estimate alone already exceeds the context.
    await assert.rejects(() => delegate(config, { prompt: 'word '.repeat(300) }), /no local box can take this/);
    assert.equal(stub.requests.filter((r) => r.path === '/v1/chat/completions').length, 0);
  } finally {
    await stub.close();
  }
});

test('delegate: a prompt the estimate underrates is caught by the exact count', async () => {
  clearCache();
  const stub = await startStub({ nCtx: 200, slots: 1 });
  try {
    // 150 one-character words: 300 characters, so the ~4-chars-per-token
    // estimate says 75 and routing lets it through — but the server counts 150
    // real tokens, and with the template allowance there is no room to answer.
    // This is the case the exact count exists for.
    const config = baseConfig(serverEntry(stub.url));
    await assert.rejects(() => delegate(config, { prompt: 'a '.repeat(150).trim() }), /no room to answer/);
    assert.equal(stub.requests.filter((r) => r.path === '/v1/chat/completions').length, 0);
  } finally {
    await stub.close();
  }
});

test('delegate: a 400 naming a field is retried once without it', async () => {
  clearCache();
  const stub = await startStub({
    nCtx: 8192,
    slots: 1,
    completions: (body, attempt) => {
      if (attempt === 1 && 'dry_multiplier' in body) {
        return { status: 400, payload: { error: { message: 'unknown sampler: dry_multiplier' } } };
      }
      return null;
    },
  });
  try {
    const config = baseConfig(serverEntry(stub.url));
    const job = await delegate(config, { prompt: 'review this', profile: 'prose' });
    assert.equal(job.state, 'done');
    assert.equal(job.attempts.length, 2);
    assert.equal(job.attempts[0].ok, false);
    assert.ok(job.notes.some((n) => /rejected "dry_multiplier"/.test(n)), 'the change is on the record');
  } finally {
    await stub.close();
  }
});

test('delegate: reasoning-exhausted retries once with thinking off, then fails', async () => {
  clearCache();
  const stub = await startStub({
    nCtx: 8192,
    slots: 1,
    completions: () => ({
      status: 200,
      payload: { choices: [{ message: { content: '', reasoning_content: 'thinking forever' } }] },
    }),
  });
  try {
    const config = baseConfig(serverEntry(stub.url));
    await assert.rejects(() => delegate(config, { prompt: 'hi' }), /reasoning_content/);
    const calls = stub.requests.filter((r) => r.path === '/v1/chat/completions');
    assert.equal(calls.length, 2, 'one retry with the known fix applied, not an identical resend');
    assert.equal(
      calls[1].body.chat_template_kwargs?.enable_thinking,
      false,
      'the retry flips enable_thinking off — an identical request would reproduce the empty reply'
    );
    const failed = jobs.listJobs({ limit: 1 })[0];
    assert.equal(failed.state, 'failed');
  } finally {
    await stub.close();
  }
});

test('delegate: reasoning-exhausted retry succeeds and discloses degraded mode', async () => {
  clearCache();
  let n = 0;
  const stub = await startStub({
    nCtx: 8192,
    slots: 1,
    completions: () => ({
      status: 200,
      payload:
        n++ === 0
          ? { choices: [{ message: { content: '', reasoning_content: 'thinking forever' } }] }
          : { choices: [{ message: { content: 'the answer' } }] },
    }),
  });
  try {
    const config = baseConfig(serverEntry(stub.url));
    const job = await delegate(config, { prompt: 'hi' });
    assert.equal(job.result.content, 'the answer');
    assert.ok(
      job.notes.some((m) => /degraded judgment mode/.test(m)),
      'a thinking-off answer to a judgment prompt is weaker — the job must say so'
    );
  } finally {
    await stub.close();
  }
});

test('delegate: other structural failures are not retried, and the job says why', async () => {
  clearCache();
  const stub = await startStub({
    nCtx: 8192,
    slots: 1,
    completions: () => ({
      status: 200,
      payload: { choices: [{ message: { content: '' }, finish_reason: 'stop' }] },
    }),
  });
  try {
    const config = baseConfig(serverEntry(stub.url));
    await assert.rejects(() => delegate(config, { prompt: 'hi' }), /reply is empty/);
    assert.equal(
      stub.requests.filter((r) => r.path === '/v1/chat/completions').length,
      1,
      'no reasoning was reported, so there is no known fix — retrying identically would reproduce it'
    );
    const failed = jobs.listJobs({ limit: 1 })[0];
    assert.equal(failed.state, 'failed');
  } finally {
    await stub.close();
  }
});

test('delegate: persistent 5xx fails after exactly one retry and never routes elsewhere', async () => {
  clearCache();
  const good = await startStub({ nCtx: 8192, slots: 1 });
  const bad = await startStub({ nCtx: 8192, slots: 1, completions: () => ({ status: 500, payload: { error: 'boom' } }) });
  try {
    const config = { ...DEFAULTS, servers: [serverEntry(bad.url, { name: 'bad' }), serverEntry(good.url, { name: 'good' })] };
    await assert.rejects(() => delegate(config, { prompt: 'hi', boxName: 'bad' }), /failed/);
    assert.equal(bad.requests.filter((r) => r.path === '/v1/chat/completions').length, 2, 'one retry, not more');
    assert.equal(
      good.requests.filter((r) => r.path === '/v1/chat/completions').length,
      0,
      'no silent failover — the user decides where a retry goes'
    );
  } finally {
    await good.close();
    await bad.close();
  }
});

test('delegate: an unusable request is rejected before any network call', async () => {
  const config = baseConfig(serverEntry('http://127.0.0.1:9'));
  await assert.rejects(() => delegate(config, { prompt: '   ' }), /empty prompt/);
  await assert.rejects(() => delegate(config, { prompt: 'x', profile: 'haiku' }), /unknown sampling profile/);
  await assert.rejects(() => delegate(config, { prompt: 'x', boxName: 'ghost' }), /no server named/);
});

test('delegate: vision is never routed locally even to a vision-capable box', async () => {
  clearCache();
  const stub = await startStub({ nCtx: 8192, slots: 1, vision: true });
  try {
    const config = baseConfig(serverEntry(stub.url));
    const job = await delegate(config, { prompt: 'describe' });
    const sent = stub.requests.find((r) => r.path === '/v1/chat/completions').body;
    // Text only. The capability is detected so the plugin can explain itself,
    // never so it can quietly start answering image questions.
    assert.equal(typeof sent.messages[0].content, 'string');
    assert.equal(job.state, 'done');
  } finally {
    await stub.close();
  }
});

/* ------------------------------------------------------------------ *
 * reporting
 * ------------------------------------------------------------------ */

test('report: compact names the box, model and counts; verbose adds the reasoning', () => {
  const job = {
    id: 'job_a_bbbbbb',
    server: { name: 'box', model: '/models/Qwen3.6-27B-Q8_0.gguf', backend: 'llamacpp', url: 'http://x' },
    profile: 'prose',
    promptTokens: 9714,
    seconds: 300,
    genSeconds: 287,
    maxTokens: 8192,
    quirks: { entry: 'qwen3', source: 'shipped' },
    applied: ['temperature'],
    dropped: [{ field: 'chat_template_kwargs', reason: 'ollama does not accept it' }],
    notes: ['a note'],
    attempts: [],
    result: { usage: { completionTokens: 3715 }, finishReason: 'stop' },
  };
  const compact = formatReport(job, 'compact');
  assert.match(compact, /box/);
  assert.match(compact, /Qwen3\.6-27B-Q8_0/);
  assert.ok(!compact.includes('.gguf'), 'the path noise is trimmed');
  assert.match(compact, /in 9714 \/ out 3715/);
  assert.match(compact, /12\.9 tok\/s/, 'rate uses generation time, not total elapsed');

  const verbose = formatReport(job, 'verbose');
  assert.match(verbose, /dropped: chat_template_kwargs/);
  assert.match(verbose, /note:    a note/);

  // A two-token answer must not advertise a decode rate.
  const tiny = { ...job, result: { usage: { completionTokens: 2 } }, genSeconds: 0.9 };
  assert.ok(!/tok\/s/.test(formatReport(tiny, 'compact')));
});

test('report: a failure always states the no-paid-fallback rule', () => {
  const out = formatFailure(
    { id: 'job_a_bbbbbb', server: { name: 'box' }, attempts: [], alternatives: [{ name: 'other', reason: 'down' }] },
    { message: 'boom', hint: 'line one\nline two' }
  );
  assert.match(out, /not falling back to a paid model/);
  assert.match(out, /other: down/);
  assert.match(out, /line two/);
});

test.after(() => {
  fs.rmSync(SANDBOX, { recursive: true, force: true });
});

test('quirks: --think=off disables thinking above the floor and drops reasoning_effort', () => {
  const q = resolveQuirks('Qwen3.6-35B-A3B-Q8_0.gguf');
  const off = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: 16000, quirks: q, thinking: 'off',
  });
  assert.deepEqual(off.body.chat_template_kwargs, { enable_thinking: false });
  assert.ok(off.notes.some((n) => /--think=off/.test(n)), 'the override is stated');

  // --think=on beats a thinking-off profile (ingest); it used to be silently dropped
  const forcedOn = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'ingest',
    maxTokens: 16000, quirks: q, thinking: 'on',
  });
  assert.equal(forcedOn.body.chat_template_kwargs.enable_thinking, true);
  assert.ok(forcedOn.notes.some((n) => /--think=on/.test(n)), 'the override is stated');

  // --effort with --think=off: thinking wins, effort is dropped (they contradict)
  const both = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: 16000, quirks: q, thinking: 'off', effort: 'low',
  });
  assert.deepEqual(both.body.chat_template_kwargs, { enable_thinking: false });

  // 'on' (or null) leaves the model default in place. The MoE template reads
  // only enable_thinking, so no reasoning_effort is sent to it (measured 08-26).
  const on = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: 16000, quirks: q, thinking: 'on',
  });
  assert.deepEqual(on.body.chat_template_kwargs, { enable_thinking: true });

  // a model with no thinking flag: 'off' is a stated no-op, never an HTTP 400
  const plain = resolveQuirks('some-nonreasoning-model.gguf');
  const noop = buildBody({
    prompt: 'x', model: 'm', backend: 'llamacpp', profile: 'code',
    maxTokens: 16000, quirks: plain, thinking: 'off',
  });
  assert.ok(noop.notes.some((n) => /ignored/.test(n)));
});
