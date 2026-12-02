'use strict';

/**
 * Local FIFO slot lease per box.
 *
 * Why: Six agents on one machine each sent a request to a one-slot box at once;
 * all six lost. lanllm must queue its own callers against a box's slot count so
 * that concurrent callers run one after another instead of colliding.
 *
 * Design rule: absorb, never refuse — a caller waits its turn; nothing here
 * ever rejects a call. Leases are local to this machine (files under the user's
 * home), which is where the failure happened. A killed client's ticket is
 * cleared by the next reader's pid check.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const SLOTS_DIR = path.join(os.homedir(), '.lanllm', 'slots');

let seq = 0;

function leaseKey(url) {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  const raw = `${u.hostname}_${port}`;
  return raw.replace(/[^\w.-]/g, '_');
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function acquire(url, opts = {}) {
  const slots = (typeof opts.slots === 'number' && opts.slots >= 1) ? opts.slots : 1;
  const pollMs = typeof opts.pollMs === 'number' ? opts.pollMs : 500;
  const label = opts.label || null;
  const onWait = typeof opts.onWait === 'function' ? opts.onWait : null;
  const deadlineAt = typeof opts.deadlineAt === 'number' ? opts.deadlineAt : null;

  const key = leaseKey(url);
  const dir = path.join(SLOTS_DIR, key);
  fs.mkdirSync(dir, { recursive: true });

  seq += 1;
  const ticketName = `${String(Date.now()).padStart(15, '0')}-${String(seq).padStart(6, '0')}-${process.pid}-${crypto.randomBytes(3).toString('hex')}.json`;
  const ticketPath = path.join(dir, ticketName);
  fs.writeFileSync(ticketPath, JSON.stringify({ pid: process.pid, host: os.hostname(), createdAt: Date.now(), label }));

  const start = Date.now();
  let queued = false;
  let lastReportedAhead = null;
  let exitHandler = null;

  exitHandler = () => {
    try { fs.unlinkSync(ticketPath); } catch {}
  };
  process.on('exit', exitHandler);

  while (true) {
    let entries;
    try {
      entries = fs.readdirSync(dir);
    } catch (e) {
      // Directory might have been removed or permission issue, retry
      await new Promise((r) => setTimeout(r, pollMs));
      continue;
    }

    const tickets = entries
      .filter((name) => name.endsWith('.json'))
      .sort();

    const surviving = [];
    for (const name of tickets) {
      const p = path.join(dir, name);
      let data;
      try {
        const content = fs.readFileSync(p, 'utf8');
        data = JSON.parse(content);
      } catch (e) {
        // Unparseable: a torn or foreign file. Its owner, if any, sees its
        // ticket missing and rewrites it under the same name.
        if (name !== ticketName) { try { fs.unlinkSync(p); } catch {} }
        continue;
      }

      if (data.host === os.hostname() && !pidAlive(data.pid)) {
        try { fs.unlinkSync(p); } catch {}
        continue;
      }

      surviving.push({ name, data });
    }

    let myIndex = -1;
    for (let i = 0; i < surviving.length; i++) {
      if (surviving[i].name === ticketName) {
        myIndex = i;
        break;
      }
    }

    if (myIndex === -1) {
      // Ticket missing, rewrite and continue
      fs.writeFileSync(ticketPath, JSON.stringify({ pid: process.pid, host: os.hostname(), createdAt: Date.now(), label }));
      continue;
    }

    if (myIndex < slots) {
      break;
    }

    queued = true;
    const ahead = myIndex - slots + 1;

    if (onWait) {
      if (ahead !== lastReportedAhead) {
        try {
          onWait({ ahead, waitedMs: Date.now() - start });
        } catch (e) {
          // Callback threw, ignore
        }
        lastReportedAhead = ahead;
      }
    }

    if (deadlineAt !== null && Date.now() >= deadlineAt) {
      // The caller set a deadline and the slot did not free in time: leave
      // the queue so nobody waits behind a caller that has gone.
      process.removeListener('exit', exitHandler);
      try { fs.unlinkSync(ticketPath); } catch {}
      const err = new Error(`no slot free before the deadline (${ahead} ahead)`);
      err.code = 'lease-deadline';
      err.ahead = ahead;
      err.waitedMs = Date.now() - start;
      throw err;
    }

    await new Promise((r) => setTimeout(r, deadlineAt === null ? pollMs : Math.max(1, Math.min(pollMs, deadlineAt - Date.now()))));
  }

  const waitedMs = Date.now() - start;

  const release = () => {
    if (exitHandler) {
      process.removeListener('exit', exitHandler);
      exitHandler = null;
    }
    try {
      fs.unlinkSync(ticketPath);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  };

  return { key, ticket: ticketPath, waitedMs, queued, release };
}

function holders(url) {
  const key = leaseKey(url);
  const dir = path.join(SLOTS_DIR, key);

  try {
    const entries = fs.readdirSync(dir);
    const tickets = entries
      .filter((name) => name.endsWith('.json'))
      .sort();

    const result = [];
    for (const name of tickets) {
      const p = path.join(dir, name);
      let data;
      try {
        const content = fs.readFileSync(p, 'utf8');
        data = JSON.parse(content);
      } catch (e) {
        continue;
      }

      let alive = null;
      if (data.host === os.hostname()) {
        alive = pidAlive(data.pid);
      }

      result.push({
        ticket: name,
        pid: data.pid,
        host: data.host,
        createdAt: data.createdAt,
        label: data.label,
        alive
      });
    }
    return result;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

module.exports = { SLOTS_DIR, leaseKey, acquire, holders, pidAlive };
