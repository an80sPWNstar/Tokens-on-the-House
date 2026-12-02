# Local model routing standard

Authority: `~/.claude/CLAUDE.md` outranks this file; live signal (session probe, actual command
output) outranks both. Inside this file the newest dated line wins.

Every number here was measured on 2026-08-25/26 against fixed fixtures with objective grading.
Where a rule has no measurement behind it, it says so.

**Rules here attach to the MODEL FAMILY, not to a box.** Which box serves which model changes
without warning — a unit swap or a reboot is enough, and it has silently invalidated written
figures at least three times. So: `lanllm probe`, or `curl /v1/models`, to learn what a box is
serving *right now*, then apply the family's rules. Per CLAUDE.md (2026-08-26), box model and
speed figures are history, never current fact; the table below is dated evidence, not a lookup.

Two families are in play:

- **Qwen3.8 dense** (`qwen38-q6`, UD-Q6_K_XL) — deeper on judgment, slower per token, 131k ctx.
- **Qwen3.6 MoE** (35B-A3B Q8_0) — ~3B active per token, fast, 65k ctx, and far more sensitive
  to the thinking knob.

---

## 1. The boxes — dated observation, 2026-08-26

| | `.100` / `rtx` | `.70` / `tesla` |
|---|---|---|
| Model | Qwen3.8-27B UD-Q6_K_XL, **dense** | Qwen3.6-35B-A3B Q8_0, **MoE** (Nail) |
| Cards | 3090 + 5070 Ti (5060 Ti left free) | 3× Tesla P100 |
| Context | 131k | 65k |
| Slots | 1 | 1 |
| Decode | ~29.6 tok/s | ~46 tok/s |
| Prefill | ~240 tok/s on a tiny prompt, **~1556 tok/s** on a 46k one | ~68 / **~236 tok/s** on the same pair |
| Launch | **Start RTX LLM** desktop shortcut (~20s to serving). No autostart, by choice | `llama-moe` user unit, **enabled** since 2026-08-26 |
| Vision | yes, `mmproj-F16` on the 3090 (~1 GB) | yes, projector on the 2080 |
| Can fine-tune? | Yes (3090, compute 8.6) | **No** — P100 is compute 6.0, unsloth needs 7.0+ |

**Total fan-out is 2 calls, one per box.** A second call to the same box queues; it does not
run in parallel. Before handing a box to subagents, count in-flight calls across all agents.

**Unit state, fixed 2026-08-26.** `.70` used to come up on `qwen38-128k.service` (the dense 27B),
which decodes **9.5 tok/s** on those P100s — a 4.7x regression that presents as "the box is slow
today" rather than as an error. `llama-moe` is now enabled and `qwen38-128k` disabled, so a reboot
brings back the MoE. `.100` has no equivalent: its scheduled task is Disabled and it must be started
by hand. After any swap, check both questions separately — they have different answers:

```
systemctl --user list-unit-files | grep -iE 'llama|qwen'   # running after a reboot?
systemctl --user is-active llama-moe qwen38-128k           # running now?
```

---

## 1b. Which box first — measured, not assumed

The boxes fail in opposite directions: the dense box prefills ~6x faster, the
MoE decodes ~1.6x faster. Whichever side of the request is bigger decides.

Cold, same knob, same fixture, 2026-08-26:

| Request | in / out | dense (rtx) | MoE (tesla) |
|---|---|---|---|
| Short prompt, long answer | 1.0k / 283 | 11.6s | **6.3s** |
| One file, short answer | 13k / 246 | **17.0s** | 50.1s |
| Big log, short answer | 46k / 73 | **31.9s** | 195.2s |
| Judgment, thinking on | 0.7k / 2.2k vs 8.2k | **75.2s** | 198.1s |

Implied cold prefill: dense ~1556 tok/s, MoE ~236 tok/s. Decode: MoE ~48,
dense ~29. Equating the two cost models gives the crossover:

**The MoE wins only while input < ~4x expected output.**

Default order, first match wins:

1. Vision → either box; prefer the dense box. Both carry a projector as of 2026-08-26 and
   both transcribed a generated test card perfectly; dense was faster (2.1s vs 2.9s).
   Transcription only — visual judgment remains unreliable. `lanllm probe` reports the
   projector per box; a server restarted without `--mmproj` is text-only.
2. Input over the smaller window → the long-context box.
3. Judgment work → dense. Thinking is on, and the MoE spends 3-4x the tokens
   reaching the same answer. Dense also gave better rationale on diff triage and
   was the only box to avoid every summarization invention trap.
4. Any input carrying a file, slice, diff or log (~3k+) → dense, on prefill.
5. Multi-turn agentic loops → dense: each turn re-sends a growing conversation,
   so the loop is prefill-heavy even when every answer is short.
6. Everything else — short mechanical prompts, thinking off → MoE.

Correctness was equal on every mechanical call type, so this is a latency order.
Where quality differed it favoured the dense box, which is why it takes ties.
**Tie → the dense box** (equal correctness, better rationale where they differed, larger
window). **If it is down, busy or loading, fall back to the MoE — never to a paid model.**
A slower free call beats a cloud one, and the MoE matched it on correctness for every
mechanical call type. Escalate only when both boxes are unavailable.

## 2. The thinking knob — per model, and per task type

This is the single highest-impact setting and it is **not** the same on both boxes.

| Box | Knob that works | Ignored / trap |
|---|---|---|
| .100 (Qwen3.8) | `chat_template_kwargs: { reasoning_effort: 'xhigh'\|'medium'\|'low' }` | `high` is silently remapped to `xhigh`. Top-level `reasoning_effort` is ignored entirely — it must be inside `chat_template_kwargs`. |
| .70 (Qwen3.6 MoE) | `chat_template_kwargs: { enable_thinking: false }` | **`reasoning_effort` does nothing here.** Sending it leaves thinking ON at full depth. |

Measured cost of getting it wrong on .70 (same fixtures, same scores):

| Task | thinking ON | thinking OFF |
|---|---|---|
| Structured extraction | 64s / 2715 tok | 6.4s / 283 tok |
| Data transform | 95s / 4305 tok | 4.7s / 166 tok |
| Regex synthesis | 132s / 5775 tok | 7.2s / 300 tok |
| Nested schema | **failed** — 12288 tok, JSON never closed | 8.1s / 348 tok |

**But thinking off costs judgment.** Same box, code review fixture with 5 planted defects:
thinking ON found 4 real / 0 false; thinking OFF found 2 real, invented 1 false positive
(claimed a function swallows errors when it has no `try`/`catch` at all), and duplicated a
finding.

### The rule

- **Mechanical work → thinking OFF.** Extraction, classification, transforms, tool-call
  selection, schema generation, retrieval, prose drafting.
- **Judgment work → thinking ON.** Code review, plan critique, diff triage, anything where the
  model must decide whether something is a defect.
- The dense box runs away too: test-authoring at `reasoning_effort: medium` burned 423s and hit
  the 12288 cap. When any call returns `finish_reason: length` with an empty or truncated
  answer, the first suspect is the thinking knob, not the token cap.
- `lanllm` detects this condition itself and logs *"empty reply, budget spent on reasoning —
  thinking disabled, retrying turn"*. Trust that line; it means the knob was wrong.

---

## 3. Call-type matrix

Verdicts are from the 2026-08-26 run: 15 call types, both boxes, Haiku subagent as baseline.
"Beat Haiku" means strictly better on the same fixture.

### Delegate freely — thinking OFF, no verification beyond the grader

| Call type | Result | Notes |
|---|---|---|
| Structured extraction (text → typed JSON) | 12/12 both boxes, = Haiku | Give the exact output shape in the prompt. |
| Batch classification | 24/24 both boxes, **beat Haiku** (23/24) | State the rule per label, not just the label names. |
| Tool-call selection | 18/18 both boxes, = Haiku | Include no-call traps; both boxes correctly declined 3/3. |
| Data transform (messy → CSV/JSON) | 6/6 .100, 5/6 MoE | Ambiguity in the source shows up as disagreement, not silent error. |
| Long-context retrieval | 5/5 both boxes | .100 also 5/5 at 91k. See sizing rules below. |
| Test authoring | Both boxes killed 4/4 mutants, = Haiku | Grade by mutation, never by "do the tests pass". |
| Nested schema generation | Valid on both, = Haiku | Use `response_format: {type:'json_schema'}`. No `maxItems` — a number anchors padding; cap afterwards. |
| Prose drafting | No invention on either box | Check output for API names that do not exist in the source. |

### Delegate then verify — thinking ON, verification mandatory

| Call type | Result | Verification |
|---|---|---|
| Code review | 4 real / 0 false both boxes, **beat Haiku** (3 real) | Quote-check first (free rejection), then read the survivors. |
| Plan critique | 6/6 both boxes, **beat Haiku** (4/6) | Cheapest high-value call the boxes do. Keep inputs ≤3k. |
| Diff triage | Both dangerous hunks in top 3, all contestants | .100 gave materially better rationale than the MoE. |
| Summarization fidelity | .100 4/4 traps, MoE 3/4 | The MoE invented a causal link between events 3 hours apart. Check for invented causation specifically. |

### Occupies the box for minutes — one loop per box, no other calls

| Call type | Result | Notes |
|---|---|---|
| Agentic build loop (`lanllm code`) | 9/9 both boxes, both stages, = Haiku | Neither box touched `test/`. Verify anyway. |
| Mechanical refactor | Pass on both, suite green, = Haiku | MoE took 374s, 346 of it stalled on a reasoning loop before lanllm disabled thinking. |

### Known blind spots

- **All three contestants** — both boxes and Haiku — failed the same regex trap: an empty
  capture group `feat(): x` matched when the spec required a non-empty scope. Identical blind
  spot across three models means a spec-reading trap, not a model weakness. Executable grading
  is what caught it.
- No single contestant found all 5 planted review defects. Both boxes missed a day-vs-minute
  arithmetic bug that Haiku caught; Haiku missed the two they found. **The union of two
  different models is the coverage story — not two calls to the same model.** Running the same
  prompt on .70 and .100 is still not a second opinion when both run the same model; it is one
  now only because the boxes carry different models.

---

## 4. Prompt shapes that were re-confirmed

- **Codegen = skeleton only.** Send the target file with correct imports, signatures and
  `// TODO` bodies plus the verbatim signature of every helper it will call.
- **Reviews use constrained decoding** (`response_format` json_schema), keep the `quote` field,
  and never name a maximum count in the prompt.
- **Do not sort or filter by the model's `confidence` field** — measured 2026-08-24, it inverts.
- **Never ask an absence question** ("which input does X?" when the answer is "none"). Existence
  and where-is questions go to `rg`, free and correct.
- **Judgment inputs stay ≤3k tokens.** Slice and fan out one lens per call.
- **Precision:** the historical ~40% figure did not reproduce on defect-dense fixtures — every
  contestant scored 0 false positives there. It still holds for slices of working production
  code, where the model must invent something to say. Fixture density, not model quality,
  drives that number.

---

## 5. Transport rules

- **Use `node:http`, not `fetch`.** Node's undici has a **300-second headers timeout** that
  cannot be raised through the `fetch` API. Any call slower than 5 minutes — a cold 45k prefill
  on .70, a constrained-decoding run, a thinking-on judgment call — dies with
  `UND_ERR_HEADERS_TIMEOUT` and looks like a server fault. Set `req.setTimeout(0)`.
- **`curl` payloads must be ASCII** and passed with `-d @file`; always set `--max-time`.
- On any transport failure: diagnose from the error string, fix, retry **once**, then report
  both attempts. Never silently skip the local step.

---

## 6. Sizing rules

- **`chars / 4` underestimates real tokenization by ~2.2× on log and code text.** A fixture
  sized at "40k tokens" by that heuristic measured **91,260** and was rejected outright by
  .70's 65k window.
- Measure before sending anything near a window limit:
  `POST /v1/messages/count_tokens` — .70 serves the Anthropic API natively on port 8080.
- An over-window request fails fast and loudly (`exceed_context_size_error`), which is the good
  case. The bad case is silent truncation at `max_tokens` on the way out — always check
  `finish_reason`.
- `max_tokens` floor of 8192 for judgment work, 12288 when constrained decoding is on.

---

## 7. Verification rules

- **Never report a result from a model's own summary of its work.** Both boxes and Haiku
  correctly reported their own test counts in this run — and that is exactly why the habit is
  invisible when it fails. Re-run the gate yourself.
- After any agentic loop, check for gate tampering: `git status --porcelain -- test/`.
- Before letting any model near a graded task, prove the exam is passable by running a
  reference implementation against it. A gate that cannot pass makes every contestant look
  equally bad.
- `node --test test/` does not work on Node 24 here — it resolves `test` as a module. Use
  explicit paths: `node --test test/a.test.js test/b.test.js`.
- Never run two instances of the same test runner concurrently against a shared cache.

---

## 8. Delegation reporting (unchanged, still mandatory)

Every delegation reports: which box, what was sent, rough tokens in/out. State explicitly when
a task used no local model. Distinguish **"sent and used"** from **"submitted and never
landed"** — the second is a stall with a receipt, not a delegation.

---

## 9. Fine-tuning

- Unsloth Core requires CUDA capability **7.0+**. The P100s are 6.0 — **.70 can serve a LoRA,
  never train one.**
- QLoRA on a 27B needs **22 GB** minimum; the 3090 has 24. Batch size 1. Training competes with
  whatever that box is serving on 8080.
- llama.cpp on both boxes supports `--lora`, `--lora-scaled`, and `--lora-init-without-apply`
  with runtime apply via `POST /lora-adapters`.
- **There is no training corpus today.** `~/.lanllm/jobs/shared/` holds job metadata with no
  stored answers and no verdict labels. Building that corpus is the prerequisite, and it is the
  expensive half — not the training run.
- Nothing in the 2026-08-26 matrix argues for a LoRA yet: every mechanical call type is already
  at 100%, and the misses were reasoning depth and spec-reading, which adapters treat poorly.

---

## 9b. Starting and stopping servers

**Never leave a server parented to the chat session.** A model server started from a tool call is
a child of that session's shell. When the session ends the process tree can go with it, and the
box dies hours later for no visible reason — or worse, survives as an orphan nobody knows to stop.

- **Windows:** start through a scheduled task with **zero triggers** — never autostarts, but a
  `Start-ScheduledTask` hands the launch to the Task Scheduler service, which owns the process
  instead of the calling shell. `llama-rtx-ondemand` is that task for the dense box. Verify the
  first time by walking `ParentProcessId` up from the server: it must not reach the shell's PID.
- **Linux:** a `systemctl --user` unit is already detached; nothing extra to do.
- **Task actions need an absolute path to a real executable.** As of 2026-08-26 this machine has
  the MSI build at `C:\Program Files\PowerShell\pwsh.exe` (7.6.5), which is a real binary on
  the **machine** PATH and therefore resolvable by services and scheduled tasks. Use it.
  History worth keeping: before that install, `pwsh` existed only as a Store app-execution alias
  (a 0-byte reparse point under `%LOCALAPPDATA%\Microsoft\WindowsApps`) that only interactive
  user shells resolve, so a task pointed at bare `pwsh.exe` failed `0x80070002` — file not found —
  regardless of PATH. `%SystemRoot%\System32\WindowsPowerShell1.0\powershell.exe` (5.1) is
  always available as a fallback, but it reads BOM-less UTF-8 as cp1252 and chokes on em dashes.
- **The MSI install removes the Store alias.** Anything pinned to the old
  `WindowsApps\...\pwsh.exe` path breaks with `EPERM` until it re-resolves — including tooling
  that cached that path at startup. Restarting the tool fixes it; the MSI path is stable.
- **A stop is not done when the kill returns.** `Stop-Process` comes back before a 24 GB model
  has unmapped; for a few seconds the port is closed while the PID and its VRAM are still live.
  Wait for the process to actually disappear before reporting success, or the next start fails on
  a port that is "already in use".
- **Stop what you started.** A server the user did not ask to keep running gets stopped in the
  same turn. Say so explicitly, and say which GPUs came back.

## 10. Failure catalogue

| Symptom | Cause | Fix |
|---|---|---|
| Empty answer, `finish_reason: length` | Thinking ate the token budget | Correct knob for that model (§2) |
| `UND_ERR_HEADERS_TIMEOUT` after ~5 min | undici headers timeout in `fetch` | Use `node:http`, `setTimeout(0)` |
| `exceed_context_size_error` | chars/4 undercount | Count tokens first (§6) |
| Box "suddenly slow" (9-10 tok/s on .70) | Reverted to the dense 27B after reboot | Check unit state (§1) |
| Local call never returns | Slot occupied by another agent's job | One in-flight call per box; `lanllm jobs` first |
| Scheduled task fails `0x80070002` | Bare `pwsh.exe` — Store alias, unresolvable by services | Absolute path to a real exe (§9b) |
| "Port already in use" right after a stop | Reported success before the process finished exiting | Wait for the PID to disappear (§9b) |
| Findings look plausible, cite real lines, and are wrong | Quote check proves the line exists, not the claim | Read the source for survivors |
