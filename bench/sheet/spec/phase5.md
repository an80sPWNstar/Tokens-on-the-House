# Spreadsheet engine — Phase 5 of 5: dependencies, recalculation, cycles

Phases 1-4 are done and their tests must keep passing. This is the phase that makes it a
spreadsheet rather than a calculator.

## Deliverable
Create `src/recalc.js` exporting exactly these four functions.

### `cellRefs(src)`
Every ref a formula body depends on, ranges expanded, UPPERCASED, DE-DUPLICATED, in first
appearance order. `cellRefs('SUM(A1:A3) + A1 + B7')` is `['A1', 'A2', 'A3', 'B7']`.
A body with no refs gives `[]`. An unparseable body also gives `[]` — a formula that cannot
be read has no knowable dependencies.

### `dependencyGraph(sheet)`
Returns `{ deps, dependents }`, both plain objects keyed by ref:
- `deps[ref]` — the refs that `ref`'s formula reads (only for cells holding a formula)
- `dependents[ref]` — the refs whose formulas read `ref`
Cells that hold plain values appear in `dependents` when something reads them, and never in
`deps`.

### `evaluateSheet(sheet)`
Computes every cell and returns a plain object of ref to final value — numbers, strings,
booleans and error strings. The rules:
- A non-formula cell's value is its raw value, with a numeric string left as the string it
  is (`'12'` stays `'12'`; coercion is arithmetic's job, not storage's).
- Formula cells evaluate in DEPENDENCY ORDER, so a cell always sees final inputs.
- A reference to an empty cell reads as `null` through `lookup`.
- CYCLES: every cell that takes part in a cycle, and every cell that depends on one, is
  `ERRORS.CYCLE`. Cells outside the cycle are unaffected and still compute normally.
  A cell whose formula references ITSELF is a cycle of one.
- A reference outside the sheet is not an error — it is an empty cell.

### `recalc(sheet, ref, raw)`
`setCell` then `evaluateSheet`, returning the same shape as `evaluateSheet`. The simple
implementation is allowed to recompute everything; correctness is what is tested.

## Done when
`node --test test/phase5.test.js` passes, and phases 1-4 still pass. Then `stage_done`.
