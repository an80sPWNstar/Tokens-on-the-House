'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

/**
 * Durable job records and the local-vs-paid tally.
 *
 * Every delegation is a background job, so the result must outlive the turn
 * that started it. A record is written before the request goes out and updated
 * when it lands; if the conversation moves on, `lanllm result <id>` still has
 * it.
 *
 * Records are session-scoped and keyed by request id. Several Claude Code
 * sessions can drive the same boxes from different terminals, and one shared
 * flat file would have them overwriting each other's results.
 */

const JOBS_DIR = path.join(os.homedir(), '.lanllm', 'jobs');
const TALLY_PATH = path.join(os.homedir(), '.lanllm', 'tally.json');

/**
 * Claude Code exports the session id to every Bash command as
 * `CLAUDE_CODE_SESSION_ID` (seen on 2.1.289), so jobs file under the session
 * that ran them. `LANLLM_SESSION` overrides it; without either, everything
 * lands in one shared bucket, which is still correct because ids are unique —
 * it only makes `lanllm jobs` less selective.
 */
function sessionId() {
  return (
    process.env.LANLLM_SESSION ||
    process.env.CLAUDE_CODE_SESSION_ID ||
    process.env.CLAUDE_SESSION_ID ||
    'shared'
  );
}

function newJobId() {
  return `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

function sessionDir(session = sessionId()) {
  return path.join(JOBS_DIR, session.replace(/[^\w.-]/g, '_'));
}

/**
 * Job ids are generated, so anything that is not id-shaped came from an
 * argument. Validated rather than sanitized: `lanllm result ../../something`
 * should be told it is not a job id, not quietly rewritten into a different
 * path and then read.
 */
const ID_SHAPE = /^job_[a-z0-9]+_[a-f0-9]{6}$/;

function assertJobId(id) {
  if (!ID_SHAPE.test(String(id || ''))) {
    throw new Error(`"${id}" is not a job id (expected job_<time>_<hex>)`);
  }
  return id;
}

function jobPath(id, session = sessionId()) {
  return path.join(sessionDir(session), `${assertJobId(id)}.json`);
}

/** Write whole-file through a temp file, so a reader never sees half a record. */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  // Windows: a reader (or antivirus/indexer) holding the target open makes rename fail
  // with EPERM/EBUSY/EACCES for a moment. Retry briefly instead of killing the job
  // (a Crypt bake-off trial died this way 75 s in, 2026-12-02).
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      if (attempt >= 7 || !['EPERM', 'EBUSY', 'EACCES'].includes(err.code)) {
        try { fs.unlinkSync(tmp); } catch { /* best effort: do not mask the rename error */ }
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

/**
 * A job whose client process is gone will never finish, but its record still
 * says running. Callers read `lanllm jobs` as contention, so a dead record
 * steers them away from an idle box (gaps §2b). Records carry the client pid
 * and host; a reader on the same host checks the pid and settles the record.
 */
const STALE_UNOWNED_MS = 24 * 60 * 60 * 1000;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: the process exists but belongs to someone else.
    return err.code === 'EPERM';
  }
}

function createJob(fields) {
  const job = {
    id: newJobId(),
    session: sessionId(),
    state: 'running',
    pid: process.pid,
    host: os.hostname(),
    createdAt: Date.now(),
    finishedAt: null,
    attempts: [],
    result: null,
    error: null,
    ...fields,
  };
  writeAtomic(jobPath(job.id, job.session), job);
  return job;
}

function saveJob(job) {
  writeAtomic(jobPath(job.id, job.session), job);
  return job;
}

function reconcile(job) {
  if (!job || job.state !== 'running') return job;
  // A pid on another machine cannot be checked from here.
  if (job.host && job.host !== os.hostname()) return job;
  if (typeof job.pid === 'number') {
    if (pidAlive(job.pid)) return job;
    job.state = 'stale';
    job.finishedAt = Date.now();
    job.error = `client process ${job.pid} is gone; the job never finished`;
  } else if (Date.now() - job.createdAt > STALE_UNOWNED_MS) {
    // No pid on record: a record written before records carried one.
    job.state = 'stale';
    job.finishedAt = Date.now();
    job.error = 'no client pid on record and older than 24h; the job never finished';
  } else {
    return job;
  }
  try { saveJob(job); } catch {}
  // A read must never fail because the write did.
  return job;
}

function readJob(id, session = sessionId()) {
  assertJobId(id);
  // Look in this session first, then anywhere — an id from another terminal
  // is still a legitimate thing to ask about.
  const direct = jobPath(id, session);
  if (fs.existsSync(direct)) return reconcile(JSON.parse(fs.readFileSync(direct, 'utf8')));

  if (!fs.existsSync(JOBS_DIR)) return null;
  for (const dir of fs.readdirSync(JOBS_DIR)) {
    const p = path.join(JOBS_DIR, dir, `${id}.json`);
    if (fs.existsSync(p)) return reconcile(JSON.parse(fs.readFileSync(p, 'utf8')));
  }
  return null;
}

function listJobs({ session = sessionId(), all = false, limit = 20 } = {}) {
  const dirs = [];
  if (all) {
    if (fs.existsSync(JOBS_DIR)) {
      for (const d of fs.readdirSync(JOBS_DIR)) dirs.push(path.join(JOBS_DIR, d));
    }
  } else {
    dirs.push(sessionDir(session));
  }

  const jobs = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        jobs.push(reconcile(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
      } catch {
        // A truncated record is not worth failing the listing over.
      }
    }
  }
  jobs.sort((a, b) => b.createdAt - a.createdAt);
  return jobs.slice(0, limit);
}

/**
 * Calls off a running job by ending its client process, which drops the HTTP
 * connection; llama.cpp aborts work whose client disconnected, so no server
 * call is needed (gaps §2). Never throws for an ordinary refusal: returns
 * { ok, job, reason }.
 */
function cancelJob(id) {
  const job = readJob(id);
  if (!job) return { ok: false, job: null, reason: 'no such job' };
  if (job.state !== 'running') return { ok: false, job, reason: `already ${job.state}` };
  if (job.host && job.host !== os.hostname()) return { ok: false, job, reason: `running on ${job.host}, not this machine` };
  if (typeof job.pid !== 'number') return { ok: false, job, reason: 'no client pid on record' };
  if (job.pid === process.pid) return { ok: false, job, reason: 'owned by this process' };
  // `lanllm cancel --all` run from a process that holds jobs of its own would
  // otherwise kill its caller.
  if (job.pid === process.ppid) return { ok: false, job, reason: 'owned by the process that ran this command' };
  // The process may have exited between the read and the kill; the record is
  // settled either way.
  try { process.kill(job.pid); } catch {}
  job.state = 'cancelled';
  job.finishedAt = Date.now();
  job.error = 'cancelled';
  saveJob(job);
  return { ok: true, job, reason: null };
}

/* ------------------------------------------------------------------ *
 * Tally
 * ------------------------------------------------------------------ */

// The `paid` bucket is only ever filled in by something that knows a paid call
// happened — the phase-2 hook. lanllm cannot see paid work that never passed
// through it, so the tally measures what was offloaded, not what could have been.

/**
 * Always returns a fresh structure.
 *
 * A shallow spread of EMPTY_TALLY shares its `local` and `paid` objects with
 * every caller and with the module itself, so the first `recordLocal` on a
 * machine with no tally file yet mutates the default in place and every later
 * read starts from the polluted copy. Caught by QA, 2026-07-29.
 */
function emptyTally() {
  return {
    local: { calls: 0, promptTokens: 0, completionTokens: 0, seconds: 0 },
    paid: { calls: 0, promptTokens: 0, completionTokens: 0 },
    since: null,
  };
}

function readTally() {
  const base = emptyTally();
  try {
    const raw = JSON.parse(fs.readFileSync(TALLY_PATH, 'utf8'));
    return {
      ...base,
      ...raw,
      local: { ...base.local, ...(raw.local || {}) },
      paid: { ...base.paid, ...(raw.paid || {}) },
    };
  } catch {
    return { ...base, since: Date.now() };
  }
}

/**
 * Read-modify-write. Two jobs finishing in the same millisecond can lose a
 * count against each other; the tally is explicitly an estimate and a lock
 * file would be a worse trade than an occasional missed call.
 */
function recordLocal({ promptTokens = 0, completionTokens = 0, seconds = 0 }) {
  const tally = readTally();
  if (!tally.since) tally.since = Date.now();
  tally.local.calls += 1;
  tally.local.promptTokens += promptTokens || 0;
  tally.local.completionTokens += completionTokens || 0;
  tally.local.seconds += seconds || 0;
  writeAtomic(TALLY_PATH, tally);
  return tally;
}

function recordPaid({ promptTokens = 0, completionTokens = 0 }) {
  const tally = readTally();
  if (!tally.since) tally.since = Date.now();
  tally.paid.calls += 1;
  tally.paid.promptTokens += promptTokens || 0;
  tally.paid.completionTokens += completionTokens || 0;
  writeAtomic(TALLY_PATH, tally);
  return tally;
}

module.exports = {
  JOBS_DIR,
  TALLY_PATH,
  sessionId,
  assertJobId,
  createJob,
  saveJob,
  readJob,
  listJobs,
  pidAlive,
  reconcile,
  cancelJob,
  readTally,
  recordLocal,
  recordPaid,
};
