'use strict';

const { request, tryGet, HttpError } = require('./http');

/**
 * Backend detection and capability normalization.
 *
 * Every backend here speaks POST /v1/chat/completions. They agree on nothing
 * else, so each one gets its own caps reader and everything is normalized into
 * a single shape before the rest of lanllm sees it.
 *
 * Normalized caps:
 *   backend            string    which reader produced this
 *   model              string    model identifier to send in requests
 *   contextPerRequest  number    tokens ONE request may use (not the pool)
 *   contextPooled      number    total across slots, when meaningful
 *   slots              number    concurrent requests the server will serve
 *   vision             boolean   will this server accept an image right now
 *   confidence         string    'reported' | 'derived' | 'unknown'
 *   notes              string[]  anything the user should know
 */

const UNKNOWN_CAPS = {
  backend: 'openai-compatible',
  model: null,
  contextPerRequest: null,
  contextPooled: null,
  slots: null,
  vision: false,
  confidence: 'unknown',
  notes: [],
};

/* ------------------------------------------------------------------ *
 * Detection
 * ------------------------------------------------------------------ */

/**
 * Probe distinguishing endpoints in order of specificity.
 *
 * LM Studio and vLLM both answer /v1/models and little else, so they are
 * separated by their own private endpoints (/api/v0/models, /version). When
 * that fails the result is 'openai-compatible', never a guess — a wrong
 * backend label produces wrong context maths, which is worse than no label.
 */
/**
 * Is anything answering at all, and is it speaking HTTP?
 *
 * Kept separate from endpoint detection so the three failures stay
 * distinguishable: nothing listening, host unreachable, and "a web server is
 * here but it is not an LLM" need three different fixes from the user. Folding
 * them into one "not an LLM server?" message is how a typo'd port turns into
 * ten minutes of confusion.
 */
async function checkReachable(url, o) {
  try {
    await request(url, o);
    return true;
  } catch (err) {
    // An HTTP status — even 404 — proves something is listening and speaking
    // HTTP. That is reachable; the path just was not there.
    if (err instanceof HttpError && err.status != null) return true;
    throw err;
  }
}

async function detectBackend(url, opts = {}) {
  const o = { timeoutMs: opts.timeoutMs ?? 4000, apiKey: opts.apiKey ?? null };

  await checkReachable(url, o);

  const props = await tryGet(`${url}/props`, o);
  if (props?.json?.default_generation_settings) return 'llamacpp';

  const tags = await tryGet(`${url}/api/tags`, o);
  if (tags?.json?.models) return 'ollama';

  const lms = await tryGet(`${url}/api/v0/models`, o);
  if (lms?.json) return 'lmstudio';

  const info = await tryGet(`${url}/info`, o);
  if (info?.json?.model_id) return 'tgi';

  const version = await tryGet(`${url}/version`, o);
  if (version?.json?.version) return 'vllm';

  const models = await tryGet(`${url}/v1/models`, o);
  if (models?.json?.data) return 'openai-compatible';

  // llama.cpp answers 503 on every endpoint until the weights are resident.
  // That is LOADING, not "no LLM API": say so, or a loading box reads as down.
  try {
    await request(`${url}/health`, o);
  } catch (err) {
    if (err instanceof HttpError && err.status === 503) {
      throw new HttpError('LOADING: HTTP 503, model not resident yet; wait and re-probe once, it is not down', { status: 503, body: err.body });
    }
  }

  return null; // nothing recognizable answered
}

/* ------------------------------------------------------------------ *
 * Per-backend capability readers
 * ------------------------------------------------------------------ */

async function capsLlamaCpp(url, o) {
  const { json: props } = await request(`${url}/props`, o);
  const notes = [];

  const slots = props?.total_slots ?? 1;
  const propsCtx = props?.default_generation_settings?.n_ctx ?? null;
  let pooled, perRequest;

  // /slots n_ctx is authoritative; division is a fallback for builds that do not report it.
  // (2026-11-29: build b11671 reports the PER-SLOT size in /props too; dividing it halved
  // tesla's 256k slots to a claimed 128k.)
  try {
    const { json: slotData } = await request(`${url}/slots`, o);
    if (Array.isArray(slotData) && slotData[0]?.n_ctx > 0) {
      perRequest = slotData[0].n_ctx;
      pooled = perRequest * slots;
      notes.push(`per-slot context ${perRequest} read from /slots (${slots} slots)`);
    } else {
      throw 0;
    }
  } catch {
    pooled = propsCtx;
    perRequest = pooled != null && slots > 0 ? Math.floor(pooled / slots) : pooled;
    if (slots > 1) {
      notes.push(
        `context is pooled: ${pooled} across ${slots} slots = ${perRequest} per request (no per-slot n_ctx from /slots; assuming /props is the total)`
      );
    }
  }

  // Vision is a property of THIS PROCESS, not the model or the machine. A
  // server started without --mmproj serves the same model text-only.
  const vision = props?.modalities?.vision === true;
  if (!vision) {
    notes.push('no projector loaded — server is text-only until restarted with --mmproj');
  }

  // Some builds disable thinking at the server level. Worth surfacing: it
  // changes whether omitting the flag is safe.
  const kwargs = props?.chat_template_kwargs;
  if (kwargs && kwargs.enable_thinking === false) {
    notes.push('server sets enable_thinking:false by default');
  }

  return {
    backend: 'llamacpp',
    model: props?.model_alias || props?.model_path || null,
    modelPath: props?.model_path || null,
    contextPerRequest: perRequest,
    contextPooled: pooled,
    slots,
    vision,
    confidence: 'reported',
    notes,
  };
}

async function capsOllama(url, o) {
  const { json: tags } = await request(`${url}/api/tags`, o);
  const first = tags?.models?.[0];
  const notes = [];

  let contextPerRequest = null;
  let vision = false;

  if (first?.name) {
    const show = await tryGet(`${url}/api/show`, {
      ...o,
      method: 'POST',
      body: { name: first.name },
    });
    const info = show?.json?.model_info || {};
    // Key is architecture-prefixed, e.g. "llama.context_length".
    const ctxKey = Object.keys(info).find((k) => k.endsWith('.context_length'));
    if (ctxKey) contextPerRequest = info[ctxKey];

    const families = show?.json?.details?.families || [];
    const caps = show?.json?.capabilities || [];
    vision = families.includes('clip') || families.includes('mllama') || caps.includes('vision');
  }

  if (tags?.models?.length > 1) {
    notes.push(`${tags.models.length} models available; caps read from "${first.name}"`);
  }
  // Ollama loads on demand and queues internally. There is no slot count to
  // read, so concurrency is unknown rather than assumed to be 1.
  notes.push('queues internally; no slot count exposed');

  return {
    backend: 'ollama',
    model: first?.name || null,
    contextPerRequest,
    contextPooled: null,
    slots: null,
    vision,
    confidence: contextPerRequest ? 'reported' : 'unknown',
    notes,
  };
}

async function capsLmStudio(url, o) {
  const res = await tryGet(`${url}/api/v0/models`, o);
  const list = res?.json?.data || [];
  const loaded = list.find((m) => m.state === 'loaded') || list[0];

  const notes = [];
  if (loaded && loaded.state && loaded.state !== 'loaded') {
    notes.push(`model "${loaded.id}" is not loaded yet; first request will pay load time`);
  }

  return {
    backend: 'lmstudio',
    model: loaded?.id || null,
    contextPerRequest: loaded?.max_context_length ?? null,
    contextPooled: null,
    slots: null,
    vision: loaded?.type === 'vlm',
    confidence: loaded?.max_context_length ? 'reported' : 'unknown',
    notes,
  };
}

async function capsVllm(url, o) {
  const { json } = await request(`${url}/v1/models`, o);
  const first = json?.data?.[0];
  return {
    backend: 'vllm',
    model: first?.id || null,
    contextPerRequest: first?.max_model_len ?? null,
    contextPooled: null,
    slots: null,
    vision: false, // not advertised; treat as unknown-and-off rather than guess
    confidence: first?.max_model_len ? 'reported' : 'unknown',
    notes: ['vision capability is not advertised by vLLM; assumed off'],
  };
}

async function capsTgi(url, o) {
  const { json } = await request(`${url}/info`, o);
  return {
    backend: 'tgi',
    model: json?.model_id || null,
    contextPerRequest: json?.max_input_tokens ?? json?.max_input_length ?? null,
    contextPooled: json?.max_total_tokens ?? null,
    slots: json?.max_concurrent_requests ?? null,
    vision: false,
    confidence: json?.max_input_tokens || json?.max_input_length ? 'reported' : 'unknown',
    notes: [],
  };
}

async function capsGeneric(url, o) {
  const res = await tryGet(`${url}/v1/models`, o);
  const first = res?.json?.data?.[0];
  return {
    ...UNKNOWN_CAPS,
    model: first?.id || null,
    notes: [
      'unrecognized backend — context size and concurrency unknown',
      'set "backend" on this server in config if you know what it is',
    ],
  };
}

const CAPS_READERS = {
  llamacpp: capsLlamaCpp,
  ollama: capsOllama,
  lmstudio: capsLmStudio,
  vllm: capsVllm,
  tgi: capsTgi,
  'openai-compatible': capsGeneric,
};

async function readCaps(url, backend, opts = {}) {
  const reader = CAPS_READERS[backend] || capsGeneric;
  const o = { timeoutMs: opts.timeoutMs ?? 4000, apiKey: opts.apiKey ?? null };
  return reader(url, o);
}

/* ------------------------------------------------------------------ *
 * Load
 * ------------------------------------------------------------------ */

/**
 * Live load. Read fresh every time — unlike caps, this is worthless cached.
 *
 * "Free slot" is a llama.cpp concept. Ollama and TGI queue internally and
 * expose no slot count at all, so load is a generic score with observed
 * latency as the universal fallback.
 *
 *   busy       number|null  requests currently being served
 *   capacity   number|null  how many can be served at once
 *   score      number       0 = idle, 1 = saturated; used for ranking
 */
async function readLoad(url, backend, caps, opts = {}) {
  const o = { timeoutMs: opts.timeoutMs ?? 4000, apiKey: opts.apiKey ?? null };

  if (backend === 'llamacpp') {
    const slots = await tryGet(`${url}/slots`, o);
    if (Array.isArray(slots?.json)) {
      const capacity = slots.json.length;
      const busy = slots.json.filter((s) => s.is_processing).length;
      return { busy, capacity, score: capacity ? busy / capacity : 0, source: 'slots' };
    }
    // /slots can be disabled at launch; fall through to latency.
  }

  if (backend === 'vllm') {
    const metrics = await tryGet(`${url}/metrics`, o);
    if (metrics?.text) {
      const running = /^vllm:num_requests_running.*?\s([\d.]+)$/m.exec(metrics.text);
      const waiting = /^vllm:num_requests_waiting.*?\s([\d.]+)$/m.exec(metrics.text);
      if (running) {
        const busy = Number(running[1]) + (waiting ? Number(waiting[1]) : 0);
        return { busy, capacity: null, score: Math.min(busy / 4, 1), source: 'metrics' };
      }
    }
  }

  // Universal fallback: how long did the cheapest endpoint take to answer.
  // A loaded server is slow to respond even when it will not say why.
  const probe = await tryGet(`${url}/v1/models`, o);
  const latencyMs = probe?.latencyMs ?? null;
  return {
    busy: null,
    capacity: caps?.slots ?? null,
    // 250ms of latency maps to roughly "half loaded"; crude but it orders
    // servers correctly, which is all ranking needs.
    score: latencyMs == null ? 0.5 : Math.min(latencyMs / 500, 1),
    latencyMs,
    source: 'latency',
  };
}

module.exports = { detectBackend, readCaps, readLoad, UNKNOWN_CAPS };
