# usagemeter — Phase 4: time-window analysis

House rules from phase 1 apply unchanged. Phases 1–3 must keep passing.

In this phase, every record's `ts` is an ISO-8601 UTC string (e.g.
`"2026-08-27T00:00:00.050Z"`). Convert it with `Date.parse(record.ts)`; call
that number the record's **epoch**. Durations stay in `record.ms`.

## Deliverable

Create `src/window.js` exporting exactly two named functions.

### `busiestWindow(records, windowMs)`

Finds the heaviest token window. Durations are IGNORED here — only each
record's epoch (its start instant) places it inside or outside a window.

- If `records` is empty, return `null`.
- Candidate windows: for EACH record (in input order), a window anchored at
  that record's epoch `t0`, covering the half-open interval `[t0, t0 + windowMs)`.
- A window's `tokens` = sum of `tokensIn + tokensOut` over all records whose
  epoch lies in the interval. Its `calls` = the count of those records.
- Winner: highest `tokens`; tie broken by smaller anchor epoch; if two anchor
  records share the same epoch, the one earlier in input order is the winner
  (its `ts` string is returned).
- Return `{ start, tokens, calls }` where `start` is the winning anchor
  record's ORIGINAL `ts` string.

### `peakConcurrency(records)`

Sweep-line over active calls. A record is active over the half-open interval
`[epoch, epoch + ms)`. A record with `ms === 0` is never active.

- Return `{ peak, at }`: `peak` = maximum number of simultaneously active
  records; `at` = the SMALLEST epoch (a NUMBER, milliseconds) at which the
  active count first reaches that maximum.
- When several events share one timestamp, process ALL interval ENDS before
  ANY interval STARTS at that timestamp (half-open semantics).
- If `records` is empty, or every record has `ms === 0`, return
  `{ peak: 0, at: null }`.

## Worked example

Records, in this input order (tokens shown as in+out):

| ts                           | ms  | tokensIn | tokensOut |
|------------------------------|-----|----------|-----------|
| 2026-08-27T00:00:00.000Z (A) | 100 | 5        | 5         |
| 2026-08-27T00:00:00.050Z (B) | 100 | 10       | 10        |
| 2026-08-27T00:00:00.100Z (C) | 50  | 15       | 15        |

`busiestWindow(records, 100)`:

- anchor A `[0,100)` relative ms → A,B → tokens 30, calls 2
- anchor B `[50,150)` → B,C → tokens 50, calls 2
- anchor C `[100,200)` → C → tokens 30, calls 1

→ `{ start: "2026-08-27T00:00:00.050Z", tokens: 50, calls: 2 }`

`peakConcurrency(records)`: A active `[0,100)`, B `[50,150)`, C `[100,150)`
(relative ms). At +100, A's end processes before C's start, so the count there
is 2, never 3. First time the count reaches 2 is +50.

→ `{ peak: 2, at: Date.parse("2026-08-27T00:00:00.050Z") }`

## Done when

`node --test test/phase1.test.js test/phase2.test.js test/phase3.test.js test/phase4.test.js`
passes. Then STOP.
