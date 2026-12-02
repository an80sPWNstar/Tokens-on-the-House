# usagemeter — Phase 3: text report and CLI

House rules from phase 1 apply unchanged. Phases 1 and 2 must keep passing.

## Deliverable A: `src/report.js`

Export exactly one named function.

### `renderReport(summary, skipped)`

Input: a summary object from `summarize`, and the numeric skipped count from
`parseLog`. Returns ONE string. Build it exactly like this:

Seven columns, concatenated with NOTHING between them, in this order:

| # | content (data row)                                        | header label |
|---|-----------------------------------------------------------|--------------|
| 1 | `box.padEnd(10)`                                          | `'box'`      |
| 2 | `String(calls).padStart(6)`                               | `'calls'`    |
| 3 | `(String(Math.round(okRate(entry) * 100)) + '%').padStart(5)` | `'ok%'`  |
| 4 | `String(tokensIn).padStart(10)`                           | `'tok_in'`   |
| 5 | `String(tokensOut).padStart(10)`                          | `'tok_out'`  |
| 6 | `String(avgMs(entry)).padStart(8)`                        | `'avg_ms'`   |
| 7 | `('$' + cost.toFixed(4)).padStart(10)`                    | `'cost'`     |

- The header row uses the same pad calls on the labels (`'box'.padEnd(10)`,
  `'calls'.padStart(6)`, etc.).
- One data row per box, boxes sorted by JavaScript's default `Array.prototype.sort()`
  (ascending string order).
- Last line: `'skipped: ' + skipped`.
- Output = all lines joined with `'\n'`, plus EXACTLY ONE trailing `'\n'`.
- An empty summary still produces the header line and the skipped line.

Worked example — the phase 2 worked-example summary with skipped = 1 renders as
(between the fences, verbatim; final newline after the skipped line):

```
box        calls  ok%    tok_in   tok_out  avg_ms      cost
cloud          2  50%      2400      1100   36000   $0.1057
tesla          2 100%      1300       350   26500   $0.0000
skipped: 1
```

## Deliverable B: `src/cli.js`

Usage: `node src/cli.js <logfile>`.

- Read `process.argv[2]` as a UTF-8 file. If reading throws for any reason:
  write `'error: cannot read ' + path + '\n'` to stderr, nothing to stdout,
  exit with code 1.
- On success: `parseLog` → `summarize` → write `renderReport(summary, skipped)`
  to stdout (nothing else, no extra newline, nothing on stderr), exit code 0.

## Done when

`node --test test/phase1.test.js test/phase2.test.js test/phase3.test.js` passes.
Then STOP.
