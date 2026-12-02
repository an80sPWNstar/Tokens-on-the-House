# Spreadsheet engine — Phase 4 of 5: evaluation and error values

Phases 1-3 are done and their tests must keep passing.

## Deliverable
Create `src/eval.js` exporting exactly these three things, built on the earlier modules.

### `ERRORS`
An exported object of the error strings, used verbatim as cell values:
`{ DIV0: '#DIV/0!', VALUE: '#VALUE!', REF: '#REF!', NAME: '#NAME?', CYCLE: '#CYCLE!', PARSE: '#ERROR!' }`

### `isError(v)`
`true` when `v` is one of those six strings.

### `evalFormula(src, lookup)`
Evaluates a formula body. `lookup(ref)` is supplied by the caller and returns that cell's
already-computed value: a number, a string, `null` for empty, or an error string.
Returns a number, a string, or an error string. It NEVER throws.

Rules:
- Empty cells read as `0` in arithmetic and as `''` in concatenation.
- A tokenizer or parser failure returns `ERRORS.PARSE`.
- Arithmetic `+ - * / ^` coerces: numbers pass through; a numeric string like `'12'`
  converts; any other non-empty string is `ERRORS.VALUE`. Division or modulo by zero is
  `ERRORS.DIV0`.
- `%` divides by 100. `&` concatenates as text (a number stringifies plainly: `1.5` is
  `'1.5'`).
- Comparisons return the booleans `true` / `false`. Numbers compare numerically, strings
  lexicographically with `<`, and a number is always less than a string.
- ERROR PROPAGATION: if any operand evaluates to an error, that error is the result. With
  two different errors, the LEFT operand's error wins.
- An unknown function name, or a bare `name` node, is `ERRORS.NAME`.
- A range used where a single value is required (e.g. `A1:B2 + 1`) is `ERRORS.VALUE`.

Functions to support — argument lists FLATTEN ranges (`SUM(A1:A3, 5)` is four values):
- `SUM`, `PRODUCT` — numeric, ignore empty cells and non-numeric strings
- `COUNT` — how many arguments are numbers (or numeric strings)
- `COUNTA` — how many are non-empty
- `AVERAGE` — `SUM / COUNT`, and `ERRORS.DIV0` when `COUNT` is 0
- `MIN`, `MAX` — numeric; with no numbers at all, `0`
- `ABS`, `ROUND` — `ROUND(x)` to the nearest integer, `ROUND(x, n)` to `n` decimals,
  halves going away from zero (so `ROUND(2.5)` is `3` and `ROUND(-2.5)` is `-3`)
- `IF(cond, a, b)` — `cond` is truthy when it is `true`, a non-zero number, or a non-empty
  string other than `'FALSE'`. `b` defaults to `false` when omitted.
- `CONCAT` — every argument as text, joined
- `LEN`, `UPPER`, `LOWER` — text functions; a number stringifies first
- `NOT`, `AND`, `OR` — booleans over flattened args
Any function receiving an error argument returns that error, except `IF`, which only
propagates from the branch it actually returns (and from `cond`).

Wrong argument COUNT for a known function is `ERRORS.VALUE`.

## Done when
`node --test test/phase4.test.js` passes, and phases 1-3 still pass. Then `stage_done`.
