'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { detectBackend, readCaps, readLoad } = require('./backends');
const { HttpError, tryGet } = require('./http');

/**
 * Probing: is this server up, what can it do, how busy is it.
 *
 * Static caps (context, slots, vision) are cached per server *identity*.
 * Identity includes the model, so a box restarted onto different flags gets
 * re-read instead of inheriting a stale "no vision" verdict.
 *
 * Live load is never cached.
 */

const capsCache = new Map(); // url -> { at, caps, backend }

function cacheKey(server) {
  return server.url;
}

/**
 * A single timed-out probe is not proof a box is down — a busy box can miss a
 * window and a network blip looks identical to an outage. Retry with backoff
 * before calling a server dead.
 */
async function withRetry(fn, { attempts = 2, baseDelayMs = 400 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const retryable =
        err instanceof HttpError && (err.status == null || err.status >= 500);
      if (!retryable || i === attempts - 1) break;
      await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

async function probeServer(server, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 4000;
  const ttlMs = opts.ttlMs ?? 5 * 60 * 1000;
  const o = { timeoutMs, apiKey: server.apiKey };

  const result = {
    name: server.name,
    url: server.url,
    alive: false,
    backend: server.backend || null,
    caps: null,
    load: null,
    error: null,
    hint: null,
    cached: false,
    discovered: !!server.discovered,
    probedAt: Date.now(),
  };

  try {
    // Detection is skipped when the user declared a backend. LM Studio and
    // vLLM are not reliably distinguishable, so declaring must always win.
    let backend = server.backend;
    let caps = null;

    const cached = capsCache.get(cacheKey(server));
    const fresh = cached && Date.now() - cached.at < ttlMs;

    if (fresh) {
      backend = cached.backend;
      caps = cached.caps;
      result.cached = true;
    } else {
      if (!backend) {
        backend = await withRetry(() => detectBackend(server.url, o));
        if (!backend) {
          // Reachable — checkReachable would have thrown otherwise — but none
          // of the known API shapes answered.
          throw new HttpError(
            'reachable, but no recognizable LLM API (wrong port, or set "backend" in config)'
          );
        }
      }
      caps = await withRetry(() => readCaps(server.url, backend, o));
      capsCache.set(cacheKey(server), { at: Date.now(), caps, backend });
    }

    // Invalidate on identity change: same address, different model, means the
    // process was restarted and every cached fact about it is suspect.
    if (fresh && server.model && caps.model && server.model !== caps.model) {
      capsCache.delete(cacheKey(server));
      return probeServer(server, opts);
    }

    const load = await readLoad(server.url, backend, caps, o);

    result.alive = true;
    result.backend = backend;
    result.caps = caps;
    result.load = load;
  } catch (err) {
    result.error = err.message;
    // Backends often explain themselves better than we can. Pass their words
    // through — "provide the mmproj" is actionable, "vision unsupported" is not.
    if (err.body && typeof err.body === 'object') {
      const msg = err.body?.error?.message || err.body?.message;
      if (msg) result.hint = msg;
    }
  }

  return result;
}

/**
 * Expand the configured server list with same-host servers found by scanning
 * the configured port range. A second model on the same box (e.g. :8081) is
 * found without a config entry; ports already claimed by a config entry are
 * never re-discovered.
 */
async function expandServers(config, opts = {}) {
  const configured = (config.servers || []).filter((s) => s.enabled);
  const range = 'scanPorts' in opts ? opts.scanPorts : config.scanPorts;
  if (!Array.isArray(range) || range.length !== 2 || !Number.isFinite(range[0]) || !Number.isFinite(range[1])) {
    return [...configured];
  }

  const taken = new Set((config.servers || []).map((s) => `${s.host}:${s.port}`));

  const owners = new Map();
  for (const s of configured) {
    if (!owners.has(s.host)) owners.set(s.host, s);
  }

  const candidates = [];
  for (const [host, owner] of owners) {
    const protocol = new URL(owner.url).protocol;
    for (let p = range[0]; p <= range[1]; p++) {
      if (taken.has(`${host}:${p}`)) continue;
      candidates.push({ owner, host, port: p, url: `${protocol}//${host}:${p}` });
    }
  }

  const results = await Promise.all(
    candidates.map((c) =>
      tryGet(`${c.url}/v1/models`, {
        timeoutMs: opts.scanTimeoutMs ?? 500,
        apiKey: c.owner.apiKey,
      }).then((result) => ({ c, result }))
    )
  );

  const found = results
    .filter(({ result }) => result != null && result.json)
    .map(({ c }) => ({
      ...c.owner,
      name: `${c.owner.name}:${c.port}`,
      url: c.url,
      port: c.port,
      model: null,
      discovered: true,
    }))
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));

  return [...configured, ...found];
}

/** Probe every enabled server concurrently. Never throws — failures are data. */
async function probeAll(config, opts = {}) {
  const servers = await expandServers(config, opts);
  const results = await Promise.all(
    servers.map((s) =>
      probeServer(s, {
        timeoutMs: opts.timeoutMs ?? config.probeTimeoutMs,
        ttlMs: opts.ttlMs ?? config.probeTtlMs,
      })
    )
  );
  return results.filter((r) => r.alive || !r.discovered);
}

/**
 * Rank live servers for a task. Returns candidates best-first, plus the
 * reasons every rejected server was rejected — the hook needs those reasons to
 * say "no local box could take this" instead of just refusing.
 */
function selectServer(probes, need = {}) {
  const { tokens = 0, vision = false } = need;
  const rejected = [];
  const candidates = [];

  for (const p of probes) {
    if (!p.alive) {
      rejected.push({ name: p.name, reason: p.error || 'not responding' });
      continue;
    }
    const ctx = p.caps?.contextPerRequest;
    if (tokens && ctx && tokens > ctx) {
      rejected.push({
        name: p.name,
        reason: `prompt needs ~${tokens} tokens, box allows ${ctx} per request`,
      });
      continue;
    }
    if (vision && !p.caps?.vision) {
      rejected.push({ name: p.name, reason: 'no vision on this server process' });
      continue;
    }
    candidates.push(p);
  }

  candidates.sort((a, b) => {
    const load = (a.load?.score ?? 1) - (b.load?.score ?? 1);
    if (Math.abs(load) > 0.05) return load;
    // Tie-break on headroom: prefer the box with more room to spare.
    return (b.caps?.contextPerRequest ?? 0) - (a.caps?.contextPerRequest ?? 0);
  });

  return { chosen: candidates[0] || null, candidates, rejected };
}

function clearCache() {
  capsCache.clear();
}

/* ------------------------------------------------------------------ *
 * Disk-cached probing for short-lived processes
 * ------------------------------------------------------------------ */

/**
 * The in-memory caps cache dies with the process, and the hook is a fresh
 * process on every Agent call. Probing two boxes at a 4s timeout per paid
 * subagent would make the hook the obstacle the phase gate forbids, so probe
 * results are also persisted with a timestamp and reused within the TTL.
 *
 * The cache stores outcomes, not just caps: "alive with these caps" and "down
 * with this error" are both worth remembering for a few minutes. `lanllm
 * probe --fresh` bypasses and rewrites it.
 */
const PROBE_CACHE_PATH = path.join(os.homedir(), '.lanllm', 'probe-cache.json');

function readProbeCache() {
  try {
    return JSON.parse(fs.readFileSync(PROBE_CACHE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeProbeCache(probes, configUrls) {
  const data = { at: Date.now(), configUrls, probes };
  fs.mkdirSync(path.dirname(PROBE_CACHE_PATH), { recursive: true });
  const tmp = `${PROBE_CACHE_PATH}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  fs.renameSync(tmp, PROBE_CACHE_PATH);
  return data;
}

/**
 * Probe with the disk cache: fresh cached results are returned as-is (marked
 * `cached: true`), stale or missing ones trigger a real probe whose results
 * are persisted for the next short-lived process.
 *
 * The cache is only valid for the same server list — a config edit must not
 * be answered with probes of the servers it replaced.
 */
async function probeAllCached(config, opts = {}) {
  const ttlMs = opts.ttlMs ?? config.probeTtlMs;
  const urls = (config.servers || []).filter((s) => s.enabled).map((s) => s.url).sort();

  if (!opts.fresh) {
    const cached = readProbeCache();
    const cachedUrls = (cached?.configUrls || []).slice().sort();
    if (
      cached &&
      Date.now() - cached.at < ttlMs &&
      JSON.stringify(urls) === JSON.stringify(cachedUrls)
    ) {
      // Caps and outcomes come from the cache; load never does. A remembered
      // "1/1 busy" is indistinguishable from real contention and decays toward
      // "stay away", so re-read it live, and report null rather than guess.
      const apiKeys = new Map((config.servers || []).map((s) => [s.url, s.apiKey]));
      const timeoutMs = opts.timeoutMs ?? config.probeTimeoutMs;
      return Promise.all(
        cached.probes.map(async (p) => {
          if (!p.alive) return { ...p, cached: true };
          let load = null;
          try {
            load = await readLoad(p.url, p.backend, p.caps, { timeoutMs, apiKey: apiKeys.get(p.url) });
          } catch { /* unknown, not remembered */ }
          return { ...p, load, cached: true };
        })
      );
    }
  }

  const probes = await probeAll(config, opts);
  writeProbeCache(probes, urls);
  return probes;
}

module.exports = {
  probeServer,
  probeAll,
  probeAllCached,
  selectServer,
  clearCache,
  readProbeCache,
  writeProbeCache,
  expandServers,
  PROBE_CACHE_PATH,
};
