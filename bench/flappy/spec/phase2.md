# Flappy Bird — Phase 2 of 4: the pipe field

Phase 1 is done and its tests must keep passing. Do not change `src/bird.js` unless a
phase 1 test breaks.

## Deliverable
Create `src/pipes.js` exporting exactly these four functions. Import the seeded PRNG
`mulberry32` from `./rng.js` and the tuning values from `./constants.js`.

A pipe is a plain object `{ x, gapY, scored }`:
- `x` — the pipe's LEFT edge, in world pixels. Its width is `PIPE_W`.
- `gapY` — the vertical CENTRE of the opening. The opening is `PIPE_GAP` tall, so it spans
  `gapY - PIPE_GAP / 2` to `gapY + PIPE_GAP / 2`.
- `scored` — starts `false`. Phase 3 sets it.

A field is a plain object `{ rng, pipes }` where `rng` is the PRNG function for this run and
`pipes` is an array ordered left to right.

### `gapCenterFromRandom(r)`
Maps a PRNG draw `r` in `[0, 1)` to a legal gap centre, keeping the whole opening at least
`GAP_MARGIN` from the top and bottom of the world:

    GAP_MARGIN + PIPE_GAP / 2 + r * (WORLD_H - 2 * GAP_MARGIN - PIPE_GAP)

So `r = 0` gives `160` and `r = 1` would give `480`.

### `createPipeField(seed)`
Returns `{ rng: mulberry32(seed), pipes: [p0, p1, p2] }` — exactly three pipes:
- `p0.x = WORLD_W`, `p1.x = WORLD_W + PIPE_SPACING`, `p2.x = WORLD_W + 2 * PIPE_SPACING`
- each `gapY = gapCenterFromRandom(rng())`, drawn left to right (p0 gets the first draw)
- each `scored = false`

Same seed must always give the same field.

### `stepPipes(field, dt)`
In this exact order:
1. Scroll: every pipe's `x -= PIPE_SPEED * dt`.
2. Cull: drop every pipe whose RIGHT edge has passed the left world edge, i.e.
   `pipe.x + PIPE_W < 0`. Mutate `field.pipes` — same field object, same array contents
   semantics; the field object identity must not change.
3. Refill: `while` the LAST pipe's `x` is `< WORLD_W`, append a new pipe at
   `lastX + PIPE_SPACING` with `gapY = gapCenterFromRandom(field.rng())` and
   `scored = false`. This keeps spacing exactly `PIPE_SPACING` forever, and draws PRNG
   values in field order.

Returns `field`.

Worked example: a fresh field with `stepPipes(field, 3.0)` scrolls 480px, so the three
pipes land at `x = 0, 220, 440`; nothing culls; the last pipe is at `440 < 480`, so ONE new
pipe is appended at `660` and the loop stops. Four pipes.

### `pipeRects(pipe)`
Returns `[topRect, bottomRect]` in that order, each `{ x, y, w, h }` in world pixels:
- top: `{ x: pipe.x, y: 0, w: PIPE_W, h: pipe.gapY - PIPE_GAP / 2 }`
- bottom: `{ x: pipe.x, y: pipe.gapY + PIPE_GAP / 2, w: PIPE_W,
   h: WORLD_H - (pipe.gapY + PIPE_GAP / 2) }`

## Done when
`node --test test/phase2.test.js` passes, and phase 1 still passes. Then call `stage_done`.
