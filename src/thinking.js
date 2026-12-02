'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { HttpError } = require('./http');

/**
 * Thinking control detection for reasoning models.
 *
 * Some servers (LM Studio, vLLM) accept multiple methods to turn off thinking.
 * Others ignore all of them. We detect which method works (if any) and cache
 * the result keyed by url+model, so a delegation with that model on that server
 * applies the right control without another round-trip.
 */

/**
 * Methods to turn off reasoning, tried in order.
 * Each must return a NEW body object (pure, no mutations).
 */
const METHODS = [
  {
    id: 'template_kwargs',
    describe: 'chat_template_kwargs with enable_thinking: false',
    apply(body) {
      const kw = body.chat_template_kwargs || {};
      const { reasoning_effort: _unused, ...rest } = kw;
      return {
        ...body,
        chat_template_kwargs: { ...rest, enable_thinking: false },
      };
    },
  },
  {
    id: 'reasoning_effort',
    describe: 'top-level reasoning_effort: "none"',
    apply(body) {
      return { ...body, reasoning_effort: 'none' };
    },
  },
  {
    id: 'reasoning_object',
    describe: 'top-level reasoning: { effort: "none" }',
    apply(body) {
      return { ...body, reasoning: { effort: 'none' } };
    },
  },
  {
    id: 'prompt_switch',
    describe: 'append " /no_think" to the last user message',
    apply(body) {
      const msgs = body.messages || [];
      if (!msgs.length) return body;
      const last = msgs[msgs.length - 1];
      if (last.role !== 'user') return body;
      // Array content (text plus image parts): the switch goes on the first text part.
      const textAt = Array.isArray(last.content) ? last.content.findIndex((p) => p && p.type === 'text') : -1;
      let content;
      if (typeof last.content === 'string') {
        content = last.content + ' /no_think';
      } else if (textAt >= 0) {
        content = last.content.map((p, j) => (j === textAt ? { ...p, text: p.text + ' /no_think' } : p));
      } else {
        return body;
      }
      const newMsgs = [...msgs];
      newMsgs[newMsgs.length - 1] = { ...last, content };
      return { ...body, messages: newMsgs };
    },
  },
];

/**
 * Extract reasoning token count from a response.
 * Multiple paths for different response shapes.
 */
function reasoningTokens(json) {
  // Preferred path: structured usage
  const n = json?.usage?.completion_tokens_details?.reasoning_tokens;
  if (typeof n === 'number') return n;

  // Fallback: count reasoning_content characters
  const reasoning = json?.choices?.[0]?.message?.reasoning_content ||
                    json?.choices?.[0]?.message?.reasoning ||
                    '';
  if (typeof reasoning === 'string' && reasoning.length > 0) {
    return Math.ceil(reasoning.length / 4);
  }

  return 0;
}

const PROBE_PROMPT = 'Is 1009 a prime number? Think it through, then answer yes or no.';

/**
 * Detect which (if any) thinking-control method works on this server+model.
 * Returns { state, baseline, reduced?, method?, tried?, model, backend, at }
 * where state is 'none', 'controllable', or 'uncontrollable'.
 *
 * Throws on transport/HTTP level errors (caller decides what to do).
 */
async function detectThinkingControl({ url, model, backend, request, timeoutMs = 4000 }) {
  const baseline = {
    model,
    backend,
    at: Date.now(),
  };

  // Baseline request with no control method applied
  const baselineBody = {
    model,
    messages: [{ role: 'user', content: PROBE_PROMPT }],
    max_tokens: 2048,
    temperature: 0,
    stream: false,
  };

  let baselineRes;
  try {
    baselineRes = await request(`${url}/v1/chat/completions`, {
      method: 'POST',
      body: baselineBody,
      timeoutMs,
    });
  } catch (err) {
    throw err;
  }

  const baselineJson = baselineRes.json || JSON.parse(baselineRes.text);
  const baselineReasoning = reasoningTokens(baselineJson);

  // Not a thinking model, or thinking already off server-side
  if (baselineReasoning < 20) {
    return {
      state: 'none',
      baseline: baselineReasoning,
      model,
      backend,
      at: Date.now(),
    };
  }

  const tried = [];
  const baselineReduced = baselineReasoning;

  // Try each method
  for (const method of METHODS) {
    let testBody;
    try {
      testBody = method.apply(baselineBody);
    } catch {
      tried.push({ id: method.id, result: 'error' });
      continue;
    }

    let testRes;
    try {
      testRes = await request(`${url}/v1/chat/completions`, {
        method: 'POST',
        body: testBody,
        timeoutMs,
      });
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
        tried.push({ id: method.id, result: 'rejected', status: err.status });
        continue;
      }
      throw err;
    }

    const testJson = testRes.json || JSON.parse(testRes.text);
    const testReasoning = reasoningTokens(testJson);

    // Check if this method reduced reasoning by 75% or more
    const reductionRatio = testReasoning / baselineReduced;
    if (reductionRatio <= 0.25) {
      return {
        state: 'controllable',
        method: method.id,
        baseline: baselineReduced,
        reduced: testReasoning,
        tried,
        model,
        backend,
        at: Date.now(),
      };
    }

    tried.push({ id: method.id, result: 'ignored', reasoning: testReasoning });
  }

  // None worked
  return {
    state: 'uncontrollable',
    baseline: baselineReduced,
    tried,
    model,
    backend,
    at: Date.now(),
  };
}

/**
 * Cache file path for thinking control detection results.
 * Keyed by url|model to handle model swaps on the same server.
 */
function getThinkingCachePath() {
  return path.join(os.homedir(), '.lanllm', 'thinking-cache.json');
}

/**
 * Read thinking control cache from disk.
 */
function readThinkingCache() {
  try {
    return JSON.parse(fs.readFileSync(getThinkingCachePath(), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Get cached thinking control result for a url+model pair.
 */
function getCachedThinking(url, model) {
  const cache = readThinkingCache();
  if (!cache) return null;
  const key = `${url}|${model}`;
  return cache[key] || null;
}

/**
 * Save a thinking control result to cache.
 * Uses atomic write (tmp + rename) like writeProbeCache.
 */
function saveThinking(url, model, result) {
  const cache = readThinkingCache() || {};
  const key = `${url}|${model}`;
  cache[key] = result;

  const cachePath = getThinkingCachePath();
  fs.mkdirSync(path.dirname(cachePath), { recursive: true });
  const tmp = `${cachePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2) + '\n');
  fs.renameSync(tmp, cachePath);

  return result;
}

/**
 * Resolve thinking control, detecting if needed and caching the result.
 * Backends that support chat_template_kwargs assume it works (no request).
 * Returns { state, method?, assumed?, baseline?, reduced?, tried?, model, backend, at }
 * or null if detection fails (never throws, never fails a delegation).
 */
async function resolveThinkingControl({
  url,
  model,
  backend,
  request,
  timeoutMs = 4000,
  fresh = false,
}) {
  // Import at call time to avoid circular dependency
  const { backendSupports } = require('./quirks');

  // Fast path: backend supports template_kwargs natively
  if (backendSupports(backend, 'chat_template_kwargs') && !fresh) {
    return {
      state: 'controllable',
      method: 'template_kwargs',
      assumed: true,
      model,
      backend,
      at: Date.now(),
    };
  }

  // Check cache first (unless fresh requested)
  if (!fresh) {
    const cached = getCachedThinking(url, model);
    if (cached) return cached;
  }

  // Detect
  let result;
  try {
    result = await detectThinkingControl({ url, model, backend, request, timeoutMs });
  } catch (err) {
    // Detection failed — return null, never throw
    return null;
  }

  // Save to cache
  saveThinking(url, model, result);
  return result;
}

/**
 * Apply a thinking-off control method to a body, if control says we should.
 * Returns a new body object (never mutates input).
 */
function applyThinkingOff(body, control) {
  if (!control || control.state !== 'controllable' || !control.method) {
    return body;
  }

  const method = METHODS.find((m) => m.id === control.method);
  if (!method) return body;

  return method.apply(body);
}

/**
 * The error text for a server whose thinking cannot be switched off. One copy,
 * because delegate and the code loop must say the same thing.
 */
function uncontrollableMessage(thinkingControl, { lmStudioHint = false } = {}) {
  if (thinkingControl?.state === 'none') {
    return "the model spent the whole budget without an answer and this server reports no controllable thinking; check the server's own reasoning/thinking setting, or raise the budget";
  }
  const tried = (thinkingControl?.tried || []).map((t) => t.id).join(', ');
  const where = lmStudioHint ? "the server's own settings (LM Studio: the model's settings)" : "the server's own settings";
  return `this server ignores every thinking control lanllm can send (tried: ${tried}), and the model spends the whole budget reasoning. Turn thinking off in ${where}, or route this task to a box whose thinking can be controlled.`;
}

module.exports = {
  METHODS,
  reasoningTokens,
  detectThinkingControl,
  readThinkingCache,
  getCachedThinking,
  saveThinking,
  getThinkingCachePath,
  resolveThinkingControl,
  applyThinkingOff,
  uncontrollableMessage,
  PROBE_PROMPT,
};
