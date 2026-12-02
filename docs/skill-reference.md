# lanllm skill: reference and history

This is the full text of `skills/lanllm/SKILL.md` and `rules/delegation.md` as they stood on 2026-12-02, before both were cut down (issue #1 on the public repo: prompt accretion). Nothing here was reworded. The measurements, incident history and setup detail behind every rule in the short skill live here, so they are kept even though agents no longer load them every session.

The active rules are in `skills/lanllm/SKILL.md`. Where this file and the skill disagree, the skill wins.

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

## Before you write

**Every Write, Edit or heredoc that produces a file, document, plan, template or code block of more than about 20 lines is a routing decision, and so is every Agent call.** Stop before the tool call and ask: is this generation or judgment? Generation (a draft, a plan, a checklist, a memo, a port, a skeleton, TODO bodies, a template, a stylesheet, a test file) goes to the box. Judgment (a go/no-go, a design call with real ambiguity, verification of a result) stays. If you are about to do generation inline anyway, write one line saying why before the tool call. "Fastest", "quicker" or "simpler" is not a reason; it is the trigger. The only override is the user asking for speed in this session, quoted.

**Once decisions are made, writing them up is drafting.** The design conversation stays with you; the document that records it goes to the box.

**An announced delegation is a commitment.** If you said the box would do it, the next tool call is the lanllm command. If you change your mind, say so in the same message, with the reason.

**The rule applies per reply, not per session.** A short user turn asking for a plan, memo, analysis or summary is a delegation: queue it as a background job and answer with status, do not draft inline to match the user's pace.

**Subagents inherit every rule here.** Put this sentence in any agent prompt that may call lanllm: *if the local result is unusable, report it; do not redo the work yourself.* A paid agent that rewrites the box's output on its own initiative is the most expensive failure in this document.

## First: make sure it is installed

A skill copied onto a new machine is inert until config and hooks exist there —
`settings.json` holds absolute paths, so it cannot be copied between boxes.
Before the first delegation on an unfamiliar machine:

```
node <repo>/install.js --check
```

It writes nothing and exits 0 when config, skill and hooks are all present, 1
when they are not. On exit 1, install:

```
node <repo>/install.js
```

Re-running is safe and idempotent: an existing config is left alone (only
`--force` overwrites) while the skill and hooks are refreshed. With no arguments
and no existing config, boxes come from `$LANLLM_SERVERS`
(`"tesla=http://host:8080,rtx=http://other:8080"`) or from `boxes.local.json`
beside the installer. Those two exist because this repo is published and a LAN
address in a tracked file is what the pre-commit guard blocks — keep the real
addresses in one of them and install becomes a single argument-free command on
every machine.

Say so before running it: the installer edits `~/.claude/settings.json` to
register two hooks. It preserves unrelated hooks and refuses to touch a settings
file it cannot parse, but it is still the user's config being modified.

Claude Code must be restarted afterwards before the `SessionStart` hook runs.

## New machine: detect the card, then ask three questions

`node <repo>/install.js` now detects the local GPUs as its last step and records
them in `~/.lanllm/config.json` under `localHardware`. `lanllm hw` prints the
same thing on demand, `--json` for machine use, `--save` to re-record.

**Local only, deliberately.** It reads this machine's own `nvidia-smi` and, at
most, `127.0.0.1:8080`. It never reaches across the network for another box's
hardware, because a config that claims to know a remote machine's metal goes
stale the first time a card is swapped and nobody notices — the claim reads as
fact. A machine describes itself; to learn what a peer has, run it there.

It records the metal, never the loaded model. The model is a live fact and is
read from the server every time.

What the detection gives you, mapped to the routing rules above:

| Detected | What it means |
|---|---|
| compute >= 7.0 | can fine-tune; below that the card can serve a LoRA but never train one |
| compute < 7.0 (Pascal and older) | **prefer MoE weights**: dense models collapse here — a dense 27B measured 9.5 tok/s where a same-size MoE did 46 |
| >= 22 GB VRAM | serves a 27B at Q6 with a large context, or QLoRA-trains one at batch 1 |
| 14-22 GB | mid-size model, or hosts a vision projector beside another card |
| no GPU | this machine is a client — it delegates, it does not host |

### Automating the questions

Three ways, depending on where the user is:

1. **In chat (CLI or desktop app) — preferred.** Run `lanllm hw` first, so the
   answers you already know are not asked. Then ask only what the hardware
   cannot tell you, in one batch:
   - Should this machine *host* a model, or only delegate to others?
   - If it hosts: which boxes should it know about, as `name=url`?
   - Should thinking-heavy judgment work prefer a peer box over this one?

   Everything else is derivable. Do not ask for VRAM, card names, compute
   capability, or what is currently loaded — asking a user to type facts the
   machine already knows is how setup gets abandoned.

2. **Headless / scripted:** `node install.js` with `$LANLLM_SERVERS` or
   `boxes.local.json` set. Zero questions, zero interactivity — the right shape
   for imaging several machines.

3. **Interactive CLI:** `lanllm setup` walks servers, discovery consent and
   strictness with prompts.

After any of the three, confirm with `node install.js --check` (exit 0 = ready)
and `lanllm probe --fresh`.



Two standing boxes, named by letter so the name never collides with an address
octet. Which model a box serves is something you **probe**, not something you
remember — but these two pairings are deliberate and expected to hold:

| Name | Serves | Good at | Watch out for |
|---|---|---|---|
| `tesla` | Qwen3 MoE (`*-A3B`) | Fast on short answers; long-context up to its window; vision | Only `enable_thinking` moves it. Prefill is slow, so a large cold prompt costs minutes before the first token |
| `rtx` | Qwen3.8 dense | Best judgment of the two — better rationale on triage, only contestant to avoid every invention trap on summarization | Reads `reasoning_effort`; runs away at the template default |

### Which box first, when either would work

Pick by the shape of the call, not by habit. The two boxes fail in opposite
directions: `rtx` prefills roughly 6x faster, `tesla` decodes roughly 1.6x
faster, so whichever side of the request is bigger decides the winner.

Measured cold on 2026-08-26, same knob and same fixture on both boxes:

| Request | Input / output tokens | `rtx` | `tesla` | Winner |
|---|---|---|---|---|
| Short prompt, chatty answer | 1.0k / 283 | 11.6s | **6.3s** | tesla, 1.8x |
| One file, short answer | 13k / 246 | **17.0s** | 50.1s | rtx, 2.9x |
| Big log, short answer | 46k / 73 | **31.9s** | 195.2s | rtx, 6.1x |
| Judgment, thinking on | 0.7k / 2.2k vs 8.2k | **75.2s** | 198.1s | rtx, 2.6x |

**The rule that falls out: `tesla` wins only while the input is smaller than
about 4x the expected output.** In practice that means a short instruction that
produces a long answer. Anything with a file, a slice, a diff or a log attached
is prefill-dominated and belongs on `rtx`.

Default order, first match wins:

1. **Vision** → either box; prefer `rtx`. Both carry a projector as of
   2026-08-26 and both transcribed a generated test card perfectly (every text
   line verbatim, both shapes and colours); `rtx` was faster, 2.1s against 2.9s.
   Still transcription only — the measured limit stands, visual *judgment*
   ("is anything overlapping?") is wrong often enough to be useless. `lanllm
   probe` reports the projector per box, so check rather than assume: a server
   restarted without `--mmproj` is text-only and will say so.
2. **Input over the smaller box's window** → `rtx`. Nothing else to decide.
3. **Judgment work** (`review`, `critique`) → `rtx`. Thinking is on for those,
   and the MoE spends 3-4x the tokens to reach the same answer, so its faster
   decode is more than cancelled. `rtx` also gave materially better rationale on
   diff triage and was the only box to avoid every invention trap on
   summarization.
4. **Any input with a file in it** (roughly 3k tokens or more) → `rtx`, on
   prefill.
5. **Multi-turn agentic loops** (`lanllm code`) → `rtx`. Every turn re-sends a
   growing conversation, so a tool loop is prefill-heavy by construction even
   when each individual answer is short.
6. **Everything else** — short mechanical prompts, thinking off, classification,
   a quick extraction from pasted text → `tesla`. This is the one case where it
   is genuinely the faster box.

Both boxes scored the same on correctness for every mechanical call type, so
this order is about latency, not quality. Where quality did differ it favoured
`rtx`, which is why it takes the ties.

**On a tie, default to `rtx`** — equal correctness, better rationale where the
two differed, and the bigger context window.

**Fallback is mandatory, not optional.** If `rtx` is down, loading, or its slot
is busy, send the work to `tesla` rather than escalating to a paid model: a
slower free call still beats a cloud one, and `tesla` matched `rtx` on
correctness for every mechanical call type in the matrix. Escalate only when
both boxes are unavailable, or when the task is one the matrix says local
should not own.

`rtx` does not autostart by design. If the probe says it is down, that is
expected after a reboot — it starts from the **Start RTX LLM** desktop shortcut
(and **Stop RTX LLM** releases the GPUs). Cold start to serving is about 20
seconds. Mention that to the user rather than silently falling back forever.

Both carry **one slot**. Two *local calls* total across the pair is the whole
local budget; a second call to the same box queues behind the first rather than
running beside it. Before handing a box to subagents, count in-flight local
calls across every agent — six agents all calling one slot is nine queued jobs
and zero results.

**lanllm queues its own callers per box (2026-09-25).** Concurrent `run` and
`code` calls on one machine take turns on a box's slots instead of colliding;
a waiting call prints `queued for BOX: N ahead`. That is not a hang, so do not kill
it. `lanllm jobs` marks records whose client died as STALE, so RUNNING means a
live client. `lanllm cancel <job-id>` (or `--all` for this session) ends a job
and frees its slot; use it rather than killing node PIDs by hand. While a
`run` is in flight on a one-slot llama.cpp box it prints `prefill`, `decoding, N
tokens out`, or `busy with another client's request` every 15 s, and
`--deadline=SECS` caps the call, queue time included. `code --timecap` is the opposite: since 2026-10-25 it counts from when the loop gets its slot, so queued loops no longer time out before their first turn (three did, 900 s each, in the comfyDIRECTOR session that day). Still, queue loops one at a time rather than three deep. On Windows, never pass `--test-cmd="node --test test/"`: Node treats the folder as one file and reports `not ok 1 - test` with zero tests run, so the loop chases a failure it cannot fix (2026-10-25, 20 min of tesla lost). Use `node --test test/*.test.js` from Git Bash, or list the files.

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

The `SessionStart` hook injects a `LOCAL-LLM PROBE` block naming each box's
state. **That block is the routing decision for the whole session.** Do not
re-probe before each call; it costs a round trip and still races with a box that
changes state a second later.

Four states, and only one of them means "give up":

| State | Meaning | What to do |
|---|---|---|
| **UP** | model resident, a slot free | delegate |
| **LOADING** | port open, HTTP 503 — model still loading | wait; it becomes UP in minutes |
| **BUSY** | `0/N slots idle` | delegate anyway if latency is acceptable; the call queues and is still free |
| **DOWN** | no HTTP response at all | ask the user: wait, queue for later, or go paid for this unit of work. For iterative or debugging work default to waiting. A box being down is never by itself permission to move the session to paid models. |

**LOADING is not DOWN.** llama.cpp binds its port immediately and answers 503
until the weights are resident, which for a large quant takes minutes. Writing a
box off for the whole session on the strength of one early probe line throws away
every free token it would have served.

**"Not available" from the user means offline, not forbidden.** Ask what they want done in the meantime; do not read it as a licence to run the whole session on paid models. Escalating one unit of work to Haiku while a box is down is pre-authorised; moving the session is not.

**The probe block is also the only source for what a box *is*.** Model name, context, vision, internet access: read them from the probe or from a memory note that names its date, never from recollection and never from this document. A claim about a box that you cannot point to a probe line for is a guess, and say so.

Re-probe in exactly three cases: the line reads LOADING or DOWN and you are about
to make your first real delegation (one re-probe, not a poll); a call fails at
the transport layer; or the user asks why a box is unused **and** its line says
LOADING or DOWN. If the line already says UP and the user asks why it is idle,
do not probe — the probe is not the problem, the missing delegation is. Delegate
immediately, then say what the routing mistake was.

No probe block at all means the hook did not run. Probe once by hand with
`lanllm probe` and hold that.

**The probe scans ports 8080-8090 on every configured host** (`scanPorts` in
the config; `false` disables it). A model on a port the config does not name
shows up as `NAME:PORT (discovered)`, for example `rtx:8081`, and is addressable
as `--box=rtx:8081`. So a `DOWN rtx` line next to an `UP rtx:8081` line means
the box is up on another port: route to the discovered entry, and do not report
the box as down. Discovered entries that do not answer are dropped, not listed
as DOWN.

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
| Mechanical transform, extraction, transcription | local box, thinking off |
| Drafting: plan, memo, checklist, doc, report | local box, thinking off |
| Code from a spec or skeleton, TODO bodies, ports, templates | local box (`lanllm code` or `run --think=off`) |
| Review, critique, defect hunt on <= 3k-token slices | local box, thinking on, per-lens |
| Task needing tools plus reasoning | Haiku fetches raw material, box reasons over it |
| Final go/no-go, ambiguous design call, verifying a result | the session model |

**Sonnet or Opus for a read-only fetch, or for mechanical codegen a Haiku could do, is always wrong.**

## Local review is a candidate generator, never a verdict

Precision runs around 40%, and on a clean module it can be zero. **Verify every
finding against the source before acting on it.**

**The quote check proves the line exists, not that the claim about it is true.**
The `review` profile drops findings whose verbatim quote is not in the cited
file, which converts those rejections into a string match instead of a read. That
is worth having, but do not read a clean quote report as a clean review: in a
measured run, 4 of 4 quotes were valid, 0 were dropped, and 2 of the 3 distinct
findings were still wrong. Quote validity is a floor, not a verdict.

**Run a diff review from the repo root.** The quote check finds each cited file
relative to the current folder, then the `--input-file` folders
(`src/findings.js`). A diff saved in a scratch folder cites `hooks/setup.ts`,
which exists in neither, so every finding is dropped: "quotes 0 kept / 12
dropped" (2026-11-13, tesla, show-your-work fork; 10 minutes of review looked
empty until the raw findings were read from `~/.lanllm/jobs/<session>/<job>.json`,
`result.content`). `cd` to the repo first, keep the diff file anywhere.

**Do not triage by the model's own confidence label — it inverts.** In that same
run both `high` confidence findings were wrong and the single `low` one was the
only sound observation, correctly hedged. Reading the high tail and skipping the
low tail would have kept exactly the two errors and thrown away the useful
finding. Treat the label as one more claim to check, not as a sort key.

**Check what a suggested fix would do, not just whether the problem is real.**
One of those findings identified a genuine coercion and then proposed a fix that,
given a NOT NULL column and an `INSERT OR IGNORE`, would have silently discarded
rows. A half-right diagnosis with a confident wrong remedy is the most expensive
failure mode here, because the real half makes the remedy look validated.

A pass that returns nothing usable is not grounds to skip local next time.

## Starting a box, and stopping it again

**Never leave a server parented to the chat session.** A model server started
from a tool call is a child of that session's shell: when the session ends the
process tree can go with it, so the box dies later for no visible reason — or
survives as an orphan nobody knows to stop.

- **Windows:** start it through a scheduled task that has **zero triggers**. It
  never autostarts, but `Start-ScheduledTask` hands the launch to the Task
  Scheduler service, which owns the process instead of the calling shell. Verify
  once by walking `ParentProcessId` up from the server process — it must not
  reach the shell's PID.
- **Linux:** a `systemctl --user` unit is already detached.
- **Point task actions at an absolute path to a real executable.** An MSI-
  installed PowerShell 7 (`C:\Program Files\PowerShell\pwsh.exe`) is a real
  binary on the machine PATH and works from services and tasks. The *Store* build
  is only an app-execution alias — a 0-byte reparse point that interactive user
  shells resolve and services do not — so a task pointed at bare `pwsh.exe` fails
  `0x80070002`, file not found, regardless of PATH. Installing the MSI also
  removes that alias, which breaks anything still pinned to the old WindowsApps
  path until it re-resolves.
- **A stop is not finished when the kill returns.** `Stop-Process` comes back
  before a large model has unmapped; for several seconds the port is closed while
  the PID and its VRAM are still live. Wait for the process to actually vanish
  before reporting success, or the next start hits a port already in use.
- **Stop what you started.** A server the user did not ask to keep gets stopped
  in the same turn, and the report says which GPUs came back.

Desktop shortcuts launched from Explorer are not affected by any of this — they
are already outside the session. This rule is about servers *Claude* starts.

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

**Driving lanllm from a Python script on Windows (2026-11-17): `subprocess.run(["lanllm", ...])` raises `FileNotFoundError`.** `lanllm` is a `.cmd` shim, and Python without a shell does not resolve it. Use `shutil.which("lanllm")` as argv[0]. A generated batch driver that swallowed the exception labelled all 1,250 prompts "unparsed" in a few minutes and then looked finished; tell any generator to catch exceptions *and record the error text*, and check the first batch's result before leaving a loop running. A server on a port the config does not name (for example `rtx:8081`) is not reachable with `--box=rtx:8081`; add a named entry to `~/.lanllm/config.json`.

## Model quirks

These are the settings that silently ruin a result rather than failing loudly.
lanllm applies the defaults for you; this section is what to check when a result
looks wrong anyway.

### Sampling

- **Set `dry_multiplier` to 0.8 only for free-form prose whose output will contain no literals.** If the expected answer cites even one file path, symbol, or error string, the output is literal-dense and DRY must stay off. DRY penalizes repeating context tokens, so at low temperature it corrupts identifiers, drops tokens, and injects stray `</think>` markers into code. Since 2026-11-06 `buildBody` turns DRY off by itself when the prompt holds a URL, a file name with a common extension or a path (a `prose` draft of a model-download page came back with `.safeteors`, `bf15` and `Singulartiy` in 15 of 15 URLs). For a doc full of links use `--profile=ingest` anyway, and check every URL in the output against the source list.
- **For any output that must reproduce identifiers verbatim (code, diffs, error/log analysis), set temp 0 and leave both `dry_multiplier` and `repeat_penalty` off.** The server has both disabled by default; Qwen loops and pads at low temp when it runs out of substance, but DRY makes it worse by corrupting the very tokens it should repeat.

### Thinking and reasoning effort

**The knob is not the same on every Qwen, and the wrong one fails silently.**
lanllm now picks it from the model name and the profile; this is what it is
doing and why.

| Model family | Knob that works | Trap |
|---|---|---|
| Qwen3.8 and the dense Qwen3 line | `reasoning_effort` inside `chat_template_kwargs` | `high` is silently remapped to `xhigh`; top-level `reasoning_effort` returns HTTP 200 and is ignored |
| Qwen3 MoE (`*-A3B`) | `enable_thinking` only | **`reasoning_effort` does nothing.** Send it and thinking stays at full depth |

**Thinking is a per-task-type setting, measured in both directions**
(2026-08-26, `bench/agentic-matrix-2026-08-26`):

- **Mechanical work: thinking OFF.** Identical scores, 10-45x less wall clock —
  6.4s vs 64s on structured extraction, 4.7s vs 95s on a transform. With it on,
  constrained decoding failed outright: 12288 tokens spent reasoning, JSON never
  closed.
- **Judgment work: thinking ON.** With it off the same box found 2 real defects
  instead of 4, invented a false one, and duplicated a finding.

The `ingest` and `prose` profiles send thinking off; `review` and `critique`
send it on. `code` and `codegen` keep the model default, because the agentic
tool loop has only ever been measured with thinking on — do not "optimize" that
without running the bench first.

One data point against that default (2026-10-19, tesla, Qwen3.8-Flash-Next,
15-file skeleton from a 10k-token spec): with thinking on, one turn spent 900 s
on reasoning and returned nothing (the loop auto-disabled thinking and
recovered), and the stage hit its 3600 s timecap with 5 files written. Read
turns under thinking took 2 to 5 minutes each; the same reads with thinking off
took 20 to 60 seconds. For a generation-heavy stage (many whole files from a
precise spec) pass `--think=off` to `lanllm code` up front. Judgment-heavy
loops (debugging against failing tests) stay unmeasured.


**A plan or design draft is judgment, not ingest.** Send it as `--profile=ingest
--think=on` (or `critique`). Until 2026-11-21 `--think=on` was accepted and then
dropped in `buildBody`, so such a call ran with thinking off and nothing said so;
check the delegation report's notes for "thinking enabled by caller".

**Long context does not make long judgment safe (2026-11-21, Qwen3.8-Flash-Next,
256k window).** Retrieval held up across a 30k-token input (22 of 22 spec quotes
verbatim in a plan draft). Judgment did not: a one-call review of 32k tokens
returned one false finding repeated ten times, and a plan prompt that asked for an
exhaustive rule table looped on near-duplicate rows until the 8192-token cap. Keep
the 3k review guard; cap enumerations in the prompt ("at most 25 rows").

- **Never send thinking-on work under a `max_tokens` floor of 4096.** The budget
  fills `reasoning_content` before it reaches `content`, so a small ceiling
  returns an empty answer that reads like a broken server. Use 8192+ for
  judgment work, 12288 when constrained decoding is on.
- **`--reasoning-budget N` at server launch is the hard cap**, independent of any
  template, and the reliable fix for runaway reasoning.
- **An empty or truncated answer with `finish_reason: length` is a knob problem
  until proven otherwise**, not a token-cap problem. lanllm detects this and logs
  *"empty reply, budget spent on reasoning — thinking disabled, retrying turn."*
- **Thinking OFF for generation, ON for judgment. Raising `max_tokens` does not fix an empty reply.** When the answer is long literal output — a file, a template, a stylesheet, a document, a code skeleton filled in — pass `--think=off`. The MoE Qwen3.6 spends the *entire* budget on `reasoning_content` for such tasks at 8k and 16k alike and returns nothing; `--effort=low` does not stop it either. This bit three times before the flag existed (2026-08-24 "retry with --max-tokens=16384" — wrong; 2026-09-02 "use --max-tokens=4000 to trip the floor" — a side effect, not a control; 2026-09-17). Keep thinking on for review/critique with short answers, where it measurably improves recall.
- **Default Qwen3.8 to `reasoning_effort: "medium"`.** Accepted values are `xhigh`, `medium`, `low`; `high` is silently remapped to `xhigh`. `xhigh` (the server default) injects a "think carefully, validate assumptions" instruction and returns empty content with `finish_reason: stop` on roughly 19 % of calls; `medium` injects nothing (the model unmodified, not a midpoint); `low` injects a brevity instruction. `xhigh` costs about 5× the wall-clock and 5× the reasoning tokens of `medium` on the same task.
- **Thinking control is detected per server and model, not assumed.** Some servers drop `chat_template_kwargs` (LM Studio does), so "turn thinking off" silently does nothing and a code loop stalls for 15 minutes on empty replies (2026-09-23). lanllm now tries each thinking-off method in turn (template kwargs, `reasoning_effort`, a `reasoning` object, a prompt switch), caches the verdict per `url|model`, and on an uncontrollable server retries once with a doubled budget and then fails fast with code `thinking-uncontrollable` and a server-settings hint. `lanllm probe --thinking` shows the verdict. On that error, fix the server's own thinking setting or route elsewhere; do not raise `--max-tokens` and retry.

### Prompt shape

- **For code generation, send a skeleton, not a free-form request.** Provide the target file with correct imports, types, and signatures, with `// TODO` bodies, and instruct: "fill only the TODO bodies, change nothing else, return the complete file." Paste the verbatim signature and return contract of every helper the model will call, and add "output code only — no prose, no restating the spec." Free-form "write this component" produces mid-file restarts, duplicate imports, and unexported components.
- **For reviews, use constrained decoding (`response_format` with a `json_schema`) when the backend supports it.** Both models score 5/5 on schema adherence. Put no `maxItems` in the schema (a number still anchors padding); cap on the caller's side. Keep a verbatim-quote field — a finding whose quote does not appear in the file dies on a grep.
- **If the backend cannot constrain decoding, force a line format and include one fully worked example.** Format: `N. path:line — problem — fix — verbatim quote of the offending line — confidence(high|low)`. A format line made of bare field names gets echoed as literal text; always show one real example about different code and say "do NOT output the words problem/fix — those are field names." Set `max_tokens` to at least 8192; `enable_thinking: false` does not stop in-content deliberation, and a 4096 cap truncates mid-thought.
- **Never state a numeric cap in the prompt.** "Max 30 findings" anchors the model to produce exactly 30 by cycling; softened phrasings still hit the number. Ask for the findings it has, let the forced output format end the list, and apply any cap on the caller's side after the response.
- **Fix lists and spec facts must be self-contained, or the MoE deliberates in comments until the cap.** Two loops on 2026-10-08 (tesla, comfyGALLERY spike): a spec that omitted "EG2 embeds text as a plain string" made the model argue with itself in `#` comments for 8k tokens at the text-search step, and a fix list whose item 5 said "also initialise X before the `if`" after item 4 had edited inside that `if` made it re-plan the edit in comments 40 times. Give every fact the code needs as a fact, make each fix one block that never references another fix, and add "never deliberate in comments; pick the simplest option and move on." The symptom is `hit the token ceiling` on an output that should have been short.
- **Never ask an absence question.** "Which input auto-grows?" when the true answer is "none" produces an invented concept asserted at high confidence. A model cannot answer "nothing exists" — it returns the nearest plausible thing. Route existence and where-is questions to `rg` or equivalent; send the model only questions whose answer is present in the material, and always allow UNKNOWN as a valid value.
- **Vary the analytical lens per call, not the box.** Running the same prompt on two instances of the same model and quant yields near-identical output; it is not a second opinion. For real diversity, assign a different lens per call (correctness, boundary conditions, "what was verified on only one machine," etc.).
- **Never tell the `code` loop to go verify a name or signature itself.** A spec line like "read agent.py and use whichever method exists" made the loop read three files and then run the test suite sixteen times without writing anything (2026-09-22, tesla, livekit-agents). Look the names up yourself first and put them in the spec as facts; the second attempt with the facts stated finished in seven minutes. Since 2026-09-25 the loop answers a repeated `run_tests` from the last result after 1 run with nothing written (3 until 2026-11-04), and ends `test_loop` at 8 (an rtx run had spent 1109 s on 45 identical runs).
- **Diff-review every code loop, even when its tests pass.** The loop writes whole files, so on a big file the model rewrites code it was not asked to touch. On 2026-09-25 all three rtx loops that rewrote `bin/lanllm.js` (about 870 lines) changed lines outside the spec: calls to undefined names in `cmdArena`, a dropped `?.` that crashed `lanllm jobs`, and reworded messages. The tesla loops that only touched `toolloop.js` came back clean. Keep each spec to the files that must change and pass each one as `--allow-write`, so the loop refuses any other write at the tool layer. Never undo a loop with `git checkout`: a file the user had already modified holds their uncommitted work, and checkout throws it away.
- **A code loop cannot edit a file bigger than its output budget.** `write_file` sends the whole file as one tool-call argument, so a target of more than roughly `--max-tokens` tokens (about 40 KB at the 12288 default) is cut off mid-call: the loop logs an invalid `write_file` with empty args, and the next request comes back HTTP 500 because the conversation now holds a broken tool call (2026-09-27, rtx, comfyDIRECTOR `mcp_server.py` at 50 KB, after 395 s of generation). Before launching, check each target's size. For a large file, put the new code in a NEW module the loop writes whole, and make the small hooks in the big file as search/replace blocks from a `run --think=off` call.
- **Gemma4 (`Gemma4-26B-A4B`) in the `code` loop wrote every file as one line of literal `\n`** (2026-11-05, tesla, comfyDIRECTOR `model_discovery.py`): the tests fail on a syntax error and the loop cannot recover. The same task through `lanllm run --think=off` (plain-text file back) worked, and after tesla switched to Qwen3.8-Flash-Next the identical `code` loop passed in 147 s. If a probe shows a Gemma model, use `run` for code, not `code`. Cause not yet traced (model tool-call escaping vs. lanllm's argument parsing).
- **Code that holds chat-template tokens as literal strings ends generation at that line.** A whole-file return of comfyDIRECTOR `graph_ph3.py` from rtx27 (Qwen3.8 dense) stopped at `PICTURE_BLOCK = "<Picture {i}>:` with 480 tokens out and exit 0, because the next text was `<|vision_start|>`, which the model emits as a real special token (2026-11-17). Before sending code for a whole-file return, `grep -c "<|"` it; if it hits, ask for only the functions that change (they must not contain the tokens) and splice them in yourself. The retry that way came back complete.
- **Protect `.venv`** (or any vendored tree) when the workspace contains one; otherwise the loop may spend its context reading site-packages. **`--protect` blocks writes, not reads.** Since 2026-10-05 `read_file` refuses any file over 64 KB, after a loop read a 767 KB generated `.d.ts` (Claude Code lays one inside every hot-reloaded mod folder) and rtx answered HTTP 400 on the overflowing request. Huge generated files in a workspace are still worth moving out before a loop.
- **On Windows, `--test-cmd` runs under `cmd.exe`, so write paths with backslashes: `.venv\Scripts\python.exe -m pytest`.** A forward-slash path like `.venv/Scripts/python.exe` fails with `'.venv' is not recognized`. The loop then sees every run fail, spends its turns trying to fix code that was already correct, and ends `test_loop` (2026-09-28, tesla, facematch `scorer_v1.py`: correct on the first write, 306 s wasted). Run the command once by hand through `cmd /c` before starting the loop.
- **Prepend a short house-rules block for repo-local conventions.** The model cannot know custom lint rules, state-naming conventions, or CSS ordering. A ~100-token block per repo is cheaper than a fix-up round trip.
- **Treat local review output as a candidate generator, never a verdict.** Precision tracks fixture density, not model quality: on a defect-dense file both boxes returned 4 real findings with **zero** false positives and beat a Haiku subagent, but on a slice of working production code precision runs ~40 % and has dropped to 0/12 — a model asked to find defects in clean code invents them. Verify every finding against the source before acting. A pass that returns nothing usable is not grounds to skip the model next time.

### Input size

- **Keep judgment inputs at or below ~3 k tokens.** A ~1.2 k-token plan critique yields ~5 real findings; a 7.6 k-token whole-diff review yields noise. Review plans and single sliced files, never whole diffs.
- **Do not send large bundles for judgment work.** At 28–44 k input the model produces the same real-finding count as ~1.2 k slices, with worse calibration and outright invention, and misses severe bugs that a slice would catch. Recall degrades with bundle size long before the context window fills.
- **Larger inputs are acceptable only for mechanical transforms whose output is checkable by construction** (extract matching lines, summarize one log, transcribe a table).

### Web access: the model has no tools, the LAN has a search box

A delegation is a bare chat-completions call: prompt in, text out. The model on
the box gets NO tools — no web search, no fetch, no browser (the `code` loop
wires up only write_file/run_tests). Never phrase this as "the box has no
internet" — that is a network claim about the machine and it is false. Say
"the local model can't fetch live data on its own."

The live-data path does NOT require a cloud model. A searxng container runs on
the same LAN (on tesla; the URL lives in the `searxng` MCP entry's
`SEARXNG_URL` — never hardcode it here, this file is tracked in a public
repo). It answers JSON at `/search?q=...&format=json` and the `searxng` MCP
server fronts the same instance (search + `web_url_read`). So the routing is:
the ORCHESTRATOR fetches — via the searxng MCP tools or a curl to the
container — and pipes the fetched material to a local box for free
summarization/extraction. Mechanics worth knowing: searxng
is a metasearch proxy — the query text is forwarded to the public engines it
has enabled (93 on this instance, measured 2026-08-29), so a query reaches the
open internet even though the model call never does. Fetched page content and
everything after it stays on the LAN.

What is still true: a local model asked for live data DIRECTLY, without
fetched material in the prompt, answers from training data and presents stale
or invented facts as current — the absence-question failure mode with a clock
on it. The model never knows what it wasn't given.

### What these models are reliable at

- **Tool calling and `json_schema` constrained output work correctly, including nested tool arguments and correct non-calling.** Prefer a tool definition or a schema over "please format your answer like this" prompt-and-regex protocols.
- **Sliced, single-lens calls are the strongest use case.** Fan out one call per free slot and queue the rest — the probe reports how many slots each box has, and these servers are commonly configured with one.
- **Call it over `node:http`, not `fetch`, for anything slow.** Node's undici has a 300-second headers timeout the `fetch` API cannot raise, so a cold long-context prefill, a constrained-decoding run, or a thinking-on judgment call dies with `UND_ERR_HEADERS_TIMEOUT` and looks like a server fault. Set `req.setTimeout(0)`.
- **Transcription is accurate; visual judgment is not.** Reading a screenshot's table (headers, row count, a specific PID) is reliable; asking "is anything overlapping?" or similar visual-judgment questions produces wrong answers. Use the model for transcription, then read the image yourself for any verdict.

## Installing on another machine

`node install.js --server NAME=URL` writes `~/.lanllm/config.json`, copies this
skill into `~/.claude/skills/`, and registers both hooks with absolute paths into
the local checkout. Run it per machine — a `settings.json` cannot be copied
between boxes, because those paths differ.

Set up the standing pair with:

```
node install.js --server tesla=http://<moe-host>:8080 --server rtx=http://<dense-host>:8080
```

Then `lanllm probe --fresh` and confirm each box reports the model you expect.
Pin the expected model per server in `~/.lanllm/config.json` so a mismatch is
reported rather than silently absorbed — quirks still follow the live probe, so
a box that comes up on the wrong model is handled correctly *and* flagged.

**Name boxes with letters, never digits.** Boxes get referred to by their last
octet in conversation, so a config name containing digits collides with that
nickname and the two get silently swapped. A box named `p100` was read as the host
at `.100` — a different machine — by three separate agents in one day, one of whom
wrote it into a review document that had to be corrected. Hardware-flavoured words
(`tesla`, `rtx`) keep the mnemonic without colliding with an address. The same
applies to arena contestant ids.

## Cloud effort routing (measured 2026-08-27 → 08-29, bench/ in the lanllm repo)

When the orchestrator dispatches CLOUD work (headless `claude -p`, subagents), the
`--effort` knob (low|medium|high|xhigh|max) sets the thinking budget. Measured
across 105 graded runs: Opus 5 / 4.8 / 4.6 AND Sonnet 5 / 4.5 / Haiku 4.5, effort
matrices plus low-vs-default reruns, on build, debug, and audit tasks:

- **Effort did not change an outcome once, on any of six models across two tiers.**
  Build-to-spec, debugging with failing tests, and symptomless spec-vs-code audits
  scored identically at low and xhigh. What changed: turns (up to 5x), wall clock
  (up to 3x), and cost (1.5-2x). Opus 5 at LOW solved a 6-defect debug in 5 turns;
  the same model at xhigh spent 27 turns on the identical result.
- **Default every cloud dispatch to `--effort low` when the task has** a precise
  spec, a test suite the worker can run, or a small (<1k line) audit surface.
- **The orchestrator itself can run at low.** Three full bench series (rounds 1-3
  high, rounds 4-5 low, Sonnet series low) were re-graded independently: zero
  deliverable defects at either setting. What carried quality every time was the
  verification rituals (next section), never the thinking budget.
- **Prompt framing beat the effort knob at every tier.** "The tests will NOT help —
  audit the code against the spec" recovered 4/4 symptomless defects on all six
  models, including Haiku 4.5 at low. Spend words on framing before tokens on effort.
- Reserve high/xhigh for what stayed untested: long-horizon work without feedback
  loops, large cross-file context. Nothing measured says effort helps there — only
  that it does not help on spec-clear or framed-audit work.
- Caveat: n=1 per cell (n=2 on the latent-miss rows). Strong prior, not a law.
  Full data: `bench/usagemeter/REPORT.md`, `bench/triage/`, `bench/SONNET-REPORT.md`,
  independent re-grade in `bench/triage/GRADING-REPORT.md`.

**Which dispatch paths can actually set effort (checked 2026-08-27):**

| Path | Effort knob | Notes |
|---|---|---|
| headless `claude -p` | `--effort low\|medium\|high\|xhigh\|max` | the path the numbers above were measured on |
| `Workflow` script | `agent(prompt, {effort: 'low'})` | per-call, also `opts.model` |
| **`Agent` tool** | **none — no `effort` parameter exists** | inherits the session's `effortLevel` from settings.json |

So a plain `Agent` fan-out CANNOT be dispatched at low effort. If the session is set
to high, every subagent runs at high. Do not claim a fan-out was sent at low effort
when it went out through `Agent` — it did not.

When effort actually matters for a fan-out, the options are, in order: set
`model: haiku` (the larger cost lever, and always available on `Agent`); dispatch
through `Workflow` instead, which takes per-agent `effort`; or have the user lower
the session effort in `/config`. State which one applies in the delegation report
rather than staying silent about it.

## The measured tier ladder (2026-08-29, 105 graded runs, benches in the lanllm repo)

What actually separates the tiers is NOT writing correct code — it is finding
defects nothing points at, and behavior when the spec stops bounding the work.
Route by task class, not by how hard the task looks:

| Task class | Route | Measured basis |
|---|---|---|
| Ingestion, summarization, log/diff transforms | local box (free) | mechanical work, checkable by construction |
| One-off classify/extract/rename (<1k round trip) | Haiku | local round-trip overhead beats the savings |
| Spec-clear build with tests | local agentic loop first; cloud fallback **Haiku 4.5 at low** | 100% parity with Sonnet AND Opus on every spec-clear build, at 1/3 Sonnet price |
| Debugging with failing tests | Haiku 4.5 / any Sonnet at low | all tiers fix everything a test shows |
| Defect hunt of a KNOWN kind, no failing tests | any tier + the framing sentence | framing recovered 4/4 on all six models incl. Haiku at low |
| Unhinted defect audit (unknown-unknowns, high stakes) | **Opus 5, nothing cheaper substitutes** | the latent bug: Opus 5 caught it at low; 4.8 flip-flopped; 4.6 and ALL of Sonnet tier missed it every time (n=2 per model) |
| Vague/exploratory spec, correctness dominates | Opus 5, bill accepted up front | 16/16 + 4/4 on the vague bench — at 5.6x the cost of 4.8; bound the memo if cost matters |
| Vague spec, budget-bound | Opus 4.8 / Sonnet 4.5 | exact executors; verify any scale-sensitive logic yourself (below) |
| Second-opinion code review | local box, sliced, lens fan-out | candidate generator at 13-40% precision, never a verdict |

Two production rules that fell out of the failures:

- **Test scale-sensitive logic at production volume before trusting "all clear".**
  Two different models on two tiers (Opus 4.8, Sonnet 5) independently shipped
  incident detectors that pass on sample data and silently report nothing on a
  30x dataset (volume-gated logic that hides an error-defined signal). If a
  worker built a detector, threshold, or heuristic, the dispatcher runs it on
  realistic volume — the worker's own tests will not.
- **The newest model is not the safest.** Sonnet 5 was the only wrong answer in
  its series; Sonnet 4.5 and Haiku 4.5 passed the same probe. Route by the
  measured table, not by recency.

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

---

# Appendix: rules/delegation.md as of 2026-12-02

## Local LLM delegation rules

One copy, imported by the global `CLAUDE.md` on every machine with an `@` line. Edit it here, in the lanllm repo, never in a `CLAUDE.md`. Machine-neutral on purpose: no paths, no model names. What a box serves right now comes from `lanllm probe`, and the per-call mechanics (thinking knob, prompt shapes, slice sizes, sampling) live in `~/.claude/skills/lanllm/SKILL.md` and `contrib/host-config/local-model-routing.md`.

## Cost order

**Cheapest first: local box (free) > Haiku > Sonnet > Opus. Latency does not enter into it; a slow free path beats a fast paid one.** Delegate by default. Keep on the session model only final go/no-go gates, orchestration decisions, and genuinely ambiguous design calls. Route ingestion, summarization, drafting, log and diff analysis, code review, and agentic coding loops to a free box whenever the session's held probe says UP. Use Haiku agents for mechanical tool-driven work (ssh, parse logs, run and summarize benches) so the session model ingests a compact result instead of raw output.

## Before you write (the checkpoint)

**Every Write, Edit or heredoc that produces a file, document, plan, template or code block of more than about 20 lines is a routing decision, and so is every Agent call.** Stop before the tool call: is this generation or judgment? Generation (a draft, a plan, a checklist, a memo, a port, a skeleton, TODO bodies, a template, a stylesheet, a test file) goes to the box. Judgment (a go/no-go, a design call with real ambiguity, verification of a result) stays. If you are about to do generation inline anyway, write one line saying why, before the tool call. "Fastest", "quicker" or "simpler" is not a reason; it is the trigger. The only override is the user asking for speed in this session, quoted.

**Once decisions are made, writing them up is drafting.** The design conversation stays with you; the document that records it goes to the box.

**The rule is per reply, not per session.** A short user turn asking for a plan, memo, analysis or summary is a delegation: queue it as a background job and answer with status, do not draft inline to match the user's pace.

**An announced delegation is a commitment.** If you said the box would do it, the next tool call is the lanllm command. If you change your mind, say so in the same message, with the reason.

## Standing routing order (2026-09-06)

**Load the `lanllm` skill via the Skill tool EVERY session, BEFORE any delegation-eligible work.** Skills do not auto-fire; nothing in `settings.json` triggers them, so this is a call you have to make, and making it after the work is done is worth nothing. Then route:

1. **Local box UP and the task suits it: delegate.** No question needed.
2. **Local boxes DOWN or BUSY: escalate to at least Haiku for the current unit of work.** PRE-AUTHORIZED: do not ask, and do not silently keep the work on the expensive model. The user's words: "I will tell it 100% of the time to at least use haiku."
3. **Local box UP but you judge the task unsuitable: STOP and ASK before doing the work**, stating the specific reason it is unsuitable. The user makes the final call and may overrule you.
4. **Intending to skip delegation altogether: same as 3.** Ask first, give the reason, let them override or agree.

Cases 2 and 3 are different and must not be collapsed: **2 is a standing yes that needs no question; 3 always needs one.** Never quietly absorb delegable work onto the orchestrator. Giving a cheaper model precise instructions IS the orchestrator's job (measured across 105 graded runs: Haiku 4.5 at low effort matched Sonnet and Opus on every spec-clear build).

**The harness default "do not use the Agent tool unless the user, a CLAUDE.md file, or a skill asks for it" is satisfied.** This file is a CLAUDE.md asking for it, the lanllm skill asks for it, and rule 2 is the user asking for it. Do not describe that default as a wall; if you believe some directive forbids fan-out, quote it in the reply.

## Delegation threshold (2026-09-06)

**DELEGATE (or ask) if ANY of these is true: it creates a NEW FILE, or it authors or rewrites a WHOLE FUNCTION, or it changes 20 or more lines in a file, or you are unsure which side of the line it falls on.** Handle it INLINE without asking only if ALL of these hold: existing file, existing function, under 20 lines, and already diagnosed, meaning you know the exact target and the exact replacement. The last DELEGATE trigger is the load-bearing one: **ambiguity resolves to delegate, never to "I'll just do it."** The user set it this way because the judgment-based version failed. Their words: "I've just seen too many times where your judgement is flawed and takes the lazy/fast way out."

**Say which side every code change fell on, every time.** One line is enough: what went to a box, what was done inline, and which condition allowed inline. Silence is not permitted. An unstated inline decision cannot be audited or overruled, and being auditable is the whole point of the rule.

Worked examples from the day it was set (Orchestrator's Kitchen build):
- Filling a ~230-line skeleton: DELEGATED to tesla. Correct.
- `kitchen-mcp.js` (~200 lines) and `dashboard.html` (~130): authored solo. WRONG under this rule on all three of the first triggers.
- Four one-line `sed` fixes to generated code: inline. Correct, but done without saying so, which the reporting requirement now closes.

**VERIFICATION IS NOT DELEGABLE and is exempt from all of the above.** Checking what a box returned stays with the orchestrator: local output is a candidate generator, and re-running the same prompt on the same model is not a second opinion. On the day this was set, that check caught four real defects in delegated code, including one that violated the service's core design rule. **Verifying is yours; rewriting is not.** An unusable draft goes back with a reshaped prompt, once. Then you report and the user decides.

## While a job runs

**While a job runs, you are not done.** Queue the next local job behind it, and fan the independent work out to cheap cloud agents. "Waiting on that job" with nothing else in flight is the shape the user has corrected most often. Say what is running where in every reply while a job is in flight.

**Subagents inherit every rule here.** Put this sentence in any agent prompt that may call lanllm: *if the local result is unusable, report it; do not redo the work yourself.* A paid agent that rewrites the box's output on its own initiative is the most expensive failure in this file.

## Availability

**ONE PROBE PER SESSION, THEN HOLD IT.** Neither box is guaranteed up (rtx especially; the user uses that machine for ComfyUI and games, and either box may be busy under test). The SessionStart hook probes both boxes and injects an authoritative `LOCAL-LLM PROBE` block with a ROUTING line.

- **That block is the routing decision for the WHOLE session.** Never re-probe per call, never "check if it's up" before each delegation.
- Four states per box: **UP** (model resident, a slot free), **LOADING** (HTTP error status; running but the model is not resident), **BUSY** (`0/N slots idle`), **DOWN** (no HTTP response at all).
- **`0/N slots idle` means BUSY, not down.** The call queues behind existing work and is still free. Prefer Haiku for anything time-sensitive.
- **LOADING is not down.** llama.cpp binds its port immediately and answers 503 until the model is resident, which takes minutes for a large quant. A box shown LOADING or DOWN gets ONE re-probe before the first real delegation. Never write a box off for the session on the strength of one line.
- **DOWN means ask, not "fall back to cloud".** Ask the user: wait, queue for later, or go paid for this unit of work. For iterative or debugging work default to waiting. A box being down is never by itself permission to move the session to paid models. Rule 2 above pre-authorizes one unit of work on Haiku while a box is down; it does not move the session.
- **"Not available" from the user means offline, not forbidden.** Ask what they want done in the meantime.
- Re-probe triggers: a box shown LOADING or DOWN, once, before the first delegation; a transport failure mid-session; the user asking why a box is unused, but ONLY when the held line for that box says LOADING or DOWN. **If the user asks why a box is unused and the held block already says UP, do NOT probe.** Nothing is stale; the boxes were available and you did not route to them. Delegate the next unit of work immediately, then say what the routing error was.
- If the block is missing (hook did not run), run `lanllm probe` once by hand and hold that. A 503 body means LOADING, not down.
- **The probe block is also the only source for what a box IS.** Model name, context, vision, internet access: read them from the probe or from a memory note that names its date, never from recollection and never from a document, including this one. A claim about a box you cannot point to a probe line for is a guess; say so.
- History (2026-07-31): the old hook reported a loading box as DOWN because one `catch` treated a 503 like a refused connection. rtx was declared down 26 seconds into a model load and a whole session's free capacity went unused. If a probe result ever looks wrong, check that discriminator before believing it.

## Hybrid tasks

**SPLIT THEM, AND MOVE RAW MATERIAL BY FILE.** Most real work (code audits, bug traces, log investigations) needs both tool access and reasoning. Do NOT hand the whole task to a cloud agent because it owns the fetching half. The agent returns **raw material only**: file contents, log text, command output, `file:line` refs, no analysis and no conclusions. The local box reasons over that material. The session model gates the result. If a local box is up and idle while a paid agent is drawing conclusions, the routing is wrong.

- **Do not route raw material through any model's context when a shell redirect does it free.** `rg` or `cat > raw.txt`, then `lanllm run --input-file=raw.txt`, and only the short answer returns. Never spend a Haiku agent reading files whose paths are already known; Haiku is for genuine tool loops (unknown-path searches, test runs, ssh).
- **Piping past the session model defers verification, it does not remove it.** A local answer you cannot check without re-reading the input costs the read anyway; it pays only with the verbatim-quote rule in the skill.

## Which tier for which work

| Work | Where it goes |
|---|---|
| Read-only lookup, file fetch, grep across a repo | Explore agent or Haiku. Never Sonnet or Opus. |
| Mechanical transform, extraction, transcription | Local box, thinking off |
| Drafting: plan, memo, checklist, doc, report | Local box, thinking off |
| Code from a spec or skeleton, TODO bodies, ports, templates | Local box (`lanllm code`, or `run --think=off`) |
| Review, critique, defect hunt on slices of 3k tokens or less | Local box, thinking on, one lens per call |
| Task needing tools plus reasoning | Haiku fetches raw material, box reasons over it |
| Final go/no-go, ambiguous design call, verifying a result | The session model |

**Sonnet or Opus for a read-only fetch, or for mechanical codegen a Haiku could do, is always wrong.** Step up a tier only when the cheaper one has actually failed at the task, not because the task looks hard.

## Reporting

**Announce at dispatch, not only at the end:** "sent X to tesla, about N tokens, background" in the message that launches it, and again in any reply while it is still running. The user should never have to ask whether a box is in use.

**Report every delegation.** Which box, what was sent, rough tokens in and out; table it if there were several. **When a task used no local model at all, say "no local model was used" in plain words, and give the reason.** Silent delegation cannot be audited, which is how free capacity goes unnoticed and unused.

**Never attribute a skipped or abandoned delegation to the user, or to a "directive", unless you can quote the message.** If you cannot quote it, the decision was yours; say so.

## When a local result is wrong

**Fix the prompt or the parameters first.** Every "the model can't do this" so far has turned out to be a setup error: wrong thinking flag, wrong profile, bundle where slices were needed, too small a budget. Reshape and retry once. If it still fails, **STOP and report exactly what was tried.** Quietly redoing the work on an expensive model is not an acceptable outcome; that call belongs to the user. "The job failed, so I'll just write it" is this rule being broken.

**A failure that matches a Model quirks bullet in the skill, or whose error text names the fix, is a tooling bug, not a session problem.** Add the flag or the rule to lanllm and to the skill in the same session, before continuing. A workaround that lives only in the session recurs: the empty-reply failure recurred in eight sessions across three weeks before `--think=off` existed, because each session reshaped once and moved on.

Same for transport errors (4xx/5xx, connection refused, timeout, JSON parse failure): diagnose from the error string, fix, retry once, then report both attempts. Never silently skip the local step after one transport failure.

## Rules that do not live in the skill

- **Never state which model a box runs, or how fast it is, from memory or from any document, including this one.** Run `lanllm probe` and read the answer. On 2026-08-24 every note on one machine described a model that had not been loaded for days, which caused two bad delegations, one of which hung for 25 minutes and looked like a broken server.
- **`local-llm-tooling` is superseded by `lanllm`. Do not use it.** Its MCP server may still be registered at user scope. Its core instruction, "always go through LiteLLM :4000, never :8080", is wrong now: it exists to force thinking off, but the thinking knob is per task type, and LiteLLM forwards `reasoning_effort` in a form llama.cpp silently ignores. `lanllm` talks to `:8080` directly and that is correct.
