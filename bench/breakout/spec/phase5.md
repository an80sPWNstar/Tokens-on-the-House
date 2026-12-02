# Breakout — Phase 5 of 6: the game

Phases 1-4 are done and their tests must keep passing.

## Deliverable
Create `src/game.js` exporting exactly these five functions, built on the earlier modules.
Do not reimplement physics, bricks or collision here — call them.

A game is `{ state, paddle, ball, field, score, lives, level, cleared }`.
`state` is one of `'ready'`, `'playing'`, `'lifeLost'`, `'levelClear'`, `'over'`.

### `createGame(level = 0)`
`state: 'ready'`, a fresh paddle, a fresh field for `level`, `score: 0`,
`lives: LIVES`, `level`, `cleared: 0`, and a ball PARKED on the paddle:
centred on it, `y = PADDLE_Y - BALL_R`, velocity zero.

### `serve(game, angleFromUp = 0)`
Only acts in `'ready'` or `'lifeLost'`. Launches the parked ball with `launchBall` at
`angleFromUp` and sets `state = 'playing'`. Returns `game`.

### `moveBy(game, axis, dt)` / `moveTo(game, cx)`
Move the paddle (`movePaddle` / `setPaddleCenter`). While the ball is parked — any state
other than `'playing'` — the ball rides with the paddle: re-centre it on the paddle and
keep `y = PADDLE_Y - BALL_R`. Returns `game`.

### `update(game, dt)`
Returns `game`. If `state !== 'playing'`, changes nothing at all. Otherwise, for each
sub-step from `sweptBallStep(game.ball, dt)`, in order:
1. `stepBall(game.ball, sub)`
2. `resolveBrickHits(game.ball, game.field)`. On a destroyed brick: add `points` to
   `game.score`, and speed the ball up —
   `setBallSpeed(ball, ballSpeed(ball) + SPEED_PER_BRICK)` (which clamps at
   `BALL_MAX_SPEED`).
3. If the ball overlaps the paddle AND is moving down (`vy > 0`), `bounceOffPaddle`.
   The downward check is what stops a ball that clipped the paddle's side from sticking.
4. If `fieldCleared(game.field)`: `state = 'levelClear'`, `cleared += 1`, and stop
   processing further sub-steps this frame.
5. Else if `ballBelowFloor(game.ball)`: `lives -= 1`. When `lives` reaches 0,
   `state = 'over'`; otherwise `state = 'lifeLost'` and park the ball on the paddle
   again (as `createGame` does). Stop processing further sub-steps this frame.

### `nextLevel(game)`
Only acts in `'levelClear'`. `level += 1`, a fresh field for the new level, ball parked,
`state = 'ready'`. Score and lives carry over. Returns `game`.

## Done when
`node --test test/phase5.test.js` passes, and phases 1-4 still pass. Then `stage_done`.
