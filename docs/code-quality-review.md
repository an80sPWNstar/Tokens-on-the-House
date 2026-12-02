# Code quality review — lanllm

Reviewed 2026-08-24 against commit `9e3ba15` (working tree clean, nothing uncommitted).
Standard: `~/.claude/standards/code-quality.md`. Procedure: `~/.claude/skills/code-quality-audit/SKILL.md`.

## Scope note

`git ls-files` lists 80 tracked files, but the repo's real surface is much smaller: `bench/`
(specs, seeds, hidden exams, reference implementations, per-contestant workspaces, and
`bench/logs/*.log`) is job records and fixture data for the `arena` subsystem, not application
source, and `test/*.test.js` is the test suite, read separately for the coverage question below.

**Real source, read in full — 19 files, 5,428 lines:**

```
bin/lanllm.js         709    src/backends.js   318    src/hook.js      119
src/quirks.js         664    src/findings.js   265    src/report.js    118
src/arena.js          614    src/probe.js      247    bin/lanllm-hook.js 67
src/toolloop.js       550    src/setup.js      239    hooks/session-probe.js 62
src/delegate.js       478    src/jobs.js       213    src/waiver.js     61
install.js            197    src/http.js       186
src/config.js         171    src/slice.js      150
```

Also read: `CLAUDE.md`, `DESIGN.md` (368 lines — the locked design contract; anything it
mandates is treated as by-design below, not a defect), `.claude/HANDOFF.md`, `README.md`,
`skills/lanllm/SKILL.md`. `KICKOFF.md` is explicitly superseded per `HANDOFF.md` and was
skimmed only to confirm that.

Not audited as source: `bench/**` (fixtures/output), `.claude/hooks/pre-commit` and
`.claude/secret-patterns.txt` (repo tooling, not the plugin), `node_modules` (none — zero
dependencies).

**No local-box call was made for this audit — by instruction.** lanllm's own subject matter is
the thing under review, `.70` has five other agents queued on its single slot tonight, and this
audit should not depend on the tool it is auditing. Every finding below was verified by direct
reading and by running the repo's own test suite, not by a candidate-generator pass.

---

## File inventory

| file | lines | reasons to change | verdict |
|---|---|---|---|
| `bin/lanllm.js` | 709 | 12 (one per subcommand: probe/run/code/arena/jobs/result/tally/unfit/setup/config/add/dispatch) + arg-parsing conventions + output formatting | **over** — split into `src/cli/cmd-*.js`, one per subcommand |
| `src/quirks.js` | 664 | 5 (model quirks table, sampling profiles, backend capability table, prompt-shape heuristics, request-body assembly) | **over** — data and the `buildBody` assembler belong in separate files |
| `src/arena.js` | 614 | ~5 (ledger persistence, deadline/budget math, workspace prep + process execution, per-tier orchestration, grading/reporting) | approaching 800; the persistence and math halves are already pure and separable |
| `src/toolloop.js` | 550, but **one function is 351 of them** (`runCodeLoop`, lines 183–533) | tool dispatch, stage verification, turn-loop orchestration, and job/event bookkeeping are all one function via closures | **the single biggest SRP finding in the repo** — see Purity |
| `src/delegate.js` | 478, one function 218 lines (`delegate`, 259–476) | routing, context-fit, body build, retry loop, and three separate job-record writes, all sequenced in one function | over the function-length threshold; the sub-steps are already extracted as named pure helpers, so this is a length finding, not a design one |
| `install.js` | 197 | 1 (installer wizard) | fine |
| `src/config.js` | 171 | 1 (defaults/load/normalize/validate) | fine |
| `src/backends.js` | 318 | 1, by design — a per-backend adapter table (5 backends), which is exactly the declarative extension point the standard recommends | fine |
| `src/findings.js` | 265 | 3 (parse JSON-or-line findings, resolve cited paths, quote-validate) | acceptable, cohesive |
| `src/probe.js` | 247 | 4 (retry wrapper, single-server probe, fleet probe + ranking, disk-cached probe for the hook) | acceptable |
| `src/setup.js` | 239 | 3 (wizard flow, discovery, hook-snippet generation) | acceptable |
| `src/jobs.js` | 213 | 3 (id/session/dir management, job CRUD, tally) | acceptable, and this is the one persistence helper (`writeAtomic`) everything else uses |
| `src/http.js` | 186 | 1 (bounded transport) | fine |
| `src/slice.js` | 150 | 1 (pure slicer) | fine — a purity exemplar, see below |
| `src/hook.js` | 119 | 2 (decide, format-for-harness) | fine, with one small purity nit (see below) |
| `src/report.js` | 118 | 1 (formatting) | fine |
| `bin/lanllm-hook.js` | 67 | 1 | fine |
| `hooks/session-probe.js` | 62 | 1 | fine |
| `src/waiver.js` | 61 | 1 | fine |

Two files are over the 400-line threshold (`bin/lanllm.js`, `src/quirks.js`); one more is
approaching it (`src/arena.js`). Unlike the Claude-O-Meter review this codebase already splits
most concerns into their own files — the length problem here is concentrated in **individual
functions** (`runCodeLoop` 351 lines, `delegate` 218, `buildBody` 148, `request` 122, `slice`
129, `runSetup` 108, `cmdRun` 138, `cmdArena` 104, `probeServer` 71, `decideHook` 69,
`diagnose` 80, `validateFindings` 66), not sprawl across files.

---

## SOLID

### S — Single Responsibility

`bin/lanllm.js` is 12 CLI subcommands in one file (`cmdProbe`, `cmdRun`, `cmdCode`, `cmdArena`,
`cmdJobs`, `cmdResult`, `cmdTally`, `cmdUnfit`, `cmdSetup`, `cmdConfig`, `cmdAdd`, plus `main`'s
dispatch). Each is independently testable logic that currently can only change by editing this
one file. `cmdRun` (`bin/lanllm.js:112-249`, 138 lines) is itself doing CLI-flag parsing, the
`--slice` fan-out, the lens-combination cross product, an absence-of-task-prompt warning, and
output formatting — five reasons to change in one function inside the one big file.

`src/quirks.js` mixes three kinds of *data* (the model-quirks table `QUIRKS` at
`src/quirks.js:269-353`, the sampling-profile table `PROFILES` at `:134-202`, the per-backend
capability table `BACKEND_SUPPORT` at `:216-228`) with two kinds of *logic* (`promptWarnings`,
`checkInputSize`) and the request-body assembler `buildBody` (`:502-649`, 148 lines). The
standard's "data is not code" rule (§1) applies directly: the three tables are prose-commented
reference material, correctly kept as data, but currently share a module with the code that
consumes them.

`src/toolloop.js:183-533` (`runCodeLoop`) defines `dispatch()` (tool execution: `list_dir`,
`read_file`, `write_file`, `run_tests`) and `verifyStages()` as **closures nested inside the
loop function**, over `ws`, `protect`, and `state`. That is why a naive function-length scan
counts the whole thing as one 351-line function: tool dispatch, stage verification, the turn
loop, the empty-think guard, and job/event bookkeeping are all one unit of change. It is fully
covered by `test/toolloop.test.js` (10 tests, including the containment-escape and
protected-write-sabotage cases), so it is not *untested* — but a bug in `write_file`'s path
containment cannot be isolated to a 20-line pure function; it can only be reached by running the
whole loop.

### O — Open/Closed

**Adding a backend touches exactly 2 files** (`src/backends.js`: a `detectBackend` branch, a
`CAPS_READERS` entry, occasionally a `readLoad` branch; `src/quirks.js`: one `BACKEND_SUPPORT`
entry) — this is the declarative-table fix the standard asks for, already built, and DESIGN.md
documents it as the intended shape (`## Backends` table). Genuinely good; see "what not to
change."

**Adding a sampling profile touches 1 file** (`PROFILES` in `src/quirks.js`), same pattern.

**Adding a CLI subcommand touches 1 file**, but that file is `bin/lanllm.js`, already 709
lines — the extension mechanism (a `switch` in `main()`, `bin/lanllm.js:662-704`) is fine; the
file it lands in is the problem, not the openness.

**Adding a bench tier or contestant** (the arena subsystem) is data-driven through
`bench/*.arena.json` plus a runner/grader registered per tier — consistent with the same
pattern, not reviewed further since `bench/` is fixture territory.

### L — Liskov Substitution

Little inheritance, as in the Claude-O-Meter review, but there is a near-miss worth naming:
`delegate()` (`src/delegate.js:259`) and `runCodeLoop()` (`src/toolloop.js:183`) are both "drive
a local box and produce a job record," and both return a `job` object, but the shapes diverge
(`job.result.content` vs `job.result.content` **and** `job.loop`; `job.state` values differ;
only `delegate` has `job.validation`). They are not meant to be interchangeable — one is a
single call, the other a multi-turn loop — so this is a weak finding, noted rather than pressed:
if a third "drive a box" mode is ever added, a shared `JobResult` shape (documented fields,
optional extensions) would be worth writing down before a caller has to branch on which kind of
job it is holding.

### I — Interface Segregation

Not strongly applicable yet — this is a CLI and a library, not an IPC bridge or a public API
surface with multiple untrusted consumers. The nearest analogue, `module.exports` surfaces, are
all consumed by code in the same trust boundary (the CLI, the hook, the tool loop, the test
suite). This becomes a real question at phase 4 (marketplace packaging) once the plugin exposes
a surface to strangers' Claude Code installs; nothing today needs splitting.

### D — Dependency Inversion

This is where the repo is strongest, and notably stronger than the Claude-O-Meter baseline the
standard was written from:

- `decideHook` (`src/hook.js:28-96`) takes `probes` and `waiver` as arguments rather than
  reaching for the network or the filesystem itself — the module docstring says so
  (`src/hook.js:21-23`) and it is almost true (see the one clock read under Purity).
- `resolveDeadline` and `budgetMs` (`src/arena.js:35, 140`) take `now` as a defaulted parameter
  (`now = Date.now()`) rather than reading the clock inside the computation — this is exactly
  the pattern the standard asks for, already in the codebase.
- The entire network boundary is one module (`src/http.js`), and the test suite proves the
  inversion actually works: `test/stub-server.js` is a real HTTP server bound to localhost, so
  `delegate()`, `probe.js`, `backends.js`, and `toolloop.js` are integration-tested through the
  real `request()` path with a fake server on the other end, not through mocked modules.
  Nothing in `src/` needs a real local box, Electron, or a browser to run its logic.

---

## Purity audit

Framing per the standard: the target is a pure core with a thin imperative shell, not "everything
pure." Measured against that, this codebase does markedly better than the Claude-O-Meter baseline
— the clock-injection pattern the standard exists to teach is **already present** in one module
and **already absent** in another, which makes the contrast easy to point at.

### Already pure — keep them that way

`estimateTokens` (`src/delegate.js:32`, and separately `src/slice.js:8` — see Duplication),
`diagnose(err, body)` (`src/delegate.js:67`), `parseResponse(json, {model})`
(`src/delegate.js:160`), `route`'s decision shape, `buildBody(...)` (`src/quirks.js:502` — 148
lines but every input is a parameter, nothing hidden), `resolveQuirks`, `promptWarnings`,
`checkInputSize` (all `src/quirks.js`), `containPath`, `isProtected` (`src/toolloop.js:67,78`),
`slice(text, opts)` (`src/slice.js:20`), `selectServer(probes, need)` (`src/probe.js:137`),
`normalizeServer` (`src/config.js`), `parseFindingsJson`, `parseFindings` (`src/findings.js`).

`resolveDeadline(deadline, now = Date.now())` and `budgetMs(tier, deadlineMs, now = Date.now())`
(`src/arena.js:35,140`) are the model the rest of the codebase should copy — clock injected via a
defaulted parameter, so a test can pin `now` and the boundary (5-minute reserve, deadline math)
is a two-line assertion instead of a timing-dependent integration test. `test/arena.test.js`
already exercises them this way.

### Pure computation with a hidden input — fix this one

| current | reads secretly | should be |
|---|---|---|
| `decideHook(input, config, {probes, waiver})` (`src/hook.js:28`, clock read at `src/hook.js:49`) | `Date.now()` inline, to render the waiver's remaining minutes | `decideHook(input, config, {probes, waiver, now = Date.now()})` |

This is the one place in the codebase that advertises itself as pure in its own docstring
(`src/hook.js:21-23`: "nothing here touches the network or the filesystem, so every branch is
testable without a server") and then reaches for the clock anyway. Low stakes — a waiver's
"expires in N min" display being off by test-run latency is not a product bug — but it is exactly
the inconsistency the standard flags: two files in the same repo, one injecting `now` and one not,
and the one that skips it is the one that says out loud that it doesn't need to.

### Legitimately impure — keep, but isolate further

`delegate()` (`src/delegate.js:259-476`, 218 lines): probes the fleet, sizes the request, POSTs,
retries once, writes the job record three times, records the tally, validates findings. Six
effects and a retry policy in one function. The standard's rule ("an effect function does one
effect") applies at the granularity of *this function*, not the file — `route`, `buildBody`,
`diagnose`, and `parseResponse` are already correctly split out as named, mostly-pure helpers;
`delegate` itself is the shell that sequences them, and at 218 lines it is the shell doing too
many of its own steps inline (the retry loop and all three `jobs.saveJob` calls could be one
`recordAttempt(job, outcome)` effect function).

`runCodeLoop()` (`src/toolloop.js:183-533`, 351 lines): same shape, worse concentration — see S
above. `dispatch()` and `verifyStages()` are effects (filesystem writes, spawning the test
command) correctly named and single-purpose *in intent*, but defined as closures rather than
top-level functions, so they cannot be unit-tested without spinning up the whole loop. Extracting
`dispatch(ws, protect, state, name, args)` and `verifyStages(ws, testCmds, stageIdx, timeoutMs)`
to top level (passing `ws`/`protect`/`state` explicitly instead of closing over them) would let
`test/toolloop.test.js` assert `write_file` containment and `stage_done` verification directly,
instead of only through a full loop run.

`readCaps`/`readLoad`/`detectBackend` (`src/backends.js`), `probeServer` (`src/probe.js:46-116`,
71 lines), `runSetup` (`src/setup.js:130-237`, 108 lines), `request()` (`src/http.js:54-175`, 122
lines, inherently a callback state machine over `node:http`) — all legitimately impure network/IO
code, already isolated in their own modules. Nothing to change here beyond what is already
planned (splitting `bin/lanllm.js`).

---

## Magic values

Better than average, same as the Claude-O-Meter finding — most thresholds already have names
(`CHAT_TEMPLATE_OVERHEAD`, `THINKING_MIN_TOKENS`, `TEST_OUTPUT_CAP`, `MAX_STALLS`,
`DEADLINE_RESERVE_MS`, `discoveryPorts`). What is left, priority-ordered:

### 1. A duplicated default that crosses a config boundary

`4000` (milliseconds, "a probe is a cheap GET, not a generation") is named once as
`DEFAULTS.probeTimeoutMs` in `src/config.js:18`, and then **hardcoded again independently three
times** as a bare fallback in `src/backends.js:68,259,279` (`detectBackend`, `readCaps`,
`readLoad`): `opts.timeoutMs ?? 4000`. Every caller today does pass `config.probeTimeoutMs`
through, so the fallback is currently dead — but if one call site is ever added that forgets to
forward it, that site silently gets a different timeout policy than the rest of the app, with no
error. Name it once (`src/backends.js` could `require('./config').DEFAULTS.probeTimeoutMs`, or a
shared constant) instead of repeating the number.

### 2. Thresholds that encode a product decision — already named, listed for completeness

`THINKING_MIN_TOKENS = 4096` (`src/quirks.js:254`), `TEST_OUTPUT_CAP = 2000`
(`src/toolloop.js:47`), `MAX_STALLS = 2` (`src/toolloop.js:51`), `DEADLINE_RESERVE_MS`
(`src/arena.js:38`) — all correctly named with the measured reasoning kept as a comment on the
constant, exactly per the standard's guidance on where a comment belongs.

### 3. Unnamed but low-risk

`room <= 256` (`src/delegate.js:333`, minimum answer room before refusing to send) and the
`404`/`413`/`400`/`401`/`403` HTTP status branches in `diagnose()` (`src/delegate.js:84-141`) are
not really "magic" in the sense the standard warns about — they are well-known HTTP semantics
and a single measured token-room floor, each used exactly once, each already commented.

### 4. No boundary-string findings

This is a CLI and a library speaking real HTTP, not an Electron IPC bridge — there is no analogue
to Claude-O-Meter's channel-name/reading-id class of finding here. `SUBAGENT_TOOL` in
`src/hook.js:26` (`/^(task|agent)$/i`) is the closest thing to a boundary contract (it must track
whatever Claude Code calls its subagent tool across versions) and it is already a named, commented
regex rather than an inline literal at each use site.

---

## Swallowed errors

37 `catch` sites across `src/`, `bin/`, and `install.js` (excluding `test/`). Unlike the
Claude-O-Meter review, **almost every one is already narrow, already commented with why it is
exhaustive, or already branches on `err.code`/`instanceof`/status** — this section is short
because the codebase already does the thing §5 of the standard asks for. Three tiers:

**Already correct, narrow, and explained** (representative, not exhaustive — the same pattern
repeats through `probe.js`, `delegate.js`, `arena.js`, `bin/lanllm.js`):
`src/config.js:49` (JSON parse failure is re-thrown as `ConfigError` with the file and message,
never swallowed), `src/probe.js:35` (`withRetry` — retries only 5xx/unknown, everything else
breaks immediately and the error propagates), `src/delegate.js:445` (`if (err instanceof
DelegationError) break` — a structural failure is deliberately *not* retried, with a comment
explaining why retrying would reproduce the identical empty reply), `bin/lanllm-hook.js:23`
(`catch { return; }` — commented "unreadable stdin — not our call to block," which is the
documented fail-open contract in `DESIGN.md`'s `## The hook`, not an accident), `install.js:153`
(`die()` with the exact JSON error, refusing to touch a settings file it can't parse).

**Silent, low-stakes, already commented as exhaustive:** `src/waiver.js:46` ("no waiver file, or
a truncated one — both mean 'no waiver'"), `src/jobs.js:127` ("a truncated record is not worth
failing the listing over"), `src/http.js:127-128` ("non-JSON is a legitimate answer from some
endpoints"), `src/findings.js:180,188,230` (a cited path that doesn't resolve falls through to the
next root or is reported as a dropped finding with a reason — not silent to the *user*, just
silent to the console).

**Worth a log line, not a defect:** `src/jobs.js:170` (`readTally`'s catch returns a fresh tally
on *any* parse failure, including a corrupted `tally.json` from a non-atomic third party touching
the file outside `writeAtomic` — low stakes, since the tally is explicitly documented as an
estimate, but a `console.warn` on anything but `ENOENT` would match the standard's ENOENT-vs-real-fault
distinction and cost nothing). No case in this repo rises to the "actively hiding a defect" tier
the Claude-O-Meter review found (`getClaudeWeb is not defined`) — the closest analogue,
`toolloop.js:454` (`catch { args = {}; }` on a malformed tool-call JSON argument), is not silent:
the resulting call still goes through `dispatch()`, which flags it `invalid: true`, increments
`state.invalidCalls`, and records it in `state.events` — the model sees the rejection and the job
record shows it.

**Persistence is already atomic and centralized** — the exact fix the Claude-O-Meter review had
to recommend from scratch is already built here: `writeAtomic()` (`src/jobs.js:64-69`, temp file +
`renameSync`) is the **one** persistence helper, used by every job write and every tally write.
Nothing in this repo does a bare `fs.writeFileSync` to a file another process later trusts.

---

## Duplication

**`estimateTokens` is implemented twice**, independently, with the same formula and a small
already-present drift: `src/delegate.js:32` (`Math.ceil(String(text || '').length / 4)`) and
`src/slice.js:8` (`Math.ceil(String(text).length / 4)` — no `|| ''` guard, so `slice(undefined)`
throws where `delegate`'s version would not). `src/hook.js` and `src/toolloop.js` both correctly
`require` the `delegate.js` copy; `slice.js` has its own. If the 4-chars-per-token heuristic is
ever tuned (it is explicitly flagged in both places as "good enough for ranking, replaced by an
exact count where possible"), one of the two copies can silently go stale. Fix: `slice.js`
imports it from `delegate.js`, or both import a shared `estimate.js` — the latter is cleaner
since `slice.js` otherwise has zero dependencies on `delegate.js`'s domain.

**The `probeTimeoutMs` default (4000)** — covered under Magic values — is a duplication finding
as much as a naming one: the same number is asserted independently in four places instead of
one place with three readers.

**The forced line-format string** (`N. path:line -- problem -- fix -- verbatim quote --
confidence(high|low)`) exists as the literal instruction sent to the model in
`src/quirks.js:56-64` (`REVIEW_FORMAT`) and as a doc-comment describing the same format in
`src/findings.js:18-20`. Low risk — the actual parser (`src/findings.js:110-125`) parses by field
position and count, not by matching the prose string — but if the prompt's field order is ever
changed in `quirks.js`, the comment in `findings.js` will describe the old format and mislead the
next reader. Worth a one-line cross-reference comment in each file pointing at the other, if not
a shared constant.

No other "keep in sync" comments, mirrored constants, or same-function-two-names pairs were found
— a `grep` for `keep in sync|change both|must match|mirrors` turned up exactly one hit
(`src/toolloop.js:420`, describing the empty-think retry mirroring `buildBody`'s own floor guard
in prose, which is accurate and current).

---

## Live bugs found while reading

None of severity comparable to the Claude-O-Meter review's `getClaudeWeb is not defined` (a
reachable, user-visible break). Two small, real findings:

1. **`slice.js:9`'s `estimateTokens` throws on `undefined` where `delegate.js:33`'s does not**
   (see Duplication) — reachable only if a caller ever calls `slice()` without text, which none
   currently do, but it is a real behavioral divergence between two functions with the same name
   and the same job.
2. **`src/hook.js:49` reads `Date.now()` inside a function whose own docstring claims it doesn't
   touch anything but its arguments** (see Purity) — not user-visible, but the next person to
   write a boundary test for `decideHook`'s waiver-expiry message will hit a flaky assertion and
   have to discover this themselves, since the docstring says otherwise.

The test suite is green (122/122, `node --test "test/*.js"`, 4.17s) and nothing in the mechanical
passes (silent-catch grep, module-mutable-state grep, keep-in-sync grep, bare-numeric-literal
grep) turned up a defect beyond the two above.

---

## Recommended module layout

The existing `src/` split is already close to what the standard asks for. The concrete moves:

```
bin/
  lanllm.js              # dispatch only: parse subcommand, require + call, ~40 lines
  lanllm-hook.js          # unchanged
src/cli/
  cmd-probe.js  cmd-run.js  cmd-code.js  cmd-arena.js  cmd-jobs.js
  cmd-result.js  cmd-tally.js  cmd-unfit.js  cmd-setup.js  cmd-config.js  cmd-add.js
  cli-util.js            # flag()/multiFlag()/readStdin()/resolvePrompt(), shared by all cmd-*
src/quirks/
  models.js              # QUIRKS table + resolveQuirks + THINKING_MIN_TOKENS
  profiles.js            # PROFILES table + REVIEW_FORMAT/CODEGEN_OUTPUT/FINDINGS_SCHEMA
  backend-support.js     # BACKEND_SUPPORT + FIELD_SUPPORT_KEY + backendSupports
  build-body.js          # buildBody (the assembler; imports the three tables above)
  prompt-shape.js        # promptWarnings, checkInputSize, HARD_COUNT/ABSENCE_QUESTION/FORCED_FORMAT
src/toolloop/
  workspace-tools.js     # containPath, isProtected, runTestCmd, toolDefs, commonBrief
  dispatch.js            # dispatch(ws, protect, state, name, args) — top-level, unit-testable
  loop.js                # runCodeLoop, now calling dispatch.js instead of closing over it
src/delegate.js          # unchanged shape; consider extracting recordAttempt(job, outcome)
                          # from the retry loop so the three saveJob calls become one effect
src/{config,http,probe,backends,findings,jobs,report,hook,waiver,slice,arena}.js  # unchanged
```

Nothing here changes behavior; it is a file-boundary move for files/functions that already have
clean, independently-named logic inside them. `src/slice.js` importing `estimateTokens` from
`src/delegate.js` (or a shared `src/estimate.js`) is the one line that actually needs a code
change alongside the move.

---

## Staged plan

Each stage independently shippable and verifiable with `node --test "test/*.js"` (122 tests
today) plus one real `lanllm run`/`lanllm code` call, per the project's own phase-gate discipline.

| # | change | risk | payoff |
|---|---|---|---|
| 1 | Fix `estimateTokens` duplication: `slice.js` imports `delegate.js`'s version (or both import a new `src/estimate.js`) | low | kills the one live behavioral drift found in this review |
| 2 | Name the `4000` probe-timeout default once in `src/config.js` and import it in `src/backends.js`'s three call sites | low | removes the one live magic-number duplication |
| 3 | Inject `now` into `decideHook` (`now = Date.now()`, same pattern already used in `arena.js`) | low | makes the docstring's "fully testable without a server" claim actually true |
| 4 | Split `src/quirks.js` into `src/quirks/{models,profiles,backend-support,build-body,prompt-shape}.js` | low | 664-line file with 5 reasons to change becomes 5 files with 1 each |
| 5 | Split `bin/lanllm.js` into `src/cli/cmd-*.js` + a thin dispatcher | low | 709-line file with 12 reasons to change becomes 12 files with 1 each |
| 6 | Extract `dispatch()` and `verifyStages()` out of `runCodeLoop`'s closure into top-level functions taking `ws`/`protect`/`state` explicitly | medium | the 351-line function drops to an orchestration loop over named steps; `write_file` containment becomes unit-testable in isolation instead of only through a full loop run |
| 7 | Extract `recordAttempt(job, outcome)` from `delegate()`'s retry loop | low | the 218-line function's three `saveJob` calls become one named effect |

Stages 4-6 are refactors of already-tested code — run the existing suite after each stage before
moving to the next; none of them should change a single assertion's outcome.

---

## What not to change

- **`writeAtomic()` as the one persistence helper** (`src/jobs.js:64-69`), used by every job and
  tally write. This is the exact fix the Claude-O-Meter review had to propose from nothing;
  here it is already built and already universal.
- **The clock-injection pattern in `src/arena.js`** (`resolveDeadline`, `budgetMs`) — keep this
  as the house style and bring `decideHook` in line with it, not the other way around.
- **The declarative per-backend table** (`src/backends.js` `CAPS_READERS` + `src/quirks.js`
  `BACKEND_SUPPORT`) — this is the O/C fix the standard recommends, already in place, and
  documented as deliberate in `DESIGN.md`'s `## Backends` section.
- **`test/stub-server.js`** — a real HTTP server standing in for a local box lets `delegate`,
  `probe`, `backends`, and `toolloop` be tested against the real transport path instead of mocked
  modules. This is dependency inversion done correctly and is why 122/122 tests run in ~4 seconds
  with zero real network calls.
- **The fail-open hook contract** (`bin/lanllm-hook.js:23,63-67`) — a bug here degrading to "hook
  did nothing" rather than "Agent tool blocked" is a deliberate, documented security/availability
  trade-off (`DESIGN.md`'s `## The hook`), not an oversight.
- **The quote-validation mechanism** (`src/findings.js`, wired through `src/delegate.js:420-435`)
  — verbatim-quote-against-file-contents as a mechanical rejection filter is the highest-value
  design decision in this codebase per the project's own field notes, and it is implemented
  exactly as designed.
- **Zero npm dependencies**, and the explicit avoidance of shell heredocs for JSON bodies
  (`src/http.js`'s docstring names this as "the original bug") — both are load-bearing project
  constraints, not omissions.
- **The comment density throughout `src/`** — nearly every non-obvious branch carries a dated,
  measured justification (a benchmark result, a reproduced failure, a specific error string).
  This is the project's best asset and should move with the code in every stage above, not be
  summarized away.

---

## Does lanllm meet the standard it enforces?

Asked honestly, since this is the one repo where "pure core, thin shell" is directly testable:
**mostly yes, and better than most repos this standard has been run against.** Every module in
`src/` has direct test coverage (`test/*.test.js` collectively requires all 16 files in `src/`),
the network boundary is inverted correctly enough that the whole suite runs with no real server,
writes are atomic and centralized, and the clock-injection pattern the standard exists to teach
is already in active use in one module. The gap is concentrated, not diffuse: two files over the
400-line threshold and two functions (`runCodeLoop`, `delegate`) that do too much in one span,
both already fully covered by tests, both fixable by the mechanical moves in the staged plan
above without touching behavior. That is a materially better starting position than the file
whose review produced this standard.
