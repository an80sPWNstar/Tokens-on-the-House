# Local LLM delegation rules

One copy, imported by the global `CLAUDE.md` on every machine with an `@` line. Edit it here, in the lanllm repo, never in a `CLAUDE.md`. Machine-neutral on purpose: no paths, no model names. What a box serves right now comes from `lanllm probe`, and the per-call mechanics (thinking knob, prompt shapes, slice sizes, sampling) live in `~/.claude/skills/lanllm/SKILL.md` and `contrib/host-config/local-model-routing.md`.

## Cost order

**Cheapest first: local box (free) > Haiku > Sonnet > Opus. Latency does not enter into it; a slow free path beats a fast paid one.** Delegate by default. Keep on the session model only final go/no-go gates, orchestration decisions, and genuinely ambiguous design calls. Route ingestion, summarization, drafting, log and diff analysis, code review, and agentic coding loops to a free box whenever the session's held probe says UP. Use Haiku agents for mechanical tool-driven work (ssh, parse logs, run and summarize benches) so the session model ingests a compact result instead of raw output.

Everything shared with other users (the writing checkpoint, probe handling, which box and which tier, reporting, failure handling, model quirks) lives in the lanllm skill, `skills/lanllm/SKILL.md`, which the first rule below loads. This file keeps only what is specific to this owner. The worked examples and history that used to be here are in `docs/skill-reference.md`.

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

**VERIFICATION IS NOT DELEGABLE and is exempt from all of the above.** Checking what a box returned stays with the orchestrator: local output is a candidate generator, and re-running the same prompt on the same model is not a second opinion. On the day this was set, that check caught four real defects in delegated code, including one that violated the service's core design rule. **Verifying is yours; rewriting is not.** An unusable draft goes back with a reshaped prompt, once. Then you report and the user decides.

## Availability

Neither box is guaranteed up (rtx especially; the user uses that machine for ComfyUI and games, and either box may be busy under test). Hold the session-start probe as the skill's "Check the box once, then hold it" section says.

## Not in the skill

- **`local-llm-tooling` is superseded by `lanllm`. Do not use it.** Its MCP server may still be registered at user scope. Its core instruction, "always go through LiteLLM :4000, never :8080", is wrong now: it exists to force thinking off, but the thinking knob is per task type, and LiteLLM forwards `reasoning_effort` in a form llama.cpp silently ignores. `lanllm` talks to `:8080` directly and that is correct.
