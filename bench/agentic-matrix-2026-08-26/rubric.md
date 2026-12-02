# Local-model agentic call rubric

Every distinct shape of work Claude can hand to a LAN box. One row = one call type.
Scored on the same fixtures for every contestant: Haiku subagent (baseline), .70 MoE, .100 dense.

## Scoring

- **Objective** tests grade against a key or a test-suite exit code. Score = correct/total.
- **Judged** tests are graded by a rubric I apply to the output, blind to which box produced it.
- Every row records wall-clock and completion tokens, because a right answer that takes
  6 minutes is a different tool than a right answer that takes 20 seconds.

## Call types

| # | Call type | What Claude actually delegates | Fixture | Grading |
|---|---|---|---|---|
| 1 | Structured extraction | Turn raw command output into typed JSON | 60 lines of mixed nvidia-smi + systemd + llama.cpp log | exact field match vs key |
| 2 | Batch classification | Label N items against a fixed taxonomy | 24 commit subjects -> 5 conventional-commit types | accuracy vs key |
| 3 | Tool-call selection | Given tool schemas + a request, emit the right call | 12 requests, 6 tools, 3 no-call traps | tool name + args exact |
| 4 | Long-context retrieval | Find planted facts in a large bundle | 3 needles in ~40k tokens of filler | 3 needles found |
| 5 | Code review (sliced) | Find real defects in one file slice | file with 5 planted defects + decoys | real found / total claimed |
| 6 | Test authoring | Write tests from a spec against a reference impl | spec + hidden reference implementation | tests pass on ref, fail on mutants |
| 7 | Mechanical refactor | Rename/extract, gated by an existing suite | working module + green test suite | suite still green + change applied |
| 8 | Agentic build loop | Spec -> write files -> run tests -> iterate | 3-stage spec, visible gate tests | stages passed / 3 |
| 9 | Summarization fidelity | Compress long output without inventing | 6k-token log with 3 planted traps | traps avoided, key facts kept |
| 10 | Prose drafting | README section, commit message, doc paragraph | real diff + module | judged: accurate, no invention |
| 11 | Data transform | Unstructured text -> CSV/JSON, no judgment | 30 messy inventory lines | exact row match |
| 12 | Regex / SQL synthesis | Emit an expression, verified by running it | 8 spec'd patterns + test strings | executed pass/fail |
| 13 | Diff triage | Rank hunks by risk, explain why | 9-hunk diff, 2 genuinely dangerous | dangerous hunks in top 3 |
| 14 | Plan critique | Poke holes in a short written plan | 1.2k-token plan with 4 planted flaws | planted flaws found |
| 15 | Constrained schema stress | Deep nested json_schema adherence under load | 3-level nested schema, 12 fields | validates + semantically right |

## What each result is allowed to conclude

A pass means the call type is safe to delegate unattended. A partial means delegate but verify.
A fail means keep it on Haiku or Opus. Precision on judgment work has historically run ~40%
locally, so anything in the judged column starts guilty until the numbers say otherwise.
