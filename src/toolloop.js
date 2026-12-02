'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { request } = require('./http');
const { route, diagnose, estimateTokens, DelegationError } = require('./delegate');
const { resolveQuirks, buildBody } = require('./quirks');
const { resolveThinkingControl, uncontrollableMessage } = require('./thinking');
const jobs = require('./jobs');
const { claim, done } = require('./kitchen-lease');
const leases = require('./lease');

/**
 * The agentic coding loop: drive a local box through a
 * write_file / run_tests / stage_done tool loop until the caller's test
 * command passes or a cap hits.
 *
 * Ported from a proven reference run (bench/codebench, 2026-08-23: two local
 * models, 6/6 stages each, zero invalid tool calls) rather than designed
 * fresh. The design points that measured as load-bearing there are all kept:
 *
 *   - stage_done is VERIFIED by actually running the tests before it is
 *     accepted. The model's claim is never trusted.
 *   - write_file replaces the whole file. Partial edits by a local model are
 *     how files get corrupted; whole-file replace is checkable by running the
 *     tests.
 *   - test output fed back to the model is tail-capped (~2000 chars) so one
 *     noisy failure does not eat the context window.
 *   - protected files are rejected at the tool layer, not requested nicely in
 *     the prompt.
 *
 * Security shape, stated plainly: the model chooses WHEN to run tests, never
 * WHAT runs. The only command this module executes is the caller's test
 * command, verbatim, in the caller's workspace. Writes are confined to the
 * workspace by path containment, `.git/` is always protected, and the caller
 * names anything else that must not change. This deviates from the original
 * phase-3 plan ("read-only first") by explicit direction, 2026-08-23 — the
 * write tool plus a caller-fixed test command is a far narrower surface than
 * model-chosen shell, which stays out.
 *
 * Quality is still never judged here: tests passing is a mechanical fact, and
 * a loop that ends without passing reports how far it got. It never falls
 * back to a paid model. That rule is the whole project.
 */

/** Test output beyond this is cut from the front — the tail carries the
 *  failures and the summary line, which is what the model needs. */
const TEST_OUTPUT_CAP = 2000;
const READ_CAP_BYTES = 64 * 1024;

/** Two consecutive prose-only replies get a nudge; the third ends the run.
 *  A model that has stopped calling tools has stopped working. */
const MAX_STALLS = 2;

const NUDGE =
  'Continue with the tools. Call stage_done when the current stage\'s tests pass.';

/** run_tests with nothing written since the last run cannot change its
 *  answer. After one idle repeat the loop answers from the last result
 *  instead of re-running, and says why. */
const MAX_IDLE_TEST_RUNS = 1;

/** ...and after this many it ends the run: the model is not working. */
const END_IDLE_TEST_RUNS = 8;

const IDLE_TEST_NOTE =
  'Nothing was written since the last test run, so the result cannot change. ' +
  'Write a fix with write_file, or call stage_done if the tests pass.';

/* ------------------------------------------------------------------ *
 * Workspace tools
 * ------------------------------------------------------------------ */

/**
 * Resolve a model-supplied path inside the workspace, or return null.
 *
 * Containment is judged on the resolved path, the same discipline findings.js
 * applies to cited paths: `..` is not sanitized into something safe, it is
 * refused. Windows is case-insensitive, so the comparison is too.
 */
function containPath(ws, p) {
  const rel = String(p == null ? '' : p).replace(/\\/g, '/').trim().replace(/^\/+/, '');
  const full = path.resolve(ws, rel);
  const wsResolved = path.resolve(ws);
  const a = process.platform === 'win32' ? full.toLowerCase() : full;
  const b = process.platform === 'win32' ? wsResolved.toLowerCase() : wsResolved;
  if (a !== b && !a.startsWith(b + path.sep)) return null;
  return { full, rel: path.relative(wsResolved, full).replace(/\\/g, '/') };
}

/** Protected entries match a file exactly or a directory as a prefix. */
function isProtected(rel, protect) {
  const r = rel.toLowerCase();
  if (r === '.git' || r.startsWith('.git/')) return true;
  return protect.some((p) => {
    const q = p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return r === q || r.startsWith(q + '/');
  });
}

/**
 * The task's own file list (--allow-write). Same matching as protect: a file
 * exactly or a directory as a prefix. Empty or missing allows everything, so
 * callers that never pass it keep the old behaviour. Refusing out-of-list
 * writes up front means nobody has to undo them afterwards with git, which
 * would also throw away a user's uncommitted edits in that file.
 */
function isAllowed(rel, allowWrite) {
  if (!allowWrite || allowWrite.length === 0) return true;
  const r = rel.toLowerCase();
  return allowWrite.some((p) => {
    const q = p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    return r === q || r.startsWith(q + '/');
  });
}

/**
 * Cap test output at TEST_OUTPUT_CAP chars. Short output passes through.
 * Long output keeps the tail (node's reporter puts the summary and the last
 * failure's diff there) but first lists every failing test's name line, so
 * the model sees the whole failing set even when the diffs are cut.
 */
function capTestOutput(out) {
  if (out.length <= TEST_OUTPUT_CAP) return out;
  const names = out.split('\n').filter((l) => /^\s*(✖|✗|not ok\b)/.test(l));
  let head = '';
  if (names.length) {
    head = `failing (${names.length}):\n${names.join('\n')}\n...\n`;
    if (head.length > TEST_OUTPUT_CAP / 2) head = head.slice(0, TEST_OUTPUT_CAP / 2) + '\n...\n';
  }
  return head + out.slice(-(TEST_OUTPUT_CAP - head.length));
}

/**
 * Run the caller's test command. Exit code is the verdict — that is the
 * contract of `--test-cmd`, stated in the CLI help: hand this loop a command
 * that exits non-zero on failure.
 */
function runTestCmd(cmd, ws, timeoutMs) {
  let r;
  try {
    r = spawnSync(cmd, {
      shell: true,
      cwd: ws,
      timeout: timeoutMs,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    return { passed: false, output: `test command failed to start: ${err.message}` };
  }
  if (r.error && r.error.code === 'ETIMEDOUT') {
    return {
      passed: false,
      output: `TIMEOUT: tests ran past ${Math.round(timeoutMs / 1000)}s (infinite loop?)`,
    };
  }
  if (r.error) {
    return { passed: false, output: `test command failed to start: ${r.error.message}` };
  }
  const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  return { passed: r.status === 0, output: capTestOutput(out) };
}

/**
 * The tool definitions the model sees. Names and shapes are kept verbatim
 * from the reference run — these exact definitions produced zero invalid
 * calls across two models, and a renamed tool is an unmeasured tool.
 */
function toolDefs() {
  return [
    { type: 'function', function: {
      name: 'list_dir',
      description: "List entries of a workspace directory. Directories end with '/'.",
      parameters: { type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'] } } },
    { type: 'function', function: {
      name: 'read_file',
      description: 'Read a UTF-8 text file from the workspace.',
      parameters: { type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path'] } } },
    { type: 'function', function: {
      name: 'write_file',
      description: 'Create or fully replace a file in the workspace with the given content.',
      parameters: { type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'] } } },
    { type: 'function', function: {
      name: 'run_tests',
      description: 'Run the test command for the current stage. Returns pass/fail and the output tail.',
      parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: {
      name: 'stage_done',
      description: 'Declare the current stage complete. The orchestrator verifies by running the ' +
                   'tests and either assigns the next stage or ends the session.',
      parameters: { type: 'object',
        properties: { summary: { type: 'string' } },
        required: ['summary'] } } },
  ];
}

/**
 * The mechanics brief prepended to the caller's spec. Project knowledge
 * belongs in the spec — spec quality measured as load-bearing, so lanllm adds
 * only what the loop itself guarantees.
 */
function commonBrief({ testCmd, protect, stages, allowWrite }) {
  const protectedList = ['.git/', ...protect].join(', ');
  return (
    'You are a coding subagent working in a workspace through tools.\n' +
    '\n' +
    'Rules:\n' +
    '- Read the existing files before you start.\n' +
    '- write_file replaces the whole file, so always send complete file contents.\n' +
    `- Protected, do not modify: ${protectedList}\n` +
    (allowWrite && allowWrite.length ? `- You may write only: ${allowWrite.join(', ')}\n` : '') +
    `- run_tests runs: ${testCmd}\n` +
    '- Use run_tests to check your work. When the tests for your current stage pass,\n' +
    '  call stage_done - the orchestrator will then ' +
    (stages > 1 ? 'give you the next stage or finish the session.\n' : 'finish the session.\n') +
    '- Work efficiently; you are on a time budget.\n'
  );
}

/**
 * Execute one tool call inside the workspace. Pure apart from the filesystem
 * and the test command: everything it touches arrives in ctx, so the
 * containment and protection rules can be tested without running a loop.
 *
 * ctx: { ws, protect, state, testCmd, testTimeoutMs, onEvent, elapsed }
 */
function dispatchTool(ctx, name, args) {
  if (name === 'list_dir') {
    const c = containPath(ctx.ws, args.path == null ? '.' : args.path);
    if (!c || !fs.existsSync(c.full) || !fs.statSync(c.full).isDirectory()) {
      return { content: JSON.stringify({ error: 'no such directory' }), invalid: true };
    }
    const ents = fs.readdirSync(c.full)
      .filter((e) => e !== '__pycache__' && e !== 'node_modules' && e !== '.git')
      .map((e) => (fs.statSync(path.join(c.full, e)).isDirectory() ? e + '/' : e))
      .sort();
    return { content: JSON.stringify({ entries: ents }), invalid: false };
  }
  if (name === 'read_file') {
    const c = containPath(ctx.ws, args.path);
    if (!c || !fs.existsSync(c.full) || !fs.statSync(c.full).isFile()) {
      return { content: JSON.stringify({ error: 'no such file' }), invalid: true };
    }
    // One oversized read overflows the context and the next request comes back
    // HTTP 400 (2026-10-05: a 767 KB generated .d.ts on a 128k box). Refuse it.
    const size = fs.statSync(c.full).size;
    if (size > READ_CAP_BYTES) {
      return { content: JSON.stringify({ error: `file too large to read (${Math.round(size / 1024)} KB, cap ${READ_CAP_BYTES / 1024} KB); use the facts given in the spec instead` }), invalid: true };
    }
    return { content: JSON.stringify({ content: fs.readFileSync(c.full, 'utf8') }), invalid: false };
  }
  if (name === 'write_file') {
    const c = containPath(ctx.ws, args.path);
    if (!c) {
      return { content: JSON.stringify({ error: 'path escapes workspace' }), invalid: true };
    }
    if (c.rel === '' || (fs.existsSync(c.full) && fs.statSync(c.full).isDirectory())) {
      return { content: JSON.stringify({ error: 'path must be a file path relative to the workspace, e.g. src/a.js' }), invalid: true };
    }
    if (isProtected(c.rel, ctx.protect)) {
      return { content: JSON.stringify({ error: 'protected file, do not modify: ' + c.rel }), invalid: true };
    }
    if (!isAllowed(c.rel, ctx.allowWrite)) {
      return { content: JSON.stringify({ error: "outside this task's file list: " + c.rel + '; you may write only: ' + ctx.allowWrite.join(', ') }), invalid: true };
    }
    if (typeof args.content !== 'string') {
      return { content: JSON.stringify({ error: 'content must be a string' }), invalid: true };
    }
    fs.mkdirSync(path.dirname(c.full), { recursive: true });
    fs.writeFileSync(c.full, args.content, 'utf8');
    ctx.state.idleTestRuns = 0;
    ctx.state.lastTest = null;
    ctx.state.writes.push({ file: c.rel, bytes: Buffer.byteLength(args.content), t: ctx.elapsed() });
    ctx.onEvent({ type: 'write', file: c.rel, bytes: Buffer.byteLength(args.content), t: ctx.elapsed() });
    return { content: JSON.stringify({ ok: true, bytes: Buffer.byteLength(args.content) }), invalid: false };
  }
  if (name === 'run_tests') {
    ctx.state.idleTestRuns = (ctx.state.idleTestRuns || 0) + 1;
    if (ctx.state.idleTestRuns > MAX_IDLE_TEST_RUNS && ctx.state.lastTest && ctx.state.lastTest.cmd === ctx.testCmd) {
      const last = ctx.state.lastTest;
      return {
        content: JSON.stringify({ passed: last.passed, output: last.output, note: IDLE_TEST_NOTE }),
        invalid: false,
        repeated: true,
      };
    }
    const r = runTestCmd(ctx.testCmd, ctx.ws, ctx.testTimeoutMs);
    ctx.state.lastTest = { cmd: ctx.testCmd, passed: r.passed, output: r.output };
    ctx.state.testRuns.push({ stage: ctx.state.stageIdx, passed: r.passed, t: ctx.elapsed() });
    ctx.onEvent({ type: 'tests', passed: r.passed, t: ctx.elapsed() });
    return { content: JSON.stringify({ passed: r.passed, output: r.output }), invalid: false };
  }
  return { content: JSON.stringify({ error: 'unknown tool ' + String(name) }), invalid: true };
}

/**
 * stage_done: run every stage's test command up to and including stageIdx,
 * each distinct command once, stopping at the first failure.
 */
function runStageChecks({ ws, testCmds, stageIdx, testTimeoutMs }) {
  const seen = new Set();
  for (let i = 0; i <= stageIdx; i++) {
    const cmd = testCmds[Math.min(i, testCmds.length - 1)];
    if (seen.has(cmd)) continue;
    seen.add(cmd);
    const r = runTestCmd(cmd, ws, testTimeoutMs);
    if (!r.passed) return { ok: false, failures: r.output };
  }
  return { ok: true };
}

/* ------------------------------------------------------------------ *
 * The loop
 * ------------------------------------------------------------------ */

async function runCodeLoop(config, opts) {
  const held = [];
  try {
    return await runCodeLoopOnce(config, opts, held);
  } finally {
    for (const l of held) l.release();
  }
}

async function runCodeLoopOnce(config, opts, held) {
  const {
    specs,
    workspace,
    testCmds,
    protect = [],
    allowWrite = [],
    boxName = null,
    maxTokens = 12288,
    timecapMs = 900 * 1000,
    maxTurns = 60,
    testTimeoutMs = 120 * 1000,
    effort = null,
    // 'off' starts the loop with thinking disabled instead of waiting for the
    // first empty reply to flip it.
    thinking = null,
    label = null,
    onEvent = () => {},
  } = opts;

  if (!Array.isArray(specs) || !specs.length || specs.some((s) => !String(s || '').trim())) {
    throw new DelegationError('at least one non-empty spec is required');
  }
  if (!Array.isArray(testCmds) || !testCmds.length) {
    throw new DelegationError('a test command is required — the loop has no other definition of done');
  }
  if (testCmds.length > 1 && testCmds.length !== specs.length) {
    throw new DelegationError(
      `${specs.length} spec(s) but ${testCmds.length} test command(s) — give one command total, or one per spec`
    );
  }
  const ws = path.resolve(workspace || '');
  if (!ws || !fs.existsSync(ws) || !fs.statSync(ws).isDirectory()) {
    throw new DelegationError(`workspace is not a directory: ${workspace}`);
  }

  const stageCmd = (i) => testCmds[Math.min(i, testCmds.length - 1)];

  const started = Date.now();
  const elapsed = () => Math.round((Date.now() - started) / 100) / 10;

  // Route once, up front. The loop stays on one box: mid-run rerouting would
  // mean a different model continuing another model's conversation.
  const routeTokens = estimateTokens(specs.join('\n')) + 1024;
  const { chosen } = await route(config, { tokens: routeTokens, boxName });
  const server = (config.servers || []).find((s) => s.url === chosen.url) || {};

  // Claim the box for the whole loop, so a second session sees a named holder
  // and an ETA instead of queueing silently behind a 10-minute run. Advisory by
  // design: a refusal, an unconfigured board or a dead one never stops the run.
  const leaseBox = server.name || chosen.name || boxName || 'local';
  const lease = await claim(leaseBox, {
    who: `lanllm code (${path.basename(workspace)})`,
    task: `agentic loop, ${specs.length} stage(s)`,
    estSeconds: 600,
  });

  // The local slot lease is not advisory: it is what stops two callers on
  // this machine colliding on a one-slot box. Held for the whole loop, like
  // the board claim, so no other caller's prefill lands between two turns.
  const slot = await leases.acquire(chosen.url, {
    slots: chosen.caps?.slots || 1,
    label,
    onWait: (w) => onEvent({ type: 'queued', box: chosen.name, ahead: w.ahead, t: elapsed() }),
  });
  held.push(slot);
  // --timecap counts from here: time queued behind other callers is not the loop's
  // (2026-10-25: three loops queued behind each other hit the 900 s cap after 0-1 turns).
  const capStarted = Date.now();

  const quirks = resolveQuirks(chosen.caps?.model || server.model, {
    serverQuirks: server.quirks,
    configQuirks: config.quirks,
  });

  // reasoning_effort goes INSIDE chat_template_kwargs: sent top-level,
  // llama.cpp silently ignores it and renders the template default (verified
  // with a sentinel 2026-08-23 — a bogus value inside kwargs is HTTP 400, a
  // bogus value top-level is HTTP 200). Recomputed per turn because
  // thinkingDisabled can flip mid-run (see the empty-reply handling below).
  let thinkingDisabled = thinking === 'off';
  function currentExtra() {
    const kwargs = { ...(quirks.body?.chat_template_kwargs || {}) };
    if (effort) kwargs.reasoning_effort = effort;
    if (thinkingDisabled) kwargs.enable_thinking = false;
    return Object.keys(kwargs).length ? { chat_template_kwargs: kwargs } : null;
  }

  const ctx = chosen.caps?.contextPerRequest ?? null;
  const genTimeout = config.requestTimeoutMs ?? 20 * 60 * 1000;

  // Detect thinking control for this server+model pair before the loop starts.
  // Returns null if detection fails (never throws), so delegation is not blocked.
  const thinkingControl = await resolveThinkingControl({
    url: chosen.url,
    model: chosen.caps?.model || server.model,
    backend: chosen.backend,
    request,
    timeoutMs: genTimeout,
  });

  // Track the current max_tokens for the request (may change per turn for uncontrollable thinking)
  let currentMaxTokens = maxTokens;
  let budgetRetried = false;  // Uncontrollable thinking retry happens once only

  const state = {
    stageIdx: 0,
    writes: [],
    refusedWrites: [],
    testRuns: [],
    stagesCompleted: [],
    stageSummaries: [],
    events: [],
    llmCalls: 0,
    completionTokens: 0,
    promptTokensLast: 0,
    invalidCalls: 0,
    stalls: 0,
    idleTestRuns: 0,
    lastTest: null,
    endedBy: null,
  };

  const job = jobs.createJob({
    label,
    profile: 'code',
    kind: 'code-loop',
    server: { name: chosen.name, url: chosen.url, backend: chosen.backend, model: chosen.caps?.model || null },
    quirks: { entry: quirks.name, source: quirks.source },
    workspace: ws,
    testCmds,
    stages: specs.length,
    maxTokens,
    notes: [],
  });

  const dispatch = (name, args) =>
    dispatchTool(
      { ws, protect, allowWrite, state, testCmd: stageCmd(state.stageIdx), testTimeoutMs, onEvent, elapsed },
      name,
      args
    );

  /** stage_done: verify every stage up to and including the current one. */
  const verifyStages = () => runStageChecks({ ws, testCmds, stageIdx: state.stageIdx, testTimeoutMs });

  const messages = [
    {
      role: 'user',
      content:
        commonBrief({ testCmd: testCmds.join('  |  '), protect, stages: specs.length, allowWrite }) +
        '\n' + specs[0],
    },
  ];

  let finished = false;

  for (let turn = 0; turn < maxTurns && !finished; turn++) {
    if (Date.now() - capStarted >= timecapMs) {
      state.endedBy = 'timecap';
      break;
    }

    const built = buildBody({
      messages,
      model: server.model || chosen.caps?.model || undefined,
      backend: chosen.backend,
      profile: 'code',
      maxTokens: currentMaxTokens,
      quirks,
      extra: currentExtra(),
      tools: toolDefs(),
      thinkingControl,
    });
    if (turn === 0) {
      job.applied = built.applied;
      job.dropped = built.dropped;
      job.notes.push(...built.notes);
      job.thinking = built.thinking;
    }

    let res = null;
    let body = built.body;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        res = await request(`${chosen.url}/v1/chat/completions`, {
          method: 'POST',
          body,
          timeoutMs: genTimeout,
          apiKey: server.apiKey,
        });
        break;
      } catch (err) {
        const d = diagnose(err, body);
        // Keep the server's own error text: a bare "HTTP 500" cost a 24-minute loop
        // its only clue on 2026-11-21 (llama.cpp says why in the body).
        const detail = err.body == null ? ''
          : ` :: ${(typeof err.body === 'string' ? err.body : JSON.stringify(err.body)).slice(0, 400)}`;
        state.events.push({ t: elapsed(), turn, error: (err.message + detail).slice(0, 700), action: d.reason });
        if (!d.retry || attempt === 2) {
          state.endedBy = 'llm_error';
          job.error = err.message + detail;
          job.hint = d.reason;
          break;
        }
        if (d.body) {
          body = d.body;
          job.notes.push(d.reason);
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (!res) break;

    state.llmCalls += 1;
    const usage = res.json?.usage || {};
    state.completionTokens += usage.completion_tokens || 0;
    state.promptTokensLast = usage.prompt_tokens || state.promptTokensLast;

    // The conversation grows every turn; end before a prompt stops fitting.
    if (ctx && state.promptTokensLast + currentMaxTokens > ctx) {
      state.endedBy = 'context_full';
      break;
    }

    const msg = res.json?.choices?.[0]?.message;
    if (!msg) {
      state.endedBy = 'llm_error';
      job.error = 'response had no choices array — this is not a chat-completions server';
      break;
    }

    const calls = msg.tool_calls || [];
    if (!calls.length) {
      const finish = res.json?.choices?.[0]?.finish_reason || null;
      // The Qwen thinking trap, loop edition (hit live 2026-08-23, MoE repair
      // task): the whole budget goes to reasoning_content, content comes back
      // EMPTY with finish_reason "length". A nudge cannot fix that — the
      // identical request overthinks identically; three of these in a row
      // burned 47k tokens and ended a run that never acted. The mechanical fix
      // mirrors buildBody's floor guard: flip thinking off for the rest of the
      // run and retry the same turn, once. If it happens again with thinking
      // already off, it is a genuine stall.
      const emptyThink = !(msg.content || '').trim() && finish === 'length';

      // If thinking control is uncontrollable or none (server-side settings),
      // we cannot turn it off via body parameters. Retry once with doubled budget.
      // LM Studio 2026-09-23: every control ignored, 49,600 tokens burned.
      if (emptyThink && (thinkingControl?.state === 'uncontrollable' || thinkingControl?.state === 'none')) {
        if (budgetRetried) {
          // Already tried once with doubled budget — no more retries
          state.endedBy = 'thinking_uncontrollable';
          const stateMsg = uncontrollableMessage(thinkingControl, { lmStudioHint: true });
          job.error = stateMsg;
          break;
        }

        // Retry once with maxTokens doubled (capped by context)
        const newMax = ctx && state.promptTokensLast ?
          Math.min(maxTokens * 2, ctx - state.promptTokensLast) :
          maxTokens * 2;

        if (newMax <= maxTokens) {
          // No room to increase budget — end immediately
          state.endedBy = 'thinking_uncontrollable';
          const stateMsg = uncontrollableMessage(thinkingControl, { lmStudioHint: true });
          job.error = stateMsg;
          break;
        }

        budgetRetried = true;
        state.events.push({
          t: elapsed(), turn,
          thinking_uncontrollable: true,
          action: `retrying turn with max_tokens ${newMax} (server controls thinking)`
        });
        job.notes.push(
          `thinking cannot be switched off on this server — retried the turn once with max_tokens ${newMax}`
        );
        onEvent({ type: 'thinking_uncontrollable', turn, t: elapsed() });

        // Rebuild body with new max_tokens and retry
        currentMaxTokens = newMax;
        continue;
      }

      // If thinking control is controllable or unknown: use the old behavior.
      // Flip thinking off and retry (the method is now known and buildBody will apply it).
      if (emptyThink && !thinkingDisabled && (thinkingControl?.state === 'controllable' || !thinkingControl)) {
        thinkingDisabled = true;
        state.events.push({ t: elapsed(), turn, empty_think: true, action: 'thinking disabled for the rest of the run' });
        job.notes.push(
          'empty reply with the budget spent on reasoning — thinking disabled mid-run and the turn retried'
        );
        onEvent({ type: 'empty_think', turn, t: elapsed() });
        continue;
      }
      state.stalls += 1;
      state.events.push({ t: elapsed(), turn, no_tool_call: (msg.content || '').slice(0, 200), finish });
      onEvent({ type: 'stall', turn, t: elapsed() });
      if (state.stalls > MAX_STALLS) {
        state.endedBy = 'stalled';
        break;
      }
      messages.push({ role: 'assistant', content: msg.content || '' });
      messages.push({ role: 'user', content: NUDGE });
      continue;
    }
    state.stalls = 0;
    // reasoning_content is deliberately not echoed back: templates do not
    // expect it in the history, and re-feeding thinking burns context.
    messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });

    for (const c of calls) {
      const fn = c.function || {};
      let args;
      try {
        args = JSON.parse(fn.arguments || '{}');
      } catch {
        args = {};
      }

      if (fn.name === 'stage_done') {
        const v = verifyStages();
        state.events.push({ t: elapsed(), turn, stage_done: state.stageIdx, verified: v.ok });
        onEvent({ type: 'stage_done', stage: state.stageIdx, verified: v.ok, t: elapsed() });
        let resultContent;
        if (v.ok) {
          state.stagesCompleted.push(state.stageIdx);
          state.stageSummaries.push(String(args.summary || ''));
          state.stageIdx += 1;
          if (state.stageIdx >= specs.length) {
            resultContent = JSON.stringify({ verified: true, session: 'complete' });
            state.endedBy = 'done';
            finished = true;
          } else {
            resultContent = JSON.stringify({ verified: true, next_stage: specs[state.stageIdx] });
          }
        } else {
          resultContent = JSON.stringify({ verified: false, failures: v.failures.slice(-1500) });
        }
        messages.push({ role: 'tool', tool_call_id: c.id || '', name: fn.name, content: resultContent });
        if (finished) break;
        continue;
      }

      const r = dispatch(fn.name, args);
      if (r.invalid) state.invalidCalls += 1;
      state.events.push({
        t: elapsed(),
        turn,
        tool: fn.name,
        args: Object.fromEntries(Object.entries(args).map(([k, v]) => [
          k,
          k === 'content' ? `<${String(v).length} chars>` : (typeof v === 'string' ? v.slice(0, 80) : v),
        ])),
        invalid: r.invalid,
      });
      if (fn.name !== 'write_file' && fn.name !== 'run_tests') {
        onEvent({ type: 'tool', name: fn.name, path: args.path, invalid: r.invalid, t: elapsed() });
      }
      // A refused write is named, not just counted: on 2026-12-02 a model
      // whose write was refused still told the user it had edited the file.
      if (fn.name === 'write_file' && r.invalid) {
        let reason = r.content;
        try { reason = JSON.parse(r.content).error || r.content; } catch { /* keep raw */ }
        const refused = { file: String(args.path ?? ''), reason, t: elapsed() };
        state.refusedWrites.push(refused);
        onEvent({ type: 'refused', ...refused });
      }
      messages.push({ role: 'tool', tool_call_id: c.id || '', name: fn.name, content: r.content });
      if (state.idleTestRuns >= END_IDLE_TEST_RUNS) {
        state.endedBy = 'test_loop';
        job.notes.push(`ended: ${state.idleTestRuns} test runs with nothing written in between`);
        finished = true;
        break;
      }
    }

    jobs.saveJob(Object.assign(job, { loop: snapshot(state) }));
  }

  if (!state.endedBy) state.endedBy = 'maxturns';

  job.state = state.endedBy === 'done' ? 'done' : 'failed';
  if (job.state === 'failed' && !job.error) {
    job.error = `loop ended by ${state.endedBy} after ${state.stagesCompleted.length}/${specs.length} stage(s)`;
  }
  job.finishedAt = Date.now();
  job.seconds = (Date.now() - started) / 1000;
  job.loop = snapshot(state);
  job.promptTokens = state.promptTokensLast;
  job.result = {
    content: state.stageSummaries.join('\n') || null,
    usage: {
      promptTokens: state.promptTokensLast,
      completionTokens: state.completionTokens,
      totalTokens: null,
    },
    warnings: [],
  };
  jobs.saveJob(job);

  if (state.llmCalls > 0) {
    jobs.recordLocal({
      promptTokens: state.promptTokensLast,
      completionTokens: state.completionTokens,
      seconds: job.seconds,
    });
  }

  // Report the finished job to the board — /done releases the lease AND files
  // the ticket with its numbers. tokensIn stays null on purpose: the loop only
  // tracks the LAST call's prompt size, and the board's own measured count is
  // the honest cumulative figure. A crashed run still leaks its lease for the
  // board to reap: leases, not locks.
  await done(leaseBox, lease.granted ? lease.id : null, {
    who: `lanllm code (${path.basename(workspace)})`,
    task: `agentic loop, ${specs.length} stage(s)`,
    tokensIn: null,
    tokensOut: state.completionTokens,
    seconds: job.seconds,
    calls: state.llmCalls,
    stages: state.stagesCompleted.length,
    writes: state.writes.length,
    profile: 'code',
    endedBy: state.endedBy,
  });

  return job;
}

function snapshot(state) {
  return {
    endedBy: state.endedBy,
    stagesCompleted: state.stagesCompleted,
    stageSummaries: state.stageSummaries,
    llmCalls: state.llmCalls,
    completionTokens: state.completionTokens,
    promptTokensLast: state.promptTokensLast,
    invalidCalls: state.invalidCalls,
    writes: state.writes,
    refusedWrites: state.refusedWrites,
    testRuns: state.testRuns,
    events: state.events,
  };
}

module.exports = { runCodeLoop, containPath, isProtected, isAllowed, commonBrief, runTestCmd, capTestOutput, TEST_OUTPUT_CAP, dispatchTool, runStageChecks, MAX_IDLE_TEST_RUNS, END_IDLE_TEST_RUNS };
