# Breakout — Phase 3 of 6: the brick field

Phases 1-2 are done and their tests must keep passing.

## Deliverable
Create `src/bricks.js` exporting exactly these five functions.

A brick is `{ col, row, x, y, w, h, hp, alive }`:
- `x` = `BRICK_LEFT + col * (BRICK_W + BRICK_GAP)`, `y` = `BRICK_TOP + row * (BRICK_H + BRICK_GAP)`
- `w` = `BRICK_W`, `h` = `BRICK_H`
- `hp` starts at the level's value for that cell; `alive` is `hp > 0`

### `createField(level = 0)`
Returns `{ level, bricks }` — a `BRICK_ROWS` x `BRICK_COLS` field in ROW-MAJOR order
(row 0 first, left to right), as ONE flat array of `BRICK_ROWS * BRICK_COLS` bricks.
`hp` depends on the level, so later levels are tougher:
- level 0: every brick `hp = 1`
- level 1: rows 0 and 1 get `hp = 2`, the rest `hp = 1`
- level 2 and above: rows 0-2 get `hp = 2`, the rest `hp = 1`

### `brickAt(field, col, row)`
Returns that brick, or `null` when `col`/`row` is outside the grid.

### `liveBricks(field)`
Returns a new array of the bricks with `alive === true`, in field order.

### `hitBrick(field, brick)`
Decrements `brick.hp` by 1; when `hp` reaches 0 sets `alive = false`. Returns the object
`{ destroyed, points }`:
- `destroyed` is `true` only on the hit that took `hp` to 0
- `points` is `POINTS_PER_ROW[brick.row]` when destroyed, otherwise `0`
Hitting an already-dead brick changes nothing and returns `{ destroyed: false, points: 0 }`.

### `fieldCleared(field)`
Returns `true` when no brick is alive.

## Done when
`node --test test/phase3.test.js` passes, and phases 1-2 still pass. Then `stage_done`.
