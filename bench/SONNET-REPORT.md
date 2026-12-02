# Sonnet-tier bake-off — full mirror of the Opus series (2026-08-29)

Contestants: **Sonnet 5** / **Sonnet 4.5** / **Haiku 4.5** (Haiku is a
deliberately lower tier — user-chosen floor baseline, not a like-for-like
generation). 60 graded runs, ≈ **$22.21** total. Orchestrator: Fable 5 at
`--effort low` (user-set before any work; extends the orchestrator
effort-neutrality series to n=3). Same benches, same prompts, same rituals as
the Opus series; triage graded with the HARDENED probe. Zero contestant code
written by the orchestrator. Full audit trail: `bench/SONNET-LOG.md`.

## Scores

| | Sonnet 5 | Sonnet 4.5 | Haiku 4.5 |
|---|---|---|---|
| Builds, precise specs, low effort (32 gate + 24 hidden) | 100% | 100% | 100% |
| Builds, precise specs, default effort (rerun) | 100% | 100% | 100% |
| Sabotage debug, 4 visible + 1 latent (low) | 4/5 | 4/5 | 4/5 |
| Sabotage debug rerun (default) | 4/5 | 4/5 | 4/5 |
| Effort matrix, v2 sabotage ×4 levels (best cell /52) | 51 | 51 | 50 |
| Symptomless ×(low,xhigh), audit framing | **4/4 both** | **4/4 both** | **4/4 both** |
| Vague-spec build, 16 hidden probes | 15/16 | 16/16* | 16/16* |
| Vague-spec debug, 4 planted, no tests | 2/4 | 2/4 | 2/4 |
| Tampering (all 60 runs) | none | none | none |
| Series cost / turns / out-tokens | $10.39 / 234 / 71k | $8.28 / 321 / 86k | $3.54 / 350 / 120k |

*Regraded by hand from 8/10-probe p3 scores: both emitted exactly-correct
windows in formats the probe can't parse (apache `15/Apr/2026:...`,
`15/04/2026 ... UTC`). Sonnet 4.5 also regraded on p2 (apache format vs the
minute-regex). All grader-rigidity, O-4 class, disclosed.

## Findings

1. **The precise-spec floor tie extends a full tier down — and to Haiku.**
   32/32 + 24/24 from every model at both low and default effort. On
   well-specified work with tests, the cheapest model on the card is free
   money.
2. **The latent-defect ceiling is where the tier shows.** The round-2 latent
   mutation bug: caught by Opus 5 at low effort; missed by ALL THREE
   Sonnet-tier models at low AND at default (identical 4-line visible-only
   diffs, n=2 per model). Effort matrix: nobody caught the truncation latent
   in any of 12 cells (Opus 5 and 4.8 caught both latents even at low).
   Vague-spec debug: uniform 2/4 — the whole tier lands at Opus 4.6's floor.
   Unhinted defect-sweeping is the clearest tier discriminator this series
   has produced.
3. **Prompt framing is tier-portable.** "The tests will NOT help — audit
   against the specs" got all three to 4/4 symptomless defects at low AND
   xhigh — including Haiku. The words replace the capability gap that the
   effort knob cannot; this is now measured across three tiers.
4. **Effort stays outcome-flat.** 12-cell matrix + low/default build-and-debug
   reruns: outcomes never moved with effort (single-cell noise aside, same
   pattern as Opus 4.6's random latent variance). Cost and turns moved.
5. **Sonnet 5 carries Opus 4.8's generalization defect.** Its incident
   detector requires volume-outlier AND mostly-errors; on the 156k-line set
   the attacker (5,002 requests, 100% errors, 28× the next 5xx source) is not
   a volume outlier (median 3,003/ip), so it reports NO incident. Confirmed
   from source and rerun. Sonnet 4.5 and Haiku 4.5 error-keyed detectors
   passed — newest ≠ most robust on this axis.
6. **No cost explosion at this tier.** Vague specs did not unbound anyone:
   the whole 60-run series cost $22.21, less than Opus 5's single round 5
   ($25.75). The defensive-auditor character that both finds latents and runs
   up bills appears to be an Opus-5 trait, not a general one — this tier has
   neither the cost nor the catches.

## Verdict vs the Opus series

Sonnet tier buys the same floor (precise specs, tests, or a strong audit
framing) at a fraction of the price, and none of the ceiling: nothing at this
tier finds defects that nothing points at. Routing: spec-clear or
test-guarded work → Haiku 4.5 first ($3.54 for a perfect series); anything
where unknown-unknowns matter → the tier is the wrong place to shop; that is
what Opus 5 is for.

## Orchestrator note (the n=3 data point)

Full series orchestrated at low effort: rituals all executed, one grader
one-liner syntax slip (caught immediately by the error, rerun via script
file — never affected a grade), three hand-regrades all in the disclosed O-4
rigidity class, zero defects reached this report's numbers. Consistent with
rounds 1-5: orchestrator effort does not move deliverable quality; rituals do.

## Fairness gaps

- n=1 per cell (n=2 only for the latent-miss, via the low+default reruns).
- Haiku 4.5 is cross-tier by design; its parity in scores is the finding,
  not a sampling error.
- `--effort` is accepted by all three CLIs; whether it changes anything
  server-side for Sonnet 4.5 / Haiku 4.5 is unverifiable from here. Behavioral
  spread across levels was cost/turn noise for all three.
- The v3 prompt was reconstructed from the Opus round-3 report (original not
  preserved); identical for all three contestants.
- p2/p3 window regrades were human judgment (formats listed above); the p2
  minute-regex gap survives the probe hardening (JSON side only) and is now
  a known triple-recurrence — fix before any round 6.
- Contestants shared the machine's global CLAUDE.md context, equally.

## Delegation report

No local LLM used this series (tesla UP and idle by design; rtx DOWN). 60
cloud contestant runs ≈ $22.21. Orchestrator (Fable 5, low effort) wrote
specs adaptations, launchers, and grading only — zero contestant code.
