# Breakout — Phase 1 of 6: the paddle

You are building a Breakout clone in six phases. This phase is the paddle only.

## House rules (all phases)
- Plain ES modules, `import`/`export`. `package.json` already sets `"type": "module"`.
- Zero dependencies. Node standard library and the browser only.
- `src/constants.js` and `src/rng.js` exist and are PROTECTED — import from them, never
  edit them. `test/` is PROTECTED too: read and run the tests, never change them.
- `+y` points DOWN. The world is `WORLD_W` x `WORLD_H`.
- Functions that take a game object MUTATE it in place and RETURN the same object.
- Plain functions and plain objects. No classes needed.

## Deliverable
Create `src/paddle.js` exporting exactly these four functions.

### `createPaddle()`
Returns a NEW object `{ x, y, w, h }` each call, centred horizontally:
- `x` = `(WORLD_W - PADDLE_W) / 2` — the LEFT edge
- `y` = `PADDLE_Y`, `w` = `PADDLE_W`, `h` = `PADDLE_H`

### `movePaddle(paddle, axis, dt)`
`axis` is `-1` (left), `0` (still) or `+1` (right); any other number is used as given
(so `-0.5` is half speed). Moves by `axis * PADDLE_SPEED * dt`, then CLAMPS so the paddle
stays fully inside the world: `x` in `[0, WORLD_W - PADDLE_W]`. Returns `paddle`.

Worked example: from a fresh paddle (`x = 192`), `movePaddle(p, 1, 0.1)` gives `x = 240`.

### `setPaddleCenter(paddle, cx)`
Centres the paddle on `cx` (a mouse position), applying the SAME clamp. Returns `paddle`.

### `paddleRect(paddle)`
Returns `{ x: paddle.x, y: paddle.y, w: paddle.w, h: paddle.h }` — a NEW object each call,
never the paddle itself.

## Done when
`node --test test/phase1.test.js` passes. Then call `stage_done`.
