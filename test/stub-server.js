'use strict';

const http = require('http');

/**
 * A configurable stand-in for a local LLM server.
 *
 * Real boxes are the gate for this project, but they are cooperative: they do
 * not return 400 on an unknown sampler, hand back an empty reply with a full
 * reasoning channel, or answer HTML on the completions path. Those are exactly
 * the paths that break in someone else's house, so they get a stub.
 */

function startStub(behaviour = {}) {
  const state = { requests: [] };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = { __unparseable: raw };
      }
      state.requests.push({ path: req.url, method: req.method, body, headers: req.headers });

      const send = (status, payload, contentType = 'application/json') => {
        const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
        res.writeHead(status, { 'Content-Type': contentType });
        res.end(text);
      };

      // --- capability endpoints -------------------------------------------
      if (req.url === '/props') {
        if (behaviour.backend && behaviour.backend !== 'llamacpp') return send(404, { error: 'no' });
        return send(200, {
          default_generation_settings: { n_ctx: behaviour.nCtx ?? 8192 },
          total_slots: behaviour.slots ?? 2,
          model_alias: behaviour.model ?? 'Qwen3.6-27B-Q8_0.gguf',
          modalities: { vision: behaviour.vision === true },
        });
      }
      if (req.url === '/slots') {
        const slots = Array.from({ length: behaviour.slots ?? 2 }, (_, i) => ({
          id: i,
          is_processing: i < (behaviour.busy ?? 0),
          ...(behaviour.slotNctx !== undefined ? { n_ctx: behaviour.slotNctx } : {}),
        }));
        return send(200, slots);
      }
      if (req.url === '/tokenize') {
        const content = body?.content || '';
        // One token per whitespace-run. Deterministic and close enough for a
        // fit check; the point is that the count comes from the server.
        const n = content.trim() ? content.trim().split(/\s+/).length : 0;
        return send(200, { tokens: new Array(n).fill(0) });
      }
      if (req.url === '/v1/models') {
        return send(200, { data: [{ id: behaviour.model ?? 'stub-model' }] });
      }

      // --- the completions path -------------------------------------------
      if (req.url === '/v1/chat/completions') {
        const attempt = state.requests.filter((r) => r.path === '/v1/chat/completions').length;
        const scripted = behaviour.completions?.(body, attempt);
        if (scripted) return send(scripted.status, scripted.payload, scripted.contentType);

        return send(200, {
          choices: [{ message: { content: 'stub answer' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 11, completion_tokens: 2, total_tokens: 13 },
        });
      }

      return send(404, { error: 'not found' });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        requests: state.requests,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

module.exports = { startStub };
