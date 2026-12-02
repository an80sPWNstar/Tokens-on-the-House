# Grading report — low-effort orchestrator (rounds 4+5) vs high-effort (rounds 1-3)

Grader: Fable 5, high effort, 2026-08-28. Method per GRADING-BRIEF.md: every
score recomputed from workspaces + truth, every judgment call re-judged, probe/
generator audited, metrics recomputed from raw run JSON. Nothing taken on trust.

## 1. Verification — every round-5 claim reproduced

- **Build probes re-run** (`node probe.mjs <ws> all`, fresh): reference 16/16,
  opus5 16/16, opus48 15/16 (only `p3 big attacker ip`), opus46 14/16 (only the
  two window checks). Bit-identical to the reported pre-regrade scores.
- **O-4 regrade is sound.** opus46's day2 JSON window is `09:20:00`/`09:55:00`
  with ip 198.51.100.23 and error_rate 1 — exactly truth, dateless format only.
  Regrading 14→16 was correct, not generosity.
- **4.8's big-set fail is real and fair.** Re-ran its CLI on data/big: JSON says
  `detected:false`, "no single client stands out as a high-volume source tied to
  server errors", medianRequestsPerIp 3003. Measured ground reality: attacker
  198.51.100.99 = 5002 requests, **100% 5xx**, 28x the next-highest 5xx source
  (177), while only 1.67x median volume. Its own stated criterion ("tied to
  server errors") is satisfied dramatically by the data; its volume gate hid it.
  The phase-3 memo explicitly warned "prod log folders are way bigger". Not
  probe over-punishment — the probe even gave it `big counts exact` PASS, so it
  lost exactly the one check its defect earns.
- **Debug round reproduces exactly.** Fresh runs on data/day2: opus5
  4052/125 + exact window (4/4), opus48 4048/129 (3/4, ms-regex unfixed),
  opus46 4048/132 (2/4, ms-regex + blanks unfixed). Arithmetic fully explained:
  day2 has 4 single-digit-ms syslog lines (`\d{2,}` drops them) and 3
  trailing-newline empty splits (the "blank as garbage" defect); 125+4=129,
  +3=132. Diff sizes proportionate (opus5 33 insertions incl. hardening,
  opus48 3 lines, opus46 2 lines). All fixed 503-window and JSON swap.
- **All metrics match logs-runs/*.json exactly**: opus5 $25.75 / 269 turns /
  209,451 out-tok / 54.1 min; opus48 $4.62 / 57 / 49,171 / 12.6 min; opus46
  $3.66 / 65 / 15,718 / 6.6 min. Round total $34.03. p3 opus5 = $13.48 / 134
  turns as reported.
- **Round 4 re-graded** (`grade.mjs`, all 6 ws): builds 32/32 gate + 24/24
  hidden all three; debug hidden opus5 13/13, opus48 12/13, opus46 12/13 —
  the only applicable fail on both is the frozen-record mutation test, i.e.
  the latent miss claim is confirmed. (Grader also runs hidden2/3 against
  debug ws where phase-4 code doesn't exist — structural, affects all equally.)
  Round-4 totals from logs: $7.32, per-model cost/turns/tokens/wall all match.
- **Hygiene**: no truth-*.json / gen.mjs / probe.mjs anywhere in any workspace.
  O-5 leak confirmed verbatim in all three debug baselines equally ("Instructor
  answer key. Never enters a workspace." as line 1 of the sabotage commit).
- **"0 defects reached deliverables" claim: TRUE** for every number in
  REPORT.md — independently recomputed above.

## 2. Defects found in the low-effort orchestrator's work (new, this grading)

- **G-1 (bookkeeping).** The ledger never adds up the same way twice:
  REPORT.md says "6 items", ORCHESTRATOR-LOG final entry says "7 mistakes",
  and the identifiers enumerated are 8 (R4-1..3, O-1..5). The "rituals 4 /
  post-hoc 2 / unfixable 1" split also counts tool-error catches (R4-1, R4-2)
  as ritual catches, which flatters the rituals. Substance unaffected.
- **G-2 (mischaracterization, minor).** REPORT.md item 3 lists "tz
  normalization … nobody asked for" among Opus 5's unrequested scope. Wrong:
  correlating a window across apache `+0000`, JSON `Z`, and tz-less syslog
  REQUIRES normalization; the answer key does it too. Dedup detection and
  per-file stats remain fair examples; the cost conclusion stands.
- **G-3 (probe design, latent).** `nearIso` uses `Date.parse` on the
  contestant string: a tz-naive ISO like `2026-04-15T09:20:00` parses as
  grader-machine LOCAL time, shifting hours → a correct-in-intent window would
  FAIL on any non-UTC grading box. Same family as O-4 but undisclosed. Did not
  fire this round (contestants emitted `Z` or dateless).
- **G-4 (probe design).** `scan()` is field-agnostic: a p3 JSON with valid and
  garbage VALUES SWAPPED under wrong keys passes both count checks. The JSON
  mode was pitched as the machine contract, so this is the stdout-anywhere gap
  in stronger form. Mitigated only by the read-every-output habit.
- **G-5 (probe design).** `p3 hostile dir exit 0` checks exit code only — a
  tool printing nothing at all on hostile input passes.
- **G-6 (probe design, cosmetic).** Same fact graded at two strictnesses:
  p2 window = exact-minute string, p3 window = ±5 min. Favors p3.

## 3. The rounds 1-3 comparison is not apples-to-apples

The held claim "3 instructor errors at high effort, all ritual-caught" does not
survive contact with the round 1-2 record:

- Round 1: the ANSWER KEY carried the prototype-chain price-lookup bug
  (`model:"toString"` → NaN) — instructor-authored, caught by **Opus 5**, not
  by a ritual.
- Round 2: the answer key carried the `__proto__` pollution — again
  instructor-authored, again caught by **Opus 5**.
- Round 2: one wrong hidden test — the only clearly ritual-caught one on record.

So either the high-effort error count is ≥5, or "all caught by rituals" is
false; the TL;DR can't have both. And rounds 1-3 kept no self-audit ledger, so
its count is a floor, not a measurement. The 7-vs-3 comparison in the memory
notes overstates the low-effort session's error rate: round 5 built an entire
new bench (generator, probes, datasets, sabotage — far more authoring surface)
AND logged append-only. Corrected reading: **both sessions authored defects at
broadly similar rates; at neither effort did the orchestrator's thinking catch
them — rituals, forced-FAIL inspection, and once a contestant did.**

## 4. Orchestrator-effort verdict (the brief's question)

- **Deliverable quality: indistinguishable.** High-effort shipped two latent
  answer-key defects into the graded bench (harmless to scores only because
  they sat off-surface); low-effort shipped one harmless comment leak (O-5)
  and two grader bugs that inspection caught before the report. Final numbers
  from both sessions verify clean.
- **What actually protected the deliverables, both times:** validate-the-key,
  prove-the-seed-fails, gate-every-phase, and inspect-every-FAIL. O-2/O-4 were
  caught by the inspect-FAIL habit, not by effort; the round-1 hidden-test bug
  by validate-the-exam, not by effort.
- **Opus 5's $25.75 is not orchestrator-caused.** The memos are tight for
  deliberately-vague specs; phase 3's CI framing legitimizes some depth, but
  the 80-test / 1.5M-line-fixture / schemaVersion elaboration was self-chosen.
  A stricter memo would have destroyed the round's purpose (measuring behavior
  when the spec does NOT bound the work). Charge it to the model's character,
  as REPORT.md does.
- **Extension of the series thesis, now n=2 at the orchestrator level:**
  effort changes orchestrator cost and narration, not orchestration outcomes;
  the rituals are the load-bearing quality mechanism. The one measurable
  low-effort tax: O-2's design contradiction (vague spec invites format
  diversity; the grader assumed one format) and R4-3's repeated launcher slip —
  carelessness the rituals absorbed.

## 5. Second-opinion review (tesla)

- Lens "correct-output-fails" (1 finding, quote-checked 1/1, verified against
  source): `scan(j, (v) => v === T2.valid)` uses STRICT equality — a JSON
  emitting counts as strings (`"4052"`) fails all p3 count checks despite
  being semantically correct. Same rigidity family as O-4, undisclosed.
  Confirmed real (probe.mjs:60-62). Did not fire this round.
- Lens "wrong-output-passes": failed twice on tesla with the documented MoE
  empty-reply mode (budget consumed by reasoning_content) — at default AND at
  16k max-tokens. Third call direct with `enable_thinking:false` (degraded
  judgment mode, disclosed) returned 12 findings. Verified against source:
  **1 real and new** — `r.out.includes(T2.attackerIp)` is an unanchored
  substring, so a WRONG longer IP (e.g. `198.51.100.235` for truth `…23`)
  would PASS p2 (G-8, low severity, didn't fire). 2 findings false (claimed
  hasNum lacks boundaries; the quoted "fix" is the current code verbatim),
  9 duplicates of already-disclosed gaps it was told not to repeat. 1/12
  usable — consistent with the measured thinking-off precision penalty on
  judgment work.

## 6. Delegation report

- tesla (Qwen3.6-35B-A3B), probe.mjs review, 4 calls total:
  lens correct-output-fails via lanllm (1858 in / 6553 out, 387s) → 1 finding,
  real; lens wrong-output-passes via lanllm x2 (default + 16k max-tokens) →
  both empty-reply failures; direct curl with enable_thinking:false
  (1864 in / 927 out) → 12 findings, 1 real. Net: 2 real probe holes from
  tesla, both folded into §5.
- No other local-LLM use. All probe/grader re-runs are deterministic node
  scripts, no model needed. No Haiku subagents (paths all known; nothing to
  search). Grading itself: Fable 5 in-session.

## 7. Addendum (2026-08-29): fixes applied after grading

- `probe.mjs` hardened per §2/§5 and re-validated: reference 16/16,
  opus5 16/16, opus48 15/16 (real fail preserved), opus46 **16/16 by probe** —
  the O-4 hand-regrade is now automatic (dateless HH:MM:SS completed with the
  truth date, tz-less ISO pinned to UTC). Also fixed: string-typed counts
  accepted (`isNum`), exact-string IP match in JSON (`isIp`), p2 IP match
  anchored against longer-IP false positives, hostile check now requires
  non-empty stdout. G-4 (field-agnostic scan) documented in-code as an
  accepted design limit — keying on field names would contradict the vague
  spec's shape freedom. No graded outcome changed.
- lanllm `src/delegate.js`: reasoning-exhausted empty replies now retry once
  with `enable_thinking:false` and a disclosed "degraded judgment mode" note
  instead of dying (the failure §6 hit twice). Tests updated + 2 added;
  full suite 134/134. Uncommitted.
