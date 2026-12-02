# Regex engine — Phase 1 of 4: the pattern parser

You are building a regular-expression engine from scratch, in four phases. No use of
JavaScript's own `RegExp` anywhere, in any phase — that is the whole point of the exercise.
Also no `eval` and no `new Function`.

## House rules (all phases)
- Plain ES modules. `package.json` already sets `"type": "module"`.
- Zero dependencies, Node standard library only.
- `test/` is PROTECTED: read and run the tests, never edit them.
- Plain functions and plain objects; no classes needed.

## Deliverable
Create `src/parse.js` exporting one function.

### `parsePattern(src)`
Returns the AST for a pattern. Node shapes, exactly:

- `{ type: 'char', value: 'a' }` — one literal character
- `{ type: 'any' }` — `.`
- `{ type: 'class', negated: false, items: [ ... ] }` — `[abc]`, `[^a-z]`. Each item is
  either `{ char: 'a' }` or `{ from: 'a', to: 'z' }`, in source order.
- `{ type: 'group', capturing: true, index: 1, body }` — `(...)`; `index` counts capturing
  groups from 1 in source order. `(?:...)` is `{ capturing: false, index: null, body }`.
- `{ type: 'alt', options: [ ... ] }` — `a|b|c` gives three options, in order
- `{ type: 'seq', items: [ ... ] }` — concatenation; an EMPTY sequence is `items: []`
- `{ type: 'repeat', min, max, greedy, body }` — `max` is `Infinity` when unbounded
- `{ type: 'bol' }` / `{ type: 'eol' }` — `^` and `$`

Quantifiers, all postfix, binding to the single preceding element:

| pattern | min | max |
|---------|-----|-----|
| `*`     | 0   | Infinity |
| `+`     | 1   | Infinity |
| `?`     | 0   | 1 |
| `{3}`   | 3   | 3 |
| `{2,}`  | 2   | Infinity |
| `{2,4}` | 2   | 4 |

A trailing `?` on any quantifier makes it LAZY — `greedy: false`. Otherwise `greedy: true`.

### Escape sequences
Written below with the backslash spelled out as BS so there is no ambiguity about how many
characters are involved: `BS d` means the two-character source text backslash followed by d.

- `BS d` becomes `{ type: 'class', negated: false, items: [{ from: '0', to: '9' }] }`
- `BS w` becomes a class with items, in this order:
  `[{ from: 'a', to: 'z' }, { from: 'A', to: 'Z' }, { from: '0', to: '9' }, { char: '_' }]`
- `BS s` becomes a class whose items are the six whitespace characters as `char` items, in
  this order: space, tab, newline, carriage return, form feed, vertical tab
- `BS D`, `BS W`, `BS S` are the same item lists with `negated: true`
- `BS n`, `BS t`, `BS r`, `BS f`, `BS v` are those single control characters as `char` nodes
  (newline, tab, carriage return, form feed, vertical tab)
- Any other escaped character is that literal character: `BS .` is
  `{ type: 'char', value: '.' }`, and `BS BS` is `{ type: 'char', value: BS }`
- These escapes work the same inside a character class, where they contribute their items
  to the enclosing class: `[BS d a]` has the digit range plus `{ char: 'a' }`

### Structure rules
- The top level is always a `seq` when there is no `|`, and an `alt` of `seq`s when there is.
  A single-element pattern is still a `seq` of one item: `parsePattern('a')` is
  `{ type: 'seq', items: [{ type: 'char', value: 'a' }] }`.
- An empty pattern is `{ type: 'seq', items: [] }`.
- `a|` is an `alt` whose second option is an empty `seq`.
- Inside a class, a `-` at the start or end is a literal `-`, not a range.

### Errors
Throw an `Error` whose message contains `regex syntax` for:
- an unclosed group or unclosed class
- a quantifier with nothing to repeat, e.g. `*abc` or `a|*`
- a malformed count: `a{}`, or `a{3,2}` where max is below min

## Done when
`node --test test/phase1.test.js` passes. Then call `stage_done`.
