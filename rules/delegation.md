# Local LLM delegation rules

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
