'use strict';

/**
 * Local hardware detection.
 *
 * Answers one question: what is THIS machine, and what is it good for?
 *
 * Deliberately local-only. Nothing here touches the network beyond
 * 127.0.0.1 — no LAN scan, no reaching a peer box for its `nvidia-smi`. A
 * machine describes itself; if you want to know what another box has, ask that
 * box to run this. That constraint is the whole point: a config that claims to
 * know a remote machine's hardware goes stale the first time someone swaps a
 * card, and nobody notices because the claim reads as fact.
 *
 * The capability notes are derived from the measured call matrix
 * (bench/agentic-matrix-2026-08-26). They describe what a class of card is
 * good FOR, never what model is loaded on it — the model is a live fact, read
 * from the server, and never written down as a permanent claim.
 */

const { execFile } = require('node:child_process');
const { tryGet } = require('./http');

const EXEC_TIMEOUT_MS = 6000;

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: EXEC_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      // A missing tool is the normal case on a box with no GPU of that vendor.
      // It is not an error worth surfacing, only an absence worth recording.
      if (err) return resolve(null);
      resolve(String(stdout || '').trim());
    });
  });
}

/**
 * Compute capability decides two things that matter to us and nothing else:
 * whether the card can train (unsloth needs >= 7.0) and whether it is a
 * generation whose dense-model throughput collapses.
 *
 * Pascal is called out by name because it is the trap we actually hit: a dense
 * 27B on P100s measured 9.5 tok/s against 46 for a same-size MoE, and the
 * symptom presents as "the box is slow today" rather than as an error.
 */
function classifyCard({ name, memoryMiB, computeCap }) {
  const cap = Number.parseFloat(computeCap);
  const vram = Number.isFinite(memoryMiB) ? memoryMiB : 0;
  const notes = [];

  const canTrain = Number.isFinite(cap) && cap >= 7.0;
  notes.push(
    canTrain
      ? 'can fine-tune (compute >= 7.0)'
      : `cannot fine-tune: compute ${Number.isFinite(cap) ? cap.toFixed(1) : 'unknown'} is below the 7.0 unsloth floor`
  );

  if (Number.isFinite(cap) && cap < 7.0) {
    notes.push('pre-Volta: dense models decode several times slower here than a same-size MoE — prefer MoE weights');
  }

  // VRAM bands, stated as what fits rather than as a score. Figures are the
  // model file plus KV cache headroom, not the raw file size.
  if (vram >= 40000) notes.push('fits a 27B at Q8 with room for long context');
  else if (vram >= 22000) notes.push('fits a 27B at Q6 with a large context, or QLoRA training of a 27B at batch 1');
  else if (vram >= 14000) notes.push('fits a mid-size model, or serves a vision projector alongside another card');
  else if (vram > 0) notes.push('too small to serve a 27B alone; useful for a projector or a small draft model');

  return { canTrain, notes };
}

async function detectNvidia() {
  const out = await run('nvidia-smi', [
    '--query-gpu=index,name,memory.total,compute_cap,driver_version',
    '--format=csv,noheader,nounits',
  ]);
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .map((line) => line.split(',').map((f) => f.trim()))
    .filter((f) => f.length >= 4)
    .map(([index, name, memory, computeCap, driver]) => {
      const memoryMiB = Number.parseInt(memory, 10);
      const card = { vendor: 'nvidia', index: Number.parseInt(index, 10), name, memoryMiB, computeCap, driver };
      return { ...card, ...classifyCard(card) };
    });
}

async function detectAmd() {
  // rocm-smi's JSON shape has moved between releases, so this reads the plain
  // table and takes only what is stable: a name and a VRAM figure.
  const out = await run('rocm-smi', ['--showproductname', '--showmeminfo', 'vram', '--csv']);
  if (!out) return [];
  return out
    .split(/\r?\n/)
    .slice(1)
    .map((l) => l.split(',').map((f) => f.trim()))
    .filter((f) => f.length >= 2 && f[0])
    .map((fields, i) => ({
      vendor: 'amd',
      index: i,
      name: fields[1] || 'unknown AMD GPU',
      memoryMiB: null,
      computeCap: null,
      driver: null,
      canTrain: false,
      notes: ['AMD path is untested here — treat capability notes as unknown until measured'],
    }));
}

/**
 * The server on this machine, if there is one. Localhost only, on purpose.
 * Reports what is loaded RIGHT NOW; nothing here is written down as a durable
 * fact about the machine.
 */
async function detectLocalServer(port = 8080) {
  const base = `http://127.0.0.1:${port}`;
  // tryGet resolves null when nothing answered at all, and resolves a response
  // with a non-2xx status when a server answered but is not ready. Those are
  // different facts: llama.cpp binds its port immediately and returns 503 for
  // the minutes it takes to make a large model resident, and calling that
  // "down" is how a whole session's free capacity goes unused.
  const models = await tryGet(`${base}/v1/models`, { timeoutMs: 3000 });
  if (!models) return { present: false, loading: false, status: null, model: null };
  if (models.status >= 400) {
    return { present: true, loading: true, status: models.status, model: null };
  }
  const props = await tryGet(`${base}/props`, { timeoutMs: 3000 });
  const list = models.json?.models || models.json?.data || [];
  return {
    present: true,
    loading: false,
    status: models.status,
    model: list[0]?.name || list[0]?.id || null,
    contextTotal: props?.json?.default_generation_settings?.n_ctx ?? null,
    slots: props?.json?.total_slots ?? null,
    modalities: props?.json?.modalities ?? null,
  };
}

/**
 * What this machine should be asked to do, given its cards. Advice only — the
 * routing decision still belongs to the caller and to the live probe.
 */
function summarize(cards, server) {
  const lines = [];
  if (!cards.length) {
    lines.push('no GPU detected — this machine is a client, not a host');
    return lines;
  }
  const best = cards.reduce((a, b) => ((b.memoryMiB || 0) > (a.memoryMiB || 0) ? b : a));
  lines.push(`largest card: ${best.name} (${best.memoryMiB ? `${(best.memoryMiB / 1024).toFixed(0)} GB` : 'unknown VRAM'})`);
  if (cards.some((c) => c.canTrain)) lines.push('fine-tuning is possible here');
  else lines.push('serve only: no card meets the compute 7.0 training floor');
  if (cards.some((c) => Number.parseFloat(c.computeCap) < 7.0)) {
    lines.push('prefer MoE weights over dense: pre-Volta cards collapse on dense throughput');
  }
  if (server?.present && server.model) lines.push(`serving now: ${server.model}`);
  else if (server?.loading) lines.push('a server is up on this machine but the model is not resident yet');
  else lines.push('no local server on 127.0.0.1:8080');
  return lines;
}

async function detectLocalHardware({ port = 8080 } = {}) {
  const [nvidia, amd, server] = await Promise.all([detectNvidia(), detectAmd(), detectLocalServer(port)]);
  const cards = [...nvidia, ...amd];
  return {
    detectedAt: new Date().toISOString(),
    host: require('node:os').hostname(),
    platform: process.platform,
    cards,
    server,
    summary: summarize(cards, server),
  };
}

module.exports = { detectLocalHardware, detectLocalServer, classifyCard, summarize };
