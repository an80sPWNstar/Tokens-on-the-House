'use strict';

/**
 * Minimal HTTP client on node:http. Node core only, no dependencies.
 *
 * Every call is bounded by one explicit deadline, because the whole point of a
 * probe is that an unreachable box fails fast instead of hanging a turn.
 *
 * This used to use global `fetch` and could not. undici enforces its own
 * `headersTimeout` of 300s that no AbortController overrides, and a
 * non-streamed generation sends no headers until the whole answer is ready —
 * so every delegation longer than five minutes died at 305s with the useless
 * message "fetch failed". On boxes that decode at 12 tok/s that is a routine
 * length of job, not an edge case. Measured 2026-07-29: two attempts, 305.8s
 * each, on a review that the server was still happily generating.
 *
 * node:http applies no timeout of its own, so the only deadline is the one
 * asked for here.
 */

const http = require('http');
const https = require('https');

class HttpError extends Error {
  constructor(message, { status = null, body = null, cause = null } = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
    this.cause = cause;
  }
}

function describeNetworkError(err) {
  const code = err?.cause?.code || err?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return 'connection refused (nothing listening on that port)';
    case 'EHOSTUNREACH':
      return 'host unreachable (wrong address, or the box is off)';
    case 'ENOTFOUND':
      return 'hostname does not resolve';
    case 'ETIMEDOUT':
      return 'connection timed out';
    case 'ECONNRESET':
      return 'connection reset by the server';
    case 'CERT_HAS_EXPIRED':
      return 'TLS certificate has expired';
    default:
      return err?.message || String(err);
  }
}

function request(url, { method = 'GET', body = null, headers = {}, timeoutMs = 4000, apiKey = null } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = new URL(url);
    } catch (err) {
      reject(new HttpError(`unparseable url: ${url}`, { cause: err }));
      return;
    }

    // Serialized here, in node. Never a shell heredoc — heredoc JSON mangling
    // of quotes and escapes is the original bug this project exists to stop.
    const payload = body == null ? null : Buffer.from(JSON.stringify(body));

    const finalHeaders = { ...headers };
    if (payload) {
      finalHeaders['Content-Type'] = 'application/json';
      finalHeaders['Content-Length'] = payload.length;
    }
    if (apiKey) finalHeaders['Authorization'] = `Bearer ${apiKey}`;

    const lib = target.protocol === 'https:' ? https : http;
    const started = Date.now();
    let settled = false;
    let timedOut = false;

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers: finalHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));

        // The response stream needs its own error handling, and this is not a
        // formality. If the connection drops after the headers arrive — or the
        // deadline destroys the request while the body is still streaming —
        // `end` never fires. Without this the promise hangs forever, and an
        // unhandled 'error' event on a stream is an uncaught exception.
        // Reproduced 2026-07-29: a server that sent headers then destroyed the
        // socket hung the CLI indefinitely, straight through its own timeout.
        const failStream = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (timedOut) {
            reject(new HttpError(`timed out after ${timeoutMs}ms: ${url}`, { cause: err }));
            return;
          }
          reject(
            new HttpError(`connection dropped mid-response: ${describeNetworkError(err)}`, { cause: err })
          );
        };
        res.on('error', failStream);
        res.on('aborted', () => failStream(new Error('server closed the connection early')));

        res.on('end', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);

          const text = Buffer.concat(chunks).toString('utf8');
          const latencyMs = Date.now() - started;

          let json = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null; // non-JSON is a legitimate answer from some endpoints
            }
          }

          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(
              new HttpError(`HTTP ${res.statusCode} from ${url}`, {
                status: res.statusCode,
                body: json ?? text.slice(0, 500),
              })
            );
            return;
          }

          resolve({ json, text, latencyMs, status: res.statusCode });
        });
      }
    );

    // The only deadline in play. A generation that is still being decoded
    // sends nothing for minutes, and that is normal, so there is deliberately
    // no idle timeout underneath this one.
    const timer = setTimeout(() => {
      timedOut = true;
      req.destroy();
      // Settle here rather than waiting for the destroy to surface as an error
      // event. Whether it does depends on how far the exchange had progressed,
      // and a deadline that only sometimes fires is not a deadline.
      if (settled) return;
      settled = true;
      reject(new HttpError(`timed out after ${timeoutMs}ms: ${url}`));
    }, timeoutMs);

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (timedOut) {
        reject(new HttpError(`timed out after ${timeoutMs}ms: ${url}`, { cause: err }));
        return;
      }
      reject(new HttpError(describeNetworkError(err), { cause: err }));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

/** GET that returns null instead of throwing. For "does this endpoint exist" checks. */
async function tryGet(url, opts = {}) {
  try {
    return await request(url, opts);
  } catch {
    return null;
  }
}

module.exports = { request, tryGet, HttpError, describeNetworkError };
