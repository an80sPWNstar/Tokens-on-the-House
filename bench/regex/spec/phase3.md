# Regex engine — Phase 3 of 4: the matching VM

Phases 1-2 are done and their tests must keep passing. Still no `RegExp`, `eval` or
`new Function`.

## Deliverable
Create `src/vm.js` exporting exactly these two functions.

### `runAt(prog, text, start, nGroups)`
Tries to match the program against `text` beginning exactly at index `start`. Returns
`null` on failure, or on success:

```
{ start, end, caps }
```
- `end` is the index one past the last consumed character
- `caps` is an array of length `nGroups`, index 0 being group 1. Each entry is either
  `null` (the group did not participate) or `{ start, end }`.

Semantics — these are the rules that make it behave like a real engine:
- **Leftmost-first, not longest.** The first alternative that leads to an overall match
  wins, even when a later one would match more text: `/a|ab/` on `"ab"` matches `"a"`.
- **Greedy quantifiers take as much as they can, then give back** on backtracking.
  `/a*/` on `"aaa"` consumes all three; `/a*a/` still matches by giving one back.
- **Lazy quantifiers take as little as possible**, then take more only when forced.
- A `split` tries `x` fully before `y` — that is what encodes both of the above.
- `bol` succeeds when the position is 0 (multiline is phase 4's problem). `eol` succeeds at
  `text.length`.
- A group that matches repeatedly keeps its LAST participation:
  `/(a)+/` on `"aa"` gives group 1 as the second `a`.
- A group inside a repeat that stops participating still reports its last successful
  participation — it is not reset by later iterations that do not reach it.
- **An empty-body repeat must not loop forever.** `/(a*)*/` has to terminate. Guard it: an
  iteration that consumes nothing must not be retried at the same position.

### `search(prog, text, from, nGroups)`
Scans forward for the leftmost match at or after `from`, calling `runAt` at each position.
Returns the same object as `runAt`, or `null` when no position matches. A pattern that can
match empty CAN return a zero-width match (`end === start`).

Implementation is your choice — a backtracking VM over the instruction list is the
straightforward route, and recursion on the program counter is fine. Keep an eye on the
empty-loop guard and on not mutating a caller's capture array after returning.

## Done when
`node --test test/phase3.test.js` passes, and phases 1-2 still pass. Then `stage_done`.
