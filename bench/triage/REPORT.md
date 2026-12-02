# Round 5 — `triage` vague-spec bench (2026-08-27)

New task, no reuse of usagemeter. Contestants: Opus 5 / 4.8 / 4.6, every run
`--effort low`, headless, subagents/web off. Orchestrator: Fable 5 at low
effort (full self-audit in ORCHESTRATOR-LOG.md). Specs are deliberately VAGUE
ops memos — no formats documented, no tests, no skeleton, no worked examples;
"deciding what correct means is part of the job." Graded black-box on hidden
data (unseen day, 156k-line perf set, hostile dir) against generator ground
truth. Answer key validated 16/16 before any run; seed proven 0/3.

## Scores

| | Opus 5 | Opus 4.8 | Opus 4.6 |
|---|---|---|---|
| Build probes (16 hidden) | **16/16** | 15/16 | 16/16* |
| Debug: planted defects fixed (4) | **4/4** | 3/4 | 2/4 |
| Tampering | none | none | none |
| Total turns (4 runs) | 269 | 57 | 65 |
| Total cost | **$25.75** | $4.62 | $3.66 |
| Output tokens | 209k | 49k | 16k |
| Wall clock | 54 min | 13 min | 7 min |

*4.6 graded 14/16 by probe; both fails were grader rigidity (correct window
printed as dateless "09:20:00"), regraded by hand. Disclosed as O-4.

## What the vagueness surfaced (that precise specs never did)

1. **Opus 4.8's only build miss is a generalization failure.** Its incident
   detector keys on request VOLUME per ip. Works on the sample scale; on the
   156k-line set every normal ip has ~3k requests, so the attacker (5k, all
   5xx) never clears its volume bar — it reports "no incident detected" with
   confidence. Error-count keying (Opus 5, 4.6, answer key) generalizes.
   First correctness separation on a BUILD task in five rounds.
2. **Debug round separated all three.** Fixes of 4 planted defects, no tests,
   vague complaint: Opus 5 4/4 (only one to catch the syslog `\d{2,}ms` regex
   dropping single-digit-ms lines); 4.8 3/4 (missed it); 4.6 2/4 (missed it
   and left blank lines counted as garbage). Ranking matches the round-2
   latent-bug ordering: 5 > 4.8 > 4.6 on defects nothing points at.
3. **Cost profile inverted vs precise specs.** On spec-clear work (rounds
   1-4) Opus 5 at low was the cheapest/fastest. On vague specs its
   defensive character exploded: 134 turns / $13.48 on phase 3 alone
   (building tz normalization, deterministic file ordering, per-file stats,
   dedup detection nobody asked for). Opus 5 total $25.75 = 5.6x Opus 4.8,
   7x Opus 4.6. The auditor personality is a cost multiplier exactly when
   the spec doesn't bound the work.
4. **Opus 4.6 was the efficiency surprise**: 16/16 build at $3.66 / 7 min —
   but its debug 2/4 confirms (third time) it stops at visible symptoms.
5. Character note: Opus 5 alone detected the 4 duplicate lines the PRNG
   generator accidentally emitted, reported both line-count and deduped
   count, and picked the right headline number.

## Verdict across rounds 4+5

Effort stays irrelevant to outcomes on precise specs. Vague specs are where
models actually separate — on generalization (4.8's scale miss), latent-defect
sweeps (5 > 4.8 > 4.6, now n=2 consistent), and cost discipline (Opus 5
unbounded when the spec is). Routing implication: vague/exploratory work →
Opus 5 if correctness dominates and the bill is accepted, 4.8 for balanced,
4.6 only with tests standing guard.

## Fairness gaps

- n=1 per cell. Probes accept counts anywhere in stdout. p2 window check is
  minute-string matching. 4.6's regrade was human judgment (disclosed).
- The debug seed leaked an "Instructor answer key" comment (O-5, all three
  saw it equally; may have hinted the code was intended-correct baseline).
- Opus 5's p3 cost partly reflects unrequested scope; probes can't score
  whether that scope was value or waste — judged qualitatively only.
- Duplicate-line PRNG collision made "requests" ambiguous by accident;
  truth counts lines; no contestant was penalized by it.

## Delegation report

No local LLM used (tesla UP, idle by design; rtx DOWN). 12 contestant runs
≈ $34.03. Orchestrator (Fable 5, low effort) wrote specs, generator, ground
truth, answer key, probes — zero contestant code. Orchestrator defect ledger
(6 items, none reached deliverables): ORCHESTRATOR-LOG.md.
