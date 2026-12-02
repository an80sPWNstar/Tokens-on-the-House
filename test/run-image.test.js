'use strict';

// Image input for `lanllm run`: request shape, the /no_think switch on array
// content, and box selection with vision. No server is involved.

const test = require('node:test');
const assert = require('node:assert');

const { buildBody, resolveQuirks } = require('../src/quirks');
const { selectServer } = require('../src/probe');
const { METHODS } = require('../src/thinking');

const PNG = { mime: 'image/png', b64: Buffer.from('png-bytes').toString('base64') };
const JPG = { mime: 'image/jpeg', b64: 'anBnLWJ5dGVz' };

function build(extra = {}) {
  return buildBody({
    prompt: 'What colour is the square?',
    system: null,
    model: 'test-model',
    backend: 'llamacpp',
    profile: 'prose',
    maxTokens: 64,
    quirks: resolveQuirks('test-model', {}),
    ...extra,
  });
}

test('images: user content is a text part, then one image_url part per image, in flag order', () => {
  const { body } = build({ images: [PNG, JPG] });
  const user = body.messages[body.messages.length - 1];
  assert.strictEqual(user.role, 'user');
  assert.deepStrictEqual(user.content, [
    { type: 'text', text: 'What colour is the square?' },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG.b64}` } },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${JPG.b64}` } },
  ]);
});

test('no images: user content stays a plain string and an empty list changes nothing', () => {
  const plain = build();
  const user = plain.body.messages[plain.body.messages.length - 1];
  assert.strictEqual(typeof user.content, 'string');
  assert.strictEqual(user.content, 'What colour is the square?');
  assert.deepStrictEqual(build({ images: [] }).body, plain.body);
});

test('folded system prompt lands in the text part of the image message', () => {
  const quirks = { ...resolveQuirks('test-model', {}), foldSystemIntoUser: true };
  const system = 'SYSTEM RULES MARK';
  const text = build({ system, quirks }).body.messages[0].content;
  assert.ok(text.includes('SYSTEM RULES MARK'));
  assert.ok(text.endsWith('What colour is the square?'));

  const { body } = build({ system, quirks, images: [PNG] });
  assert.strictEqual(body.messages.length, 1);
  assert.strictEqual(body.messages[0].role, 'user');
  assert.strictEqual(body.messages[0].content[0].type, 'text');
  assert.strictEqual(body.messages[0].content[0].text, text);
  assert.strictEqual(body.messages[0].content[1].type, 'image_url');
});

test('/no_think switch goes on the first text part of array content', () => {
  const sw = METHODS.find((m) => m.id === 'prompt_switch');
  assert.ok(sw, 'prompt_switch method exists');
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } };
  const out = sw.apply({
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: [{ type: 'text', text: 'hello' }, image] },
    ],
  });
  assert.deepStrictEqual(out.messages[1].content, [{ type: 'text', text: 'hello /no_think' }, image]);

  const str = sw.apply({ messages: [{ role: 'user', content: 'hello' }] });
  assert.strictEqual(str.messages[0].content, 'hello /no_think');
});

test('selectServer with vision rejects a box without caps.vision and accepts one with it', () => {
  const textOnly = { name: 'text-box', alive: true, caps: { vision: false, contextPerRequest: 8192 } };
  const withVision = { name: 'vision-box', alive: true, caps: { vision: true, contextPerRequest: 8192 } };

  const none = selectServer([textOnly], { tokens: 100, vision: true });
  assert.strictEqual(none.chosen, null);
  assert.deepStrictEqual(
    none.rejected.map((r) => [r.name, r.reason]),
    [['text-box', 'no vision on this server process']]
  );

  const picked = selectServer([textOnly, withVision], { tokens: 100, vision: true });
  assert.strictEqual(picked.chosen.name, 'vision-box');

  // Without vision required, the text-only box is still eligible.
  assert.ok(selectServer([textOnly], { tokens: 100 }).chosen);
});
