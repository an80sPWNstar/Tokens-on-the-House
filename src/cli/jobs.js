'use strict';

const { recordUnfit, clearWaiver, activeWaiver, DEFAULT_TTL_MS } = require('../waiver');
const { formatReport, formatFailure, formatTally, shortModel } = require('../report');
const jobs = require('../jobs');
const { flag } = require('./util');

function cmdJobs(args) {
  const list = jobs.listJobs({ all: !!flag(args, 'all') });
  if (!list.length) {
    console.log(`\n  no jobs recorded for session "${jobs.sessionId()}" (try --all)\n`);
    return;
  }
  console.log('');
  for (const j of list) {
    const when = new Date(j.createdAt).toISOString().slice(11, 19);
    const state = j.state.toUpperCase().padEnd(9);
    const out = j.result?.usage?.completionTokens ?? '-';
    console.log(
      `  ${state} ${j.id}  ${when}  ${j.server?.name || '?'}  ${shortModel(j.server?.model)}  out ${out}` +
        (j.label ? `  "${j.label}"` : '')
    );
  }
  console.log('');
}

function cmdResult(args) {
  const id = args.find((a) => !a.startsWith('--'));
  if (!id) {
    console.error('\n  usage: lanllm result <job-id> [--verbose]\n');
    process.exitCode = 1;
    return;
  }
  let job;
  try {
    job = jobs.readJob(id);
  } catch (err) {
    // A malformed id is a typo, not a crash. Stack traces here read as broken
    // software and hide the one line that says what to type instead.
    console.error(`\n  ${err.message}\n  list them with: lanllm jobs --all\n`);
    process.exitCode = 1;
    return;
  }
  if (!job) {
    console.error(`\n  no job "${id}" on record\n`);
    process.exitCode = 1;
    return;
  }
  if (job.state === 'running') {
    console.error(`\n  ${id} is still running (started ${Math.round((Date.now() - job.createdAt) / 1000)}s ago)\n`);
    return;
  }
  if (job.state === 'stale' || job.state === 'cancelled') {
    console.error(`\n  ${id} is ${job.state}: ${job.error}\n`);
    process.exitCode = 1;
    return;
  }
  if (job.state === 'failed') {
    console.error('\n' + formatFailure(job, { message: job.error, hint: job.hint }) + '\n');
    process.exitCode = 1;
    return;
  }
  console.error('\n' + formatReport(job, flag(args, 'verbose') ? 'verbose' : 'compact') + '\n');
  const out = !flag(args, 'raw') && job.result.validated != null ? job.result.validated : job.result.content;
  process.stdout.write(out + '\n');
}

function cmdCancel(args) {
  const all = !!flag(args, 'all');
  const id = args.find((a) => !a.startsWith('--'));
  if (!all && !id) {
    console.error('\n  usage: lanllm cancel <job-id> | --all\n');
    process.exitCode = 1;
    return;
  }
  // With --all, only this session's running jobs are in scope.
  const targets = all
    ? jobs.listJobs({ limit: Infinity }).filter((j) => j.state === 'running').map((j) => j.id)
    : [id];
  if (all && !targets.length) {
    console.log(`\n  no running jobs for session "${jobs.sessionId()}"\n`);
    return;
  }
  console.log('');
  for (const tid of targets) {
    let r;
    try {
      r = jobs.cancelJob(tid);
    } catch (err) {
      // A bad id shape is a typo, not a crash.
      console.error(`  ${err.message}`);
      process.exitCode = 1;
      continue;
    }
    if (r.ok) {
      console.log(`  cancelled ${tid} (pid ${r.job.pid})`);
    } else {
      console.error(`  not cancelled ${tid}: ${r.reason}`);
      process.exitCode = 1;
    }
  }
  console.log('');
}

function cmdTally() {
  console.log('\n' + formatTally() + '\n');
}

function cmdUnfit(args) {
  if (flag(args, 'clear')) {
    const had = clearWaiver();
    console.log(had ? '\n  waiver cleared.\n' : '\n  no active waiver.\n');
    return;
  }
  const reason = args.filter((a) => !a.startsWith('--')).join(' ').trim();
  if (!reason) {
    const w = activeWaiver();
    if (w) {
      console.log(
        `\n  active waiver: "${w.reason}" (expires in ${Math.max(0, Math.round((w.expiresAt - Date.now()) / 60000))} min)\n`
      );
      return;
    }
    console.error('\n  usage: lanllm unfit <reason the task cannot go local>   (or --clear)\n');
    process.exitCode = 1;
    return;
  }
  const minutes = flag(args, 'minutes');
  const w = recordUnfit(reason, {
    ttlMs: minutes && minutes !== true ? Number(minutes) * 60 * 1000 : DEFAULT_TTL_MS,
  });
  console.log(
    `\n  recorded: "${w.reason}" — the hook passes paid subagents for ` +
      `${Math.round((w.expiresAt - w.at) / 60000)} minutes.\n`
  );
}

module.exports = { cmdJobs, cmdResult, cmdCancel, cmdTally, cmdUnfit };
