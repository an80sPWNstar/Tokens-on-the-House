'use strict';

const { request, tryGet, HttpError } = require('./http');
const { probeAll, selectServer } = require('./probe');
const { resolveQuirks, buildBody, promptWarnings, checkInputSize, PROFILES, DEFAULT_PROFILE } = require('./quirks');
const { resolveThinkingControl, applyThinkingOff, uncontrollableMessage } = require('./thinking');
const leases = require('./lease');
const { validateFindings } = require('./findings');
const jobs = require('./jobs');

/**
 * The one-shot delegation call.
 *
 * Route -> build -> send -> parse -> record. One automatic retry on transport
 * failures, and never anything resembling a quality judgment: if a response
 * arrives, it is handed back whatever it says. Claude decides whether it is
 * any good, and a bad one is retried deliberately with a changed request.
 *
 * The plugin never falls back to a paid model, and in v1 it does not silently
 * fall back to a second box either. It reports which boxes were available so
 * the retry is a decision someone made.
 */

/**
 * Chat-template overhead, in tokens, on top of the raw prompt text: role
 * headers and turn markers that /tokenize never sees. Small and fixed-ish;
 * it exists so the context-fit check errs toward "will not fit" instead of
 * discovering the truncation in the output.
 */
const CHAT_TEMPLATE_OVERHEAD = 64;

/** Prompt budget per attached image, in tokens. /tokenize never sees an image,
 *  so this is an allowance: an under-count would let the context-fit check pass
 *  for a request the server then refuses. */
const IMAGE_TOKEN_ALLOWANCE = 1500;

/** ~4 characters per token. Good enough to rank boxes; replaced by an exact
 *  count below whenever the chosen backend can tokenize for us. */
function estimateTokens(text) {
  return Math.ceil(String(text || '').length / 4);
}

/** llama.cpp will count exactly, and it is a cheap call next to a generation. */
async function countTokens(url, backend, text, o) {
  if (backend !== 'llamacpp') return null;
  const res = await tryGet(`${url}/tokenize`, { ...o, method: 'POST', body: { content: text } });
  const tokens = res?.json?.tokens;
  return Array.isArray(tokens) ? tokens.length : null;
}

class DelegationError extends Error {
  constructor(message, { hint = null, job = null, code = null } = {}) {
    super(message);
    this.name = 'DelegationError';
    this.hint = hint;
    this.job = job;
    // Machine-readable tag for the few structural failures that have a known
    // one-key fix the retry loop can apply itself (e.g. 'reasoning-exhausted').
    this.code = code;
  }
}

/* ------------------------------------------------------------------ *
 * Transport diagnosis
 * ------------------------------------------------------------------ */

/**
 * Decide what to do about a failed request: retry as-is, retry with a fixed
 * body, or stop.
 *
 * The interesting case is a 400 naming a field we sent. The backend support
 * table is conservative but it can still be wrong for an unusual build, and
 * "strip the field it just complained about and try once more" beats failing a
 * job that was otherwise fine — as long as the change is reported, because
 * stripping the thinking flag can turn a good request into an empty reply.
 */
function diagnose(err, body) {
  const status = err.status;
  const text = `${err.message} ${JSON.stringify(err.body || '')}`.toLowerCase();

  // A timeout is the one transport failure where retrying is knowably futile:
  // the identical request takes the identical time, so the retry buys a second
  // full wait and the same error. The 305s undici failure cost twenty minutes
  // this way before the transport was fixed.
  if (/timed out after/.test(err.message)) {
    return {
      retry: false,
      reason:
        'timed out — not retrying, the same request would take the same time. ' +
        'Raise requestTimeoutMs in config, or split the task.',
    };
  }

  if (status === 401 || status === 403) {
    return { retry: false, reason: 'authentication rejected — check apiKey for this server' };
  }
  if (status === 404) {
    return {
      retry: false,
      reason: 'no /v1/chat/completions at this address — wrong port, or set "backend" in config',
    };
  }
  if (status === 413) {
    return { retry: false, reason: 'server rejected the prompt as too large despite reported context' };
  }

  if (status === 400 || status === 422) {
    // Nested first. Chat-template arguments are the one place we send keys the
    // server did not advertise, and a template that does not know a key raises
    // rather than ignoring it — `reasoning_effort` on a template built without
    // it, most often. Scanning only top-level keys would miss the name the
    // error explicitly gives us and turn a one-key fix into a dead request.
    const kwargs = body.chat_template_kwargs;
    if (kwargs && typeof kwargs === 'object') {
      const nested = Object.keys(kwargs).find((k) =>
        new RegExp(`(^|[^a-z_])${k.toLowerCase()}([^a-z_]|$)`).test(text)
      );
      if (nested) {
        const rest = { ...kwargs };
        delete rest[nested];
        const fixed = { ...body };
        if (Object.keys(rest).length) fixed.chat_template_kwargs = rest;
        else delete fixed.chat_template_kwargs;
        return {
          retry: true,
          body: fixed,
          reason: `this template rejects chat_template_kwargs.${nested} — retrying without it`,
          changed: `chat_template_kwargs.${nested}`,
        };
      }
    }

    // Find a field we sent that the error names, and drop it.
    const optional = Object.keys(body).filter(
      (k) => !['model', 'messages', 'max_tokens', 'stream'].includes(k)
    );
    // Matched on a token boundary, not as a substring: "unknown field: temp"
    // must not strip `temperature`, and stripping the wrong field turns a
    // fixable 400 into a different failure.
    const offender = optional.find((k) => new RegExp(`(^|[^a-z_])${k.toLowerCase()}([^a-z_]|$)`).test(text));
    if (offender) {
      const fixed = { ...body };
      delete fixed[offender];
      return {
        retry: true,
        body: fixed,
        reason: `server rejected "${offender}" — retrying without it`,
        changed: offender,
      };
    }
    return { retry: false, reason: 'server rejected the request body and did not say which field' };
  }

  // 5xx, refused, reset, timeout: transient until proven otherwise. One retry.
  return { retry: true, reason: err.message };
}

/* ------------------------------------------------------------------ *
 * Response parsing
 * ------------------------------------------------------------------ */

/**
 * Turn a chat-completions response into a result, or throw with an actionable
 * message.
 *
 * The two throws here are structural, not semantic. "The content field is
 * empty" is a mechanical fact about the response shape with a known cause and
 * a known fix — it is not lanllm deciding the answer was bad.
 */
function parseResponse(json, { model }) {
  const choice = json?.choices?.[0];
  if (!choice) {
    throw new DelegationError('response had no choices array — this is not a chat-completions server', {
      hint: JSON.stringify(json || {}).slice(0, 300),
    });
  }

  const message = choice.message || {};
  const content = (message.content || '').trim();
  const reasoning = (message.reasoning_content || message.reasoning || '').trim();
  const finish = choice.finish_reason || null;
  const warnings = [];

  if (!content && reasoning) {
    // The exact failure the Qwen3 quirk exists to prevent, seen anyway: the
    // model spent the budget on its reasoning channel. Either the flag was
    // dropped for this backend or the server template ignores it.
    throw new DelegationError(
      'the reply is empty — the whole budget went to reasoning_content',
      {
        code: 'reasoning-exhausted',
        hint:
          `disable thinking for ${model || 'this model'}: send chat_template_kwargs ` +
          '{enable_thinking:false} (a backend that will take it), or launch the server with ' +
          'thinking off. First 200 chars of the reasoning: ' + reasoning.slice(0, 200),
      }
    );
  }
  if (!content) {
    throw new DelegationError(`the reply is empty and finish_reason is "${finish}"`, {
      hint: 'inspect the request: prompt shape, max_tokens, and the model quirks entry',
    });
  }

  if (finish === 'length') {
    // The ceiling is a backstop against temp-0 looping, set well above real
    // output. Reaching it is a signal to look at the request, not to raise it.
    warnings.push(
      'hit the token ceiling — output is truncated. Inspect the request before raising max_tokens; ' +
        'at temperature 0 with DRY off this is usually a repetition loop, not a long answer'
    );
  }

  const usage = json.usage || {};
  return {
    content,
    reasoning: reasoning || null,
    finishReason: finish,
    warnings,
    usage: {
      promptTokens: usage.prompt_tokens ?? null,
      completionTokens: usage.completion_tokens ?? null,
      totalTokens: usage.total_tokens ?? null,
    },
  };
}

/* ------------------------------------------------------------------ *
 * Routing
 * ------------------------------------------------------------------ */

/**
 * Pick a box. Returns the probes too, so a failure can explain the whole
 * field rather than only the winner.
 */
async function route(config, { tokens, boxName = null, vision = false }) {
  const probes = await probeAll(config);

  if (boxName) {
    const forced = probes.find((p) => p.name === boxName);
    if (!forced) {
      throw new DelegationError(`no server named "${boxName}" in config`, {
        hint: `configured: ${probes.map((p) => p.name).join(', ') || '(none)'}`,
      });
    }
    if (!forced.alive) {
      throw new DelegationError(`${boxName} is not responding: ${forced.error}`, { hint: forced.hint });
    }
    if (vision && !forced.caps?.vision) {
      throw new DelegationError(`${boxName} has no vision on this server process`, {
        hint: 'pick a box whose probe shows vision yes, or drop --image',
      });
    }
    return { chosen: forced, probes, rejected: [] };
  }

  // Images go only to a box whose probe reports vision. A box whose slots are
  // all taken by lanllm callers on this machine ranks
  // behind an idle one (gaps §1 step 3): every local ticket, held or queued,
  // adds one slot's worth of load, so between two busy boxes the shorter
  // queue wins. Forced --box routing above is never second-guessed.
  const ranked = probes.map((p) => {
    if (!p.alive) return p;
    const local = leases.holders(p.url).filter((h) => h.alive !== false).length;
    if (!local) return p;
    const slots = p.caps?.slots || 1;
    return { ...p, localQueue: local, load: { ...(p.load || {}), score: (p.load?.score ?? 1) + local / slots } };
  });
  const { chosen, rejected } = selectServer(ranked, { tokens, vision });

  if (!chosen) {
    const why = rejected.map((r) => `  ${r.name}: ${r.reason}`).join('\n');
    throw new DelegationError(
      `no local box ${vision ? 'with vision ' : ''}can take this task (~${tokens} tokens)`,
      { hint: why || 'no servers are configured — run: lanllm add <host:port>' }
    );
  }
  return { chosen, probes, rejected };
}

/* ------------------------------------------------------------------ *
 * What a running request is doing (gaps §3 progress line)
 * ------------------------------------------------------------------ */

/**
 * What a one-slot llama.cpp box is doing right now, read from /slots.
 * Returns null when the box cannot say (other backends, multi-slot boxes,
 * a failed read): progress is a courtesy, never a reason to fail.
 *
 * The lease only orders callers on this machine, so the busy slot may be
 * another machine's request (seen live 2026-09-25: 90 s of someone else's
 * decode reported as ours). n_prompt_tokens grows with the decode, so
 * n_prompt_tokens - n_decoded is the running request's prompt size; when
 * promptTokens is given and that is far from it, the phase is 'other'.
 */
function slotPhase(slotsJson, promptTokens = null) {
  if (!Array.isArray(slotsJson) || slotsJson.length !== 1) return null;
  const s = slotsJson[0];
  if (!s || !s.is_processing) return { phase: 'waiting', decoded: 0, prefilled: 0 };
  const decoded = Number(s.next_token?.[0]?.n_decoded) || 0;
  const prefilled = Number(s.n_prompt_tokens_processed) || 0;
  const running = Number(s.n_prompt_tokens) - decoded;
  if (promptTokens && Number.isFinite(running) && Math.abs(running - promptTokens) > Math.max(256, promptTokens / 10)) {
    return { phase: 'other', decoded, prefilled };
  }
  return { phase: decoded > 0 ? 'decode' : 'prefill', decoded, prefilled };
}

/* ------------------------------------------------------------------ *
 * The call
 * ------------------------------------------------------------------ */

/**
 * Concurrent callers on this machine take turns on a box instead of all
 * sending at once and all losing (gaps §1, 2026-08-24). The lease is taken
 * inside delegateOnce, once the box is chosen, and released here whatever
 * happened.
 */
async function delegate(config, opts) {
  const held = [];
  try {
    return await delegateOnce(config, opts, held);
  } finally {
    for (const l of held) l.release();
  }
}

async function delegateOnce(config, opts, held) {
  const {
    prompt,
    system = null,
    profile = DEFAULT_PROFILE,
    boxName = null,
    maxTokens = config.maxTokens,
    label = null,
    allowBigInput = false,
    // xhigh | medium | low, for models that read it. Null leaves the quirk
    // table's default in place.
    effort = null,
    // 'off' | 'on' | null — see buildBody. 'off' for long literal output.
    thinking = null,
    // Where finding paths resolve for the quote check. The caller's tree, not
    // the plugin's.
    baseDir = process.cwd(),
    // Extra roots for resolving model-cited paths — normally the directories of
    // the --input-file arguments, because the model cites the material's own
    // filename rather than the path we read it from.
    searchDirs = [],
    onQueue = null,
    deadlineMs = null,
    onProgress = null,
    // Image objects {mime, b64} from --image. Sent on the user turn.
    images = [],
  } = opts;

  if (!prompt || !String(prompt).trim()) {
    throw new DelegationError('empty prompt');
  }
  // Validated before anything is probed or tokenized: a typo'd profile should
  // cost nothing and read like a mistake, not like a crash.
  if (!PROFILES[profile]) {
    throw new DelegationError(`unknown sampling profile "${profile}"`, {
      hint: `available: ${Object.keys(PROFILES).join(', ')}`,
    });
  }

  const startedAt = Date.now();
  // A caller-set wall-clock budget covering queueing, detection and every
  // attempt (gaps §3). Past it the request is torn down, which drops the
  // connection and frees the box's slot (gaps §2c). Null: no deadline.
  const deadlineAt = deadlineMs ? startedAt + deadlineMs : null;
  const remaining = () => (deadlineAt === null ? Infinity : deadlineAt - Date.now());
  const deadlineError = (extra) =>
    new DelegationError(`deadline of ${Math.round(deadlineMs / 1000)}s passed${extra ? ' ' + extra : ''}`, {
      code: 'deadline',
      hint: 'see what holds the box with lanllm jobs, call it off with lanllm cancel <id>, or pick another box with --box',
    });
  const notes = [...promptWarnings(prompt), ...promptWarnings(system || '')];
  if (images.length) notes.push(`attached ${images.length} image(s)`);

  const promptText = `${system || ''}\n${prompt}`;
  let promptTokens = estimateTokens(promptText);

  // Judgment profiles refuse oversized inputs before anything is probed: the
  // refusal is the feature, and it should cost nothing. The estimate is close
  // enough here — the threshold is a cliff measured in tens of thousands of
  // tokens, not a boundary worth an exact count.
  const guard = checkInputSize(profile, promptTokens, { allowBigInput });
  if (!guard.ok) {
    throw new DelegationError(guard.warning, {
      hint: 'slice with rg/sed into per-file or per-topic chunks, one delegation each, one lens each',
    });
  }
  if (guard.warning) notes.push(guard.warning);

  const imageTokens = images.length * IMAGE_TOKEN_ALLOWANCE;
  const { chosen, rejected } = await route(config, {
    tokens: promptTokens + imageTokens,
    boxName,
    vision: images.length > 0,
  });

  const server = (config.servers || []).find((s) => s.url === chosen.url) || {};
  const o = { timeoutMs: config.probeTimeoutMs, apiKey: server.apiKey };

  // Now that a box is chosen, get the real number if it can give us one. The
  // estimate is fine for ranking; it is not fine for deciding whether a prompt
  // fits with 200 tokens to spare.
  //
  // /tokenize counts the raw text. The request that actually runs is the text
  // wrapped in the model's chat template — role headers, turn markers, a
  // system block — so the real prompt is always bigger than this number. Add
  // an allowance rather than reporting a count that quietly under-reads.
  const exact = await countTokens(chosen.url, chosen.backend, promptText, o);
  if (exact != null) {
    promptTokens = exact + CHAT_TEMPLATE_OVERHEAD;
    notes.push(`prompt text is ${exact} tokens server-counted, +${CHAT_TEMPLATE_OVERHEAD} allowed for the chat template`);
  }

  promptTokens += imageTokens;

  // Fit the ceiling inside what is actually left.
  const ctx = chosen.caps?.contextPerRequest ?? null;
  let ceiling = maxTokens;
  if (ctx) {
    const room = ctx - promptTokens;
    if (room <= 256) {
      throw new DelegationError(
        `prompt is ${promptTokens} tokens and ${chosen.name} allows ${ctx} per request — no room to answer`,
        {
          hint:
            chosen.caps?.slots > 1
              ? `that box pools ${chosen.caps.contextPooled} across ${chosen.caps.slots} slots; ` +
                'fewer slots would give one request more room'
              : 'split the task, or use a box with more context',
        }
      );
    }
    if (room < ceiling) {
      ceiling = room;
      notes.push(`token ceiling lowered to ${ceiling} to fit the remaining context on ${chosen.name}`);
    }
  }

  const quirks = resolveQuirks(chosen.caps?.model || server.model, {
    serverQuirks: server.quirks,
    configQuirks: config.quirks,
  });

  // Generation timeout is nothing like a probe timeout. Prefill alone runs to
  // minutes on a big prompt, which is exactly why every delegation is a
  // background job in the first place.
  const genTimeout = config.requestTimeoutMs ?? 20 * 60 * 1000;

  // Queue for the box's slot (gaps §1). Held from before the first generation
  // (thinking detection generates too) until this call settles; the wrapper
  // releases it on every exit path.
  let slot;
  try {
    slot = await leases.acquire(chosen.url, {
      slots: chosen.caps?.slots || 1,
      label,
      deadlineAt,
      onWait: onQueue ? (w) => onQueue({ box: chosen.name, ...w }) : null,
    });
  } catch (err) {
    if (err.code === 'lease-deadline') {
      throw deadlineError(`while queued for ${chosen.name} (${err.ahead} ahead)`);
    }
    throw err;
  }
  held.push(slot);
  if (slot.queued) notes.push(`queued ${Math.round(slot.waitedMs / 1000)}s for a slot on ${chosen.name}`);

  // Detect thinking control for this server+model pair.
  // Returns null if detection fails (never throws), so delegation is not blocked.
  const thinkingControl = await resolveThinkingControl({
    url: chosen.url,
    model: chosen.caps?.model || server.model,
    backend: chosen.backend,
    request,
    timeoutMs: Math.max(1, Math.min(genTimeout, remaining())),
  });

  const built = buildBody({
    prompt,
    system,
    model: server.model || chosen.caps?.model || undefined,
    backend: chosen.backend,
    profile,
    maxTokens: ceiling,
    quirks,
    effort,
    thinking,
    thinkingControl,
    images,
  });
  notes.push(...built.notes);

  const job = jobs.createJob({
    label,
    profile,
    server: { name: chosen.name, url: chosen.url, backend: chosen.backend, model: chosen.caps?.model || null },
    quirks: { entry: quirks.name, source: quirks.source },
    promptTokens,
    maxTokens: ceiling,
    applied: built.applied,
    dropped: built.dropped,
    notes,
    alternatives: rejected,
  });

  let body = built.body;
  let lastErr = null;
  let budgetRetried = false;  // Tracks if we did a doubled-budget retry for uncontrollable thinking

  const failUncontrollable = () => {
    const msg = uncontrollableMessage(thinkingControl);
    job.state = 'failed';
    job.finishedAt = Date.now();
    job.seconds = (Date.now() - startedAt) / 1000;
    job.error = msg;
    jobs.saveJob(job);
    return new DelegationError(msg, { code: 'thinking-uncontrollable', job });
  };

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (remaining() <= 0) {
      lastErr = deadlineError();
      break;
    }
    const attemptStart = Date.now();
    try {
      // Poll the box while the request runs, so a long prefill reads as
      // progress rather than a hang. One-slot llama.cpp only; see slotPhase.
      let poll = null;
      if (onProgress && chosen.backend === 'llamacpp' && (chosen.caps?.slots || 1) === 1) {
        const everyMs = config.progressMs ?? 15000;
        poll = setInterval(async () => {
          const r = await tryGet(`${chosen.url}/slots`, { timeoutMs: config.probeTimeoutMs, apiKey: server.apiKey });
          const p = slotPhase(r?.json, promptTokens);
          if (!p) return;
          try {
            onProgress({ box: chosen.name, seconds: Math.round((Date.now() - attemptStart) / 1000), ...p });
          } catch {}
        }, everyMs);
        if (poll.unref) poll.unref();
      }
      let res;
      try {
        res = await request(`${chosen.url}/v1/chat/completions`, {
          method: 'POST',
          body,
          timeoutMs: Math.min(genTimeout, remaining()),
          apiKey: server.apiKey,
        });
      } finally {
        if (poll) clearInterval(poll);
      }

      const parsed = parseResponse(res.json, { model: chosen.caps?.model });
      const seconds = (Date.now() - startedAt) / 1000;

      job.attempts.push({ attempt, ms: Date.now() - attemptStart, ok: true });
      job.state = 'done';
      job.finishedAt = Date.now();
      job.seconds = seconds;
      // Kept apart from total seconds: routing probes several boxes over the
      // network, and folding that into a tok/s figure makes a fast box look
      // slow on a short answer.
      job.genSeconds = (Date.now() - attemptStart) / 1000;
      job.result = parsed;
      // The server's own count wins over ours wherever it reports one.
      job.promptTokens = parsed.usage.promptTokens ?? promptTokens;
      job.notes = [...job.notes, ...parsed.warnings];

      // The quote check: mechanical rejection of findings whose verbatim
      // quote is not in the cited file. Measured precision of local review is
      // 13–40%, so most findings are rejections — this turns the majority
      // case into a string match with no model involved. The original content
      // is kept alongside; dropping is reported, never silent.
      if (PROFILES[profile].validateQuotes) {
        const v = validateFindings(parsed.content, { baseDir, searchDirs });
        if (v.checked) {
          job.validation = {
            kept: v.kept.length,
            dropped: v.dropped.length,
            unverified: v.unverified.length,
          };
          job.result.validated = v.content;
          job.notes.push(v.summary);
        } else {
          job.notes.push(
            'quote check: no lines matched the finding format — response passed through unvalidated'
          );
        }
      }
      jobs.saveJob(job);

      jobs.recordLocal({
        promptTokens: job.promptTokens,
        completionTokens: parsed.usage.completionTokens ?? estimateTokens(parsed.content),
        seconds,
      });

      return job;
    } catch (err) {
      lastErr = err;

      // A structural response failure is not a transport failure. Retrying the
      // identical request would produce the identical empty reply — with one
      // exception: reasoning-exhausted has a known one-key fix.
      if (err instanceof DelegationError) {
        if (err.code === 'reasoning-exhausted' && attempt === 1) {
          // If thinking control is controllable, apply the detected method.
          if (thinkingControl?.state === 'controllable') {
            body = applyThinkingOff(body, thinkingControl);
            const note =
              'reasoning consumed the whole budget — retrying once with thinking off ' +
              '(degraded judgment mode: measured to find fewer real defects)';
            job.attempts.push({ attempt, ms: Date.now() - attemptStart, ok: false, error: err.message, action: note });
            job.notes.push(note);
            jobs.saveJob(job);
            continue;
          }

          // If thinking is uncontrollable or server-side only, retry with doubled budget.
          // Measured 2026-08-28: the A3B MoE on a review prompt returned empty at
          // default AND at 16k max_tokens, so the retry doubles the budget
          // instead of dying. If the retry is also empty, the final error surfaces
          // the server settings hint rather than claiming reasoning was exhausted.
          if (thinkingControl?.state === 'uncontrollable' || thinkingControl?.state === 'none') {
            const newCeiling = ctx ? Math.min(ceiling * 2, ctx - promptTokens) : ceiling * 2;
            if (newCeiling <= ceiling) {
              // No room to increase
              throw failUncontrollable();
            }
            body = { ...body, max_tokens: newCeiling };
            budgetRetried = true;
            const note = `thinking cannot be switched off on this server — retried with max_tokens ${newCeiling}`;
            job.attempts.push({ attempt, ms: Date.now() - attemptStart, ok: false, error: err.message, action: note });
            job.notes.push(note);
            jobs.saveJob(job);
            continue;
          }

          // If thinkingControl is null or unknown, fall back to template_kwargs approach
          const kwargs = body.chat_template_kwargs || {};
          if (kwargs.enable_thinking !== false) {
            const { reasoning_effort: _dropped, ...rest } = kwargs;
            body = { ...body, chat_template_kwargs: { ...rest, enable_thinking: false } };
            const note =
              'reasoning consumed the whole budget — retrying once with thinking off ' +
              '(degraded judgment mode: measured to find fewer real defects)';
            job.attempts.push({ attempt, ms: Date.now() - attemptStart, ok: false, error: err.message, action: note });
            job.notes.push(note);
            jobs.saveJob(job);
            continue;
          }
        }
        break;
      }

      const d = diagnose(err, body);
      job.attempts.push({ attempt, ms: Date.now() - attemptStart, ok: false, error: err.message, action: d.reason });
      jobs.saveJob(job);

      if (!d.retry || attempt === 2) break;
      if (d.body) {
        body = d.body;
        job.notes.push(d.reason);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  // A timeout that the deadline caused is the deadline, not a slow server.
  if (deadlineAt !== null && remaining() <= 0 && !(lastErr instanceof DelegationError && lastErr.code === 'deadline')) {
    lastErr = deadlineError();
  }

  // If the budget retry was exhausted (doubled-budget attempt still empty),
  // report the thinking-uncontrollable error specifically.
  if (budgetRetried && lastErr instanceof DelegationError && lastErr.code === 'reasoning-exhausted') {
    throw failUncontrollable();
  }

  job.state = 'failed';
  job.finishedAt = Date.now();
  job.seconds = (Date.now() - startedAt) / 1000;
  job.error = lastErr?.message || 'unknown failure';
  job.hint = lastErr?.hint || (lastErr instanceof HttpError ? lastErr.body : null);
  jobs.saveJob(job);

  throw new DelegationError(`delegation to ${chosen.name} failed: ${job.error}`, {
    hint: job.hint,
    code: lastErr?.code,
    job,
  });
}

module.exports = { delegate, route, parseResponse, diagnose, estimateTokens, DelegationError, slotPhase };
