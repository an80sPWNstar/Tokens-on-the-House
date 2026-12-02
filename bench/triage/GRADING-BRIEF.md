# Brief for the grading session (Fable 5, high effort)

Question: how did the LOW-effort orchestrator (this session, rounds 4+5)
perform vs the HIGH-effort orchestrator (earlier session today, rounds 1-3)?

Compare:
- Earlier session: `bench/usagemeter/REPORT.md` rounds 1-3 (high-effort
  instructor; 3 documented instructor errors, all ritual-caught).
- This session: `bench/usagemeter/REPORT.md` round 4 (low, rerun of 1+2) and
  `bench/triage/` round 5 (low, brand-new vague-spec bench).

Primary evidence, this session:
- `bench/triage/ORCHESTRATOR-LOG.md` — append-only self-audit: 7 mistakes
  (R4-1..3, O-1..5), causes, catch mechanism (ritual vs post-hoc vs
  unfixable), claim that 0 reached deliverables. VERIFY that claim, don't
  trust it: recompute scores from workspaces + truth files, re-run probes
  (`node probe.mjs <ws> all`, `node probe.mjs reference all`), audit specs/
  generator/probes for design errors the author missed, check regrade
  judgments (O-4) and the O-5 leak's impact reasoning.
- `bench/triage/REPORT.md` — round-5 deliverable. Check every number against
  `logs-runs/*.json` and the probe outputs.
- Workspaces `ws-*`, `ws-*-debug` (git-baselined; diffs vs seed/sabotage).
- Round 4 artifacts in `bench/usagemeter/`: `ws-r4-*`, `logs/r4-*.json`,
  round-4 section of REPORT.md.

Things the low-effort orchestrator suspects a high-effort pass may find:
- Probe design holes beyond O-2/O-4 (counts accepted anywhere in stdout;
  window matching by minute-string).
- Whether the round-5 "4.8 generalization failure" is fully fair given the
  vague memo (it was told "prod folders way bigger"; judge if the probe
  over-punishes a defensible volume heuristic).
- Whether Opus 5's $25.75 spend contains scope that a stricter instructor
  should have bounded in the memos (i.e., orchestrator-caused cost).
