# Agentic call matrix — 2026-08-26

Fifteen kinds of agentic call, run against both local boxes with a Haiku subagent as the
baseline. Same fixtures, same prompts, temperature 0, objective grading wherever a key or a
test suite could decide the answer.

Open `scorecard.html` for the results and the routing verdict. `rubric.md` is the call-type
list and the grading method for each. The standing rules this produced live in
`~/.claude/standards/local-model-routing.md`.

## Layout

- `fixtures/` — prompts, inputs and answer keys. Addresses and hostnames are placeholders
  (`box-a.lan`, `box-b.lan`, `host-a`); the runs were made against the real ones.
- `graders/` — executable graders. `grade.mjs` (exact-match tests), `grade_t4.mjs` (retrieval),
  `grade_t6.mjs` (mutation testing), `grade_t12.mjs` (executes generated regexes),
  `run_http.mjs` (the runner), `make_needle.mjs` (regenerates the retrieval fixture).
- `graders/ref/` + `graders/mutants/` — the reference implementation and the four mutants used
  to grade test authoring.
- `results/timings.json` — wall clock, token counts and finish reasons for every run.

## Reproducing

```
SP=<this dir> node graders/make_needle.mjs          # regenerate the 45k retrieval fixture
SP=<this dir> node graders/run_http.mjs t5_review <host> <label> think
SP=<this dir> node graders/run_http.mjs t1_extract <host> <label> nothink
SP=<this dir> node graders/grade.mjs
```

The fourth argument to `run_http.mjs` is the thinking knob: `think` sends
`reasoning_effort: medium`, anything else sends `enable_thinking: false`. That argument is the
single largest effect measured here — see the scorecard.

## Two things to know before trusting a rerun

1. The retrieval fixture is regenerated, not stored. A warm prompt cache turns a 234s cold run
   into a 5s one; the numbers in `timings.json` note which is which.
2. `node --test test/` resolves `test` as a module on Node 24 and fails. Pass explicit file
   paths.
