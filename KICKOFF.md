# Kickoff

Paste the block below into a fresh Claude Code session started in this directory.
It exists as a file so the starting brief cannot drift between attempts.

---

Build the local LLM skill. Requirements baseline is in memory as
project-local-llm-skill (2026-07-13) — read it first, it has verified
probe results for .70 including vision and tool-calling support.
README.md in this repo is the scope summary.

Scope, two halves:

1. A skill named /lanllm that collapses "delegate this to a local box"
   into ONE call. It must: probe .70 and .100 for liveness, read real
   caps from /props rather than assuming, detect model family and apply
   the right flags (Qwen3 needs enable_thinking:false or responses come
   back empty), pick anti-repetition params by task type (prose ->
   dry_multiplier 0.8, code/literal-dense -> DRY off temp 0), build the
   request body with node not a heredoc, and emit the mandatory
   delegation report (box, content summary, tokens in/out).

2. A PreToolUse hook on the Agent tool that denies model:haiku calls
   unless both boxes were probed this session. The skill removes the
   friction; the hook removes the discretion. I need both — policy
   alone has failed repeatedly.

Also still undecided from 07-13: the tool-executor loop, and whether
screenshot/UI verification becomes a standard Qwen-vision lane instead
of a Claude vision read. Give me a recommendation on both.

Verify the memory's claims against the live servers before building on
them — it's two weeks old.

---

## Why this project exists

Recorded 2026-07-27, from the failure that prompted it.

Mid-task on another project, a batch of fixture tests was handed to a paid haiku subagent
(~54k tokens) while both free local boxes sat idle and up. The stated reason —
"the content was literal-dense and DRY corrupts literals" — was wrong: DRY is a
request parameter, and the rule for code already says to switch it off. A hazard
that only exists when the request is misconfigured was used as grounds for not
sending the request at all.

Rerun on .100 afterwards as a control, the same task came back correct on the
first attempt for 1,958 tokens, no fixes needed.

The lesson is not that the policy needs restating. It has been restated in nearly
every session. It is that delegating to a local box costs five steps and spawning
a paid subagent costs one, and under task momentum the cheap path always wins.
Fix the step count, then remove the discretion.
