'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

// Environment first: src/lease.js resolves its directory at module load.
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-lease-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const lease = require('../src/lease');

let n = 0;
// A distinct box URL per test, so tests never share a queue.
function box() { n += 1; return `http://10.0.0.${n}:8080`; }

function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

function ticketDir(url) {
  return path.join(lease.SLOTS_DIR, lease.leaseKey(url));
}

// Plant a ticket by hand, as another client would have.
function plant(url, name, content) {
  fs.mkdirSync(ticketDir(url), { recursive: true });
  fs.writeFileSync(path.join(ticketDir(url), name), typeof content === 'string' ? content : JSON.stringify(content));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('leaseKey', () => {
  assert.strictEqual(lease.leaseKey('http://192.0.2.10:1234'), '192.0.2.10_1234');
  assert.strictEqual(lease.leaseKey('http://example.com/'), 'example.com_80');
  assert.strictEqual(lease.leaseKey('https://example.com'), 'example.com_443');
});

test('an idle box is acquired at once', async () => {
  const u = box();
  const l = await lease.acquire(u, { pollMs: 20 });
  assert.strictEqual(l.queued, false);
  assert.ok(fs.existsSync(l.ticket));
  l.release();
  assert.ok(!fs.existsSync(l.ticket));
  l.release(); // should not throw
});

test('a second caller waits for the first, FIFO', async () => {
  const u = box();
  const a = await lease.acquire(u, { pollMs: 20 });
  const waits = [];
  const pb = lease.acquire(u, { pollMs: 20, onWait: (w) => waits.push(w) });
  await sleep(150);
  assert.ok(waits.length >= 1);
  assert.strictEqual(waits[0].ahead, 1);
  const order = [];
  pb.then(() => order.push('b'));
  await sleep(100);
  assert.strictEqual(order.length, 0);
  a.release();
  const b = await pb;
  assert.strictEqual(b.queued, true);
  b.release();
});

test('slots: 2 lets two holders in at once', async () => {
  const u = box();
  const a = await lease.acquire(u, { slots: 2, pollMs: 20 });
  const b = await lease.acquire(u, { slots: 2, pollMs: 20 });
  assert.strictEqual(a.queued, false);
  assert.strictEqual(b.queued, false);
  a.release();
  b.release();
});

test('a ticket from a dead client is cleared, not waited on', async () => {
  const u = box();
  const pid = deadPid();
  const name = `000000000000001-000000-${pid}-aaaaaa.json`;
  plant(u, name, { pid, host: os.hostname(), createdAt: 1, label: null });
  const l = await lease.acquire(u, { pollMs: 20 });
  assert.strictEqual(l.queued, false);
  assert.ok(!fs.existsSync(path.join(ticketDir(u), name)));
  l.release();
});

test('an unparseable ticket is cleared', async () => {
  const u = box();
  const name = '000000000000001-000000-1-bbbbbb.json';
  plant(u, name, '{not json');
  const l = await lease.acquire(u, { pollMs: 20 });
  assert.strictEqual(l.queued, false);
  assert.ok(!fs.existsSync(path.join(ticketDir(u), name)));
  l.release();
});

test('a ticket from another host is honoured', async () => {
  const u = box();
  const name = '000000000000001-000000-1-cccccc.json';
  plant(u, name, { pid: 1, host: 'some-other-host', createdAt: 1, label: null });
  const p = lease.acquire(u, { pollMs: 20 });
  await sleep(150);
  let resolved = false;
  p.then(() => { resolved = true; });
  assert.strictEqual(resolved, false);
  fs.unlinkSync(path.join(ticketDir(u), name));
  const l = await p;
  assert.strictEqual(l.queued, true);
  l.release();
});

test('holders lists tickets without deleting', async () => {
  const u = box();
  const a = await lease.acquire(u, { pollMs: 20, label: 'first' });
  const h = lease.holders(u);
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].pid, process.pid);
  assert.strictEqual(h[0].label, 'first');
  assert.strictEqual(h[0].alive, true);
  a.release();
  assert.strictEqual(lease.holders(u).length, 0);
  assert.deepStrictEqual(lease.holders('http://10.255.255.255:9'), []);
});

test('a killed client\'s lease is taken over', async () => {
  const u = box();
  const script = `
    const lease = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'lease.js'))});
    lease.acquire(${JSON.stringify(u)}, { pollMs: 20 }).then(() => { process.stdout.write('held\\n'); setInterval(() => {}, 1000); });
  `;
  const child = spawn(process.execPath, ['-e', script], { env: { ...process.env }, stdio: ['ignore', 'pipe', 'ignore'] });
  
  let resolveHeld;
  const heldPromise = new Promise((resolve, reject) => {
    resolveHeld = resolve;
    setTimeout(() => reject(new Error('timeout waiting for held')), 5000);
  });
  
  child.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('held')) {
      resolveHeld();
    }
  });

  await heldPromise;
  child.kill();
  await new Promise((r) => child.on('exit', r));

  const l = await Promise.race([
    lease.acquire(u, { pollMs: 20 }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout acquiring')), 5000))
  ]);
  l.release();
});

test('a throwing onWait does not break the lease', async () => {
  const u = box();
  const a = await lease.acquire(u, { pollMs: 20 });
  const pb = lease.acquire(u, { pollMs: 20, onWait: () => { throw new Error('boom'); } });
  await sleep(100);
  a.release();
  const b = await pb;
  b.release();
});
