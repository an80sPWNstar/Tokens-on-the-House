import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPaddle, movePaddle, setPaddleCenter, paddleRect } from '../src/paddle.js';
import { WORLD_W, PADDLE_W, PADDLE_H, PADDLE_Y, PADDLE_SPEED } from '../src/constants.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m}: got ${a}, want ${b}`);
const MAX_X = WORLD_W - PADDLE_W;

test('createPaddle is centred and sized from the constants', () => {
  const p = createPaddle();
  near(p.x, (WORLD_W - PADDLE_W) / 2, 'x');
  assert.equal(p.y, PADDLE_Y);
  assert.equal(p.w, PADDLE_W);
  assert.equal(p.h, PADDLE_H);
});

test('createPaddle returns a fresh object each call', () => {
  const a = createPaddle();
  const b = createPaddle();
  assert.notEqual(a, b);
  a.x = 0;
  near(b.x, (WORLD_W - PADDLE_W) / 2, 'second paddle untouched');
});

test('movePaddle moves at PADDLE_SPEED and returns the paddle', () => {
  const p = createPaddle();
  const r = movePaddle(p, 1, 0.1);
  assert.equal(r, p);
  near(p.x, (WORLD_W - PADDLE_W) / 2 + PADDLE_SPEED * 0.1, 'moved right');
  movePaddle(p, -1, 0.1);
  near(p.x, (WORLD_W - PADDLE_W) / 2, 'moved back');
});

test('movePaddle with axis 0 does not move', () => {
  const p = createPaddle();
  const x = p.x;
  movePaddle(p, 0, 0.5);
  near(p.x, x, 'still');
});

test('movePaddle scales with a fractional axis', () => {
  const p = createPaddle();
  const x0 = p.x;
  movePaddle(p, -0.5, 0.2);
  near(p.x, x0 - 0.5 * PADDLE_SPEED * 0.2, 'half speed left');
});

test('movePaddle clamps to the world on both sides', () => {
  const p = createPaddle();
  movePaddle(p, 1, 10);
  near(p.x, MAX_X, 'right edge');
  movePaddle(p, -1, 10);
  near(p.x, 0, 'left edge');
});

test('setPaddleCenter centres on the given x and clamps', () => {
  const p = createPaddle();
  setPaddleCenter(p, 100);
  near(p.x, 100 - PADDLE_W / 2, 'centred');
  setPaddleCenter(p, -500);
  near(p.x, 0, 'clamped left');
  setPaddleCenter(p, 99999);
  near(p.x, MAX_X, 'clamped right');
  assert.equal(setPaddleCenter(p, 240), p, 'returns the paddle');
});

test('paddleRect is a copy, not the paddle itself', () => {
  const p = createPaddle();
  const r = paddleRect(p);
  assert.notEqual(r, p);
  assert.deepEqual(r, { x: p.x, y: p.y, w: p.w, h: p.h });
  r.x = -1;
  assert.notEqual(p.x, -1);
});
