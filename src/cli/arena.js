'use strict';

const { DelegationError } = require('../delegate');
const arena = require('../arena');
const fs = require('fs');
const { flag, multiFlag } = require('./util');

const ARENA_USAGE =
  '\n  usage: lanllm arena <run|grade|report|packet> --spec=FILE [options]\n\n' +
  '  run      seed each workspace, run every contestant on every tier, grade, record\n' +
  '  grade    re-grade what is on disk now (use after an external contestant finishes)\n' +
  '  report   render the scorecard from the ledger  [--markdown]\n' +
  '  packet   print the instruction block for an external contestant\n\n' +
  '  --tier=ID         repeatable; default every tier in the spec, in order\n' +
  '  --contestant=ID   repeatable; default every contestant\n' +
  '  --deadline=HH:MM  wall-clock stop; overrides the spec. Tiers that cannot fit\n' +
  '                    in what is left are skipped and recorded as skipped.\n';

async function cmdArena(config, args) {
  const sub = args.find((a) => !a.startsWith('-'));
  const specFlag = flag(args, 'spec');
  if (!sub || typeof specFlag !== 'string') {
    console.error(ARENA_USAGE);
    process.exitCode = 1;
    return;
  }

  let spec;
  try {
    spec = arena.loadSpec(specFlag);
  } catch (err) {
    console.error(`\n  ${err.message}\n`);
    process.exitCode = 1;
    return;
  }

  const tiers = multiFlag(args, 'tier');
  const players = multiFlag(args, 'contestant');
  const pick = (list, all, what) => {
    if (!list.length) return null;
    for (const id of list) {
      if (!all.some((x) => x.id === id)) throw new DelegationError(`no ${what} "${id}" in this spec`);
    }
    return list;
  };

  try {
    if (sub === 'report') {
      console.log(arena.renderReport(spec, { markdown: !!flag(args, 'markdown') }));
      return;
    }

    if (sub === 'packet') {
      const tierId = tiers[0];
      const cid = players[0];
      const tier = spec.tiers.find((t) => t.id === tierId) || spec.tiers[0];
      const c = spec.contestants.find((x) => x.id === cid);
      if (!c) throw new DelegationError('packet needs --contestant=ID');
      arena.prepareWorkspace(spec, tier, c);
      console.log(arena.externalPacket(spec, tier, c));
      return;
    }

    if (sub === 'grade') {
      const tierList = spec.tiers.filter((t) => !tiers.length || tiers.includes(t.id));
      const playerList = spec.contestants.filter((c) => !players.length || players.includes(c.id));
      for (const tier of tierList) {
        for (const c of playerList) {
          const ws = arena.workspaceDir(spec, tier, c);
          if (!fs.existsSync(ws)) continue;
          const grade = arena.gradeContestant(spec, tier, c);
          arena.record(spec, {
            kind: 'result', tier: tier.id, contestant: c.id, label: c.label || c.id,
            status: 'graded', grade, ws,
            run: { stagesCompleted: grade.gatePassed, stages: grade.gateTotal },
          });
          console.error(
            `  graded ${tier.id}/${c.id}: gate ${grade.gatePassed}/${grade.gateTotal}` +
              (grade.exam ? `, exam ${grade.exam.pass}/${grade.exam.pass + grade.exam.fail}` : '')
          );
        }
      }
      console.log('\n' + arena.renderReport(spec));
      return;
    }

    if (sub !== 'run') {
      console.error(ARENA_USAGE);
      process.exitCode = 1;
      return;
    }

    const deadline = typeof flag(args, 'deadline') === 'string' ? flag(args, 'deadline') : null;
    const deadlineMs = arena.resolveDeadline(deadline || spec.deadline);
    console.error(
      `\n[arena] ${spec.name} · ${spec.tiers.length} tier(s) · ${spec.contestants.length} contestant(s)` +
        (deadlineMs ? ` · deadline ${new Date(deadlineMs).toLocaleString()}` : ' · no deadline') +
        '\n'
    );

    const t0 = Date.now();
    const stamp = () => `${Math.round((Date.now() - t0) / 1000)}s`;
    await arena.runArena(config, spec, {
      tiers: pick(tiers, spec.tiers, 'tier'),
      contestants: pick(players, spec.contestants, 'contestant'),
      deadline,
      onEvent: (e) => {
        if (e.type === 'write') console.error(`  [${stamp()}] write ${e.file} (${e.bytes}b)`);
        else if (e.type === 'tests') console.error(`  [${stamp()}] tests ${e.passed ? 'PASS' : 'fail'}`);
        else if (e.type === 'stage_done')
          console.error(`  [${stamp()}] stage_done #${e.stage + 1} ${e.verified ? 'VERIFIED' : 'rejected'}`);
        else if (e.type === 'stall') console.error(`  [${stamp()}] no tool call — nudged`);
        else if (e.type === 'empty_think') console.error(`  [${stamp()}] empty reply — thinking off, retry`);
      },
    });
    console.log('\n' + arena.renderReport(spec));
  } catch (err) {
    if (!(err instanceof DelegationError)) throw err;
    console.error(`\n  ${err.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { ARENA_USAGE, cmdArena };
