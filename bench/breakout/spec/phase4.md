# Breakout — Phase 4 of 6: collision resolution

Phases 1-3 are done and their tests must keep passing. This is the phase where a Breakout
clone is either right or subtly wrong, so the rules are spelled out exactly.

## Deliverable
Create `src/collide.js` exporting exactly these four functions. Import geometry from
`./bricks.js` and `./paddle.js`; do not duplicate their logic.

### `circleRectOverlap(cx, cy, r, rect)`
Closest-point test. Returns `null` when there is no overlap, otherwise an object
`{ dx, dy, overlap, axis }`:
- `dx = cx - clamp(cx, rect.x, rect.x + rect.w)`, `dy` likewise on y
- overlap exists when `dx * dx + dy * dy < r * r` (STRICTLY less; touching is not a hit)
- `overlap` = `r - Math.hypot(dx, dy)` — how deep the circle is in
- `axis` = `'x'` when `Math.abs(dx) > Math.abs(dy)`, else `'y'`. A dead tie, including the
  fully-inside case where both are 0, is `'y'`.

### `bounceOffPaddle(ball, paddle)`
Called only when the ball overlaps the paddle. The bounce angle comes from WHERE it hit,
which is what gives the player steering:
1. `offset = (ball.x - (paddle.x + paddle.w / 2)) / (paddle.w / 2)`, clamped to `[-1, 1]`.
2. `angle = offset * MAX_BOUNCE_RAD`.
3. Keep the current speed: `speed = ballSpeed(ball)`, then
   `ball.vx = speed * Math.sin(angle)`, `ball.vy = -speed * Math.abs(Math.cos(angle))`.
   The vertical component is always UP — a paddle hit never sends the ball downward.
4. Lift the ball clear: `ball.y = paddle.y - BALL_R`.

Returns `ball`. A dead-centre hit (`offset = 0`) leaves the ball moving straight up.

### `resolveBrickHits(ball, field)`
Resolves brick collisions for one frame, NEAREST FIRST — with several overlapping bricks,
order changes the outcome, so it is fixed:
1. Collect every ALIVE brick the ball currently overlaps, with its `circleRectOverlap`.
2. Sort by `overlap` DESCENDING (deepest first); ties break by field order (row, then col).
3. Resolve ONLY the first one: reflect the ball on that hit's `axis`
   (`'x'` flips `vx`, `'y'` flips `vy`), then push the ball out along that axis by
   `overlap`, away from the brick:
   - on `'x'`: `ball.x += Math.sign(dx || 1) * overlap`
   - on `'y'`: `ball.y += Math.sign(dy || 1) * overlap`

   The `|| 1` covers the ball-fully-inside case, where `dx`/`dy` are 0 and there is no
   "away" to compute — it pushes right/down rather than leaving the ball stuck inside.
   Then call `hitBrick`.
4. Return `{ hit, destroyed, points }` — `hit` is the brick object, or `null` when nothing
   overlapped. `destroyed`/`points` come from `hitBrick`.

Resolving one brick per frame is deliberate: it prevents a fast ball from erasing a whole
column in a single step.

### `sweptBallStep(ball, dt, maxStep = 4)`
Anti-tunnelling wrapper. Splits the frame into equal sub-steps so the ball never moves more
than `maxStep` pixels at a time:
- `dist = Math.hypot(ball.vx, ball.vy) * dt`
- `steps = Math.max(1, Math.ceil(dist / maxStep))`
- Returns the array of sub-step durations: `steps` copies of `dt / steps`.

It does not move the ball itself — phase 5 walks the list, stepping and resolving each.

## Done when
`node --test test/phase4.test.js` passes, and phases 1-3 still pass. Then `stage_done`.
