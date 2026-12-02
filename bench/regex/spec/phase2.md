# Regex engine — Phase 2 of 4: compiling to a program

Phase 1 is done and its tests must keep passing. Still no `RegExp`, `eval` or
`new Function`.

## Deliverable
Create `src/compile.js` exporting one function, built on `./parse.js`.

### `compile(ast)`
Flattens the AST into an array of instructions — a little program a VM will run in phase 3.
Instructions are plain objects, and the array index is the program counter:

- `{ op: 'char', value: 'a' }` — consume exactly this character
- `{ op: 'any' }` — consume any one character
- `{ op: 'class', negated, items }` — consume one character matching the class
- `{ op: 'split', x, y }` — try `x` first, then `y` (both are program indices)
- `{ op: 'jmp', to }`
- `{ op: 'save', slot }` — record the current input position in slot `slot`
- `{ op: 'bol' }` / `{ op: 'eol' }` — assert, consume nothing
- `{ op: 'match' }` — success

Layout rules, which the tests depend on:
- The program ENDS with a single `{ op: 'match' }`.
- Capture group `n` writes `save` slot `2n` before its body and slot `2n+1` after it.
  Slots 0 and 1 are reserved for the whole match, and `compile` does NOT emit them — the
  VM owns those.
- Non-capturing groups emit no `save` at all.
- A greedy `repeat` compiles so that the `split` prefers ENTERING the body:
  `x` is the body, `y` is the exit. A lazy repeat is the mirror image: `x` is the exit.
- `{ min, max }` with finite bounds compiles by expansion: `a{2,3}` is two mandatory copies
  followed by one optional copy. `a{2,}` is two copies then a greedy star.
- `alt` compiles to a chain of `split`s, each option ending in a `jmp` past the rest, so
  earlier options are preferred (leftmost-first, like Perl and JavaScript — NOT longest).

### Also export `countGroups(ast)`
How many capturing groups the AST contains. `compile` needs it and so does phase 3.

## Done when
`node --test test/phase2.test.js` passes, and phase 1 still passes. Then `stage_done`.
