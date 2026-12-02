# Flappy Bird — Phase 1 of 4: bird physics

You are building a Flappy Bird clone in four phases. This phase is the bird only.

## House rules (all phases)
- Plain ES modules, `import`/`export`. The workspace `package.json` has `"type": "module"`.
- Zero dependencies. Node's standard library and the browser only. No network, no installs.
- `src/constants.js` and `src/rng.js` already exist and are PROTECTED — import from them,
  never redefine their values, never edit them. `test/` is PROTECTED too: you may read and
  run the tests, you may not change them.
- `+y` points DOWN. The world is `WORLD_W` x `WORLD_H` pixels.
- Every function that takes a game object MUTATES it in place and RETURNS the same object.
- Keep the code plain and readable. No classes needed.

## Deliverable
Create `src/bird.js` exporting exactly these four functions.

### `createBird()`
Returns a NEW object `{ x, y, vy }` each call:
- `x` = `BIRD_X`
- `y` = `WORLD_H / 2`
- `vy` = `0`

### `flap(bird)`
Sets `bird.vy = FLAP_VY` (an instant velocity replacement, not an addition).
Returns `bird`.

### `stepBird(bird, dt)`
Semi-implicit Euler, in this exact order:
1. `bird.vy = Math.min(bird.vy + GRAVITY * dt, MAX_FALL_VY)` — gravity first, then the
   downward-speed clamp. There is no upward clamp.
2. `bird.y += bird.vy * dt` — using the velocity from step 1.

Returns `bird`. It does NOT clamp `y`: the bird is allowed to travel past the floor or the
ceiling. Detecting that is `isOutOfBounds`, and reacting to it is phase 3.

Worked example: from a fresh bird, `stepBird(bird, 0.1)` gives `vy = 180` and
`y = 320 + 180 * 0.1 = 338`.

### `isOutOfBounds(bird)`
Returns `true` when the bird's circle has reached or passed either horizontal edge:
`bird.y - BIRD_R <= 0 || bird.y + BIRD_R >= WORLD_H`. Note both comparisons are inclusive.

## Done when
`node --test test/phase1.test.js` passes. Then call `stage_done`.
