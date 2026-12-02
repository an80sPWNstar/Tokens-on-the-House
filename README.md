# lanllm

lanllm is a reusable Claude Code skill that makes delegating work to a local LLM server on your LAN a single step instead of a five-step manual ritual. The problem is that while a local llama.cpp box is free to run, reaching for it from Claude Code currently costs five manual steps: writing a prompt file, building the JSON request body with node because shell heredocs mangle escapes, curling the endpoint, parsing the response, and integrating the result. In contrast, spawning a paid cloud subagent costs only one tool call. This friction asymmetry means the free hardware goes unused no matter how firmly the policy says otherwise. lanllm removes the asymmetry.

## Status

**Phase 0 complete** (2026-07-28): config loading, backend detection, capability reading, probing and routing, plus a `lanllm probe` CLI. Verified against live llama.cpp servers.

**Phase 1 complete** (2026-07-29): the one-shot delegation call — model quirks table, sampling profiles, per-backend parameter support, context-fit checking, durable background job records, transport retry, and the delegation report. Verified against live llama.cpp servers. Nothing is published and no plugin is packaged yet.

**Agentic coding loop added** (2026-08-23): `lanllm code` drives a local box through a
write_file / run_tests / stage_done tool loop against a caller-supplied spec, workspace
and test command, until the tests pass or a cap (wall clock, turns, context) hits. The
model chooses when to run tests, never what runs — only the caller's `--test-cmd`
executes, and its exit code is the verdict. `stage_done` is verified by actually running
the tests before it is accepted. Writes are path-contained to the workspace; `.git/` and
`--protect` paths are refused at the tool layer. Ported from a measured reference run
(codebench, 2026-08-23: two local Qwen models, 6/6 stages each, zero invalid tool calls).

```
lanllm run --prompt-file=task.txt --profile=prose --verbose
lanllm run --prompt-file=task.txt --box=fastbox --max-tokens=4096
lanllm code --spec-file=SPEC.md --workspace=. --test-cmd="node --test" --protect=test/
lanllm jobs [--all]
lanllm result <job-id>
lanllm tally
```

Install on a machine (per machine — the registered hook paths are absolute, so a
`settings.json` cannot be copied between boxes):

```
node install.js --server tesla=http://10.0.0.10:8080
```

That writes `~/.lanllm/config.json`, copies `skills/lanllm/SKILL.md` into
`~/.claude/skills/`, registers the SessionStart probe and the PreToolUse subagent
hook, and probes to prove the box answers. Re-running updates the hook paths in
place instead of stacking duplicates, and leaves an existing config alone unless
given `--force`. Node is the only requirement.

The address above is a placeholder. Real ones live in `~/.lanllm/config.json`, which
is gitignored, and a pre-commit guard blocks them from reaching tracked files.

**Name boxes with letters, never digits.** A box named `p100` reads as the host at
`.100` and gets cited as such — three separate agents made exactly that substitution in
one day, one of them into a review document. Hardware-flavoured words (`tesla`, `rtx`)
carry the mnemonic without colliding with an octet.

QA suite (Node's own test runner, still no dependencies):

```
node --test "test/*.test.js"
```

The answer goes to stdout and the delegation report to stderr, so a caller can capture one without the other. Every delegation should be started as a background job: prefill alone runs to minutes on a large prompt. The job record is written before the request goes out, so `lanllm result` still has the answer if the turn moves on.

`DESIGN.md` is the locked design contract. The original starting brief is `KICKOFF.md`, kept for the record; the memory baseline it refers to (`project-local-llm-skill`, 2026-07-13) no longer exists, and its claims were re-verified against live servers instead.

## Scope

The project consists of two halves: the skill and the enforcement hook.

The skill handles the technical delegation:
- Probe configured servers for liveness.
- Read real capability limits from the llama.cpp /props endpoint rather than assuming them.
- Detect the model family and apply the flags it needs. Qwen3 runs with thinking enabled, which measures better on judgment work, and falls back to enable_thinking false whenever the token budget is under the floor where a thinking model would spend it all on reasoning content and return an empty answer.
- Select anti-repetition parameters by task type, meaning dry_multiplier 0.8 for prose and no DRY at all with temperature 0 for code or any output dense in exact literals such as filenames, version numbers and command flags, because DRY penalises repeated token runs and corrupts them.
- Build the request body with node rather than a shell heredoc.
- Emit a delegation report naming the box, summarising what was sent, and giving token counts in and out.

The enforcement hook ensures compliance:
- A PreToolUse hook on the Agent tool that refuses a paid subagent call until the local servers have been probed in the current session.

Both halves are needed because the skill removes the friction, the hook removes the discretion, and policy alone has repeatedly failed.

## Known server notes

**Do not write server inventory here.** Model, quant, slot count and throughput all
change whenever a unit is restarted, and a README that names them is wrong within days
while still reading as authoritative. That failure has already cost real time: on
2026-08-24 every note in this project described a box as serving a 35B MoE at ~45 tok/s
decode while it was actually serving a dense 27B measured at 7.5 tok/s, and two
delegations were sized against numbers off by roughly 6x.

`lanllm probe` is the answer to every question this section used to try to answer. It
reads `/props` and `/slots` live and reports backend, model, real context limit, vision
support and current load per box:

```
lanllm probe            # what is up right now
lanllm probe --tokens=N # ...and which box would be chosen for a prompt this size, and why
```

Durable facts only, the ones that survive a model swap:

- Servers are OpenAI-compatible llama.cpp (`/v1/chat/completions`, `/v1/models`), and at
  least one also answers the Anthropic `/v1/messages` shape directly.
- Prefill dominates cost on a large prompt — minutes before a single token is generated.
  This is why every delegation is a background job and why input size is capped by
  profile rather than by preference.
- Slot count is per server and often one. A second concurrent call queues; it does not
  run in parallel. `probe` reports the real number.

## Open decisions

- Whether to build a tool-executor loop so the local model can run allowlisted tools itself.
- ~~Whether screenshot and UI verification should become a standard local-vision lane~~ — **decided: no.** Images stay with the cloud model. See the vision section of `DESIGN.md`; reopening it is a new phase with its own gate, not a checkbox.
- Concrete case (2026-07-27, rename-scope recon on a CRM monorepo): needed an agent to ssh into a remote box and run read-only grep/find recon across a 25k-file monorepo, then digest the output. No harness exists to let Qwen drive tool calls itself, so the ssh/grep legwork had to go to a Claude subagent (Haiku-tier) with only the raw-output digestion offloadable to Qwen. This is the same tool-executor-loop gap above, concretely: give Qwen a tool schema (bash/ssh), parse its output for a tool call, execute, feed result back, loop. Worth building before the next "explore a remote repo" task hits the same wall.
## License

MIT. See [LICENSE](LICENSE).
