# agentic-review: a read-only tool loop for code review — design, 2026-08-25

**Status: DESIGN ONLY. Not implemented, not tested.** Written from an audit bake-off against a separate desktop app
(that report is not included in this repo) and not yet validated against a live box.

## Why

The bake-off measured the local box at **30/30 findings verified real** on the calls that completed,
including two the human reviewer also found and one duplication bug the human reviewer missed. It
scored **0/3 on the headline findings**. Every one of those misses was a harness failure:

| miss | why | fixed by |
|---|---|---|
| ungated HTTP control server | the prompt never named security as a category | naming it (done, in the skill) |
| 582-line dead `gauges.js` | proving a module is unreferenced needs a repo-wide grep; it was given one file | a `grep` tool, or a precomputed evidence pack |
| cswap fork drift | the second copy lives in another repo | a `read_file` tool, or a precomputed diff |

Two of the three are the same shape: **the answer was not in the input.** A human handed that same
input could not have answered either. The model is not the limiting factor; the material is.

Profile B in the code-quality-audit skill solves this by precomputing evidence. This document is
Profile C, which lets the model fetch its own.

## Shape

Reuse the loop that already works. `lanllm code` drives a `write_file` / `run_tests` / `stage_done`
tool loop and measured 6/6 stages with **zero invalid tool calls** across two local models
(codebench, 2026-08-23). The mechanism is proven; only the tool set changes.

`lanllm review-agentic --root <dir> --target <file> --lens <lens>` runs the same loop with three
read-only tools and no write tool at all.

## Tools

```jsonc
{
  "name": "list_files",
  "description": "List files under a path, relative to the review root. Use to orient before reading.",
  "input_schema": { "type": "object",
    "properties": { "path": {"type":"string"}, "glob": {"type":"string"} },
    "required": ["path"] }
}
{
  "name": "read_file",
  "description": "Read a file, or a line range of it. Prefer a range once you know where to look.",
  "input_schema": { "type": "object",
    "properties": { "path": {"type":"string"},
                    "start_line": {"type":"integer"}, "end_line": {"type":"integer"} },
    "required": ["path"] }
}
{
  "name": "grep",
  "description": "Search the review root for a regex. Returns path:line:text. Use to prove a symbol is defined once, referenced nowhere, or duplicated.",
  "input_schema": { "type": "object",
    "properties": { "pattern": {"type":"string"}, "glob": {"type":"string"},
                    "context": {"type":"integer"} },
    "required": ["pattern"] }
}
```

Findings are returned through a fourth tool rather than as prose, so the schema does the formatting
the line-format protocol used to beg for:

```jsonc
{
  "name": "report_finding",
  "input_schema": { "type": "object",
    "properties": {
      "file": {"type":"string"}, "line": {"type":"integer"},
      "category": {"type":"string",
        "enum": ["purity","magic-value","swallowed-error","duplication","dead-code",
                 "solid","security","boundary-condition"]},
      "problem": {"type":"string"}, "fix": {"type":"string"},
      "quote": {"type":"string", "description": "verbatim text of the offending line"},
      "evidence": {"type":"string",
        "description": "for cross-file claims, the tool output that proves it — e.g. the grep showing zero references"},
      "confidence": {"type":"string", "enum": ["high","low"]}
    },
    "required": ["file","line","category","problem","quote","confidence"] }
}
```

No `maxItems` anywhere, and the prompt states no numeric cap — both anchor padding. Cap on the
caller's side after the run.

## Containment

Read-only is a security boundary, not a convention. Enforce at the tool layer, the same place
`lanllm code` refuses writes outside the workspace:

- Every path resolves inside `--root`; `..` traversal, absolute paths and symlinks out are refused.
- `.git/`, `node_modules/`, `.env*`, `*.pem`, `*.key`, `.credentials*` are refused even inside root.
- No write tool exists in this loop, so there is nothing to sandbox on the write side.
- `grep` is a library call over the file tree, never a shell string.

## Loop rules

- Budget: 30 tool calls or 12 minutes, whichever first. Report what it had when the budget ends —
  a partial finding list is useful, a timeout is not.
- The target file is read into the first turn automatically; the model spends its budget on
  *corroboration*, not on fetching what the caller already knows it needs.
- Cross-file claims (`dead-code`, `duplication` across files) are **rejected by the harness** unless
  `evidence` is populated. This is the quote-check generalised: the cheap rejection that keeps
  precision high without a human read.
- Same quote-check as today on `quote`: absent from the file, finding dropped.

## Testing without the box

lanllm's suite already runs the whole delegation path against a stub HTTP server with no network
(122/122 passing). That covers everything except answer quality:

1. Stub server replays a canned tool-call sequence → assert the loop dispatches `grep`, feeds
   results back, and terminates on budget.
2. Containment tests: `../../etc/passwd`, an absolute path, a symlink out of root, `.git/config`,
   `.env` — each must be refused at the tool layer, with a test per case.
3. Evidence-gate test: a `dead-code` finding with no `evidence` is dropped; one with evidence
   survives.
4. Quote-check test: a finding whose quote is absent from the fixture file is dropped.

Only step 5 needs real hardware: rerun that bake-off with Profile C and score recall against
that app's own code-quality review. The three headline findings are the
acceptance criteria — dead `gauges.js` and the cswap drift are now *reachable*, so if they still miss
with tools available, the problem is genuinely the model and this design is wrong.

## Order of work

This depends on the gaps in `gaps-2026-08-24.md`. A tool loop makes many small requests instead of
one large one, so it multiplies contention:

1. §0 live load, §2 cancel, §2c teardown-on-abandon — without these, an agentic run wedges the box
   worse than the single-shot one did.
2. §1 slot lease — a 30-call loop must hold the box for its duration or interleave cleanly.
3. Then this.

Building this first would produce a tool that fails for reasons that have nothing to do with it.
