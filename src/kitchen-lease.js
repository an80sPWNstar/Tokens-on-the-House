'use strict';
/**
 * Leases are ADVISORY: this module must never prevent a delegation from
 * happening, because a coordinator that can starve you of free compute is
 * worse than no coordinator at all.
 */
const http = require('http');
const { kitchenBoardMap } = require('./kitchen-boards');

function postJson(url, body) {
  return new Promise((resolve) => {
    const u = new URL(url);
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 4000,
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        resolve({ status: res.statusCode, body: data });
      });
    });
    req.on('error', () => {
      resolve({ status: null, body: null });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: null, body: null });
    });
    req.write(JSON.stringify(body));
    req.end();
  });
}

async function claim(boxName, { who, task, estSeconds } = {}) {
  const map = kitchenBoardMap();
  const url = map[boxName];
  if (!url) {
    return { granted: false, reachable: false, error: `unknown board: ${boxName}` };
  }
  const base = url.replace(/\/$/, '');
  const payload = {
    who: who || 'lanllm',
    task: task || '',
    estSeconds: estSeconds != null ? estSeconds : 300,
  };
  try {
    const { status, body } = await postJson(`${base}/claim`, payload);
    if (status === null || body === null) {
      return { granted: false, reachable: false, error: 'transport error' };
    }
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { granted: false, reachable: false, error: 'unparseable body' };
    }
    if (parsed.granted && parsed.lease && parsed.lease.id != null) {
      return { granted: true, id: String(parsed.lease.id), reachable: true };
    }
    return {
      granted: false,
      reachable: true,
      state: parsed.state,
      holder: parsed.holder,
      etaSeconds: parsed.etaSeconds,
      recommend: parsed.recommend,
    };
  } catch {
    return { granted: false, reachable: false, error: 'transport error' };
  }
}

async function release(boxName, id) {
  if (id == null) return false;
  const map = kitchenBoardMap();
  const url = map[boxName];
  if (!url) return false;
  const base = url.replace(/\/$/, '');
  try {
    const { status, body } = await postJson(`${base}/release`, { id: String(id) });
    if (status === null || body === null) return false;
    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return false;
    }
    return !!parsed.released;
  } catch {
    return false;
  }
}

async function done(boxName, id, report) {
  const map = kitchenBoardMap();
  const url = map[boxName];
  if (!url) return false;
  const base = url.replace(/\/$/, '');
  const body = Object.assign({}, report || {});
  if (id != null) body.leaseId = String(id);
  try {
    const { status, body: respBody } = await postJson(`${base}/done`, body);
    if (status === null || respBody === null) return false;
    let parsed;
    try {
      parsed = JSON.parse(respBody);
    } catch {
      return false;
    }
    return !!parsed.ok;
  } catch {
    return false;
  }
}

async function withLease(boxName, info, work) {
  const { who, task, estSeconds, onNotice } = info || {};
  const lease = await claim(boxName, { who, task, estSeconds });
  if (!lease.granted) {
    if (typeof onNotice === 'function') {
      try {
        let msg = `box ${boxName}: `;
        if (!lease.reachable) {
          msg += 'unreachable';
        } else {
          msg += 'refused';
          if (lease.holder) msg += ` (holder: ${lease.holder})`;
        }
        msg += ', proceeding anyway';
        onNotice(msg);
      } catch {
        // swallow
      }
    }
    return await work();
  }
  try {
    return await work();
  } finally {
    await release(boxName, lease.id);
  }
}

module.exports = { claim, release, done, withLease };
