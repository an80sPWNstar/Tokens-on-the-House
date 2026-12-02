'use strict';

const { readTally } = require('./jobs');

/**
 * The delegation report.
 *
 * The report is not decoration. The whole project rests on delegation being
 * visible: the user asked for box, content, and token counts on every call
 * precisely so that a silent skip back to a paid model is impossible to miss.
 *
 * compact (default) — one line: box, model, tokens in/out, seconds
 * verbose           — adds what was sent, what the quirks table did, and notes
 */

function fmtNum(n) {
  if (n == null) return '?';
  return n >= 10000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function shortModel(model) {
  if (!model) return 'unknown';
  // Model names are often full paths on llama.cpp. The basename is the part a
  // human recognizes.
  const base = String(model).split(/[\\/]/).pop();
  return base.replace(/\.gguf$/i, '');
}

function compactLine(job) {
  const inTok = fmtNum(job.promptTokens);
  const outTok = fmtNum(job.result?.usage?.completionTokens);
  const secs = job.seconds != null ? `${job.seconds.toFixed(1)}s` : '?';
  // Rate is generation time only. Routing probes every configured box first,
  // and charging that to the model makes a fast box look slow on short output.
  const genSecs = job.genSeconds ?? job.seconds;
  // Below a couple of dozen tokens the figure is prefill and queueing, not
  // decode speed — a 42 tok/s box reads as 2.3 on a two-word answer. Better no
  // number than a wrong one someone might act on.
  const outTokens = job.result?.usage?.completionTokens;
  const rate = outTokens >= 20 && genSecs ? ` ${(outTokens / genSecs).toFixed(1)} tok/s` : '';
  // The quote check is part of delegation visibility: "7 findings, 5 dropped"
  // changes what the answer is worth, so it belongs on the one line everyone
  // reads.
  const v = job.validation
    ? ` · quotes ${job.validation.kept} kept / ${job.validation.dropped} dropped` +
      (job.validation.unverified ? ` / ${job.validation.unverified} UNKNOWN` : '')
    : '';
  return `[lanllm] ${job.server.name} · ${shortModel(job.server.model)} · ${job.profile} · in ${inTok} / out ${outTok} · ${secs}${rate}${v} · job ${job.id}`;
}

function verboseBlock(job) {
  const lines = [compactLine(job)];
  lines.push(`         job:     ${job.id}`);
  lines.push(`         backend: ${job.server.backend}  ${job.server.url}`);
  lines.push(`         quirks:  ${job.quirks.entry} (${job.quirks.source})`);
  if (job.applied?.length) lines.push(`         applied: ${job.applied.join(', ')}`);
  for (const d of job.dropped || []) {
    lines.push(`         dropped: ${d.field} — ${d.reason}`);
  }
  lines.push(`         ceiling: ${job.maxTokens} max_tokens`);
  if (job.result?.finishReason) lines.push(`         finish:  ${job.result.finishReason}`);
  for (const n of job.notes || []) lines.push(`         note:    ${n}`);
  for (const a of job.attempts || []) {
    if (!a.ok) lines.push(`         attempt ${a.attempt} failed: ${a.error} → ${a.action}`);
  }
  return lines.join('\n');
}

function formatReport(job, mode = 'compact') {
  return mode === 'verbose' ? verboseBlock(job) : compactLine(job);
}

/** A failed job still gets a report — a silent failure is how work drifts back
 *  to a paid model without anyone deciding to. */
function formatFailure(job, err) {
  const lines = [];
  lines.push(`[lanllm] FAILED${job ? ` on ${job.server.name}` : ''}: ${err.message}`);
  if (err.hint) {
    const hint = typeof err.hint === 'string' ? err.hint : JSON.stringify(err.hint);
    // Hints carry lists — every rejected box and why. Indent continuations so
    // the reason stays attached to the failure instead of falling out of it.
    const [first, ...rest] = hint.split('\n');
    lines.push(`         hint: ${first.trim()}`);
    for (const r of rest) lines.push(`               ${r.trim()}`);
  }
  if (job?.id) lines.push(`         job:  ${job.id}`);
  for (const a of job?.attempts || []) {
    if (!a.ok) lines.push(`         attempt ${a.attempt}: ${a.error} → ${a.action}`);
  }
  if (job?.alternatives?.length) {
    lines.push('         other boxes:');
    for (const r of job.alternatives) lines.push(`           ${r.name}: ${r.reason}`);
  }
  // Said out loud every time, because this is the one rule the project exists
  // to enforce and the moment of failure is exactly when it gets broken.
  lines.push('         not falling back to a paid model — fix the request and retry, or decide to pay deliberately');
  return lines.join('\n');
}

function formatTally() {
  const t = readTally();
  const localTotal = t.local.promptTokens + t.local.completionTokens;
  const paidTotal = t.paid.promptTokens + t.paid.completionTokens;
  const share = localTotal + paidTotal > 0 ? Math.round((localTotal / (localTotal + paidTotal)) * 100) : 0;

  const since = t.since ? new Date(t.since).toISOString().slice(0, 10) : 'unknown';
  const lines = [
    `[lanllm] tally since ${since} (estimate)`,
    `         local: ${t.local.calls} calls, ${fmtNum(localTotal)} tokens, ${Math.round(t.local.seconds)}s`,
    `         paid:  ${t.paid.calls} calls, ${fmtNum(paidTotal)} tokens (only what passed through lanllm)`,
    `         local share of what lanllm saw: ${share}%`,
    '         this measures what was offloaded, not what could have been — paid work that never',
    '         touched lanllm is invisible to it.',
  ];
  return lines.join('\n');
}

module.exports = { formatReport, formatFailure, formatTally, compactLine, shortModel };
