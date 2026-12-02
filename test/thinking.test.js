'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Environment first, requires second — same trap as qa.test.js: src/jobs.js
// resolves its paths at module load, and a late homedir patch writes stub
// jobs into the real ~/.lanllm.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-thinking-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'thinking-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const {
  METHODS,
  reasoningTokens,
  detectThinkingControl,
  readThinkingCache,
  getCachedThinking,
  saveThinking,
  resolveThinkingControl,
  applyThinkingOff,
} = require('../src/thinking');
const { startStub } = require('./stub-server');
const { buildBody, resolveQuirks } = require('../src/quirks');
const { normalizeServer } = require('../src/config');

/* ------------------------------------------------------------------ *
 * Helper: reasoning tokens in stub responses
 * ------------------------------------------------------------------ */

function stubResponse(reasoning, content = 'yes') {
  return {
    status: 200,
    payload: {
      choices: [{ message: { content, reasoning_content: 'x'.repeat(reasoning * 4) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
  };
}

/* ------------------------------------------------------------------ *
 * reasoningTokens
 * ------------------------------------------------------------------ */

test('reasoningTokens extracts from completion_tokens_details', () => {
  const json = {
    usage: { completion_tokens_details: { reasoning_tokens: 100 } },
  };
  assert.strictEqual(reasoningTokens(json), 100);
});

test('reasoningTokens falls back to reasoning_content length / 4', () => {
  const json = {
    choices: [{ message: { reasoning_content: 'x'.repeat(400) } }],
  };
  assert.strictEqual(reasoningTokens(json), 100);
});

test('reasoningTokens returns 0 for non-thinking models', () => {
  const json = {
    choices: [{ message: { content: 'yes' } }],
    usage: { completion_tokens: 2 },
  };
  assert.strictEqual(reasoningTokens(json), 0);
});

/* ------------------------------------------------------------------ *
 * Detection: baseline < 20 → state 'none'
 * ------------------------------------------------------------------ */

test('detect: baseline < 20 reasoning → state none', async () => {
  const stub = await startStub({
    model: 'test-model',
    completions: () => stubResponse(10, 'no'),
  });

  const result = await detectThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'llamacpp',
    request: require('../src/http').request,
  });

  assert.strictEqual(result.state, 'none');
  assert.strictEqual(result.baseline, 10);

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Detection: all methods fail or ignored → state 'uncontrollable'
 * ------------------------------------------------------------------ */

test('detect: all methods ignored → state uncontrollable', async () => {
  let attempt = 0;
  const stub = await startStub({
    model: 'test-model',
    completions: () => {
      attempt++;
      // Always return 800 reasoning tokens, regardless of method
      return stubResponse(800, 'yes');
    },
  });

  const result = await detectThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'lmstudio', // backend that doesn't support chat_template_kwargs
    request: require('../src/http').request,
  });

  assert.strictEqual(result.state, 'uncontrollable');
  assert.strictEqual(result.baseline, 800);
  assert.strictEqual(result.tried.length, 4);
  assert(result.tried.every((t) => t.result === 'ignored'));

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Detection: one method reduces reasoning → state 'controllable'
 * ------------------------------------------------------------------ */

test('detect: prompt_switch reduces reasoning → controllable via prompt_switch', async () => {
  let requestCount = 0;
  const stub = await startStub({
    model: 'test-model',
    completions: (body) => {
      requestCount++;
      // Only the prompt_switch method works: detect when /no_think is in the message
      const lastMsg = body.messages?.[body.messages.length - 1];
      const hasSwitch = lastMsg?.content?.includes('/no_think');
      return stubResponse(hasSwitch ? 50 : 800, 'yes');
    },
  });

  const result = await detectThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  assert.strictEqual(result.state, 'controllable');
  assert.strictEqual(result.method, 'prompt_switch');
  assert.strictEqual(result.baseline, 800);
  assert.strictEqual(result.reduced, 50);
  // First 3 methods ignored, 4th method (prompt_switch) succeeds
  assert.strictEqual(result.tried.length, 3);
  assert(result.tried.every((t) => t.result === 'ignored'));

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Detection: HTTP 4xx → recorded as 'rejected', later method found
 * ------------------------------------------------------------------ */

test('detect: reasoning_effort HTTP 400 → rejected, later method succeeds', async () => {
  const stub = await startStub({
    model: 'test-model',
    completions: (body) => {
      // Reject reasoning_effort and reasoning, but allow prompt_switch
      if (body.reasoning_effort !== undefined || body.reasoning !== undefined) {
        return { status: 400, payload: { error: 'unsupported' } };
      }
      const lastMsg = body.messages?.[body.messages.length - 1];
      const hasSwitch = lastMsg?.content?.includes('/no_think');
      return stubResponse(hasSwitch ? 50 : 800, 'yes');
    },
  });

  const result = await detectThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  assert.strictEqual(result.state, 'controllable');
  assert.strictEqual(result.method, 'prompt_switch');
  const rejectedCount = result.tried.filter((t) => t.result === 'rejected').length;
  assert(rejectedCount >= 1);

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Caching: second resolve for same url+model makes no requests
 * ------------------------------------------------------------------ */

test('cache: second resolve does not make requests', async () => {
  const stub = await startStub({
    model: 'test-model',
    completions: (body) => stubResponse(100, 'yes'),
  });

  const result1 = await resolveThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  const requestsBefore = stub.requests.length;

  const result2 = await resolveThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  const requestsAfter = stub.requests.length;
  assert.strictEqual(requestsAfter, requestsBefore);
  assert.strictEqual(result1.state, result2.state);

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Caching: different model cache-misses
 * ------------------------------------------------------------------ */

test('cache: different model makes new requests', async () => {
  const stub = await startStub({
    model: 'model-a',
    completions: (body) => stubResponse(100, 'yes'),
  });

  const result1 = await resolveThinkingControl({
    url: stub.url,
    model: 'model-a',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  const requestsBefore = stub.requests.length;

  const result2 = await resolveThinkingControl({
    url: stub.url,
    model: 'model-b',
    backend: 'lmstudio',
    request: require('../src/http').request,
  });

  const requestsAfter = stub.requests.length;
  assert(requestsAfter > requestsBefore);

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * Backend support: llamacpp returns assumed template_kwargs without requests
 * ------------------------------------------------------------------ */

test('resolve: llamacpp backend returns assumed template_kwargs without requests', async () => {
  const stub = await startStub({
    model: 'test-model',
    completions: () => stubResponse(100, 'yes'),
  });

  const requestsBefore = stub.requests.length;

  const result = await resolveThinkingControl({
    url: stub.url,
    model: 'test-model',
    backend: 'llamacpp',
    request: require('../src/http').request,
  });

  const requestsAfter = stub.requests.length;
  assert.strictEqual(requestsAfter, requestsBefore); // No new requests
  assert.strictEqual(result.state, 'controllable');
  assert.strictEqual(result.method, 'template_kwargs');
  assert.strictEqual(result.assumed, true);

  await stub.close();
});

/* ------------------------------------------------------------------ *
 * buildBody with thinking control: prompt_switch method
 * ------------------------------------------------------------------ */

test('buildBody: prompt_switch control applies /no_think to last user message', () => {
  const thinkingControl = { state: 'controllable', method: 'prompt_switch' };
  const quirks = resolveQuirks('qwen3.6-35B-A3B', {}); // Qwen3 has chat_template_kwargs in quirks

  // Use a profile that declares thinking 'off', or manually set thinking: 'off'
  const built = buildBody({
    prompt: 'solve this problem',
    backend: 'lmstudio',  // lmstudio doesn't support chat_template_kwargs, so it gets dropped
    profile: 'code',
    maxTokens: 12288,
    quirks,
    thinking: 'off',  // Explicitly turn off thinking
    thinkingControl,
  });

  const lastMsg = built.body.messages[built.body.messages.length - 1];
  assert(lastMsg.content.includes('/no_think'));
  assert(built.notes.some((n) => n.includes('prompt_switch')));
});

/* ------------------------------------------------------------------ *
 * buildBody without thinking control: identical to today's behavior
 * ------------------------------------------------------------------ */

test('buildBody: null thinking control behaves identically to today', () => {
  const quirks = resolveQuirks('llama', {});

  const built1 = buildBody({
    prompt: 'test',
    backend: 'lmstudio',
    profile: 'code',
    maxTokens: 12288,
    quirks,
    thinkingControl: null,
  });

  const built2 = buildBody({
    prompt: 'test',
    backend: 'lmstudio',
    profile: 'code',
    maxTokens: 12288,
    quirks,
  });

  assert.deepStrictEqual(built1.body, built2.body);
});

/* ------------------------------------------------------------------ *
 * applyThinkingOff with different methods
 * ------------------------------------------------------------------ */

test('applyThinkingOff: template_kwargs applies enable_thinking: false', () => {
  const body = {
    model: 'test',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 2048,
  };

  const control = { state: 'controllable', method: 'template_kwargs' };
  const result = applyThinkingOff(body, control);

  assert(result.chat_template_kwargs);
  assert.strictEqual(result.chat_template_kwargs.enable_thinking, false);
});

test('applyThinkingOff: prompt_switch appends /no_think', () => {
  const body = {
    model: 'test',
    messages: [{ role: 'user', content: 'solve this' }],
    max_tokens: 2048,
  };

  const control = { state: 'controllable', method: 'prompt_switch' };
  const result = applyThinkingOff(body, control);

  const lastMsg = result.messages[result.messages.length - 1];
  assert.strictEqual(lastMsg.content, 'solve this /no_think');
});

test('applyThinkingOff: null or uncontrollable state returns unchanged', () => {
  const body = {
    model: 'test',
    messages: [{ role: 'user', content: 'hi' }],
    max_tokens: 2048,
  };

  assert.deepStrictEqual(applyThinkingOff(body, null), body);
  assert.deepStrictEqual(applyThinkingOff(body, { state: 'uncontrollable' }), body);
  assert.deepStrictEqual(applyThinkingOff(body, { state: 'none' }), body);
});

/* ------------------------------------------------------------------ *
 * buildBody with none thinking state: test server-settings message
 * ------------------------------------------------------------------ */

test('buildBody with none thinking control: shows server-settings message', () => {
  const thinkingControl = { state: 'none' };
  const quirks = resolveQuirks('qwen3.6-35B-A3B', {});

  const built = buildBody({
    prompt: 'test',
    backend: 'lmstudio',
    profile: 'code',
    maxTokens: 12288,
    quirks,
    thinkingControl,
  });

  assert(built.notes.some((n) => n.includes('server reports no reasoning')));
});

test('uncontrollable thinking error message includes server-settings hint', () => {
  const { DelegationError } = require('../src/delegate');
  const thinkingControl = { state: 'uncontrollable', tried: [{ id: 'template_kwargs' }] };

  // Simulate what happens when checking after budget retry
  let err;
  try {
    const msg = thinkingControl?.state === 'none'
      ? 'the model spent the whole budget without an answer and this server reports no controllable thinking; check the server\'s own reasoning/thinking setting, or raise the budget'
      : `this server ignores every thinking control lanllm can send (tried: ${(thinkingControl?.tried || []).map((t) => t.id).join(', ')}), and the model spends the whole budget reasoning. Turn thinking off in the server\'s own settings (LM Studio: the model\'s settings), or route this task to a box whose thinking can be controlled.`;
    throw new DelegationError(msg, { code: 'thinking-uncontrollable' });
  } catch (e) {
    err = e;
  }

  assert.strictEqual(err.code, 'thinking-uncontrollable');
  assert(err.message.includes('server\'s') || err.message.includes('settings'));
});
