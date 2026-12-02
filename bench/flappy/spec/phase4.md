# Flappy Bird — Phase 4 of 4: the playable page

Phases 1-3 are done and their tests must keep passing. This phase makes the game playable in
a browser. A human will open it and play it, so it has to actually work and look deliberate.

## Deliverable
Create `index.html` at the workspace root. It may keep its JavaScript inline in a
`<script type="module">`, or in one module file it loads with
`<script type="module" src="./src/main.js">` — either is fine.

Hard requirements:
- A `<canvas>` with the literal attributes `width="480"` and `height="640"`.
- The script `import`s from `./src/game.js` and uses `createGame`, `update` and `input`.
  ALL game rules stay in phase 1-3 code. The page owns drawing and event wiring only —
  it must not do its own gravity, collision or scoring.
- Draw with a `getContext('2d')` context, and draw the score with `fillText`.
- Animate with `requestAnimationFrame`, using real elapsed time for `dt` (seconds), CLAMPED
  to at most `1 / 30` per frame so an alt-tab does not teleport the bird through a pipe.
- Input: a `keydown` listener (Space and ArrowUp both flap) AND one pointer listener
  (`mousedown`, `pointerdown`, `click` or `touchstart`). Both call `input(game)`.
  Space must not scroll the page.
- Assign the live game object to `window.game` so a test harness can read its state.

What to draw, at minimum:
- A sky background, and the two rectangles of every live pipe (use `pipeRects`, or the same
  geometry) in a contrasting colour.
- The bird as a circle or a small rounded body at (`bird.x`, `bird.y`), radius `BIRD_R`.
  A small rotation with velocity is a nice touch, not required.
- The current score, large, near the top. The best score somewhere too.
- State text: a "click or press space to start" prompt while `ready`, and a
  "game over — press space to retry" panel while `over`.

## Done when
`node --test test/phase4.test.js` passes, and phases 1-3 still pass. Then call `stage_done`.
