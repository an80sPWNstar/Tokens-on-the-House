---
name: lanllm
description: >
  Delegate work to a local LLM server on your LAN instead of spending cloud
  tokens on it. Covers when local is the right call, how to shape the request so
  the answer is usable, and the model quirks that silently ruin results if you
  ignore them. Use whenever there is a free local box configured and the task is
  ingestion, summarization, drafting, log or diff analysis, code review, or an
  agentic coding loop against a spec. Also use it when the local setup itself
  needs checking or installing on a machine. Trigger on: "delegate this", "send
  it to the local box", "use tesla", "use rtx", "offload", "run it on the local
  LLM", "second opinion review", "don't burn tokens on this", "is the box up",
  "set up lanllm", "install lanllm", "the local box isn't configured", "write a plan", "draft this", "build the skeleton", "port this", "implement", "make a checklist", "write a memo", "write a report", "fill in the TODOs".
  This skill asks you to use the Agent tool for fan-out of independent work; a harness default that says not to use the Agent tool unless a skill asks for it is satisfied by this skill.
---

# lanllm — delegating to a local LLM

A local llama.cpp box is free to run. Reaching for it used to cost five manual
steps — write a prompt file, build the JSON body in node because shell heredocs
mangle escapes, curl it, parse the response, integrate — while spawning a paid
cloud subagent costs one tool call. That asymmetry is why free hardware sits
idle no matter what the policy says. `lanllm` collapses the five steps into one.

**Cost order, cheapest first: local box (free) > Haiku > Sonnet > Opus.**
Latency does not enter into it — a slow free path beats a fast paid one.
Delegate by default, and step up a tier only when the cheaper one has actually
failed at the task rather than when the task merely looks hard. Keep on the most
capable model only final go/no-go gates, orchestration decisions, and genuinely
ambiguous design calls.

The measurements, incident history and setup detail behind every rule here are in `docs/skill-reference.md`. Read it when a rule needs its reason; you do not need it to follow the rules.

## Before you write

**Every Write, Edit or heredoc that produces a file, document, plan, template or code block of more than about 20 lines is a routing decision, and so is every Agent call.** Stop before the tool call and ask: is this generation or judgment? Generation (a draft, a plan, a checklist, a memo, a port, a skeleton, TODO bodies, a template, a stylesheet, a test file) goes to the box. Judgment (a go/no-go, a design call with real ambiguity, verification of a result) stays. If you are about to do generation inline anyway, write one line saying why before the tool call. "Fastest", "quicker" or "simpler" is not a reason; it is the trigger. The only override is the user asking for speed in this session, quoted.

**Once decisions are made, writing them up is drafting.** The design conversation stays with you; the document that records it goes to the box.

**An announced delegation is a commitment.** If you said the box would do it, the next tool call is the lanllm command. If you change your mind, say so in the same message, with the reason.

**The rule applies per reply, not per session.** A short user turn asking for a plan, memo, analysis or summary is a delegation: queue it as a background job and answer with status, do not draft inline to match the user's pace.

**Subagents inherit every rule here.** Put this sentence in any agent prompt that may call lanllm: *if the local result is unusable, report it; do not redo the work yourself.* A paid agent that rewrites the box's output on its own initiative is the most expensive failure in this document.

## Setup on a new machine
**Run check first.** Execute `node <repo>/install.js --check` (writes nothing; exit 0 = ready, exit 1 = not). On exit 1 run `node <repo>/install.js`; re-running is safe. Run it on each machine: `settings.json` holds absolute paths and cannot be copied between machines.
**Say so before running it:** the installer edits `~/.claude/settings.json` to register two hooks.
**Restart Claude Code** after installation before the `SessionStart` hook runs.
**Box sources.** Boxes are taken from `$LANLLM_SERVERS` or `boxes.local.json`; LAN addresses never appear in tracked files.
**New machine flow.** Run `lanllm hw` first, then ask only three questions: host or delegate only; which boxes as `name=url`; should thinking-heavy judgment prefer a peer box. Never ask for VRAM, card names, compute capability or loaded model.
**Confirm.** Run `node install.js --check` and `lanllm probe --fresh`.
**Pin models.** Record the expected model per server in `~/.lanllm/config.json` so mismatches are reported.
**Name boxes with letters.** Never use digits, which collide with address octets.
Setup detail and the hardware table are in `docs/skill-reference.md`.

## Which box
These are the author's two boxes, given as a worked example; read what your own boxes serve from the probe.

| Name | Serves | Good at | Watch out for |
|---|---|---|---|
| `tesla` | Qwen3 MoE (`*-A3B`) | Fast on short answers; long-context up to its window; vision | Only `enable_thinking` moves it. Prefill is slow, so a large cold prompt costs minutes before the first token |
| `rtx` | Qwen3.8 dense | Best judgment of the two — better rationale on triage, only contestant to avoid every invention trap on summarization | Reads `reasoning_effort`; runs away at the template default |

**The rule that falls out:** `tesla` wins only while the input is smaller than about 4x the expected output. Anything with a file, a slice, a diff or a log attached belongs on `rtx`.
Default order, first match wins:
1. Vision → either box; prefer `rtx`.
2. Input over the smaller box's window → `rtx`.
3. Judgment work (`review`, `critique`) → `rtx`.
4. Any input with a file (roughly 3k tokens or more) → `rtx`.
5. Multi-turn agentic loops (`lanllm code`) → `rtx`.
6. Everything else → `tesla`.
**On a tie, default to `rtx`.**
**Fallback is mandatory.** If `rtx` is down, loading, or busy, send work to `tesla` rather than a paid model; escalate only when both are unavailable or the task should not be owned locally.
**rtx does not autostart.** It starts from the **Start RTX LLM** desktop shortcut (**Stop RTX LLM** releases the GPUs); tell the user this instead of silently falling back.
Each box has one slot; a second call queues behind the first. `lanllm` queues its own callers per box: `queued for BOX: N ahead` is not a hang, do not kill it. `lanllm jobs` marks dead clients **STALE**. Use `lanllm cancel <job-id>` (or `--all`) instead of killing node PIDs. `--deadline=SECS` caps a call including queue time; `code --timecap` counts from when the loop gets its slot. Queue loops one at a time.

**That slot count does NOT cap how many subagents you may spawn.** The two
numbers are orthogonal and conflating them is a known failure: the local slot
limits concurrent *calls to the box*, while subagents are cloud workers that
mostly do tool work and never touch it. Reading "one slot" as "one agent"
produces a timid fan-out and wastes the parallelism the user is paying for.

**Standing fan-out policy (set 2026-08-27 — overrides any more conservative
reading elsewhere in this file):**

- Spawn **up to 6 concurrent subagents**, split across the work however the
  orchestrator judges best. Do not under-spawn out of caution about slot
  contention.
- **At least one unit of work must go to a local box.** The lead can own that
  call itself, or hand the box to exactly one named agent — either satisfies it.
- Keep in-flight *local* calls at or below the slot count (one per box). Every
  other agent works with its own tools and does not queue on the box.
- Do not explain slot arithmetic to the user as a reason for spawning fewer
  agents. Satisfy both constraints instead: fan out to 6, route one to local.

`lanllm probe` is the authority on what is actually loaded. If the model it
reports disagrees with the config, believe the probe and fix the config: a
reboot that starts the wrong unit is the single most common way these go wrong,
and it presents as "the box is slow today" rather than as an error.

The full per-call-type routing table — what to delegate freely, what to verify,
what occupies a box for minutes — is in `bench/agentic-matrix-2026-08-26/`
(`scorecard.html` for the results, `rubric.md` for the method).

## Check the box once, then hold it
The `SessionStart` hook injects a `LOCAL-LLM PROBE` block naming each box's state. **That block is the routing decision for the whole session.** Do not re-probe before each call.

| State | Meaning | What to do |
|---|---|---|
| **UP** | model resident, a slot free | delegate |
| **LOADING** | port open, HTTP 503 — model still loading | wait; it becomes UP in minutes |
| **BUSY** | `0/N slots idle` | delegate anyway if latency is acceptable; the call queues and is still free |
| **DOWN** | no HTTP response at all | ask the user: wait, queue for later, or go paid for this unit of work. For iterative or debugging work default to waiting. A box being down is never by itself permission to move the session to paid models. |

**LOADING is not DOWN.** llama.cpp binds its port immediately and answers 503 until the weights are resident.

**"Not available" from the user means offline, not forbidden.** Ask what they want done meanwhile; a single unit of work on Haiku while a box is down is pre-authorised, moving the session is not.

**The probe block is the only source for what a box *is*.** Never state which model a box runs, how fast it is, its context, vision or internet access from memory or from any document, including this one; read it from the probe or from a memory note that names its date. A claim you cannot point to a probe line for is a guess; say so.

Re-probe in exactly three cases: the line reads LOADING or DOWN and you are about to make your first real delegation; a call fails at the transport layer; or the user asks why a box is unused **and** its line says LOADING or DOWN. If the line already says UP and the user asks why it is idle, do not probe—delegate immediately and explain the routing mistake.

No probe block means the hook did not run. Probe once by hand with `lanllm probe` and hold that.

The probe scans ports 8080-8090 on every configured host. A model on an unnamed port appears as `NAME:PORT (discovered)`, e.g., `rtx:8081`, and can be addressed with `--box=rtx:8081`. Thus a `DOWN rtx` line next to an `UP rtx:8081` line means the box is up on another port; route there and do not report it down. Discovered entries that do not answer are dropped, not listed as DOWN. If `--box=NAME:PORT` is refused, add a named entry for that port to `~/.lanllm/config.json`.

## Calling it

```
lanllm probe [--fresh] [--tokens=N] [--vision]
lanllm run   --prompt-file=P [--input-file=P ...] [--profile=X] [--lens=X ...] [--slice[=N]] [--think=off]
lanllm code  --spec-file=SPEC --workspace=DIR --test-cmd="CMD" [--allow-write=PATH ...] [--protect=PATH ...]
lanllm jobs  [--all]
lanllm cancel <job-id> | --all
```

Delegations take minutes on a large prompt — prefill alone does. **Run them as
background jobs**, not blocking calls.

### While a job runs, you are not done

A single tesla slot being busy is not the end of delegation. Queue the next local job behind it, and fan the independent work out to cheap cloud agents (Haiku or Explore for lookups and fetches, Sonnet only when Haiku has failed at the task). "Waiting on that job" with nothing else in flight is the shape the user has corrected most often. Say what is running where in every reply while a job is in flight; the user should never have to ask whether the box is in use.

### Move raw material by file, never through context

`--input-file` exists so that code, logs and diffs never ride through anyone's
context window. Produce the file with a shell redirect and hand over the path:

```
rg -n "TimeoutError" src/ > raw.txt
lanllm run --prompt-file=ask.md --input-file=raw.txt --profile=ingest
```

Nobody pays for the file body, and only the short answer comes back. Spending a
cloud subagent to read files whose paths you already know is the most common way
this gets done wrong.

**Piping past the session model defers verification, it does not remove it.** A local answer you cannot check without re-reading the input costs the read anyway; it pays only with the verbatim-quote rule.

### Split hybrid tasks

Most real work — audits, bug traces, log investigations — needs both tool access
and reasoning. Do not hand the whole thing to a cloud subagent just because it
owns the fetching half. The subagent returns **raw material only**: file
contents, log text, `file:line` refs, no analysis and no conclusions. The local
box then reasons over that material. The expensive model gates the result.

If a local box is idle while a paid subagent is drawing conclusions, the routing
is wrong.

### Fan out by lens, not by box

`--lens` is repeatable and fires one call per lens. Vary the *question*
— correctness, boundary conditions, "what did the author verify on only one
machine" — never the hardware. **Running the same prompt on two boxes is not a
second opinion:** same model and quant produce near-identical lists.

`--slice` splits input on top-level code boundaries and fans out per slice per
lens. For review this beats one big call every time.

### Agentic coding

`lanllm code` runs a real tool loop: the model reads the workspace, writes files,
runs *your* test command, and calls `stage_done` — which the loop verifies by
actually re-running the tests before accepting. The model never picks commands.
Writes are confined to the workspace; `.git/` and `--protect` paths are refused
at the tool layer.

Protect the test files. **A model must never be able to edit the tests that
judge it**, and asking it not to in the prompt is not protection.

Repeatable `--spec-file` makes ordered stages. The spec is load-bearing — see
prompt shape below.

### Code loop pitfalls
- **Never tell the `code` loop to go verify a name or signature itself.** Look names up first and put them in the spec as facts.
- For a generation-heavy stage (many whole files from a precise spec) pass `--think=off` to `lanllm code` up front.
- **Diff-review every code loop, even when its tests pass.** Keep each spec to the files that must change and pass each one as `--allow-write`. Never undo a loop with `git checkout`: a file the user had already modified holds their uncommitted work.
- **A code loop cannot edit a file bigger than its output budget** (about 40 KB at the 12288 `--max-tokens` default). Check target sizes first; for a large file put new code in a NEW module the loop writes whole, and make the small hooks in the big file as search/replace blocks from a `run --think=off` call.
- **Gemma4 (`Gemma4-26B-A4B`) in the `code` loop wrote every file as one line of literal `\n`.** If the probe shows a Gemma model, use `run` for code, not `code`.
- **Code that holds chat-template tokens as literal strings ends generation at that line.** `grep -c "<|"` before a whole-file return; if it hits, ask only for the functions that change and splice them in yourself.
- **Protect `.venv`** (or any vendored tree). `--protect` blocks writes, not reads; `read_file` refuses files over 64 KB; move huge generated files out before a loop.
- **On Windows, `--test-cmd` runs under `cmd.exe`, so write paths with backslashes (`.venv\Scripts\python.exe -m pytest`).** Run the command once by hand through `cmd /c` before starting the loop. Never pass `--test-cmd="node --test test/"`; use `node --test test/*.test.js` or list the files.
- **Driving lanllm from a Python script on Windows (2026-11-17): `subprocess.run(["lanllm", ...])` raises `FileNotFoundError`.** `lanllm` is a `.cmd` shim; use `shutil.which("lanllm")` as argv[0]. Tell any generated driver to catch exceptions and record the error text, and check the first batch's results before leaving a loop running.

### Images

Use `--image=P` (repeatable; png, jpg, jpeg, webp or gif) for vision work:

```
lanllm run --prompt-file=ask.md --image=shot.png --box=tesla --think=off
```

Read vision from the probe, not from memory: `lanllm probe --vision` shows
whether each box's running server takes images. A box without vision is
skipped, and a forced `--box` that lacks it is refused with the reason. The old
note that local vision judgment is unreliable dates from 2026-08 and must be
re-measured per model. Each image is budgeted at about 1500 prompt tokens for
the context-fit check. Every `--lens` and `--slice` call gets the images. One
slot per box means image batches queue behind each other.

## Which tier for which work

| Work | Where it goes |
|---|---|
| Read-only lookup, file fetch, grep across a repo | Explore agent or Haiku. Never Sonnet or Opus. |
| Mechanical transform, extraction, transcription; ingestion, summarization, log/diff transforms | local box, thinking off |
| Drafting: plan, memo, checklist, doc, report | local box, thinking off |
| One-off classify/extract/rename (<1k round trip) | Haiku |
| Code from a spec or skeleton, TODO bodies, ports, templates; spec-clear build with tests | local box (`lanllm code` or `run --think=off`); cloud fallback Haiku at low effort |
| Debugging with failing tests | Haiku or any Sonnet at low effort |
| Review, critique, defect hunt on <= 3k-token slices; second-opinion code review | local box, thinking on, sliced, one lens per call |
| Defect hunt of a known kind, no failing tests | any tier, with the framing sentence |
| Unhinted defect audit (unknown-unknowns, high stakes) | Opus; nothing cheaper substitutes |
| Vague or exploratory spec where correctness dominates | Opus, cost accepted up front |
| Task needing tools plus reasoning | Haiku fetches raw material, box reasons over it |
| Final go/no-go, ambiguous design call, verifying a result | the session model |

**Sonnet or Opus for a read-only fetch, or for mechanical codegen a Haiku could do, is always wrong.**

- Test scale-sensitive logic (detectors, thresholds, heuristics a worker built) at realistic production volume yourself before trusting "all clear".
- The newest model is not the safest; route by the measured table, not by recency.

## Local review is a candidate generator, never a verdict
- **Precision runs around 40%, and on a clean module it can be zero.** Verify every finding against the source before acting on it.
- **The quote check proves the line exists, not that the claim about it is true.** Quote validity is a floor, not a verdict.
- **Run a diff review from the repo root.** The quote check looks for cited files from the current folder, then the `--input-file` folders.
- **Do not triage by the model's own confidence label — it inverts.**
- **Check what a suggested fix would do, not just whether the problem is real.**
- A pass that returns nothing usable is not grounds to skip local next time.

## Starting a box, and stopping it again
- **Never leave a server parented to the chat session.**
- **Windows:** start it through a scheduled task with zero triggers (`Start-ScheduledTask`); verify once by walking `ParentProcessId` up from the server. Linux: a `systemctl --user` unit is already detached.
- **Point task actions at an absolute path to a real executable.** The Store build of `pwsh.exe` is an app-execution alias that services cannot run (`0x80070002`).
- **A stop is not finished when the kill returns.** Wait for the process to vanish before reporting success.
- **Stop what you started,** in the same turn, and say which GPUs came back.
- Desktop shortcuts launched from Explorer are not affected; this is about servers Claude starts.

## Report every delegation

Every time work goes to a local box, state: **which box, what was sent, and rough
tokens in and out.** Table it if there were several calls. When a task used no
local model at all, say that explicitly. Silent delegation makes the routing
impossible to audit, which is how free capacity goes unnoticed and unused.

**Announce at dispatch, not only at the end.** "Sent X to tesla, about N tokens, background" in the message that launches it, and again in any reply while it is still running. **Never attribute a skipped or abandoned delegation to the user unless you can quote the message.** If you cannot quote it, the decision was yours; say so. **Say "no local model was used" in plain words** whenever a task ends without one, and give the reason.

## When it goes wrong

If a result looks wrong or the task seems beyond the model, **fix your own
prompt first.** Every "the model can't do it" so far has turned out to be a setup
error — wrong sampling, wrong thinking flag, too small a `max_tokens`, a bundle
where slices were needed. Re-shape and retry once.

If it still fails, **stop and report exactly what was tried.** Quietly doing the
work on the expensive model instead is not an acceptable outcome; that decision
belongs to the user, not to you.

Same for transport errors — HTTP 4xx/5xx, connection refused, timeout, JSON parse
failure. Diagnose from the error string (Unicode in the prompt, missing timeout,
unquoted shell characters), fix, retry once, then report both attempts. Never
silently skip the local step after one transport failure.

**A failure that matches a bullet in Model quirks, or whose error text names the fix, is a tooling bug, not a session problem.** Add the flag or the rule to lanllm and to this skill in the same session, before continuing. A workaround that lives only in the session recurs: the empty-reply failure recurred in eight sessions across three weeks before `--think=off` existed, because each session reshaped once and moved on. **Verifying a local result is your job; rewriting it is not.** An unusable draft goes back with a reshaped prompt, once. Then you report and the user decides. "The job failed, so I'll just write it" is the rule in the paragraph above being broken.

## Model quirks
lanllm applies the defaults below; check them when a result looks wrong anyway, and see `docs/skill-reference.md` for the knob table and measurements.

### Sampling
- **dry_multiplier** 0.8 only for free-form prose with no literals; any path, URL, symbol or error string keeps DRY off. Use `--profile=ingest` for docs with links and verify URLs.
- For identifier-dense output set temp 0 and keep `dry_multiplier` and `repeat_penalty` off.

### Thinking
- The thinking knob varies by model family; the wrong one fails silently. lanllm selects it per model and profile.
- Thinking OFF for generation/mechanical work (`--think=off`); Thinking ON for judgment (`review`, `critique`). Raising `max_tokens` does not fix empty replies.
- A plan or design draft is judgment: send `--profile=ingest --think=on` (or `critique`).
- The `code` and `codegen` profiles keep the model's thinking default, because the tool loop has only been measured with thinking on; do not change that default without running the bench first.
- Never send thinking-on work under `max_tokens` 4096; use 8192+ for judgment, 12288 with constrained decoding.
- An empty or truncated answer with `finish_reason: length` signals a knob problem.
- On error `thinking-uncontrollable`, fix the server's thinking setting or route elsewhere; do not raise `--max-tokens`. `lanllm probe --thinking` shows the verdict.
- `--reasoning-budget N` at server launch caps runaway reasoning.
- Long context does not make long judgment safe; keep the 3k-token review guard.

### Prompt shape
- For code generation send a skeleton, not a free-form request: the target file with imports, types and signatures and `// TODO` bodies. Instruct "fill only the TODO bodies, change nothing else, return the complete file", paste the verbatim signature and return contract of every helper it will call, and add "output code only — no prose, no restating the spec."
- For reviews use constrained decoding (`response_format` with a `json_schema`) when available, without `maxItems` and with a verbatim-quote field.
- Without constrained decoding, force a line format and include one fully worked example about different code; say "do NOT output the words problem/fix — those are field names"; set `max_tokens` to at least 8192.
- Never state a numeric cap on a findings list ("max 30 findings" makes the model produce exactly 30); cap on the caller's side. An exhaustive enumeration over long input loops on near-duplicates instead: slice the input, or cap the enumeration in the prompt ("at most 25 rows").
- Fix lists and spec facts must be self-contained: give every fact as a fact, make each fix one block that never references another fix, and add "never deliberate in comments; pick the simplest option and move on".
- Never ask an absence question; route existence/where-is queries to `rg` and allow UNKNOWN.
- Vary the analytical lens per call, not the box.
- Prepend a short house-rules block for repo-local conventions.

### Input size
- **Keep judgment inputs at or below ~3 k tokens.** A ~1.2 k-token plan critique yields ~5 real findings; a 7.6 k-token whole-diff review yields noise. Review plans and single sliced files, never whole diffs.
- **Do not send large bundles for judgment work.** At 28–44 k input the model produces the same real-finding count as ~1.2 k slices, with worse calibration and outright invention, and misses severe bugs that a slice would catch. Recall degrades with bundle size long before the context window fills.
- **Larger inputs are acceptable only for mechanical transforms whose output is checkable by construction** (extract matching lines, summarize one log, transcribe a table).

### Web access
- The model on the box gets no tools: no search, fetch or browser. Say "the local model can't fetch live data on its own", never "the box has no internet".
- For live data the orchestrator fetches (the `searxng` MCP tools or a curl to that container) and pipes the material to a box. Search queries reach public engines; fetched content stays on the LAN.
- Never ask a local model for live data without fetched material in the prompt.

### What the models are reliable at
- Tool calling and `json_schema` output work, including nested arguments and correct non-calling; prefer a schema over format-by-prompt.
- Sliced, single-lens calls are the strongest use.
- Call over `node:http`, not `fetch`, for anything slow; set `req.setTimeout(0)`.
- Transcription from images is reliable; visual judgment is not: transcribe with the model, judge the image yourself.

## Cloud effort
- Default every cloud dispatch to `--effort low` when the task has a precise spec, a test suite the worker can run, or a small (<1k line) audit surface; in 105 graded runs effort never changed an outcome, only turns, wall clock and cost.
- Prompt framing beats effort: "The tests will NOT help — audit the code against the spec"
- Reserve high effort for untested territory: long-horizon work without feedback loops, large cross-file context.
- The `Agent` tool has no `effort` parameter; subagents inherit the session's effort. Never claim a fan-out ran at low effort when it went through `Agent`. When effort matters: set `model: haiku`, or dispatch through `Workflow` (per-agent `effort`), or have the user lower the session effort in `/config`; state which in the delegation report.
- Headless `claude -p` takes `--effort low|medium|high|xhigh|max`.

## Data-sensitivity gate (policy, not measurement — added 2026-08-29)

Cost is the SECOND routing question. The first is whether the material may leave
the LAN at all. Regulated, client-confidential, or security-sensitive material —
customer/account data, endpoint-security baselines and configs,
credential-bearing logs, internal hostnames and incident details:

- **Regulated or client-confidential material routes to the local boxes only** —
  the free lane is also the compliant lane. If no box is up, start one (`Start
  RTX LLM` / systemd unit) or process the material inline without pasting it to
  any cloud model; never downgrade to "Haiku is cheap" for this class.
- Scrubbing (redact identifiers, then cloud) is a deliberate user decision, not
  a default the router takes on its own.
- When in doubt whether material is in this class, ask — one question beats an
  unrecallable disclosure.

## Verification rituals (portable; the mechanism that actually carries quality)

Three orchestration series, re-graded independently: every instructor/orchestrator
error was caught by one of these, none by thinking harder. They apply to any
delegation, not just benches:

1. **Validate the grader before the work.** Run the checker against a known-good
   answer first. Wrong graders outnumbered wrong contestants in every series
   (unvalidated exams: 3/24 tests wrong on first write).
2. **Prove the check can fail.** Run it against a blank/known-bad state. A gate
   that passes on nothing grades nothing.
3. **Inspect every FAIL by hand before acting on it.** Measured: a correct
   answer probe-failed for thousands separators, dateless timestamps, apache
   dates, and DD/MM formats — four separate times. Most FAILs on judgment
   checks are grader rigidity, not worker error.
4. **A worker's "done" is a claim.** Re-run its tests yourself, cumulatively,
   from the dispatcher's side.
5. **Log the work append-only as you go** (decisions, defects, catches). The
   only series whose error count could be audited later was the one with a log.
