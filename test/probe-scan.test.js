'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

/**
 * Redirect the home directory BEFORE anything else is required.
 *
 * `src/probe.js` resolves its paths at module load, so patching `os.homedir`
 * after the requires is too late — the first QA run wrote twenty-one stub jobs
 * into the real `~/.lanllm` and inflated the real tally. Environment first,
 * requires second, and never the other way round.
 */
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-probe-scan-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'probe-scan';
assert_sandboxed();

function assert_sandboxed() {
  if (os.homedir() !== SANDBOX) {
    throw new Error(
      `refusing to run: os.homedir() is ${os.homedir()}, not the sandbox. ` +
        'QA would write into the real ~/.lanllm.'
    );
  }
}

const test = require('node:test');
const assert = require('node:assert');

const { startStub } = require('./stub-server');
const { normalizeServer, DEFAULTS } = require('../src/config');
const {
  probeAll,
  probeAllCached,
  clearCache,
  PROBE_CACHE_PATH,
  expandServers,
} = require('../src/probe');

function serverEntry(url, extra = {}) {
  return normalizeServer({ url, name: 'stub', ...extra }, 0, 'test');
}

function cfg(servers, extra = {}) {
  return {
    ...DEFAULTS,
    servers,
    sources: [],
    configured: true,
    probeTtlMs: 60000,
    ...extra,
  };
}

async function getDeadPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

test('expandServers: configured stub A plus a second stub B; range [B.port, B.port] gives exactly one discovered entry', async (t) => {
  const a = await startStub({});
  const b = await startStub({});
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });
    const opts = { scanPorts: [b.port, b.port] };

    const result = await expandServers(config, opts);

    assert.strictEqual(result.length, 2);
    assert.strictEqual(result[0].url, a.url);
    assert.ok(!result[0].discovered);
    assert.strictEqual(result[1].url, b.url);
    assert.strictEqual(result[1].discovered, true);
    assert.strictEqual(result[1].name, `stub:${b.port}`);
    assert.strictEqual(result[1].port, b.port);
    assert.strictEqual(result[1].model, null);
  } finally {
    await a.close();
    await b.close();
  }
});

test('expandServers: range [A.port, A.port] (the configured port only) gives no discovered entries', async (t) => {
  const a = await startStub({});
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });
    const opts = { scanPorts: [a.port, a.port] };

    const result = await expandServers(config, opts);

    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].url, a.url);
    assert.ok(!result[0].discovered);
  } finally {
    await a.close();
  }
});

test('expandServers: scanPorts: false in config gives the configured servers only; also opts.scanPorts = null overrides a config range', async (t) => {
  const a = await startStub({});
  const b = await startStub({});
  try {
    const aEntry = serverEntry(a.url);
    const bEntry = serverEntry(b.url);
    
    // Case 1: config scanPorts is false
    const config1 = cfg([aEntry, bEntry], { scanPorts: false });
    const result1 = await expandServers(config1, {});
    assert.strictEqual(result1.length, 2);
    assert.strictEqual(result1[0].url, a.url);
    assert.strictEqual(result1[1].url, b.url);

    // Case 2: config has a range, but opts.scanPorts is null
    const config2 = cfg([aEntry, bEntry], { scanPorts: [b.port, b.port] });
    const result2 = await expandServers(config2, { scanPorts: null });
    assert.strictEqual(result2.length, 2);
    assert.strictEqual(result2[0].url, a.url);
    assert.strictEqual(result2[1].url, b.url);
  } finally {
    await a.close();
    await b.close();
  }
});

test('expandServers: a range containing only a dead port gives no discovered entries', async (t) => {
  const a = await startStub({});
  const deadPort = await getDeadPort();
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });
    const opts = { scanPorts: [deadPort, deadPort] };

    const result = await expandServers(config, opts);

    assert.strictEqual(result.length, 1);
    assert.strictEqual(result[0].url, a.url);
    assert.ok(!result[0].discovered);
  } finally {
    await a.close();
  }
});

test('probeAll: config [A] with range [B.port, B.port] gives 2 results; the second is alive, discovered true, name stub:${B.port}; the first has discovered false', async (t) => {
  const a = await startStub({});
  const b = await startStub({});
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });
    const opts = { scanPorts: [b.port, b.port] };

    const results = await probeAll(config, opts);

    assert.strictEqual(results.length, 2);
    assert.strictEqual(results[0].url, a.url);
    assert.strictEqual(results[0].discovered, false);
    assert.strictEqual(results[0].alive, true);
    
    assert.strictEqual(results[1].url, b.url);
    assert.strictEqual(results[1].discovered, true);
    assert.strictEqual(results[1].alive, true);
    assert.strictEqual(results[1].name, `stub:${b.port}`);
  } finally {
    await a.close();
    await b.close();
  }
});

test('probeAll: a configured dead server (url on a dead port) still appears with alive false; a range covering only another dead port adds nothing', async (t) => {
  const deadPort1 = await getDeadPort();
  const deadPort2 = await getDeadPort();
  try {
    const deadUrl = `http://127.0.0.1:${deadPort1}`;
    const deadEntry = serverEntry(deadUrl);
    const config = cfg([deadEntry], { scanPorts: false });
    const opts = { scanPorts: [deadPort2, deadPort2] };

    const results = await probeAll(config, opts);

    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].url, deadUrl);
    assert.strictEqual(results[0].alive, false);
    assert.strictEqual(results[0].discovered, false);
  } finally {
    // No stubs to close, just waiting for the net servers to be fully closed is handled by getDeadPort
  }
});

test('probeAllCached: the live-load contract', async (t) => {
  clearCache();
  fs.rmSync(PROBE_CACHE_PATH, { force: true });

  const behaviour = { slots: 1, busy: 1 };
  const a = await startStub(behaviour);
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });

    // First call: fresh
    const res1 = await probeAllCached(config, { fresh: true });
    assert.strictEqual(res1.length, 1);
    assert.strictEqual(res1[0].alive, true);
    assert.strictEqual(res1[0].load.busy, 1);
    assert.strictEqual(res1[0].cached, false);

    // Mutate behaviour
    behaviour.busy = 0;

    // Second call: cached
    const res2 = await probeAllCached(config);
    assert.strictEqual(res2.length, 1);
    assert.strictEqual(res2[0].cached, true);
    assert.strictEqual(res2[0].load.busy, 0);
  } finally {
    await a.close();
  }
});

test('probeAllCached: the cache contract, with A configured and B discovered', async (t) => {
  clearCache();
  fs.rmSync(PROBE_CACHE_PATH, { force: true });

  const a = await startStub({});
  const b = await startStub({});
  try {
    const aEntry = serverEntry(a.url);
    const config = cfg([aEntry], { scanPorts: false });
    const opts = { scanPorts: [b.port, b.port] };

    // First call: fresh
    const res1 = await probeAllCached(config, { ...opts, fresh: true });
    assert.strictEqual(res1.length, 2);
    assert.strictEqual(res1[0].url, a.url);
    assert.strictEqual(res1[0].discovered, false);
    assert.strictEqual(res1[0].cached, false);
    
    assert.strictEqual(res1[1].url, b.url);
    assert.strictEqual(res1[1].discovered, true);
    assert.strictEqual(res1[1].cached, false);

    // Second call: cached
    const res2 = await probeAllCached(config, opts);
    assert.strictEqual(res2.length, 2);
    assert.strictEqual(res2[0].url, a.url);
    assert.strictEqual(res2[0].discovered, false);
    assert.strictEqual(res2[0].cached, true);
    
    assert.strictEqual(res2[1].url, b.url);
    assert.strictEqual(res2[1].discovered, true);
    assert.strictEqual(res2[1].cached, true);
  } finally {
    await a.close();
    await b.close();
  }
});
