# Spreadsheet engine — Phase 3 of 5: the sheet and A1 addressing

Phases 1-2 are done and their tests must keep passing.

## Deliverable
Create `src/sheet.js` exporting exactly these six functions. No formula evaluation here —
this phase is addressing and storage only.

### `colToIndex(letters)` / `indexToCol(index)`
Spreadsheet base-26, 0-based: `A` is 0, `Z` is 25, `AA` is 26, `AZ` is 51, `BA` is 52,
`ZZ` is 701, `AAA` is 702. Case-insensitive input; `indexToCol` returns UPPERCASE.
Round-trip must hold for every index from 0 to 1000.

### `parseRef(ref)`
`'B3'` becomes `{ col: 1, row: 2 }` — both 0-based, row from the 1-based digits.
Returns `null` for anything that is not letters-then-digits, including `'A0'` (row 0 does
not exist in A1 notation).

### `formatRef(col, row)`
The inverse: `formatRef(1, 2)` is `'B3'`.

### `expandRange(from, to)`
Every ref in the rectangle, ROW-MAJOR (top row left-to-right, then the next row).
`expandRange('A1', 'B2')` is `['A1', 'B1', 'A2', 'B2']`. It works whatever order the
corners come in: `expandRange('B2', 'A1')` gives the same four in the same order.

### `createSheet(cells = {})`
Returns `{ cells: { ...cells } }` — a shallow copy, so the caller's object is not captured.
A cell value is either a number, a string, or a formula string beginning with `=`.

### `setCell(sheet, ref, raw)` / `getRaw(sheet, ref)`
`setCell` stores under the UPPERCASED ref and returns the sheet; storing `null`,
`undefined` or `''` DELETES the key instead. `getRaw` returns the stored value, or `null`
when the cell is empty. Both accept lowercase refs.

## Done when
`node --test test/phase3.test.js` passes, and phases 1-2 still pass. Then `stage_done`.
