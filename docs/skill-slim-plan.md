# Plan: slimming skills/lanllm/SKILL.md (carried out 2026-12-02)

**Status: done.** The owner chose the whole plan. Result: `SKILL.md` 733 -> 373 lines, `rules/delegation.md` 106 -> 38 lines, the full old text of both kept verbatim in `docs/skill-reference.md`. The skill owns the shared rules; the rules file keeps only the owner's own. What follows is the plan and its review, kept as the record.

Drafted 2026-12-02 by the local box (tesla, gpt-oss-120b) from issue #1 on the public repo, the skill outline and the full skill. Not reviewed by the owner yet. The orchestrator review notes at the end override the table where they disagree.

## Part 1 – Section‑by‑section actions  

| Section | Lines | Action | Reason (one sentence) |
|---|---|---|---|
| **lanllm — delegating to a local LLM** | 17‑31 | KEEP | Provides the high‑level purpose that the agent must understand. |
| **Before you write** | 32‑43 | SHRINK | Core “20‑line delegation” rule is already enforced by `src/write‑gate.js`; keep a one‑line reminder. |
| **First: make sure it is installed** | 44‑75 | MOVE‑TO‑DOCS `docs/installation.md` | Installation steps are procedural and belong in external docs. |
| **New machine: detect the card, then ask three questions** | 76‑100 | ENFORCE `src/install.js` (new) | Detection is performed by the installer script; the rule can be checked at runtime. |
| **Automating the questions** | 101‑136 | MOVE‑TO‑DOCS `docs/hardware‑setup.md` | Interaction flow is a one‑time setup guide, not needed in the prompt. |
| **Which box first, when either would work** | 137‑243 | MOVE‑TO‑DOCS `docs/routing‑matrix.md` | Detailed performance matrix is reference material, not a live rule. |
| **Check the box once, then hold it** | 244‑286 | ENFORCE `hooks/session‑probe.js` | The probe block is injected automatically; the skill only needs a short pointer. |
| **Calling it** | 287‑299 | KEEP | The command‑line syntax is required for the agent to invoke the tool. |
| **While a job runs, you are not done** | 300‑303 | KEEP | Agents must report in‑flight jobs to keep the user informed. |
| **Move raw material by file, never through context** | 304‑317 | KEEP | Prevents costly token‑bloat; essential guidance for correct usage. |
| **Split hybrid tasks** | 318‑328 | KEEP | Ensures proper separation of fetching and reasoning work. |
| **Fan out by lens, not by box** | 329‑338 | KEEP | Guides efficient parallelism; not mechanically enforceable. |
| **Agentic coding** | 339‑352 | KEEP | Describes the `lanllm code` loop that the agent must run. |
| **Images** | 353‑368 | KEEP | Shows how to request vision work; needed for correct tool calls. |
| **Which tier for which work** | 369‑382 | MOVE‑TO‑DOCS `docs/tier‑routing.md` | Tier‑selection table is static policy data better kept outside the prompt. |
| **Local review is a candidate generator, never a verdict** | 383‑416 | KEEP | Core verification philosophy that cannot be automated. |
| **Starting a box, and stopping it again** | 417‑447 | MOVE‑TO‑DOCS `docs/box‑management.md` | OS‑specific start/stop steps are operational details, not agent logic. |
| **Report every delegation** | 448‑456 | KEEP | Guarantees auditability; the agent must emit these messages. |
| **When it goes wrong** | 457‑476 | KEEP | Failure‑recovery policy that the model must follow. |
| **Model quirks** | 477‑482 | MOVE‑TO‑DOCS `docs/model‑quirks.md` | Long list of quirks is reference material, not a live rule. |
| **Sampling** | 483‑487 | KEEP | Sampling defaults affect output quality; the agent must be aware. |
| **Thinking and reasoning effort** | 488‑538 | MOVE‑TO‑DOCS `docs/thinking‑effort.md` | Detailed knob table is static data better stored in docs. |
| **Prompt shape** | 539‑557 | KEEP | Formatting conventions that the model must follow. |
| **Input size** | 558‑563 | KEEP | Token‑size limits that guide safe usage. |
| **Web access: the model has no tools, the LAN has a search box** | 564‑589 | KEEP | Clarifies the separation of model vs. LAN capabilities. |
| **What these models are reliable at** | 590‑596 | KEEP | Summarises strengths the agent should exploit. |
| **Installing on another machine** | 597‑622 | MERGE *First: make sure it is installed* | Duplicate of the earlier install section; keep only one copy. |
| **Cloud effort routing (measured 2026‑08‑27 → 08‑29, bench/…)** | 623‑668 | MOVE‑TO‑DOCS `docs/cloud‑effort.md` | Bench‑derived routing data belongs in documentation. |
| **The measured tier ladder (2026‑08‑29, 105 graded runs, benches…)** | 669‑698 | MOVE‑TO‑DOCS `docs/measured‑tier‑ladder.md` | Empirical tier table is reference, not a live rule. |
| **Data‑sensitivity gate (policy, not measurement — added 2026‑08‑29)** | 699‑714 | KEEP | Compliance rule that must stay in‑prompt. |
| **Verification rituals (portable; the mechanism that actually carries quality)** | 715‑733 | KEEP | Critical quality‑control process that cannot be automated. |

---

## Part 2 – Target size estimate  

*Original skill:* 733 lines  
*Lines kept (including shrunk one‑liners):* ≈ 260 lines  

**Estimated post‑restructuring size:** **~260 lines** (≈ 35 % of the original).

---

## Part 3 – Migration phases  

| Phase | Change(s) | Files affected | Verification |
|---|---|---|---|
| **1 – Externalise procedural docs** | Move all large “how‑to” sections to markdown docs; replace each with a one‑line reference (e.g., “See `docs/installation.md`”). | `skills/lanllm/SKILL.md`, `docs/installation.md`, `docs/hardware-setup.md`, `docs/routing-matrix.md`, `docs/tier-routing.md`, `docs/box-management.md`, `docs/model-quirks.md`, `docs/thinking-effort.md`, `docs/cloud-effort.md`, `docs/measured-tier-ladder.md` | Run `git diff` to confirm the sections are removed from the skill and present in the target docs. Execute a quick “skill‑load” test to ensure the agent still parses the file without syntax errors. |
| **2 – Shrink mechanically‑enforced rules** | Replace the “Before you write” block with a single line: “20‑line delegation limit – enforced by `src/write‑gate.js`”. Add a comment linking to the enforcement file. | `skills/lanllm/SKILL.md` | Unit‑test `src/write‑gate.js` already passes the 20‑line threshold; run the test suite and confirm no regression. |
| **3 – Explicitly reference runtime hooks** | Insert a one‑line note after the “Check the box once…” heading: “Box state is read from the `SessionStart` probe – enforced by `hooks/session-probe.js`”. | `skills/lanllm/SKILL.md` | Start a fresh Claude session, verify that the `LOCAL‑LLM PROBE` block appears automatically, and that the agent can read it (no missing‑field errors). |
| **4 – Consolidate duplicate install sections** | Delete the “Installing on another machine” block; keep only the earlier “First: make sure it is installed” reference (now pointing to `docs/installation.md`). | `skills/lanllm/SKILL.md` | Run `node install.js --check` on a clean machine; ensure it succeeds and that the skill still mentions the install step correctly. |
| **5 – End‑to‑end sanity check** | Execute a representative workflow: (a) probe boxes, (b) delegate a short `run` job, (c) report delegation, (d) trigger a failure path. | No source changes; run scripts `lanllm probe`, `lanllm run …`, `lanllm cancel …` | Verify that (i) all expected log lines appear, (ii) no rule that was **KEEP** or **ENFORCE** is missing, and (iii) the total line count of `SKILL.md` matches the estimate (~260). |

Each phase is a single, reviewable pull‑request that can be merged independently.

---

## Part 4 – Open questions  

*(none – all decisions are covered above)*

---

## Orchestrator review notes (override the table above)

- "New machine: detect the card, then ask three questions": not ENFORCE with a new `src/install.js`. `install.js` (repo root) and `lanllm hw` already detect hardware. MOVE-TO-DOCS.
- "Which tier for which work": KEEP, not MOVE-TO-DOCS. It is the routing table agents act on. MERGE with the copy in `rules/delegation.md`.
- "Which box first, when either would work": SHRINK, not MOVE-TO-DOCS. Keep the six-step order; move the timing tables to docs.
- "Model quirks" / "Sampling" / "Thinking and reasoning effort": profiles already set sampling and the thinking knob. SHRINK each to its one live rule (for example "`--think=off` for generation") plus a docs pointer.
- Phase 1 verification: replace "git diff" with a rule inventory. Every rule in the old file must be in the new skill, in a named docs file, or enforced by named code.
- Missing from the plan: `rules/delegation.md` (14 KB, loaded every session, overlaps the skill). Decide which file owns each rule.
- Open question for the owner: the public skill names the owner's boxes (tesla, rtx) and their timings. Generalise them there?
