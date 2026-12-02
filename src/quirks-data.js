'use strict';

/**
 * The review format contract. Three measured lessons baked in:
 * a worked example with real content (a format line made of field names gets
 * echoed back as literal text); UNKNOWN allowed everywhere (a model that may
 * not say UNKNOWN invents the nearest plausible thing); no count named
 * anywhere (any number, even phrased as a maximum, becomes a padding target).
 */
const REVIEW_FORMAT =
  'Report each finding on its own line, in exactly this format:\n' +
  '\n' +
  'N. path:line -- problem -- fix -- verbatim quote of the offending line -- confidence(high|low)\n' +
  '\n' +
  'Worked example about unrelated code, showing real content in every field:\n' +
  '\n' +
  '1. src/cart.js:88 -- total recomputed with the stale tax rate after the coupon is applied -- recompute tax after the coupon branch -- total = subtotal + subtotal * taxRate; -- confidence(high)\n' +
  '\n' +
  'Do NOT output the words "problem", "fix" or "quote" — those are field names.\n' +
  'UNKNOWN is an allowed value in any field, including the line number and the quote.\n' +
  'Report only the genuine findings you have. If there are none, say "no findings". ' +
  'Never repeat or pad, and never aim for a count.';

const CODEGEN_OUTPUT =
  'Output code only — no prose, no restating the spec, no commentary before or after the code. ' +
  'Fill only the TODO bodies; change nothing else; return the complete file.';

/**
 * Constrained-output schema for review findings.
 *
 * Replaces the hand-forced line format on backends that support constrained
 * decoding. Measured 2026-08-23 on .70: both Qwen3.6-35B-A3B and Qwen3.8-27B
 * scored 5/5 on json_schema adherence, so the failure modes the line format
 * was built to survive — field-name echo, unparseable lines, missing quote —
 * become structurally impossible rather than merely discouraged.
 *
 * Deliberately has NO maxItems. Naming a number anchors padding: "up to 12"
 * returned exactly 12 findings, 0 real, 5 near-duplicates (measured
 * 2026-07-31). Any cap belongs on our side, after the response.
 *
 * `line` and `quote` are strings so UNKNOWN stays expressible — a model
 * forbidden from saying UNKNOWN invents the nearest plausible thing instead.
 */
const FINDINGS_SCHEMA = {
  name: 'review_findings',
  schema: {
    type: 'object',
    properties: {
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            file: { type: 'string' },
            // Pattern-constrained, not just typed. Measured 2026-08-23: with a bare
            // string the model returned line: ", " - schema-valid junk that rendered
            // as "file.py:,". Constraining the grammar is the whole point; leaving a
            // free-text field defeats it.
            line: {
              type: 'string',
              pattern: '^([0-9]{1,7}|UNKNOWN)$',
              description: 'line number as digits, or the literal UNKNOWN',
            },
            problem: { type: 'string' },
            fix: { type: 'string' },
            quote: {
              type: 'string',
              description: 'verbatim copy of the offending line from the material, or UNKNOWN',
            },
            confidence: { type: 'string', enum: ['high', 'low', 'unknown'] },
          },
          required: ['file', 'line', 'problem', 'fix', 'quote', 'confidence'],
        },
      },
    },
    required: ['findings'],
  },
};

// Semantics the schema cannot express. Kept short: everything about SHAPE is
// now enforced by the decoder, so only intent survives here.
const REVIEW_SCHEMA_SUFFIX =
  'Copy the quote field character-for-character from the material; a quote that is not ' +
  'present verbatim is discarded. UNKNOWN is an allowed value for line and quote. ' +
  'Return only the genuine findings you have — an empty findings array is a valid answer. ' +
  'Never repeat or pad, and never aim for a count.';

const PROFILES = {
  code: {
    description: 'code, config, filenames, flags, versions — anything literal-dense',
    kind: 'mechanical',
    params: {
      temperature: 0,
      // Explicit, not omitted. A server can have DRY enabled at launch, and
      // "we did not send it" is not the same as "it is off".
      dry_multiplier: 0,
    },
  },
  prose: {
    description: 'free-form prose whose output cites no literals — no paths, symbols, quoted lines',
    kind: 'mechanical',
    // Measured 2026-08-26: no invention with thinking off, at a fraction of
    // the wall clock. See bench/agentic-matrix-2026-08-26.
    thinking: 'off',
    params: {
      temperature: 0.3,
      dry_multiplier: 0.8,
    },
  },
  review: {
    description: 'sliced-file or diff review — forced finding format, quotes validated against files',
    kind: 'judgment',
    // Thinking off cost two real defects and produced one invented finding on
    // the planted-defect fixture. This one is not negotiable for a cheap win.
    thinking: 'on',
    maxInputTokens: 3000,
    // Reviews reproduce identifiers verbatim, so they sample like code: DRY
    // corrupts repeated literals (renamed identifiers, mangled paths).
    params: {
      temperature: 0,
      dry_multiplier: 0,
    },
    systemSuffix: REVIEW_FORMAT,
    // Used instead of systemSuffix when the backend can constrain decoding.
    responseSchema: FINDINGS_SCHEMA,
    schemaSystemSuffix: REVIEW_SCHEMA_SUFFIX,
    validateQuotes: true,
  },
  critique: {
    description: 'plan/design critique — judgment over a small input, cites paths and symbols',
    kind: 'judgment',
    thinking: 'on',
    maxInputTokens: 3000,
    params: {
      temperature: 0.2,
      dry_multiplier: 0,
    },
    // No forced findings format: a critique is prose. UNKNOWN still allowed.
    systemSuffix:
      'UNKNOWN is an allowed answer for any question, and "this plan looks fine" is an allowed ' +
      'conclusion. Never invent a concern to fill space.',
  },
  codegen: {
    description: 'skeleton codegen — fill TODO bodies in a provided skeleton with a contracts block',
    kind: 'mechanical',
    params: {
      temperature: 0,
      dry_multiplier: 0,
    },
    systemSuffix: CODEGEN_OUTPUT,
  },
  ingest: {
    description: 'mechanical extract/summarize of one log or file — output checkable by construction',
    kind: 'mechanical',
    // Extraction, classification, transforms and retrieval all scored
    // identically with thinking off and 10-45x faster (2026-08-26).
    thinking: 'off',
    // Summaries of logs quote error strings verbatim — literal-dense output,
    // so DRY stays off despite the prose shape.
    params: {
      temperature: 0.2,
      dry_multiplier: 0,
    },
  },
};

const DEFAULT_PROFILE = 'code';

/**
 * Which non-standard body fields each backend will accept.
 *
 * Conservative by design: a `false` here costs a quirk that might have worked,
 * a wrong `true` costs a rejected request in the middle of a long job. The
 * unknown backend gets nothing but the OpenAI core fields.
 */
const BACKEND_SUPPORT = {
  llamacpp: { dry: true, chatTemplateKwargs: true, jsonSchema: true },
  // Ollama's OpenAI-compatible endpoint accepts the core fields only; its
  // thinking control lives in the native /api/chat API as `think`.
  ollama: { dry: false, chatTemplateKwargs: false },
  lmstudio: { dry: false, chatTemplateKwargs: false },
  // vLLM documents chat_template_kwargs specifically for the Qwen3 thinking
  // switch. Its sampler set does not include DRY across versions.
  vllm: { dry: false, chatTemplateKwargs: true, jsonSchema: true },
  tgi: { dry: false, chatTemplateKwargs: false },
  'openai-compatible': { dry: false, chatTemplateKwargs: false },
};

const FIELD_SUPPORT_KEY = {
  dry_multiplier: 'dry',
  dry_base: 'dry',
  dry_allowed_length: 'dry',
  chat_template_kwargs: 'chatTemplateKwargs',
  response_format: 'jsonSchema',
};

/**
 * Below this ceiling a reasoning model spends the whole budget thinking and
 * returns an empty `content`. Measured on Qwen3.6-35B-A3B: `max_tokens` 1500
 * produced 8749 characters of `reasoning_content` and no answer; 8192 answered
 * normally. 4096 is the conservative floor between those two points.
 */
const THINKING_MIN_TOKENS = 4096;

/**
 * Keyed by a pattern matched against the model name the server reports.
 *
 * This table is a convenience, not an authority. New models appear faster than
 * any bundled list can track, so a `quirks` block in user config wins over it
 * and an unknown model is never a dead end — it gets the documented default
 * and a one-time warning inviting an entry.
 *
 *   match   RegExp tested against the model name (and path, when reported)
 *   body    fields merged into the request body
 *   params  sampling overrides layered on top of the profile
 *   notes   shown once per model in verbose reporting
 */
const QUIRKS = [
  {
    name: 'qwen-coder-next',
    // Qwen3-Coder-Next (and the Qwen3-Next line generally): hybrid
    // GatedDeltaNet + MoE, and a NON-REASONING model — it emits no thinking
    // channel at all. It has to be matched BEFORE the qwen3 entry below, whose
    // /qwen\s*-?3/ would otherwise claim it and switch on a reasoning channel
    // that does not exist. Sending enable_thinking to a model without one is
    // how a ten-minute run comes back empty.
    match: /coder-?next|qwen\s*-?3[.\-_]?next/i,
    body: {},
    notes: [
      'non-reasoning model: no thinking flag, no reasoning_effort, and the ' +
        `${THINKING_MIN_TOKENS}-token thinking floor does not apply`,
      'Qwen recommends temp 1.0 / top_p 0.95 / top_k 40 / min_p 0.01; temp 0 is ' +
        'the better default for literal-dense coding work and is reported to ' +
        'avoid the agent-framework looping this model can fall into',
    ],
  },
  {
    name: 'qwen3-moe',
    // The Qwen3 MoE line (35B-A3B and siblings). Matched BEFORE the general
    // qwen3 entry because it needs a different knob, and the general entry's
    // /qwen\s*-?3/ would otherwise claim it.
    //
    // Measured 2026-08-26 (bench/agentic-matrix-2026-08-26): this template
    // does NOT read `reasoning_effort` at all — it is a Qwen3.8 parameter.
    // Sending it leaves thinking at full depth, which costs 10-45x the wall
    // clock at identical scores on mechanical work (64s vs 6.4s on structured
    // extraction, 95s vs 4.7s on a transform) and fails constrained decoding
    // outright: 12288 tokens spent on reasoning with the JSON never closed.
    // The only knob that moves this model is `enable_thinking`.
    match: /a3b|qwen\s*-?3[.\-_]?\d*\s*-?moe/i,
    body: {
      chat_template_kwargs: { enable_thinking: true },
    },
    notes: [
      'MoE: reasoning_effort is ignored by this template — enable_thinking is the only knob',
      'thinking is switched per profile: on for judgment work, off for mechanical work',
    ],
  },
  {
    name: 'qwen3',
    // Qwen3, Qwen3.5, Qwen3.6, Qwen3.8 dense, QwQ — all share the reasoning
    // channel and all read reasoning_effort.
    match: /qwen\s*-?3|qwq/i,
    body: {
      // Thinking ON is the measured-better setting for judgment work: on a
      // planted-defect bench (2026-08-10, 17 known defects) Qwen3.6-35B-A3B with
      // thinking recalled 15/17 against 13/17 for a dense 27B, with zero
      // invented findings. It is only affordable because these models are paired
      // with a terseness template; without one the reply is long, not wrong.
      //
      // The catch that made this table exist in the first place still holds: the
      // budget goes to `reasoning_content` first, so a small `max_tokens` yields
      // an empty `content`. buildBody enforces THINKING_MIN_TOKENS rather than
      // leaving that as a footgun.
      // `reasoning_effort` is NOT a length knob here, and its default is the
      // expensive end. On Qwen3.8 the accepted values are xhigh|medium|low;
      // `high` is silently remapped to xhigh, and **xhigh is the default**. It
      // injects a "think carefully, validate assumptions" instruction, costs
      // roughly 5x the wall clock of medium, and has been measured returning an
      // EMPTY content with finish_reason=stop on a noticeable fraction of calls.
      // `medium` injects nothing at all — it is the model unmodified, not a
      // midpoint — which is why it is the right default rather than a compromise.
      //
      // It must ride INSIDE chat_template_kwargs. Sent the ordinary OpenAI way,
      // as a top-level parameter, llama.cpp accepts the request with HTTP 200
      // and silently ignores it, so a caller who "turned reasoning down" gets
      // the most expensive setting with no error to notice.
      chat_template_kwargs: { enable_thinking: true, reasoning_effort: 'medium' },
    },
    notes: [
      'thinking enabled — measured better on judgment work; needs max_tokens >= ' +
        `${THINKING_MIN_TOKENS} or content comes back empty`,
      'reasoning_effort=medium — the template default is xhigh, which costs ~5x ' +
        'the wall clock and sometimes returns empty content',
    ],
  },
  {
    name: 'llama',
    match: /llama|mllama/i,
    body: {},
    notes: [],
  },
  {
    name: 'mistral',
    match: /mistral|mixtral|magistral|devstral/i,
    body: {},
    params: {
      // Mistral instruct tunes are trained around a lower default; temp 0 is
      // still fine for code, this only shifts the prose end.
      top_p: 0.95,
    },
    notes: [],
  },
  {
    name: 'gemma',
    match: /gemma/i,
    body: {},
    notes: [
      'Gemma has no system role — a system prompt is folded into the first user message',
    ],
    // Gemma's chat template rejects a system turn outright on some builds.
    foldSystemIntoUser: true,
  },
];

const DEFAULT_QUIRK = {
  name: 'default',
  match: null,
  body: {},
  params: {},
  notes: [
    'no quirks entry for this model — using the default profile',
    'if it misbehaves, add a "quirks" block for it in your config and consider contributing it upstream',
  ],
};

module.exports = { REVIEW_FORMAT, CODEGEN_OUTPUT, FINDINGS_SCHEMA, REVIEW_SCHEMA_SUFFIX, PROFILES, DEFAULT_PROFILE, BACKEND_SUPPORT, FIELD_SUPPORT_KEY, THINKING_MIN_TOKENS, QUIRKS, DEFAULT_QUIRK };
