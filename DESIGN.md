# lanllm — design

Decisions locked in Q&A on 2026-07-27/28. This file is the contract; README is the pitch.
Nothing here is built yet.

## Product shape

A Claude Code **plugin** distributed through a marketplace repo, bundling:

- a skill `/lanllm` — one-call delegation to a local OpenAI-compatible server
- a `PreToolUse` hook on the Agent tool — configurable challenge before paid subagents
- a setup wizard and a small set of subcommands

**Runtime: Node.js only.** Claude Code already requires Node, so nothing new to install.
No shell heredocs anywhere — heredoc JSON mangling is the original bug.

## Configuration

- `~/.lanllm/config.json` — servers and preferences (user level)
- `./.lanllm.json` — per-project override (work boxes vs home boxes)

Three ways to populate it, in order of preference:

1. **Setup wizard** — `/lanllm setup`. Scan or type, probe, confirm, write.
2. **Hand-edited config** — explicit `host:port` entries.
3. **Auto-discover fallback** — only when config is empty or an entry is unreachable.
   Scans the local subnet for common ports (8080, 11434, 1234, 8000).
   Never runs silently on first use without consent; scanning a corporate LAN
   unannounced is hostile and can trip intrusion detection. Consent is per scan,
   and each discovered host is confirmed individually before it enters the config.

## Backends

Must work against: **llama.cpp, Ollama, LM Studio, vLLM, TGI.**

All five speak `/v1/chat/completions`. They disagree on everything else, so the
capability layer is per-backend:

| backend   | caps endpoint            | notes |
|-----------|--------------------------|-------|
| llama.cpp | `/props`                 | richest: real ctx, slot count, modalities |
| Ollama    | `/api/tags`, `/api/show` | model list + params, no live slot info |
| LM Studio | `/v1/models`             | thin; caps mostly unavailable |
| vLLM      | `/v1/models`, `/metrics` | ctx from model config |
| TGI       | `/info`                  | exposes max_input_length directly |

Backend is detected by probing, not declared. Unknown backend degrades to
"OpenAI-compatible, caps unknown" and still works.

Detection is not always decidable: LM Studio and vLLM both answer `/v1/models`
and little else, so heuristics separating them are brittle. Every server entry
therefore accepts an optional `backend` field that skips detection entirely.
Detection is a convenience, never the only path.

### llama.cpp gotcha (verified live 2026-07-28; superseded 2026-11-29)

**2026-11-29:** build b11671 reports the **per-slot** size in `/props` (tesla:
`n_ctx` 262144, `total_slots` 2, each `/slots` entry `n_ctx` 262144, and a
201314-token request served). Dividing it halved the real window. The caps reader
now takes `n_ctx` from `/slots` first, since each slot entry carries its own size,
and falls back to the division below only when `/slots` does not report it.

Older builds: `/props` reports `n_ctx` as the **pooled** context across all slots.
Usable per-request context is `n_ctx / total_slots`.

A box serving `n_ctx: 65536` across `total_slots: 2` gives 32k per request, not
64k; the same `n_ctx` on a single-slot box gives the full window.

On those older builds, trusting `n_ctx` raw overestimates any multi-slot box by
the slot count and produces prompts that silently truncate, so the fallback divides.

Deliberately no box named here, and no measured figure. Slot counts and context
windows change with a unit swap or a reboot, and written figures have gone stale
three times — twice producing a bad delegation. `lanllm probe` is the authority;
this section documents the arithmetic, not any particular server.

## Model quirks

A **data table keyed by model-name pattern**, shipped with the plugin and
user-extensible. Each entry declares required flags and sampling defaults.

Seed entries: Qwen3 family, Llama, Mistral, Gemma.

The Qwen3 entry is the motivating case. It ships
`chat_template_kwargs: { enable_thinking: true }` — thinking measures better on
judgment work — but `buildBody` downgrades it to `false` whenever `max_tokens`
is under `THINKING_MIN_TOKENS`, because below that the model spends the whole
budget on `reasoning_content` and `content` comes back empty. The quirk states
the preference; the guard keeps it from becoming a silent failure.

Unknown model → documented default profile, warn once, invite a table entry.
No runtime auto-probing in v1.

The shipped table is a convenience, not an authority. New models appear faster than
any bundled database can track, so a per-model override block in the user's own config
takes precedence over it. The table exists so the common cases need no configuration;
the override exists so an unknown model is never a dead end.

## Sampling profiles

**The caller declares the task type. On omission, default to the code-safe profile.**
A corrupted literal is a worse failure than slightly repetitive prose.

| profile  | params                        | for |
|----------|-------------------------------|-----|
| `code`   | DRY off, temp 0               | code, config, filenames, flags, versions — anything literal-dense. **This is the default.** |
| `prose`  | `dry_multiplier: 0.8`         | review, analysis, drafting, summarizing |

Rationale, both directions:
DRY penalizes repeated token runs, so on a copy-this-back task it renames
identifiers and drops tokens. With DRY off and nothing left to say, the model
loops and pads instead — hence never prompting for hard output counts.
Say "up to N, stop when out of genuine findings, never pad."

~~Named profiles beyond these two are a later addition, not v1.~~ **Superseded 2026-07-31**
(see "Measured requirements from field use" below): field use produced four more measured
profiles — `review` (forced finding format + quote validation, judgment guard), `critique`
(judgment guard, UNKNOWN allowed), `codegen` (code-only output contract), `ingest`
(mechanical, large inputs allowed). Judgment profiles refuse inputs over ~3k tokens.

**Every request carries a token ceiling.** With DRY off and temperature 0, a model that
runs out of things to say can repeat itself indefinitely, because the choice that caused
the repetition stays the most likely one. The ceiling makes that failure cost seconds
instead of minutes. It is a backstop, not a length control — set it well above expected
output so it never truncates real work, and treat hitting it as a signal to inspect the
request. If code tasks are seen looping or padding in practice, revisit temperature 0.

## Routing

**Auto-route by fit, with explicit override.**

Selection order:
1. drop boxes that are down
2. drop boxes whose per-request context cannot hold the prompt
3. drop boxes lacking a required modality (e.g. vision)
4. prefer the least-loaded box
5. among the rest, prefer measured throughput

`/lanllm --box <name>` forces one. ~~Parallel fan-out across boxes is out of scope for
v1.~~ **Superseded 2026-07-31**: `--lens` is repeatable and fans out one call per lens
(routing picks a box per call as usual). Lens diversity is measured to beat both one big
call and same-prompt-on-two-boxes — same model, same quant is not a second opinion.

"Least loaded" cannot mean "has a free slot". Slots are a llama.cpp concept; Ollama
and TGI queue internally and expose no slot count at all. Load is therefore a generic
metric per backend — busy slots where the backend reports them, queue depth where it
reports that, and observed latency as the universal fallback. Slot counting is one
implementation of the metric, never the interface.

Load is read at request time, not cached from setup. Static caps (context size, slot
count, modalities) are stable for a server's lifetime and can be cached; live state
cannot.

## Execution model

**Every delegation runs as a background job.** These boxes decode at tens of
tokens per second, so a large prompt blocks for minutes — and a cold prefill of a
long input can cost minutes on its own before the first token appears. Blocking a
Claude Code turn that long is unacceptable. The job is harness-tracked so completion notifies rather than polls.

Requires a durable job record so a result is never lost if the turn moves on.

Job state is session-scoped and keyed by request id. Several Claude Code sessions can
run against the same boxes from different terminals, and a shared flat job file would
have them overwriting each other's results.

## Failure handling

- **Transport failure** (HTTP 4xx/5xx, refused, timeout, request-side JSON error):
  diagnose from the error string, fix, **one automatic retry**.
- **Quality failure** (a response arrives but looks wrong): re-examine the request
  first — prompt shape, sampling, `max_tokens`, thinking flag — fix and retry.
  **Claude judges quality, not the plugin.** The plugin retries transport failures on
  its own; it never decides a response is semantically wrong. It surfaces the response
  and the request that produced it, and the retry is a deliberate act with a changed
  request. A plugin that auto-retried on its own quality guess would loop on cost.
- **Still failing: stop and report.** Never silently fall back to a paid model.
  Surface what was tried and let the user decide.

That last rule is the whole project. Auto-fallback to paid would quietly restore
the behaviour lanllm exists to eliminate.

## The hook

`PreToolUse` on the Agent tool. **Model-agnostic** — gating on a specific cheap-tier
model name breaks on renames and lets expensive subagents through unchallenged,
which is backwards.

It passes when either:
- the session has a fresh probe **and** the skill recorded a reason the task was
  unfit for local (too large for context, no live box, image input), or
- strictness allows it.

A single timed-out probe is not proof a box is down. A busy box under load can miss a
probe window and a transient network blip looks identical to an outage. Probe failures
back off and retry before a box is marked unfit, and "unfit" carries the reason so the
hook message can say which one.

Strictness is chosen at setup: **off / warn / deny**.
Public default is `warn`. Shipping `deny` to a stranger means their next Agent
call is blocked by a plugin they just installed.

### Open, raised 2026-08-20 when the hook was first registered for real

`decideHook` gates on **prompt size and box liveness only**. It has no notion of a subagent
that needs *tools* — ssh, an unknown-path search, a test run — which a local completions
endpoint cannot do at all. At `deny`, that class of call is blocked while a perfectly idle box
sits there, and the only way through is a waiver per call. Two candidate fixes, neither chosen:

1. **Detect tool-shaped prompts** and pass them silently. Cheap, and wrong in the usual way —
   a keyword sniff on prompt text will both miss and over-match, and it puts a guess in the
   deny path where a wrong guess is an obstacle.
2. **Let the waiver carry a category** (`--tools`, `--vision`, `--oversized`) with a longer TTL
   for `--tools`, so a session doing tool-heavy work waives once instead of per call.

Do not pick from the armchair. The gate run at `deny` is the measurement: count how many
denials were genuinely tool-shaped versus genuinely lazy delegation-avoidance. If the tool-shaped
share is high, (2) is the shape; if it is low, no fix is needed and the waiver is enough.

## Reporting

Chosen at setup, toggleable at any time with a switch.

- **compact** (default) — one line: box, model, tokens in/out, seconds
- **verbose** — adds the content summary
- a cumulative tally of tokens routed local vs paid, labelled as an estimate

The tally counts completed calls only. It cannot see paid work that never passed
through lanllm, so it measures what was offloaded, not what could have been.

## Vision

**Images stay with the cloud model. lanllm does not route vision.**

There is no per-call judgment and no criteria list to maintain. A screenshot read is
usually a verification step, and verification is the one place a confident wrong answer
does real damage — it does not look like a failure, it looks like a pass. The saving on
an image read is small; the cost of a silent bad verdict is not.

This reverses an earlier position and is deliberate. It can be revisited once text
delegation has a track record, but nothing in the plugin routes an image without that
decision being made again explicitly.

lanllm still **detects** vision capability, because it needs to explain itself: a user
whose box serves images deserves to know the plugin is choosing not to use it, and a
user whose box cannot serve images deserves the reason why.

**Vision is a property of the running server process, not the machine or the model.**

Verified live 2026-07-28 against two boxes running the same 27B model. One answered an
image prompt correctly. The other returned
`HTTP 500: image input is not supported - hint: ... you may need to provide the mmproj`,
because the process serving it had been launched without a projector file — even though
that machine has the projector on disk and a launch script that loads it.

Three consequences:

- Capability is read from the live server, never inferred from the model name, the
  hardware, or a sibling box running "the same thing".
- A vision failure is reported as a server configuration state, not a permanent verdict
  about the box. The backend's own hint is passed through verbatim, because "restart with
  a projector" is actionable and "this box has no vision" is misleading.
- Capability is re-read when a server's identity changes. A box can be restarted onto a
  different model or different flags between calls, so a cached "no vision" must not
  outlive the process it described.

## Tool-executor loop

Deferred to a later phase, but the request builder is structured for it from day one
(a `tools` array and a call/execute/feed-back loop slot in without a rewrite).

When built, **read-only first**: read file, grep, list dir. No shell, no ssh, no writes.
The motivating case (ssh recon across a 25k-file monorepo) wants shell, but handing
shell execution to a 27B model inside a plugin other people install turns prompt
injection in any grepped file into command execution. Read-only covers most of the
recon value at a fraction of the blast radius.

**Superseded in part, 2026-08-23 (author-directed):** the coding loop (`lanllm code`,
`src/toolloop.js`) shipped ahead of the read-only recon loop, with writes. The threat
model differs from the shell case in the one way that matters: the model chooses WHEN
to run tests, never WHAT runs — the only executed command is the caller's `--test-cmd`,
verbatim. Writes are path-contained to the caller's workspace, `.git/` and `--protect`
paths are refused at the tool layer, and the loop never falls back to a paid model.
Prompt injection in a read file can therefore corrupt the workspace (recoverable via
git, and the tests are protected), but cannot execute anything the caller did not
already choose to run. Basis: the codebench reference run (2026-08-23, two local
models, 6/6 stages, zero invalid tool calls). Model-chosen shell remains out, exactly
as above. The read-only recon loop remains a separate, unbuilt item with its own gate.

## Phases

Nothing is published until it has been validated on real work.

| phase | contents | gate |
|-------|----------|------|
| 0 | config, probe, backend detect, caps reader (incl. the slot-division fix) | probes all five backends correctly |
| 1 | one-shot delegation: quirks table, profiles, routing, background jobs, reporting | **used for real work across several sessions with no manual fallback** |
| 2 | the hook, three strictness levels, setup wizard | runs at `deny` on your own machine without becoming an obstacle |
| 3 | read-only tool-executor loop | completes a real recon task end to end |
| 3a (added 2026-08-23) | agentic coding loop: `lanllm code`, write_file + caller-fixed test cmd | completes a real build task end to end on a real box |
| 4 | plugin packaging, marketplace, docs | a friend installs cold on hardware you do not run, unassisted |

Vision routing was cut, not deferred. If it ever returns it is a new phase with its own
gate, not a checkbox inside another one.

**Primary gate throughout: real-task validation on your own boxes.** The failure this
project exists to fix is behavioural — under task momentum the cheap-to-invoke path
wins. Only real use proves the friction is actually gone. Unit tests against a mock
server would prove nothing about that.

## Measured requirements from field use, 2026-07-31

**Implemented 2026-08-06** — all eight are in phase 1 now: `--input-file` (1),
`src/findings.js` quote validation on the `review` profile (2), repeatable `--lens`
fan-out (3), `checkInputSize` judgment guard + `--allow-big-input` (4), absence-question
warning in `promptWarnings` (5), UNKNOWN in every shipped format contract plus a
missing-UNKNOWN warning (6), `codegen` profile with code-only contract (7), explicit
deadline already in `src/http.js` (8). Covered by `test/field.test.js`.

A full day of real delegation on a monorepo, plus a controlled-ish big-context test,
produced findings that change what phase 1 must do. All of these are mechanisms, not
advice — the whole point of the plugin is that prose rules in an instructions file lose
to task momentum, so anything that can be enforced in code belongs here.

**1. File transport is the default, not an option.** Raw material must never pass through
an agent's context to reach a box. The caller produces it with a shell redirect
(`rg ... > raw.txt`) and passes `--input-file raw.txt`; the plugin streams the file into
the request body and returns only the model's answer. Measured motivation: a 255k-token
subagent day where most of the volume was reading files whose paths were already known.
A shell redirect costs nothing and enters nobody's context.

**2. Quote validation — the highest-value feature in this list.** Review/finding profiles
must force the line format
`N. path:line -- problem -- fix -- verbatim quote -- confidence(high|low)`
and then the plugin must **check each quote against the referenced file and drop findings
whose quote does not appear there**, reporting how many it dropped. Measured precision is
13-40%, so most findings are rejections; a mechanical rejection filter converts the
majority case from an expensive re-read into a string match. This raises effective
precision with no model involvement at all.

**3. Slice and fan out; never one big call.** A 40-file bundle at 44k-in (.100) and 28k-in
(.70) produced the same number of real findings as ~1.2k sliced inputs, with worse
calibration and outright invention, and both boxes missed the one severe bug present in the
bundle. Recall degrades with bundle size long before the window fills. So: `--lens`
repeatable, one call per slot per lens (3 slots total), slices not bundles. Lens diversity
is measured — the data-loss bug was caught only by the box carrying the boundary lens.
Same prompt on both boxes is not a second opinion; same model, same quant.

**4. Input-size guard by profile.** Judgment profiles (review, critique, cross-file
reasoning) warn or refuse above ~3k tokens of input. Mechanical profiles (extract matching
lines, summarize one log) may take large inputs, because their output is checkable by
construction. Do not implement a blanket "it has a 131k window so use it".

**5. Absence questions must be refused.** A prompt of the form "which X does Y" whose true
answer is "none" produced an invented concept asserted five times at high confidence. A
bundle cannot answer "nothing exists" — the model returns the nearest plausible thing.
Existence and where-is questions belong to `rg`. Detect the shape if practical; document it
regardless.

**6. UNKNOWN must be an allowed value in every forced format.** Per-box trait worth
recording in the quirks table: `.100` never volunteers UNKNOWN, `.70` does and was correct
both times it did. Calibration is not symmetric across boxes even at identical weights.

**7. Codegen profile requirements.** Skeleton-only input, plus a contracts block carrying
the verbatim signature and return behaviour of every helper the generated code will call.
All three corrections needed on 2026-07-31 were wrong assumptions about the installed
version's contracts (a parser returning undefined rather than throwing; a field rejecting
null), not bad code. Output instruction must include "code only, no prose, no restating the
spec" — otherwise spec comments come back as prose.

**8. Transport always sets an explicit timeout.** A call with no `--max-time` hung waiting
for headers and killed the first attempt on the slow box.

### Two adjacent lessons that are NOT this plugin's job

Recorded here only so the next reader does not re-learn them: task runners that exit 0
while reporting failed tasks (nx) mean success must be judged from parsed output or observed
end state, never an exit code; and two concurrent runs of the same test runner can corrupt a
shared on-disk dep cache and manufacture failures that look real. Both now live in the
author's global instructions.
