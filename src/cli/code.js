'use strict';

const { DelegationError } = require('../delegate');
const { runCodeLoop } = require('../toolloop');
const { shortModel } = require('../report');
const fs = require('fs');
const { flag, thinkFlag, multiFlag } = require('./util');

/**
 * The agentic coding loop: spec + workspace + test command, and a local box
 * drives write_file/run_tests/stage_done until the tests pass or a cap hits.
 * The spec is load-bearing — a vague spec measured as the main failure mode,
 * so the help text says so out loud.
 */
async function cmdCode(config, args) {
  const specFiles = multiFlag(args, 'spec-file');
  const testCmds = multiFlag(args, 'test-cmd');
  const workspace = flag(args, 'workspace');

  if (!specFiles.length || !testCmds.length || typeof workspace !== 'string') {
    console.error(
      '\n  usage: lanllm code --spec-file=SPEC --workspace=DIR --test-cmd="CMD" [options]\n\n' +
        '  --spec-file    repeatable: each file is one stage, run in order\n' +
        '  --test-cmd     repeatable: one per spec, or a single command for all stages.\n' +
        '                 Must exit non-zero on failure — the exit code is the verdict.\n' +
        '  --protect=P    repeatable: workspace-relative file or dir the model may not write\n' +
        '                 (.git/ is always protected; protect your test files)\n' +
        '  --allow-write=P repeatable: the only files or dirs the model may write; any\n' +
        '                 other write is refused (default: anything not protected)\n' +
        '  --box=NAME --max-tokens=N(12288) --timecap=SECS(900) --max-turns=N(60)\n' +
        '  --test-timeout=SECS(120) --effort=low|medium|xhigh --think=off|on --label=TEXT\n\n' +
        '  The spec is load-bearing: name files, signatures and edge cases precisely.\n' +
        '  Writes are confined to the workspace — run it in a git tree you can diff.\n'
    );
    process.exitCode = 1;
    return;
  }

  // The test command runs through cmd.exe on Windows, which reads "../x" as the
  // command ".." with a switch. Every run then "fails" whatever the model writes
  // (2026-11-21: 28 minutes of tesla chasing a registry.py that already passed).
  const badSlash = process.platform === 'win32' && testCmds.find((c) => /^\s*"?\.{1,2}\//.test(c));
  if (badSlash) {
    console.error(
      `\n  --test-cmd starts with a forward-slash relative path, which cmd.exe cannot run:\n    ${badSlash}\n` +
        '  Write the program path with backslashes (..\\..\\.venv\\Scripts\\python.exe).\n'
    );
    process.exitCode = 1;
    return;
  }

  const specs = specFiles.map((f) => fs.readFileSync(f, 'utf8'));
  const timecap = flag(args, 'timecap');
  const maxTurns = flag(args, 'max-turns');
  const maxTokens = flag(args, 'max-tokens');
  const testTimeout = flag(args, 'test-timeout');

  const t0 = Date.now();
  const stamp = () => `${Math.round((Date.now() - t0) / 1000)}s`;

  let job;
  try {
    job = await runCodeLoop(config, {
      specs,
      workspace,
      testCmds,
      protect: multiFlag(args, 'protect'),
      allowWrite: multiFlag(args, 'allow-write'),
      boxName: typeof flag(args, 'box') === 'string' ? flag(args, 'box') : null,
      maxTokens: maxTokens ? Number(maxTokens) : 12288,
      timecapMs: (timecap ? Number(timecap) : 900) * 1000,
      maxTurns: maxTurns ? Number(maxTurns) : 60,
      testTimeoutMs: (testTimeout ? Number(testTimeout) : 120) * 1000,
      effort: typeof flag(args, 'effort') === 'string' ? flag(args, 'effort') : null,
      thinking: thinkFlag(args),
      label: typeof flag(args, 'label') === 'string' ? flag(args, 'label') : null,
      // A ten-minute silent command reads as a hang; one line per event keeps
      // the human (or the calling agent) oriented without echoing content.
      onEvent: (e) => {
        if (e.type === 'write') console.error(`  [${stamp()}] write ${e.file} (${e.bytes} bytes)`);
        else if (e.type === 'queued') console.error(`  [${stamp()}] queued for ${e.box}: ${e.ahead} ahead`);
        else if (e.type === 'tests') console.error(`  [${stamp()}] tests ${e.passed ? 'PASS' : 'fail'}`);
        else if (e.type === 'stage_done')
          console.error(`  [${stamp()}] stage_done #${e.stage + 1} ${e.verified ? 'VERIFIED' : 'rejected — tests still failing'}`);
        else if (e.type === 'stall') console.error(`  [${stamp()}] no tool call — nudged`);
        else if (e.type === 'empty_think') console.error(`  [${stamp()}] empty reply, budget spent on reasoning — thinking disabled, retrying turn`);
        else if (e.type === 'tool') console.error(`  [${stamp()}] ${e.name} ${e.path || ''}${e.invalid ? ' (invalid)' : ''}`);
        else if (e.type === 'refused') console.error(`  [${stamp()}] write ${e.file} REFUSED: ${e.reason}`);
      },
    });
  } catch (err) {
    if (!(err instanceof DelegationError)) throw err;
    console.error(`\n  ${err.message}${err.hint ? `\n  hint: ${err.hint}` : ''}\n`);
    process.exitCode = 1;
    return;
  }

  const l = job.loop;
  const ok = job.state === 'done';
  console.error(
    `\n[lanllm] ${job.server.name} · ${shortModel(job.server.model)} · code loop · ` +
      `${l.stagesCompleted.length}/${job.stages} stage(s) · ${l.llmCalls} calls · ` +
      `in ${job.promptTokens ?? '?'} (last) / out ${l.completionTokens} · ${Math.round(job.seconds)}s · ` +
      `ended: ${l.endedBy}` +
      (l.invalidCalls ? ` · ${l.invalidCalls} invalid tool call(s)` : '') +
      `\n         writes: ${l.writes.map((w) => w.file).filter((v, i, a) => a.indexOf(v) === i).join(', ') || '(none)'}` +
      (l.refusedWrites && l.refusedWrites.length
        ? `\n         refused: ${l.refusedWrites.map((w) => w.file).filter((v, i, a) => a.indexOf(v) === i).join(', ')} (not written; ignore any claim in the summary that they were)`
        : '') +
      `\n         job: ${job.id}\n`
  );
  if (l.stageSummaries.length) process.stdout.write(l.stageSummaries.join('\n') + '\n');
  if (!ok) {
    console.error(`  ${job.error}\n`);
    process.exitCode = 1;
  }
}

module.exports = { cmdCode };
