'use strict';
const { FINDINGS_SCHEMA, PROFILES, DEFAULT_PROFILE, BACKEND_SUPPORT, FIELD_SUPPORT_KEY, THINKING_MIN_TOKENS, QUIRKS, DEFAULT_QUIRK } = require('./quirks-data');

/**
 * Model quirks, sampling profiles, and request-body assembly.
 *
 * Three separate things decide what goes in a request body, in this order:
 *
 *   1. the sampling profile   — declared by the caller, code-safe on omission
 *   2. the model quirks entry — matched on model name, overridable by the user
 *   3. what the backend can actually accept — anything else is dropped, loudly
 *
 * Step 3 exists because these parameters are not portable. `dry_multiplier` is
 * a llama.cpp sampler; `chat_template_kwargs` is understood by llama.cpp and
 * vLLM and by nobody else. Sending a parameter a backend has never heard of is
 * a coin flip between "ignored" and "HTTP 400", so lanllm drops it on purpose
 * and says so, rather than discovering it in a failed generation.
 */

/* ------------------------------------------------------------------ *
 * Sampling profiles
 * ------------------------------------------------------------------ */

/**
 * The caller declares the task type. Omission means `code`, because a
 * corrupted literal is a worse failure than slightly repetitive prose.
 *
 * DRY penalizes repeated token runs. On a task whose output legitimately
 * repeats its input — copy this back, fix this one line — that means renamed
 * identifiers and dropped tokens. With DRY off, a model that has run out of
 * things to say loops and pads instead, which is why prompts must never ask
 * for a hard output count: say "up to N, stop when out of genuine findings".
 *
 * Beyond the sampling params, a profile may carry (all measured 2026-07-31,
 * see DESIGN.md "Measured requirements from field use"):
 *
 *   kind            judgment | mechanical. Judgment output cannot be checked
 *                   by construction, so judgment profiles refuse large inputs
 *                   — recall degrades with bundle size long before the window
 *                   fills, and a 44k bundle missed a severe bug that a 1.2k
 *                   slice caught.
 *   maxInputTokens  the refusal threshold for judgment profiles (~3k)
 *   systemSuffix    a format/output contract appended to the system prompt.
 *                   Opt-in by choosing the profile — lanllm still never edits
 *                   the caller's own prompt text.
 *   validateQuotes  run the findings quote check on the response and drop
 *                   findings whose quote is not in the cited file
 */

/* ------------------------------------------------------------------ *
 * Backend parameter support
 * ------------------------------------------------------------------ */

function backendSupports(backend, field) {
  const key = FIELD_SUPPORT_KEY[field];
  if (!key) return true; // core OpenAI field — everyone takes it
  const support = BACKEND_SUPPORT[backend] || BACKEND_SUPPORT['openai-compatible'];
  return support[key] === true;
}

/* ------------------------------------------------------------------ *
 * Model quirks table
 * ------------------------------------------------------------------ */

/**
 * Resolve the quirks entry for a model.
 *
 * User config wins: `quirks` on the server entry, or a `quirks` map in the
 * config keyed by the same kind of pattern. A user override is merged over the
 * shipped entry rather than replacing it, so fixing one field does not mean
 * restating the rest.
 */
function resolveQuirks(modelName, { serverQuirks = null, configQuirks = null } = {}) {
  const hay = String(modelName || '');

  const shipped = QUIRKS.find((q) => q.match.test(hay)) || DEFAULT_QUIRK;

  let userEntry = null;
  if (configQuirks && typeof configQuirks === 'object') {
    for (const [pattern, entry] of Object.entries(configQuirks)) {
      let re;
      try {
        re = new RegExp(pattern, 'i');
      } catch {
        continue; // a bad pattern in config must not break every call
      }
      if (re.test(hay)) {
        userEntry = entry;
        break;
      }
    }
  }
  // A quirks block on the server entry is the most specific statement there is.
  if (serverQuirks) userEntry = { ...(userEntry || {}), ...serverQuirks };

  if (!userEntry) return { ...shipped, source: shipped === DEFAULT_QUIRK ? 'default' : 'shipped' };

  return {
    ...shipped,
    ...userEntry,
    body: { ...(shipped.body || {}), ...(userEntry.body || {}) },
    params: { ...(shipped.params || {}), ...(userEntry.params || {}) },
    notes: [...(shipped.notes || []), 'overridden by user config'],
    source: 'user',
  };
}

/* ------------------------------------------------------------------ *
 * Prompt shape warnings
 * ------------------------------------------------------------------ */

/**
 * One narrow, mechanical prompt check.
 *
 * Asking for a fixed number of results makes a model cycle and pad to reach
 * the count instead of stopping when it runs out of substance. This is a
 * warning, never a rewrite — lanllm does not edit anyone's prompt.
 */
const HARD_COUNT = /\b(?:exactly|max(?:imum)?|at least|list|give me|find)\s+\d{1,3}\s+\w+/i;

/**
 * Absence-question shape: "which X does/is/has Y". When the true answer is
 * "none", a model returns the nearest plausible thing instead — measured
 * 2026-07-31: an invented concept asserted five times at high confidence.
 * Existence and where-is questions belong to rg/grep, which are free and
 * correct. Detection is best-effort; the rule is documented regardless.
 */
const ABSENCE_QUESTION = /\b(?:which|what)\s+\w+(?:\s+\w+){0,3}\s+(?:does|do|is|are|has|have|uses?|calls?)\b[^?]{0,120}\?/i;

/**
 * A forced format that does not allow UNKNOWN gets an invention instead of an
 * admission. Only checked when the prompt visibly carries a forced format.
 */
const FORCED_FORMAT = /confidence\s*\(|in exactly this format|one per line, in the format/i;

function promptWarnings(text) {
  const t = text || '';
  const warnings = [];
  if (HARD_COUNT.test(t)) {
    warnings.push(
      'prompt looks like it asks for a fixed number of results — models pad to hit a count; ' +
        'prefer "up to N, stop when out of genuine findings, never repeat or pad"'
    );
  }
  if (ABSENCE_QUESTION.test(t)) {
    warnings.push(
      'prompt looks like an existence/where-is question — if the true answer is "none", the model ' +
        'invents the nearest plausible thing. Prefer rg/grep for existence; if you must ask, state ' +
        'explicitly that UNKNOWN and "none" are acceptable answers'
    );
  }
  if (FORCED_FORMAT.test(t) && !/\bUNKNOWN\b/.test(t)) {
    warnings.push(
      'prompt forces an output format without allowing UNKNOWN — a model that may not say UNKNOWN ' +
        'invents a value instead; add "UNKNOWN is an allowed value in any field"'
    );
  }
  return warnings;
}

/* ------------------------------------------------------------------ *
 * Input-size guard
 * ------------------------------------------------------------------ */

/**
 * Judgment profiles refuse large inputs; mechanical profiles take them.
 *
 * Measured 2026-07-31: a 40-file bundle at 28–44k input tokens produced the
 * same real-finding count as ~1.2k slices, with worse calibration, outright
 * invention, and a missed severe bug. Recall degrades with bundle size long
 * before the window fills, so "it has a 131k window" is never a reason to
 * send 131k. Mechanical output (extract lines, summarize one log) is
 * checkable by construction, so it is exempt.
 *
 * Returns { ok, warning } — refusal is the caller's throw, so the message
 * carries the caller's context.
 */
// True when text holds literals an answer must reproduce verbatim: a URL, a
// file name with a common extension, or a Windows/POSIX path.
function hasLiterals(text) {
  return /https?:\/\/|\b[\w.-]+\.(safetensors|gguf|py|js|ts|json|ya?ml|md|ps1|sh|exe|png|jpg)\b|[A-Za-z]:[\\/]\w|(^|\s)\/(usr|home|etc|var|opt|mnt)\//m.test(text || '');
}

function checkInputSize(profileName, inputTokens, { allowBigInput = false } = {}) {
  const profile = PROFILES[profileName];
  const limit = profile?.maxInputTokens;
  if (!limit || inputTokens <= limit) return { ok: true, warning: null };
  const msg =
    `input is ~${inputTokens} tokens; the ${profileName} profile is judgment work and degrades above ` +
    `~${limit} — slice the input and fan out (one call per slice per lens) instead of one big call`;
  if (allowBigInput) return { ok: true, warning: `${msg} (sent anyway: --allow-big-input)` };
  return { ok: false, warning: `${msg}, or pass --allow-big-input to send it anyway` };
}

/* ------------------------------------------------------------------ *
 * Body assembly
 * ------------------------------------------------------------------ */

/**
 * Build the chat-completions body in node. Never a shell heredoc — heredoc
 * JSON mangling of escapes and quotes is the original bug this project exists
 * to stop repeating.
 *
 * Returns the body plus an account of what was applied and what was dropped,
 * because a silently dropped thinking flag is an empty response ten minutes
 * later with no explanation attached.
 */
function buildBody({
  prompt,
  system = null,
  // A prebuilt conversation, for the tool loop: when given, it is used as-is
  // and prompt/system/profile suffixes are not consulted — the loop owns its
  // own history, and appending a contract mid-conversation would rewrite it.
  messages: prebuilt = null,
  model,
  backend,
  profile = DEFAULT_PROFILE,
  maxTokens,
  quirks,
  extra = null,
  tools = null,
  // Caller override for reasoning_effort. Merged into chat_template_kwargs
  // rather than set top-level, because top-level is silently ignored.
  effort = null,
  // 'off' | 'on' | null. Explicit thinking control, independent of the budget
  // floor below. Generation tasks whose answer is long literal output (a file,
  // a stylesheet, a document) need 'off': the MoE Qwen3.6 spends an 8k and a
  // 16k budget alike entirely on reasoning_content and returns nothing
  // (measured 2026-08-24, 2026-09-02, 2026-09-17). Raising max_tokens is not
  // the fix; this is.
  thinking = null,
  // Server+model thinking control detection result. When null: behavior identical
  // to today. When given: applies the detected method to turn off thinking if
  // candidates.chat_template_kwargs.enable_thinking === false.
  thinkingControl = null,
  // [{mime, b64}] from --image. Attached to the last user turn as OpenAI-style
  // parts: the text part first, then one image_url part per image, in order.
  images = null,
}) {
  if (!PROFILES[profile]) {
    throw new Error(`unknown sampling profile "${profile}" (have: ${Object.keys(PROFILES).join(', ')})`);
  }
  // The ceiling is the backstop against a temp-0 repetition loop, so a missing
  // one is not a detail to shrug at: JSON.stringify drops an undefined value
  // and the request would go out with no limit at all.
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) {
    throw new Error(`max_tokens must be a positive integer (got ${JSON.stringify(maxTokens)})`);
  }

  const applied = [];
  const dropped = [];
  const notes = [];

  // A profile's contract (finding format, code-only output) rides in the
  // system prompt. Opt-in by choosing the profile; the caller's own prompt
  // text is never edited.
  // Constrained decoding replaces the forced line format where the backend
  // supports it. The shape is then enforced by the decoder, so the prompt only
  // carries the semantics a schema cannot state.
  const useSchema =
    !prebuilt && Boolean(PROFILES[profile].responseSchema) && backendSupports(backend, 'response_format');

  let messages;
  if (prebuilt) {
    messages = prebuilt;
  } else {
    let effectiveSystem = system;
    const suffix = useSchema
      ? PROFILES[profile].schemaSystemSuffix || PROFILES[profile].systemSuffix
      : PROFILES[profile].systemSuffix;
    if (suffix) {
      effectiveSystem = effectiveSystem ? `${effectiveSystem}\n\n${suffix}` : suffix;
      notes.push(`${profile} profile appended its output contract to the system prompt`);
    }

    messages = [];
    if (effectiveSystem) {
      if (quirks.foldSystemIntoUser) {
        messages.push({ role: 'user', content: `${effectiveSystem}\n\n${prompt}` });
        notes.push('system prompt folded into the user turn (model has no system role)');
      } else {
        messages.push({ role: 'system', content: effectiveSystem });
        messages.push({ role: 'user', content: prompt });
      }
    } else {
      messages.push({ role: 'user', content: prompt });
    }
  }

  // The text part is the string content built above (a folded system prompt
  // included), so the DRY/literals check below still reads text only.
  if (images && images.length && !prebuilt) {
    const last = messages[messages.length - 1];
    messages[messages.length - 1] = {
      ...last,
      content: [
        { type: 'text', text: last.content },
        ...images.map((im) => ({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.b64}` } })),
      ],
    };
    notes.push(`${images.length} image(s) attached to the user turn`);
  }

  let body = {
    model: model || undefined,
    messages,
    stream: false,
    // Always present. With DRY off and temperature 0 a model that runs out of
    // things to say repeats forever, because the choice that caused the
    // repetition stays the most likely one. This is a backstop, not a length
    // control — hitting it means inspect the request, not raise the number.
    max_tokens: maxTokens,
  };

  const candidates = {
    ...PROFILES[profile].params,
    ...(quirks.params || {}),
    ...(quirks.body || {}),
    ...(extra || {}),
  };

  // DRY penalises repeating context tokens, so it corrupts URLs, file names and
  // paths the answer must copy (2026-11-06: a prose draft of a download page came
  // back with ".safeteors", "bf15", "Singulartiy"). A prompt carrying literals
  // gets DRY off whatever the profile says, unless the caller set it explicitly.
  const promptText = prebuilt ? prebuilt.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n') : `${system || ''}\n${prompt || ''}`;
  if (candidates.dry_multiplier > 0 && !(extra && 'dry_multiplier' in extra) && hasLiterals(promptText)) {
    candidates.dry_multiplier = 0;
    notes.push('DRY off: the prompt contains URLs, file names or paths that the answer must copy exactly');
  }

  // Thinking is worth its tokens only if the answer still fits after it. Under
  // the floor the model reasons until the budget is gone and `content` comes
  // back empty — a silent failure that reads like a broken server. Turn it off
  // rather than hand back nothing, and say so.
  // An explicit --effort beats the model's default, but only where a default
  // already established that this template reads the parameter at all. Adding
  // it to a template that does not expect it is how you turn a working call
  // into an HTTP 400.
  if (effort && candidates.chat_template_kwargs) {
    candidates.chat_template_kwargs = {
      ...candidates.chat_template_kwargs,
      reasoning_effort: effort,
    };
    notes.push(`reasoning_effort=${effort} (caller override)`);
  }

  // Thinking is a per-task-type setting, not a model-wide one. Measured
  // 2026-08-26 in both directions on the same box and the same fixtures:
  //
  //   mechanical work, thinking OFF   identical scores, 10-45x less wall clock
  //   judgment work,   thinking OFF   2 real findings instead of 4, plus one
  //                                   invented defect and one duplicate
  //
  // So a profile that declares `thinking` gets it, and the rest keep the
  // model default. Only `ingest` and `prose` declare it off today, because
  // those are the mechanical profiles whose no-think behaviour was actually
  // measured. `code`/`codegen` deliberately do not: the agentic tool loop was
  // only ever measured with thinking on, and guessing here would trade a
  // verified result for an unverified one.
  const profileThinking = PROFILES[profile].thinking;
  if (profileThinking && candidates.chat_template_kwargs) {
    const current = candidates.chat_template_kwargs;
    if (profileThinking === 'off' && current.enable_thinking !== false) {
      const { reasoning_effort: _unused, ...rest } = current;
      candidates.chat_template_kwargs = { ...rest, enable_thinking: false };
      notes.push(
        `thinking off for the ${profile} profile: mechanical work scores the same without it ` +
          'and costs a fraction of the wall clock'
      );
    } else if (profileThinking === 'on' && current.enable_thinking !== true) {
      candidates.chat_template_kwargs = { ...current, enable_thinking: true };
      notes.push(`thinking on for the ${profile} profile: judgment work loses real findings without it`);
    }
  }

  // Caller override: --think=off|on beats the profile default. An empty reply
  // whose whole budget went to reasoning_content means the task is generation
  // with long literal output and thinking must be off; raising max_tokens does
  // not fix it (8k and 16k both emptied, 2026-09-17). --effort=low does not stop
  // it either on the MoE, because that template ignores reasoning_effort.
  if (thinking === 'off') {
    const kw = candidates.chat_template_kwargs;
    if (kw && 'enable_thinking' in kw) {
      const { reasoning_effort: _dropped, ...rest } = kw;
      candidates.chat_template_kwargs = { ...rest, enable_thinking: false };
      notes.push('thinking disabled by caller (--think=off); reasoning_effort dropped with it');
    } else {
      notes.push('--think=off ignored: this model has no thinking flag to turn off');
    }
  } else if (thinking === 'on') {
    // Until 2026-11-21 'on' was accepted by the CLI and then dropped here, so an
    // ingest-profile call asked for thinking and silently ran without it.
    const kw = candidates.chat_template_kwargs;
    if (kw) {
      candidates.chat_template_kwargs = { ...kw, enable_thinking: true };
      notes.push('thinking enabled by caller (--think=on)');
    } else {
      notes.push('--think=on ignored: this model has no thinking flag to turn on');
    }
  }

  const kwargs = candidates.chat_template_kwargs;
  if (kwargs && kwargs.enable_thinking === true && maxTokens < THINKING_MIN_TOKENS) {
    // reasoning_effort goes with it. It tunes how hard the model thinks, so
    // leaving it set while thinking is off states two contradictory things in
    // one request and invites a template to act on the wrong one.
    const { reasoning_effort: _dropped, ...rest } = kwargs;
    candidates.chat_template_kwargs = { ...rest, enable_thinking: false };
    notes.push(
      `thinking disabled: max_tokens ${maxTokens} is under the ${THINKING_MIN_TOKENS} floor, ` +
        'and a thinking model would spend the whole budget before reaching the answer'
    );
  }

  let thinkingRequested = null;
  let thinkingVia = null;

  for (const [field, value] of Object.entries(candidates)) {
    if (backendSupports(backend, field)) {
      body[field] = value;
      applied.push(field);
    } else {
      dropped.push({ field, value, reason: `${backend} does not accept it` });
    }
  }

  // Apply detected thinking control after body assembly. The candidates object
  // holds the state after all the profile/caller/budget logic has decided whether
  // thinking should be on or off. If it decided OFF (enable_thinking === false)
  // and we have a detected control method that is not template_kwargs, we apply
  // the method to turn off thinking via that route instead.
  if (thinkingControl) {
    const wantOff = candidates.chat_template_kwargs?.enable_thinking === false;
    if (thinkingControl.state === 'controllable' && thinkingControl.method && wantOff) {
      if (thinkingControl.method !== 'template_kwargs') {
        // Import here to avoid circular dependency at module load time
        const { applyThinkingOff } = require('./thinking');
        body = applyThinkingOff(body, thinkingControl);
        thinkingVia = thinkingControl.method;
        thinkingRequested = 'off';
        notes.push(
          `thinking off via ${thinkingControl.method} (detected for this server and model)`
        );
      }
    } else if (thinkingControl.state === 'uncontrollable') {
      const triedIds = (thinkingControl.tried || []).map((t) => t.id).join(', ');
      notes.push(
        `thinking cannot be switched off on this server: every control was ignored (${triedIds}); ` +
          'it runs at the server\'s own setting'
      );
    } else if (thinkingControl.state === 'none') {
      notes.push(
        'server reports no reasoning for this model; thinking controls not needed'
      );
    }
  }

  // The one drop that changes the outcome rather than the tuning. Say it out
  // loud: on a reasoning model this is the difference between an answer and an
  // empty string, and the fix is a server flag, not a retry. Suppress this note
  // when a detected method (not template_kwargs) handles it.
  if (dropped.some((d) => d.field === 'chat_template_kwargs')) {
    if (!(thinkingControl?.state === 'controllable' && thinkingControl?.method !== 'template_kwargs')) {
      notes.push(
        `this model wants chat_template_kwargs but ${backend} will not take it — ` +
          'if the reply comes back empty, disable thinking at server launch instead'
      );
    }
  }

  // Structured for the phase-3 executor loop: a tools array slots in here
  // without the body builder changing shape.
  if (tools && tools.length) body.tools = tools;

  if (useSchema) {
    body.response_format = { type: 'json_schema', json_schema: PROFILES[profile].responseSchema };
    applied.push('response_format');
    notes.push('constrained decoding on: findings shape enforced by json_schema, not by prompt');
  } else if (PROFILES[profile].responseSchema && !prebuilt) {
    notes.push(`${backend} cannot constrain decoding — falling back to the forced line format`);
  }

  return {
    body,
    applied,
    dropped,
    notes,
    thinking: {
      requested: thinkingRequested,
      control: thinkingControl?.state || null,
      via: thinkingVia,
    },
  };
}

module.exports = {
  PROFILES,
  FINDINGS_SCHEMA,
  DEFAULT_PROFILE,
  THINKING_MIN_TOKENS,
  QUIRKS,
  DEFAULT_QUIRK,
  BACKEND_SUPPORT,
  resolveQuirks,
  backendSupports,
  buildBody,
  promptWarnings,
  checkInputSize,
};
