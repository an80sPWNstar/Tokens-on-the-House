# usagemeter — Phase 2: stats and cost

House rules from phase 1 apply unchanged. Phase 1's `src/parse.js` must keep
passing its tests.

## Deliverable

Create `src/stats.js` exporting exactly four named functions. Import prices and
thresholds from `../src/constants.js` relative to test files, i.e. `./constants.js`
from within `src/stats.js` — never inline those numbers.

### `costOf(record)`

Input: one record as returned by `parseLine` (camelCase keys). Returns USD cost
as a plain number, NO rounding:

- Look up `PRICES[record.model]`. If there is no entry for that model, the cost
  is `0`.
- Otherwise: `record.tokensIn * price.input / 1e6 + record.tokensOut * price.output / 1e6`.

Worked example: model `"opus"`, tokensIn 2000, tokensOut 1000
→ `2000*15/1e6 + 1000*75/1e6` = `0.105`.

### `summarize(records)`

Input: array of records. Returns a plain object keyed by `box`. Each value has
EXACTLY these keys:

```js
{ calls, okCalls, tokensIn, tokensOut, ms, cost, slowCalls, shortCalls }
```

- `calls` — number of records for that box
- `okCalls` — records with `ok === true`
- `tokensIn`, `tokensOut`, `ms` — sums over the box's records
- `cost` — sum of `costOf(record)` over the box's records
- `slowCalls` — records where `ms > SLOW_MS` (strict)
- `shortCalls` — records where `tokensIn + tokensOut < SHORT_CALL_TOKENS` (strict)

`summarize([])` returns `{}`.

### `avgMs(entry)`

Input: one summary entry. Returns `0` when `entry.calls === 0`, otherwise
`Math.round(entry.ms / entry.calls)`.

### `okRate(entry)`

Input: one summary entry. Returns `0` when `entry.calls === 0`, otherwise
`entry.okCalls / entry.calls` (a fraction, e.g. `0.5` — NOT a percentage).

## Worked numeric example

Records (after parsing):

| box   | model   | tokensIn | tokensOut | ms    | ok    |
|-------|---------|----------|-----------|-------|-------|
| tesla | local   | 1200     | 300       | 45000 | true  |
| cloud | haiku   | 400      | 100       | 2000  | true  |
| cloud | opus    | 2000     | 1000      | 70000 | false |
| tesla | unknown | 100      | 50        | 8000  | true  |

`summarize` gives:

- `cloud`: calls 2, okCalls 1, tokensIn 2400, tokensOut 1100, ms 72000,
  cost 0.10572 (haiku 0.00072 + opus 0.105), slowCalls 1, shortCalls 1
- `tesla`: calls 2, okCalls 2, tokensIn 1300, tokensOut 350, ms 53000,
  cost 0, slowCalls 0, shortCalls 1

`avgMs(cloud)` = 36000. `okRate(cloud)` = 0.5.

## Done when

`node --test test/phase1.test.js test/phase2.test.js` passes. Then STOP — do not
start phase 3.
