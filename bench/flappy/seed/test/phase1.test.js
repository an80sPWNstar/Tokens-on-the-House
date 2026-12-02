import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBird, flap, stepBird, isOutOfBounds } from '../src/bird.js';
import { BIRD_X, WORLD_H, BIRD_R, FLAP_VY, GRAVITY, MAX_FALL_VY } from '../src/constants.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: got ${a}, want ${b}`);

test('createBird starts centred, still, at BIRD_X', () => {
  const b = createBird();
  assert.equal(b.x, BIRD_X);
  assert.equal(b.y, WORLD_H / 2);
  assert.equal(b.vy, 0);
});

test('createBird returns a fresh object each call', () => {
  const a = createBird();
  const b = createBird();
  assert.notEqual(a, b);
  a.y = 1;
  assert.equal(b.y, WORLD_H / 2);
});

test('flap sets vy to FLAP_VY and returns the same bird', () => {
  const b = createBird();
  b.vy = 300;
  const r = flap(b);
  assert.equal(b.vy, FLAP_VY);
  assert.equal(r, b);
});

test('stepBird integrates velocity before position', () => {
  const b = createBird();
  const r = stepBird(b, 0.1);
  near(b.vy, GRAVITY * 0.1, 'vy');
  near(b.y, WORLD_H / 2 + GRAVITY * 0.1 * 0.1, 'y');
  assert.equal(r, b);
});

test('stepBird after a flap', () => {
  const b = createBird();
  flap(b);
  stepBird(b, 1 / 60);
  near(b.vy, FLAP_VY + GRAVITY / 60, 'vy');
  near(b.y, WORLD_H / 2 + (FLAP_VY + GRAVITY / 60) / 60, 'y');
});

test('stepBird clamps downward speed at MAX_FALL_VY', () => {
  const b = createBird();
  b.vy = 890;
  stepBird(b, 0.1);
  near(b.vy, MAX_FALL_VY, 'vy clamped');
  near(b.y, WORLD_H / 2 + MAX_FALL_VY * 0.1, 'y uses clamped vy');
});

test('stepBird does not clamp position', () => {
  const b = createBird();
  b.y = 630;
  b.vy = MAX_FALL_VY;
  stepBird(b, 0.1);
  assert.ok(b.y > WORLD_H, `y should pass the floor freely, got ${b.y}`);
});

test('isOutOfBounds uses the bird radius, inclusive at the edge', () => {
  assert.equal(isOutOfBounds({ x: BIRD_X, y: BIRD_R, vy: 0 }), true);
  assert.equal(isOutOfBounds({ x: BIRD_X, y: BIRD_R + 1, vy: 0 }), false);
  assert.equal(isOutOfBounds({ x: BIRD_X, y: WORLD_H - BIRD_R, vy: 0 }), true);
  assert.equal(isOutOfBounds({ x: BIRD_X, y: WORLD_H - BIRD_R - 1, vy: 0 }), false);
  assert.equal(isOutOfBounds({ x: BIRD_X, y: WORLD_H / 2, vy: 0 }), false);
});
