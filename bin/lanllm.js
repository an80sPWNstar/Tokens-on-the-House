#!/usr/bin/env node
'use strict';

const { loadConfig, ConfigError } = require('../src/config');
const { flag } = require('../src/cli/util');
const { cmdProbe } = require('../src/cli/probe');
const { cmdRun } = require('../src/cli/run');
const { cmdCode } = require('../src/cli/code');
const { cmdArena } = require('../src/cli/arena');
const { cmdJobs, cmdResult, cmdCancel, cmdTally, cmdUnfit } = require('../src/cli/jobs');
const { cmdSetup, cmdConfig, cmdAdd } = require('../src/cli/setup');
const { cmdSync } = require('../src/cli/sync');

const USAGE = `
lanllm — delegate work to a local LLM server

  lanllm probe [--fresh] [--tokens=N] [--vision] [--thinking]
      Probe configured servers: liveness, backend, real caps, current load.
      With --tokens, also shows which box would be chosen and why the rest were not.
      With --thinking, detect which thinking control method works for each server+model.

  lanllm run [--prompt-file=P | --prompt="..."] [--input-file=P ...] [--system-file=P]
             [--profile=code|prose|review|critique|codegen|ingest] [--lens=X ...]
             [--slice[=TOKENS]] [--box=NAME] [--max-tokens=N] [--label=TEXT]
             [--image=P ...] [--allow-big-input] [--effort=medium] [--think=off|on] [--deadline=SECS] [--raw] [--verbose]
      Delegate one task to a local box. Prompt may also be piped on stdin.
      --deadline=SECS caps the whole call, time spent queued included; past it
      the request is dropped, which frees the box's slot. Default: no deadline.
      Raw material (code, logs, diffs) goes in --input-file — produce it with a
      shell redirect (rg ... > raw.txt) so it never rides through model context.
      --image=P (repeatable; png, jpg, jpeg, webp, gif) sends the picture with the
      prompt. Needs a box whose probe shows vision yes; without one the call is refused.
      --lens is repeatable and fans out one call per lens (correctness, boundary
      conditions, ...) — measured to beat one big call every time.
      --slice splits each input file into ~2500-token slices (or --slice=N) on
      top-level code boundaries and fans out one call per slice per lens —
      the measured-better shape for review: slices beat bundles.
      review profile: findings come back quote-checked against the cited files;
      dropped findings are counted in the report, --raw prints the unchecked answer.
      Judgment profiles (review, critique) refuse inputs over ~3k tokens — slice
      and fan out instead, or --allow-big-input to override.
      --think=off turns the model's thinking off for this call regardless of the
      budget. Use it for generation whose answer is long literal output — a file,
      a template, a stylesheet, a document. On the MoE Qwen3.6 such a call spends
      the whole budget on reasoning and returns nothing, at 8k and 16k alike;
      raising --max-tokens does not fix it. Leave thinking on for judgment work
      with short answers (review, critique). --think=on turns it on for a profile
      that defaults to off (ingest, prose), for example a plan or design draft
      that is judgment work; before 2026-11-21 it was accepted and ignored.
      --effort is xhigh|medium|low for models that read it. Reasoning models
      default to medium here because their own default is the expensive end:
      xhigh costs several times the wall clock and sometimes returns nothing.
      Answer goes to stdout, the delegation report to stderr.
      Run it as a background job — a large prompt takes minutes.

  lanllm code --spec-file=SPEC --workspace=DIR --test-cmd="CMD"
              [--spec-file=SPEC2 ...] [--test-cmd="CMD2" ...] [--protect=PATH ...]
              [--box=NAME] [--max-tokens=N] [--timecap=SECS] [--max-turns=N]
              [--test-timeout=SECS] [--effort=low|medium|xhigh] [--think=off|on] [--label=TEXT]
      Agentic coding loop on a local box: the model reads the workspace, writes
      files, runs your test command, and calls stage_done; the loop verifies by
      actually running the tests before accepting. Repeatable --spec-file makes
      stages, run in order. The model never picks commands — only your --test-cmd
      runs, and its exit code is the verdict. Writes are confined to the
      workspace; .git/ and --protect paths are refused. The spec is load-bearing:
      name files, signatures and edge cases precisely. Run it in a git tree.

  lanllm jobs [--all]
      Recent delegations for this session, or every session.

  lanllm result <job-id> [--verbose]
      Reprint a finished job's answer and report.

  lanllm cancel <job-id> | --all
      Call off a running job (or every running job in this session) by ending
      its client process, which drops the connection and frees the box's slot.
      Records whose client died on its own show as STALE in lanllm jobs.

  lanllm hw [--json] [--save]
      What this machine is: GPUs, VRAM, compute capability, and what that class
      of card is good for. Local only -- nothing is read over the network beyond
      127.0.0.1, because a config that claims to know a remote box's hardware
      goes stale the first time someone swaps a card. --save records it under
      localHardware; the loaded model is never saved, only probed.

  lanllm tally
      Cumulative local-vs-paid token estimate.

  lanllm add <host[:port]> [--name=X] [--backend=Y]
      Add a server to the user config.

  lanllm setup
      Interactive wizard: servers, optional LAN discovery (with consent),
      strictness (off|warn|deny), reporting. Prints the Claude Code hook snippet.

  lanllm unfit <reason> [--minutes=N]
      Record why the current task cannot go local. The PreToolUse hook passes
      paid subagents while the waiver is fresh (default 10 min). --clear removes it.

  lanllm sync [--apply]
      Compare ~/.claude, ~/.claude-orca* and claude-swap profiles; --apply copies missing hooks and skills from ~/.claude. Never deletes.

  lanllm config
      Show the merged configuration and where it came from.
`;

async function main() {
  const [, , cmd, ...args] = process.argv;

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`\n  config error: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

async function cmdHw(config, args) {
  const { detectLocalHardware } = require('../src/hardware');
  const hw = await detectLocalHardware({ port: 8080 });

  if (flag(args, 'json')) {
    console.log(JSON.stringify(hw, null, 2));
  } else {
    console.log('');
    console.log(`  ${hw.host}  (${hw.platform})`);
    console.log('');
    if (!hw.cards.length) {
      console.log('  no GPU detected');
    } else {
      for (const c of hw.cards) {
        const vram = c.memoryMiB ? `${(c.memoryMiB / 1024).toFixed(0)} GB` : 'unknown VRAM';
        const cap = c.computeCap ? `compute ${c.computeCap}` : 'compute unknown';
        console.log(`  [${c.index}] ${c.name}  ${vram}  ${cap}`);
        for (const n of c.notes) console.log(`        ${n}`);
      }
    }
    console.log('');
    for (const line of hw.summary) console.log(`  ${line}`);
    console.log('');
  }

  if (flag(args, 'save')) {
    const { saveUserConfig } = require('../src/config');
    // Stored under its own key and stamped. It is a description of THIS
    // machine's metal, which changes only when someone opens the case — unlike
    // the loaded model, which is a live fact and is deliberately not persisted.
    saveUserConfig({ ...config, localHardware: { ...hw, server: undefined } });
    console.log('  saved to ~/.lanllm/config.json under localHardware');
    console.log('');
  }
  return 0;
}

  switch (cmd) {
    case 'probe':
      return cmdProbe(config, args);
    case 'run':
      return cmdRun(config, args);
    case 'code':
      return cmdCode(config, args);
    case 'arena':
      return cmdArena(config, args);
    case 'jobs':
      return cmdJobs(args);
    case 'result':
      return cmdResult(args);
    case 'cancel':
      return cmdCancel(args);
    case 'tally':
      return cmdTally();
    case 'add':
      return cmdAdd(config, args);
    case 'setup':
      return cmdSetup(config);
    case 'unfit':
      return cmdUnfit(args);
    case 'hw':
      return cmdHw(config, args);
    case 'sync':
      return cmdSync(args);
    case 'config':
      return cmdConfig(config);
    default:
      console.log(USAGE);
      if (cmd) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`\n  unexpected: ${err.stack}\n`);
  process.exitCode = 1;
});
