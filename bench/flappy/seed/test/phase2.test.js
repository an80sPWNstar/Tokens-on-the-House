import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gapCenterFromRandom, createPipeField, stepPipes, pipeRects } from '../src/pipes.js';
import { mulberry32 } from '../src/rng.js';
import {
  WORLD_W, WORLD_H, PIPE_W, PIPE_GAP, PIPE_SPEED, PIPE_SPACING, GAP_MARGIN,
} from '../src/constants.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: got ${a}, want ${b}`);
const span = WORLD_H - 2 * GAP_MARGIN - PIPE_GAP;

test('gapCenterFromRandom maps 0..1 into the legal band', () => {
  near(gapCenterFromRandom(0), GAP_MARGIN + PIPE_GAP / 2, 'r=0');
  near(gapCenterFromRandom(1), GAP_MARGIN + PIPE_GAP / 2 + span, 'r=1');
  near(gapCenterFromRandom(0.5), GAP_MARGIN + PIPE_GAP / 2 + span / 2, 'r=0.5');
});

test('createPipeField lays out three pipes off the right edge', () => {
  const f = createPipeField(1);
  assert.equal(f.pipes.length, 3);
  const rng = mulberry32(1);
  for (let i = 0; i < 3; i++) {
    near(f.pipes[i].x, WORLD_W + i * PIPE_SPACING, `pipe ${i} x`);
    near(f.pipes[i].gapY, gapCenterFromRandom(rng()), `pipe ${i} gapY`);
    assert.equal(f.pipes[i].scored, false, `pipe ${i} scored`);
  }
});

test('the same seed gives the same field, a different seed does not', () => {
  const a = createPipeField(7).pipes.map((p) => p.gapY);
  const b = createPipeField(7).pipes.map((p) => p.gapY);
  const c = createPipeField(8).pipes.map((p) => p.gapY);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('every generated gap sits fully inside the margins', () => {
  for (const seed of [1, 2, 3, 99]) {
    const f = createPipeField(seed);
    for (let i = 0; i < 40; i++) stepPipes(f, 0.5);
    for (const p of f.pipes) {
      assert.ok(p.gapY - PIPE_GAP / 2 >= GAP_MARGIN - 1e-9, `gap top too high: ${p.gapY}`);
      assert.ok(p.gapY + PIPE_GAP / 2 <= WORLD_H - GAP_MARGIN + 1e-9, `gap bottom too low: ${p.gapY}`);
    }
  }
});

test('stepPipes scrolls left and returns the field', () => {
  const f = createPipeField(1);
  const before = f.pipes.map((p) => p.x);
  const r = stepPipes(f, 0.5);
  assert.equal(r, f);
  assert.equal(f.pipes.length, 3);
  f.pipes.forEach((p, i) => near(p.x, before[i] - PIPE_SPEED * 0.5, `pipe ${i} x`));
});

test('stepPipes spawns when the last pipe crosses the right edge', () => {
  const f = createPipeField(1);
  const rng = mulberry32(1);
  rng(); rng(); rng();
  stepPipes(f, 3.0); // 480px: pipes land at 0, 220, 440
  assert.equal(f.pipes.length, 4);
  near(f.pipes[0].x, 0, 'first pipe x');
  near(f.pipes[3].x, 440 + PIPE_SPACING, 'spawned pipe x');
  near(f.pipes[3].gapY, gapCenterFromRandom(rng()), 'spawned pipe gapY');
  assert.equal(f.pipes[3].scored, false);
});

test('stepPipes culls a pipe once it is fully off the left edge', () => {
  const f = createPipeField(1);
  stepPipes(f, 3.5); // 560px: pipes at -80, 140, 360 -> first is gone
  assert.equal(f.pipes.length, 3);
  near(f.pipes[0].x, 140, 'surviving first pipe');
  near(f.pipes[2].x, 580, 'spawned tail pipe');
});

test('stepPipes keeps spacing stable over a long run', () => {
  const f = createPipeField(4);
  for (let i = 0; i < 200; i++) stepPipes(f, 1 / 60);
  for (let i = 1; i < f.pipes.length; i++) {
    near(f.pipes[i].x - f.pipes[i - 1].x, PIPE_SPACING, `gap between pipe ${i - 1} and ${i}`);
  }
  assert.ok(f.pipes.length >= 3, `expected at least 3 live pipes, got ${f.pipes.length}`);
});

test('pipeRects returns top then bottom, spanning to the world edges', () => {
  const [top, bottom] = pipeRects({ x: 100, gapY: 320, scored: false });
  assert.deepEqual(top, { x: 100, y: 0, w: PIPE_W, h: 320 - PIPE_GAP / 2 });
  assert.deepEqual(bottom, {
    x: 100, y: 320 + PIPE_GAP / 2, w: PIPE_W, h: WORLD_H - (320 + PIPE_GAP / 2),
  });
});
