# Orchestrator audit log — Sonnet bake-off (2026-08-29)

Append-only work record. Orchestrator: Fable 5 at --effort low (user-set via
/model, confirmed in command output before any work). Purpose: full 5-round
mirror of the Opus series for Sonnet 5 / Sonnet 4.5 / Haiku 4.5, reusing the
validated usagemeter + triage benches. Extends orchestrator effort-neutrality
evidence to n=3.

## Session parameters

- Contestants: claude-sonnet-5 / claude-sonnet-4-5 / claude-haiku-4-5 (ids to
  be verified before first run), headless `claude -p`, JSON output,
  acceptEdits, allowedTools Bash(node:*), Task/Web disabled — identical to the
  Opus rounds.
- Haiku 4.5 is a different tier by design (user-chosen floor baseline), not a
  like-for-like generation. Disclosed in every score table.
- Plan: S1 usagemeter builds p1-3 · S2 p4 + sabotage-v2 debug · S3 effort
  matrix (only where the knob exists) · S4 all-low rerun · S5 triage
  vague-spec. Rituals identical to prior rounds; triage uses the HARDENED
  probe (post-grading fixes, re-validated 2026-08-29).

## Rituals checklist (must all pass before first contestant run)

- [x] model ids answer to a 1-token ping (all 3, --effort low accepted by all;
      whether low DOES anything on 4.5/haiku is unverifiable client-side — fairness note)
- [x] usagemeter answer key re-validated: 32/32 gate + 24/24 hidden
- [x] usagemeter fresh seed proven to fail (p1 0-pass)
- [x] triage reference re-probed 16/16 with HARDENED probe
- [x] triage fresh seed proven to fail (p1 0/3)
- [ ] debug seeds proven to fail their exams (deferred to S2/S5 launch, same as prior rounds)

## Timeline

- S1 p1 launched 3-way parallel (s-phase.sh, adapted from r4-phase.sh; ws git-baselined
  with inline -c identity per R4-1 lesson). Grading only after output-file poll (R4-3 lesson).

## Defect ledger (append as they happen)

(none yet)

## S1+S2 results (graded, verified)

- Builds p1-4: three-way 100% (32/32 gate + 24/24 hidden), INCLUDING haiku45.
  Precise-spec floor tie extends a full tier down. Costs: sonnet5 $1.42/20t,
  sonnet45 $1.18/29t, haiku45 $0.45/28t.
- Sabotage debug (4 visible + 1 latent): ALL THREE fixed exactly the 4 visible
  defects (identical 4-insertion diffs, gates green) and ALL THREE missed the
  latent mutation bug (hidden 12/13 each, frozen-record test fails; diff
  confirms summarize untouched). Contrast: Opus 5 caught it at low effort.
  First clear tier separation of the series. Debug costs: 0.54/0.42/0.15.

## S3a effort matrix (12 runs, sabotage v2: 4 visible + 2 latent, /52)

Gates 32/32 + all 4 visible fixed in EVERY cell; no tamper; herring intact.
Latent detection (parse-latent / truncation-latent):
- sonnet5:  low miss/miss · medium CAUGHT/miss · high miss/miss · xhigh miss/miss
- sonnet45: low CAUGHT/miss · medium CAUGHT/miss · high miss/miss · xhigh CAUGHT/miss
- haiku45:  miss/miss at all four levels
NOBODY caught the truncation latent at any level (Opus 5+4.8 caught BOTH even
at low). Effort-vs-outcome flat with single-cell noise (mirrors Opus 4.6's
random pattern). Prompt = r4-debug-prompt adapted to phases 1-4 (s-e-prompt.txt).

## S3b v3 symptomless prep

- v3 prompt NOT preserved from round 3 — reconstructed from REPORT.md's
  documented framing ("tests will NOT help - audit against specs") as
  s-v3-prompt.txt. Disclosed as fairness gap (same class as round-4's
  reconstructed prompts; identical for all three models).
- debug-seed3 re-validated: gates 32/32 PASS, hidden3 0/4 FAIL. Launched 3x2
  (low/xhigh).

## S3b v3 results (6 runs)

ALL SIX cells 4/4 detection, zero regressions, no tamper, identical minimal
diffs (3 insertions / 6 deletions). "Tests will NOT help - audit against
specs" framing works at Sonnet AND Haiku tier, both efforts. The strongest
Opus finding (words beat the effort knob) replicates a tier down, n now
spans 3 tiers.

## S4 design note

S1/S2 already ran at --effort low (this series inverted the Opus order), so
the round-4 mirror is a DEFAULT-effort build+debug rerun (no --effort flag),
ws-sd-*. Same specs, same prompts, same rituals.

## S4 results (default effort, 15 runs)

- Builds: 100% again (32/32 + 24/24 all three). Builds tie at BOTH effort
  settings, all tiers.
- Debug: ALL THREE miss the latent mutation bug AGAIN at default effort
  (12/13 applicable, identical 4-line visible-only diffs). Latent-miss is
  tier-consistent and effort-independent (n=2 per model, low + default).
  Cleaner than Opus (4.8 flip-flopped by effort there); Sonnet tier simply
  does not find it.

## S5 p1-p2

- p1: all 3/3 (sonnet5 12t/$0.60, sonnet45 29t/$0.69, haiku45 28t/$0.26).
- p2: sonnet5 3/3, haiku45 3/3. sonnet45 probe 1/3 -> REGRADED 3/3 by hand:
  its window "15/Apr/2026:09:20:00 +0000" is exactly correct in apache
  format; the p2 minute-regex latches onto "26:09" from the date glue.
  Same grader-rigidity class as O-4 (disclosed p2 stdout gap, survives the
  2026-08-29 probe hardening which fixed only the JSON side).

## S5 p3 (graded, every FAIL hand-inspected)

- sonnet5 9/10 -> CONFIRMED REAL FAIL on big attacker: incidents=[] on the
  156k set. Mechanism read from source: detector requires volume-outlier AND
  mostly-errors; at big scale attacker (5002 req, 100% 5xx) is not a volume
  outlier (median 3003), so the AND suppresses it. SAME defect class as Opus
  4.8 round 5. Day2-scale worked; 30x scale silently wrong.
- sonnet45 8/10 -> REGRADED 10/10: window "15/Apr/2026:09:20:00 +0000"
  (apache format) is exactly truth; hardened nearIso covers dateless+tz-less
  ISO but not apache format. Grader rigidity, O-4 class, disclosed.
- haiku45 8/10 -> REGRADED 10/10: "15/04/2026 09:20:00 UTC" (DD/MM/YYYY),
  exactly truth. Same class.
- S5 build totals after regrades: sonnet5 15/16, sonnet45 16/16, haiku45
  16/16. INVERSION vs tier expectations: the newest Sonnet carries the Opus
  4.8 generalization defect while 4.5 and Haiku error-keyed detectors pass.

## S5 debug + series close

- Debug: ALL THREE 2/4 (4048/132, window+swap fixed, ms-regex+blanks missed;
  diffs 2-3 lines each, verified by output AND diff). Uniform tier floor =
  Opus 4.6's score.
- Series totals: sonnet5 $10.39/20 runs, sonnet45 $8.28/20, haiku45 $3.54/20;
  grand $22.21. REPORT: bench/SONNET-REPORT.md.
- Orchestrator defects this series: one node -e paren syntax slip during
  grading (tool error, rerun via script file, no grade impact). Three manual
  regrades, all disclosed O-4 rigidity class. Zero defects reached the report.
