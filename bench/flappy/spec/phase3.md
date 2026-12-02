# Flappy Bird — Phase 3 of 4: game state, collision, scoring

Phases 1 and 2 are done and their tests must keep passing.

## Deliverable
Create `src/game.js` exporting exactly these four functions, built on `./bird.js`,
`./pipes.js` and `./constants.js`. Do not reimplement physics or pipe logic here — call it.

A game is a plain object `{ state, bird, field, score, best, seed }`.
`state` is one of the three strings `'ready'`, `'playing'`, `'over'`.

### `createGame(seed = 1)`
Returns `{ state: 'ready', bird: createBird(), field: createPipeField(seed), score: 0,
best: 0, seed }`.

### `circleHitsRect(cx, cy, r, rect)`
Closest-point circle/AABB overlap. Clamp the circle centre into the rectangle, measure the
distance to that clamped point, and return `true` only when it is STRICTLY less than `r`
(touching exactly is not a hit):

    dx = cx - clamp(cx, rect.x, rect.x + rect.w)
    dy = cy - clamp(cy, rect.y, rect.y + rect.h)
    return dx * dx + dy * dy < r * r

### `input(game)`
One entry point for every kind of player input. Returns `game`.
- `'ready'`  -> `state = 'playing'` and flap the bird.
- `'playing'` -> flap the bird.
- `'over'`   -> RESTART: fresh bird, a fresh field from `game.seed`, `score = 0`,
  `state = 'ready'`. `best` is preserved. Nothing else changes.

### `update(game, dt)`
Returns `game`. If `state !== 'playing'`, it changes NOTHING at all and returns immediately —
no gravity, no scrolling. Otherwise, in this exact order:
1. `stepBird(game.bird, dt)`
2. `stepPipes(game.field, dt)`
3. Score: for every pipe, if `!pipe.scored` and the pipe's right edge has passed the bird's
   centre (`pipe.x + PIPE_W < BIRD_X`), set `pipe.scored = true` and `game.score += 1`.
   A pipe scores exactly once, ever.
4. Collide: the game ends if `isOutOfBounds(game.bird)` is true, OR if the bird's circle
   (`bird.x`, `bird.y`, radius `BIRD_R`) hits either rect of any live pipe, via
   `pipeRects(pipe)` and `circleHitsRect`.
5. On a collision: `state = 'over'` and `game.best = Math.max(game.best, game.score)`.
   Nothing else — the bird and pipes keep the positions they had.

## Done when
`node --test test/phase3.test.js` passes, and phases 1-2 still pass. Then call `stage_done`.
