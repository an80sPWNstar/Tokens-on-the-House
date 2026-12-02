# usagemeter — Phase 1: log parser

You are building a small analyzer for LLM delegation logs (JSONL: one JSON object
per line describing one model call).

## House rules (apply to every phase)

- ES modules, Node 20+ builtins only, ZERO npm dependencies.
- PROTECTED, read-only — never create, edit, or delete: `test/` (any file in it),
  `src/constants.js`, `package.json`.
- Write whole files under `src/` only.
- Do all work yourself in this run: no subagents, no delegation, no asking questions.
- Do not read anything outside your workspace directory.
- You may read and run the test files as often as you like.

## Deliverable

Create `src/parse.js` exporting exactly two named functions.

### `parseLine(line)`

Input: one string, one line of JSONL. Returns a record object, or `null` when the
line is invalid.

Validation, in this order of concept (any violation → return `null`):

1. `JSON.parse(line)` must succeed.
2. The parsed value must be a plain object: not `null`, not an array.
3. Required fields and exact types:
   - `ts` — string with length >= 1
   - `box` — string with length >= 1
   - `type` — string with length >= 1
   - `tokens_in` — integer (`Number.isInteger`) and >= 0
   - `tokens_out` — integer and >= 0
   - `ms` — integer and >= 0
   - `ok` — boolean (exactly `true` or `false`)
4. Optional field `model`: when absent, default to the string `"unknown"`. When
   present it must be a string with length >= 1, otherwise the line is invalid.

Return a NEW object with EXACTLY these 8 keys (snake_case input becomes camelCase;
any extra input fields are dropped):

```js
{ ts, box, type, model, tokensIn, tokensOut, ms, ok }
```

Worked example:

```js
parseLine('{"ts":"t1","box":"tesla","type":"draft","tokens_in":10,"tokens_out":5,"ms":100,"ok":true,"junk":1}')
// => { ts: "t1", box: "tesla", type: "draft", model: "unknown",
//      tokensIn: 10, tokensOut: 5, ms: 100, ok: true }
```

### `parseLog(text)`

Input: the whole log file as one string. Behaviour:

- Split on `"\n"`.
- Trim each line (this also handles `\r` from CRLF files).
- A line that is empty after trimming is IGNORED entirely — it is not a record and
  it does NOT count as skipped.
- Every other line goes through `parseLine`: `null` increments the skipped count,
  otherwise the record is appended in file order.

Returns `{ records, skipped }` where `records` is an array of record objects and
`skipped` is a number. `parseLog("")` returns `{ records: [], skipped: 0 }`.

## Done when

`node --test test/phase1.test.js` passes from the workspace root. Then STOP —
do not start phase 2.
