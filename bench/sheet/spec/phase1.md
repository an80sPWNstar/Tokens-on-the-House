# Spreadsheet engine — Phase 1 of 5: the tokenizer

You are building a spreadsheet formula engine in five phases. This phase is the tokenizer.

## House rules (all phases)
- Plain ES modules, `import`/`export`. `package.json` already sets `"type": "module"`.
- Zero dependencies. Node standard library only. No `eval`, no `new Function` — ever.
- `test/` is PROTECTED: read and run the tests, never change them.
- Plain functions and plain objects. No classes needed.
- Throw nothing for bad user input: formula problems become ERROR VALUES later. The
  tokenizer is the one exception and its rule is stated below.

## Deliverable
Create `src/tokenize.js` exporting one function.

### `tokenize(src)`
Turns a formula body (no leading `=`) into an array of token objects. Whitespace separates
tokens and is otherwise discarded. Token shapes, exactly:

- `{ type: 'number', value: <number> }` — digits with an optional single `.`; `12`, `3.5`,
  `.5` and `10.` are all numbers. No exponent notation, no sign (a leading `-` is an
  operator).
- `{ type: 'string', value: <string> }` — double-quoted; `""` inside means one literal `"`.
- `{ type: 'ref', value: <UPPERCASED text> }` — a cell reference: one or more letters then
  one or more digits, e.g. `A1`, `bc12` (store as `BC12`). Dollar signs are NOT supported.
- `{ type: 'range', value: 'A1:B3' }` — two refs joined by `:`, both uppercased.
- `{ type: 'func', value: <UPPERCASED name> }` — letters immediately followed by `(`.
  The `(` is NOT consumed into the func token; it is its own paren token.
- `{ type: 'op', value: <one of + - * / ^ % & = <> < > <= >=> }`
- `{ type: 'lparen' }` / `{ type: 'rparen' }` / `{ type: 'comma' }`

Ordering rules that matter:
- A range beats two refs: `A1:B3` is ONE range token.
- A func beats a ref: in `SUM(A1)`, `SUM` is a func even though letters could start a ref.
  In `A1+2`, `A1` is a ref because no `(` follows.
- Multi-character operators beat single ones: `<=` is one token, never `<` then `=`.
- Letters not followed by digits or `(` are a `name` token: `{ type: 'name', value: 'FOO' }`.
  This is how `#NAME?` errors become possible later.

An unterminated string is the only hard failure: throw an `Error` whose message contains
`unterminated string`.

Worked example — `tokenize('SUM(A1:B2, -3.5) <= "x""y"')` gives, in order:
`func SUM`, `lparen`, `range A1:B2`, `comma`, `op -`, `number 3.5`, `rparen`, `op <=`,
`string x"y`.

## Done when
`node --test test/phase1.test.js` passes. Then call `stage_done`.
