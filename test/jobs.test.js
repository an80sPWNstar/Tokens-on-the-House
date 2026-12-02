'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), 'lanllm-jobs-'));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.LANLLM_SESSION = 'jobs-suite';
if (os.homedir() !== SANDBOX) {
  throw new Error('refusing to run: os.homedir() is not the sandbox');
}

const test = require('node:test');
const assert = require('node:assert');

const jobs = require('../src/jobs');
const BIN = path.join(__dirname, '..', 'bin', 'lanllm.js');

// A pid that is certainly dead: a child that has already exited.
function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid;
}

// A live child that runs until killed. Caller must kill it.
function liveChild() {
  return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
}

function waitExit(child, ms = 5000) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const t = setTimeout(() => reject(new Error('child did not exit')), ms);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

test('createJob records the client pid and host', () => {
  const job = jobs.createJob({ label: 't1' });
  assert.strictEqual(job.pid, process.pid);
  assert.strictEqual(job.host, os.hostname());
});

test('a running job whose client is gone reads as stale, and the record is rewritten', () => {
  const job = jobs.createJob({ label: 't2', pid: deadPid() });
  const read = jobs.readJob(job.id);
  assert.strictEqual(read.state, 'stale');
  assert.ok(typeof read.finishedAt === 'number');
  assert.ok(/is gone/.test(read.error));
  const raw = JSON.parse(fs.readFileSync(path.join(jobs.JOBS_DIR, 'jobs-suite', job.id + '.json'), 'utf8'));
  assert.strictEqual(raw.state, 'stale');
});

test('listJobs reconciles too', () => {
  const job = jobs.createJob({ label: 't3', pid: deadPid() });
  const list = jobs.listJobs({ limit: Infinity });
  const entry = list.find(j => j.id === job.id);
  assert.ok(entry);
  assert.strictEqual(entry.state, 'stale');
});

test('a running job whose client is alive stays running', () => {
  const job = jobs.createJob({ label: 't4' });
  const read = jobs.readJob(job.id);
  assert.strictEqual(read.state, 'running');
});

test('a job from another host is left alone', () => {
  const job = jobs.createJob({ label: 't5', pid: deadPid(), host: 'some-other-host' });
  const read = jobs.readJob(job.id);
  assert.strictEqual(read.state, 'running');
});

test('a pre-change record with no pid', () => {
  const job1 = jobs.createJob({ label: 't6', pid: undefined });
  const read1 = jobs.readJob(job1.id);
  assert.strictEqual(read1.state, 'running');

  const job2 = jobs.createJob({ label: 't6b', pid: undefined, createdAt: Date.now() - 25 * 60 * 60 * 1000 });
  const read2 = jobs.readJob(job2.id);
  assert.strictEqual(read2.state, 'stale');
  assert.ok(/no client pid/.test(read2.error));
});

test('finished jobs are untouched', () => {
  const job = jobs.createJob({ label: 't7', pid: deadPid(), state: 'done' });
  const read = jobs.readJob(job.id);
  assert.strictEqual(read.state, 'done');
  assert.strictEqual(read.finishedAt, null);
});

test('cancelJob ends a live client and marks the job cancelled', async () => {
  const child = liveChild();
  try {
    const job = jobs.createJob({ label: 't8', pid: child.pid });
    const r = jobs.cancelJob(job.id);
    assert.strictEqual(r.ok, true);
    await waitExit(child);
    const read = jobs.readJob(job.id);
    assert.strictEqual(read.state, 'cancelled');
    assert.strictEqual(read.error, 'cancelled');
  } finally {
    try { child.kill(); } catch {}
  }
});

test('cancelJob refuses a finished job', () => {
  const job = jobs.createJob({ label: 't9', state: 'done' });
  const r = jobs.cancelJob(job.id);
  assert.strictEqual(r.ok, false);
  assert.ok(/already done/.test(r.reason));
});

test('cancelJob refuses a job owned by this process', () => {
  const job = jobs.createJob({ label: 't10' });
  const r = jobs.cancelJob(job.id);
  assert.strictEqual(r.ok, false);
  assert.ok(/this process/.test(r.reason));
  const read = jobs.readJob(job.id);
  assert.strictEqual(read.state, 'running');
});

test('cancelJob on an unknown id', () => {
  const r1 = jobs.cancelJob('job_zzzz_abcdef');
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.reason, 'no such job');

  assert.throws(() => jobs.cancelJob('../etc'), { message: /not a job id/ });
});

test('lanllm cancel --all ends this session\'s running jobs', async () => {
  const child = liveChild();
  try {
    const job = jobs.createJob({ label: 't12', pid: child.pid });
    const id = job.id;
    const res = spawnSync(process.execPath, [BIN, 'cancel', '--all'], { env: { ...process.env }, encoding: 'utf8' });
    assert.ok(res.stdout.includes(`cancelled ${id}`));
    await waitExit(child);
    const read = jobs.readJob(id);
    assert.strictEqual(read.state, 'cancelled');
  } finally {
    try { child.kill(); } catch {}
  }
});

test('lanllm result on a stale job exits 1 and names the state', () => {
  const job = jobs.createJob({ label: 't13', pid: deadPid() });
  const res = spawnSync(process.execPath, [BIN, 'result', job.id], { env: { ...process.env }, encoding: 'utf8' });
  assert.strictEqual(res.status, 1);
  assert.ok(res.stderr.match(/stale/));
});

test('lanllm jobs shows STALE', () => {
  const job = jobs.createJob({ label: 't14', pid: deadPid() });
  const res = spawnSync(process.execPath, [BIN, 'jobs'], { env: { ...process.env }, encoding: 'utf8' });
  const lines = res.stdout.split('\n');
  const line = lines.find(l => l.includes(job.id));
  assert.ok(line);
  assert.ok(line.includes('STALE'));
});
