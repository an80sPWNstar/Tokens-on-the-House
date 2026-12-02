# Regex engine — Phase 4 of 4: the public API

Phases 1-3 are done and their tests must keep passing. Still no `RegExp`, `eval` or
`new Function` — the point of the exercise is that this API is powered by YOUR engine.

## Deliverable
Create `src/regex.js` exporting exactly these two things.

### `compileRegex(pattern, flags = '')`
Returns an object with the methods below. Supported flags — any other flag character
throws an `Error` containing `unsupported flag`:
- `i` — case-insensitive
- `g` — `replace` and `split` act on every match instead of the first
- `m` — multiline: `^` also matches just after a newline, `$` also matches just before one

Case-insensitivity is applied by folding BOTH the pattern's literals/classes and the input
character at comparison time — not by lowercasing the whole input string, which would
corrupt the captures a caller reads back.

### The returned object

`test(text)` — `true` when a match exists anywhere.

`exec(text, from = 0)` — the leftmost match at or after `from`, as:
```
{ index, match, groups }
```
`groups` is an array of length "number of capturing groups", each entry the captured
substring or `undefined` when the group did not participate. Returns `null` for no match.

`matchAll(text)` — an ARRAY of every non-overlapping match, in order, each the same shape
as `exec`. A zero-width match must advance by one to avoid an infinite loop, and a
zero-width match at the very end of the string still counts.

`replace(text, replacement)` — `replacement` is either a string or a function:
- As a string, `$1`..`$9` insert that group (empty string when it did not participate),
  `$&` inserts the whole match, and `$$` inserts a literal `$`.
- As a function, it is called with `(match, ...groups, index, whole)` and its return value
  is inserted — exactly the shape JavaScript's own callback uses.
- Without the `g` flag, only the first match is replaced.

`split(text, limit = Infinity)` — splits on matches, returning the pieces. Captured groups
are NOT inserted into the output. A zero-width match splits between characters. `limit`
caps the number of returned pieces.

### `escapeRegex(text)`
Returns `text` with every character that means something to the parser backslash-escaped,
so `compileRegex(escapeRegex(s))` matches `s` literally. Escape at least these:
`. * + ? ^ $ { } ( ) | [ ] ` and the backslash itself.

## Done when
`node --test test/phase4.test.js` passes, and phases 1-3 still pass. Then `stage_done`.
