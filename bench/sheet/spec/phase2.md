# Spreadsheet engine — Phase 2 of 5: the parser

Phase 1 is done and its tests must keep passing.

## Deliverable
Create `src/parse.js` exporting one function, built on `./tokenize.js`.

### `parse(src)`
Returns an AST for a formula body. Node shapes, exactly:

- `{ type: 'num', value }`
- `{ type: 'str', value }`
- `{ type: 'ref', ref: 'A1' }`
- `{ type: 'range', from: 'A1', to: 'B3' }`
- `{ type: 'name', name: 'FOO' }`
- `{ type: 'unary', op: '-' | '+', arg }`
- `{ type: 'binary', op, left, right }`
- `{ type: 'call', name: 'SUM', args: [ ... ] }`

Precedence, loosest to tightest:
1. comparison `= <> < > <= >=` (left-associative, non-chaining is fine — treat as left)
2. concatenation `&` (left)
3. `+` `-` (left)
4. `*` `/` (left)
5. unary `-` and `+` (prefix, binds tighter than `*` — so `-2^2` is `(-2)^2`)
6. `^` (RIGHT-associative)
7. postfix `%` — `50%` is `{ type: 'unary', op: '%', arg: { num 50 } }`

So `1+2*3` is `1 + (2*3)`; `2^3^2` is `2^(3^2)`; `a&b&c` is `(a&b)&c`;
`1<2+3` is `1 < (2+3)`.

A `call` takes zero or more comma-separated arguments: `NOW()` has `args: []`.

Parse errors are values, not exceptions — but that is phase 4's problem. Here, throw an
`Error` containing `parse error` when the token stream cannot form a complete expression
(a dangling operator, an unclosed paren, or trailing tokens after a complete expression).

## Done when
`node --test test/phase2.test.js` passes, and phase 1 still passes. Then `stage_done`.
