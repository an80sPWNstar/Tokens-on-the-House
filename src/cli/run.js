'use strict';

const { request } = require('../http');
const { delegate, DelegationError } = require('../delegate');
const { PROFILES } = require('../quirks');
const { formatReport, formatFailure } = require('../report');
const fs = require('fs');
const path = require('path');
const { flag, thinkFlag, multiFlag, resolvePrompt } = require('./util');

const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** --image=P, repeatable. Returns [{mime, b64}]; throws a message for the user. */
function loadImages(args) {
  return multiFlag(args, 'image').map((p) => {
    const mime = IMAGE_MIME[path.extname(p).slice(1).toLowerCase()];
    if (!mime) throw new Error(`--image ${p}: unsupported type (use png, jpg, jpeg, webp or gif)`);
    if (!fs.existsSync(p)) throw new Error(`--image ${p}: no such file`);
    let buf;
    try {
      if (!fs.statSync(p).isFile()) throw new Error('not a file');
      buf = fs.readFileSync(p);
    } catch {
      throw new Error(`--image ${p}: cannot read that file`);
    }
    return { mime, b64: buf.toString('base64') };
  });
}

async function cmdRun(config, args) {
  let images;
  try {
    images = loadImages(args);
  } catch (err) {
    console.error(`\n  ${err.message}\n`);
    process.exitCode = 1;
    return;
  }
  let prompt = resolvePrompt(args);
  // Captured before input files are appended: "did the caller state a task"
  // must be judged on their own text, not on the material.
  const basePrompt = (prompt || '').trim();

  // File transport is the default path for raw material: rg/cat into a file,
  // then --input-file. The content goes straight from disk into the request
  // body — it never rides through an agent's context to get here.
  const inputFiles = multiFlag(args, 'input-file');
  const sliceArg = flag(args, 'slice');

  // --slice[=N]: split each input file into ~N-token slices (default 2500) on
  // top-level boundaries, one delegation per slice. Slices beat bundles for
  // judgment work (measured 2026-07-31: a 28-44k bundle missed a severe bug
  // that a 1.2k slice caught); this makes the better shape one flag instead
  // of a manual rg/sed session.
  let units = null;
  if (sliceArg && inputFiles.length) {
    const { slice } = require('../slice');
    const sliceTokens = sliceArg === true ? 2500 : Number(sliceArg);
    if (!Number.isInteger(sliceTokens) || sliceTokens < 1) {
      console.error('\n  --slice takes a positive integer token budget, e.g. --slice=2500\n');
      process.exitCode = 1;
      return;
    }
    const estimate = (t) => Math.ceil(t.length / 4);
    const profileName = typeof flag(args, 'profile') === 'string' ? flag(args, 'profile') : config.profile;
    const limit = PROFILES[profileName] && PROFILES[profileName].maxInputTokens;
    const allowBig = Boolean(flag(args, 'allow-big-input'));
    let effectiveSlice = sliceTokens;
    if (limit && !allowBig) {
      const reserve = estimate(prompt || '') + estimate(PROFILES[profileName].systemSuffix || '') + 150;
      const room = limit - reserve;
      if (room < 600) {
        console.error(
          `\n  --slice: the prompt alone is ~${estimate(prompt || '')} tokens; the ${profileName} profile caps prompt + slice at ~${limit}, leaving ~${Math.max(room, 0)} for the input.\n` +
          '  Trim the prompt (embed only the spec sections the sliced code needs), or pass --allow-big-input.\n'
        );
        process.exitCode = 1;
        return;
      } else if (room < sliceTokens) {
        effectiveSlice = room;
        console.error(`[lanllm] --slice: prompt is ~${estimate(prompt || '')} tokens; slicing at ~${room} (not ${sliceTokens}) so each call fits the ${profileName} profile's ~${limit} limit\n`);
      }
    }
    units = [];
    for (const f of inputFiles) {
      const parts = slice(fs.readFileSync(f, 'utf8'), { maxTokens: effectiveSlice });
      parts.forEach((p, i) => {
        units.push({
          prompt:
            `${prompt || ''}\n--- INPUT ${f} (lines ${p.startLine}-${p.endLine}, slice ${i + 1}/${parts.length}) ---\n` +
            p.content,
          tag: `${f}:${p.startLine}-${p.endLine}`,
        });
      });
    }
  } else if (inputFiles.length) {
    const parts = [prompt || ''];
    for (const f of inputFiles) {
      parts.push(`\n--- INPUT ${f} ---\n${fs.readFileSync(f, 'utf8')}`);
    }
    prompt = parts.join('\n');
  }

  if (!units && (!prompt || !prompt.trim())) {
    console.error(
      '\n  no prompt. Use --prompt-file=<path>, pipe it on stdin, or --prompt="..." for one-liners.\n' +
        '  Raw material (logs, code, diffs) goes in --input-file=<path>, repeatable.\n'
    );
    process.exitCode = 1;
    return;
  }

  const systemFile = flag(args, 'system-file');
  const system = systemFile && systemFile !== true
    ? fs.readFileSync(systemFile, 'utf8')
    : (typeof flag(args, 'system') === 'string' ? flag(args, 'system') : null);

  const maxTokens = flag(args, 'max-tokens');
  const reporting = flag(args, 'verbose') ? 'verbose' : config.reporting;
  const label = typeof flag(args, 'label') === 'string' ? flag(args, 'label') : null;
  const deadlineArg = flag(args, 'deadline');
  // flag() is null when absent and true for a bare --deadline; a bare flag
  // is a typo, not a one-second deadline.
  const deadlineSecs = deadlineArg === null ? null : Number(deadlineArg === true ? NaN : deadlineArg);
  if (deadlineSecs !== null && !(deadlineSecs > 0)) {
    console.error('\n  --deadline takes a number of seconds greater than 0, e.g. --deadline=300\n');
    process.exitCode = 1;
    return;
  }

  const common = {
    profile: typeof flag(args, 'profile') === 'string' ? flag(args, 'profile') : config.profile,
    boxName: typeof flag(args, 'box') === 'string' ? flag(args, 'box') : null,
    maxTokens: maxTokens ? Number(maxTokens) : config.maxTokens,
    allowBigInput: !!flag(args, 'allow-big-input'),
    // Every unit and lens call gets the same images, slices included.
    images,
    effort: typeof flag(args, 'effort') === 'string' ? flag(args, 'effort') : null,
    thinking: thinkFlag(args),
    // Several lenses or slices go out at once and take turns on the box; say
    // so, or a queued call reads as a hang.
    onQueue: (q) => console.error(`  [lanllm] queued for ${q.box}: ${q.ahead} ahead`),
    deadlineMs: deadlineSecs ? deadlineSecs * 1000 : null,
    onProgress: (p) => {
      if (p.phase === 'prefill') console.error(`  [lanllm] ${p.box}: prefill, ${p.prefilled} prompt tokens in (${p.seconds}s)`);
      else if (p.phase === 'decode') console.error(`  [lanllm] ${p.box}: decoding, ${p.decoded} tokens out (${p.seconds}s)`);
      else if (p.phase === 'other') console.error(`  [lanllm] ${p.box}: busy with another client's request (${p.seconds}s)`);
    },
    // The model cites the filename it can see in the material, not the path we
    // read it from, so the quote check has to look in the --input-file dirs as
    // well as cwd. Without this, running lanllm from anywhere else drops every
    // finding with "cannot read" (hit 2026-08-23).
    searchDirs: inputFiles.map((f) => path.dirname(path.resolve(f))),
  };

  // Material with no task statement makes a judgment model narrate the
  // material instead of judging it (measured 2026-08-23: a lens-only sliced
  // review returned 13 "findings" that were an enumeration of the file's if
  // statements, all quote-valid, none a defect). Warn, don't block — the
  // profile contract still rides in the system prompt.
  const profileName =
    typeof flag(args, 'profile') === 'string' ? flag(args, 'profile') : config.profile;
  if (inputFiles.length && !basePrompt && PROFILES[profileName]?.kind === 'judgment') {
    console.error(
      '\n[lanllm] warning: input files but no task prompt — a judgment profile with nothing to ' +
        'judge against narrates the material. State what to look for with --prompt or --prompt-file.\n'
    );
  }

  // One call per slice per lens. Same prompt on two boxes is the same model
  // twice — diversity comes from the lens, not the hardware, and the data-loss
  // bug in the 2026-07-31 test was caught only by the box carrying the
  // boundary lens.
  const lenses = multiFlag(args, 'lens');
  const unitList = units || [{ prompt, tag: null }];
  const combos = [];
  for (const u of unitList) {
    for (const lens of lenses.length ? lenses : [null]) combos.push({ unit: u, lens });
  }
  const runs = combos.map(({ unit, lens }) =>
    delegate(config, {
      ...common,
      prompt: unit.prompt,
      system: lens
        ? `${system ? system + '\n\n' : ''}Your lens for this pass: ${lens}. Examine the input only ` +
          'through this lens; anything outside it belongs to another pass.'
        : system,
      label: [label || (unit.tag || lens ? 'run' : null), unit.tag, lens].filter(Boolean).join(':') || null,
    })
  );

  const settled = await Promise.allSettled(runs);
  const raw = !!flag(args, 'raw');

  settled.forEach((s, i) => {
    const { unit, lens } = combos[i];
    const head = [unit.tag, lens ? `lens: ${lens}` : null].filter(Boolean).join(' · ');
    if (s.status === 'rejected') {
      const err = s.reason;
      if (!(err instanceof DelegationError)) throw err;
      console.error('\n' + (head ? `[${head}]\n` : '') + formatFailure(err.job, err) + '\n');
      process.exitCode = 1;
      return;
    }
    const job = s.value;
    // Content on stdout, report on stderr: the caller can capture the answer
    // without the report contaminating it, and still see the report.
    console.error('\n' + formatReport(job, reporting) + '\n');
    if (head) process.stdout.write(`--- ${head} ---\n`);
    // The quote-checked content is the answer; the unchecked original stays in
    // the job record and behind --raw.
    const out = !raw && job.result.validated != null ? job.result.validated : job.result.content;
    process.stdout.write(out + '\n');
    for (const w of job.result.warnings) console.error(`\n[lanllm] warning: ${w}\n`);
  });
}

module.exports = { cmdRun };
