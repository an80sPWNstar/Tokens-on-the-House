# Breakout — Phase 6 of 6: the playable page

Phases 1-5 are done and their tests must keep passing. A human will play this, so it has to
work and look deliberate.

## Deliverable
Create `index.html` at the workspace root — JavaScript inline in a `<script type="module">`
or in one module file it loads.

Hard requirements:
- A `<canvas>` with the literal attributes `width="480"` and `height="640"`.
- The script `import`s from `./src/game.js` and uses `createGame`, `update`, and at least
  one of `serve` / `moveBy` / `moveTo`. ALL game rules stay in phase 1-5 code: the page
  owns drawing and event wiring only.
- Draw with `getContext('2d')`, and draw the score with `fillText`.
- Animate with `requestAnimationFrame` using real elapsed time for `dt` in seconds, CLAMPED
  to at most `1 / 30` per frame.
- Input: a `keydown` listener (Left/Right or A/D steer, Space serves) AND a `mousemove`
  listener that steers with `moveTo`. Space must not scroll the page.
- Assign the live game object to `window.game` so a harness can read its state.

What to draw, at minimum:
- The brick field — only bricks with `alive === true`. A 2-hp brick must look different from
  a 1-hp one.
- The paddle and the ball.
- Score and lives as text, plus state text: a prompt in `ready` / `lifeLost`, a
  "level clear" panel in `levelClear`, and a "game over" panel in `over`.

## Done when
`node --test test/phase6.test.js` passes, and phases 1-5 still pass. Then `stage_done`.
