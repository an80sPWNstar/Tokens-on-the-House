# Breakout — Phase 2 of 6: the ball and the walls

Phase 1 is done and its tests must keep passing.

## Deliverable
Create `src/ball.js` exporting exactly these five functions.

A ball is `{ x, y, vx, vy }` — position is the CENTRE, radius is `BALL_R`.

### `createBall(x, y, vx = 0, vy = 0)`
Returns a NEW `{ x, y, vx, vy }`.

### `launchBall(ball, angleFromUp)`
Sets velocity to `BALL_SPEED` at `angleFromUp` radians measured from straight UP, positive
angles going RIGHT:
- `vx = BALL_SPEED * Math.sin(angleFromUp)`
- `vy = -BALL_SPEED * Math.cos(angleFromUp)`

So `angleFromUp = 0` is straight up, `+Math.PI / 2` is straight right. Returns `ball`.

### `ballSpeed(ball)`
Returns `Math.hypot(ball.vx, ball.vy)`.

### `setBallSpeed(ball, speed)`
Rescales the velocity to `speed`, keeping direction, CLAMPED to at most `BALL_MAX_SPEED`.
A ball with zero velocity is left untouched (there is no direction to keep). Returns `ball`.

### `stepBall(ball, dt)`
In this exact order:
1. `ball.x += ball.vx * dt`, `ball.y += ball.vy * dt`.
2. Reflect off the three hard walls, correcting the position so the ball ends up exactly
   tangent, never overlapping:
   - left: if `ball.x - BALL_R < 0` then `ball.x = BALL_R` and `ball.vx = Math.abs(ball.vx)`
   - right: if `ball.x + BALL_R > WORLD_W` then `ball.x = WORLD_W - BALL_R` and
     `ball.vx = -Math.abs(ball.vx)`
   - top: if `ball.y - BALL_R < 0` then `ball.y = BALL_R` and `ball.vy = Math.abs(ball.vy)`

   Use `Math.abs`, not a sign flip: a ball already moving away from a wall it is touching
   must not be reflected back into it.
3. The BOTTOM is not a wall. The ball passes through; phase 5 handles the lost life.

Returns `ball`.

### `ballBelowFloor(ball)`
Returns `true` when `ball.y - BALL_R > WORLD_H` — fully past the bottom edge.

## Done when
`node --test test/phase2.test.js` passes, and phase 1 still passes. Then `stage_done`.
