import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBall, launchBall, ballSpeed, setBallSpeed, stepBall, ballBelowFloor } from '../src/ball.js';
import { WORLD_W, WORLD_H, BALL_R, BALL_SPEED, BALL_MAX_SPEED } from '../src/constants.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-7, `${m}: got ${a}, want ${b}`);

test('createBall takes position and optional velocity', () => {
  assert.deepEqual(createBall(10, 20), { x: 10, y: 20, vx: 0, vy: 0 });
  assert.deepEqual(createBall(1, 2, 3, 4), { x: 1, y: 2, vx: 3, vy: 4 });
});

test('launchBall measures the angle from straight up, positive to the right', () => {
  const up = launchBall(createBall(0, 0), 0);
  near(up.vx, 0, 'straight up vx');
  near(up.vy, -BALL_SPEED, 'straight up vy');

  const right = launchBall(createBall(0, 0), Math.PI / 2);
  near(right.vx, BALL_SPEED, 'right vx');
  near(right.vy, 0, 'right vy');

  const left = launchBall(createBall(0, 0), -Math.PI / 4);
  near(left.vx, -BALL_SPEED * Math.SQRT1_2, 'left vx');
  near(left.vy, -BALL_SPEED * Math.SQRT1_2, 'left vy');
});

test('ballSpeed is the velocity magnitude', () => {
  near(ballSpeed({ x: 0, y: 0, vx: 3, vy: 4 }), 5, 'speed');
  near(ballSpeed(launchBall(createBall(0, 0), 0.3)), BALL_SPEED, 'launch speed');
});

test('setBallSpeed keeps direction and clamps at BALL_MAX_SPEED', () => {
  const b = createBall(0, 0, 3, 4);
  setBallSpeed(b, 10);
  near(b.vx, 6, 'vx scaled');
  near(b.vy, 8, 'vy scaled');
  setBallSpeed(b, BALL_MAX_SPEED + 500);
  near(ballSpeed(b), BALL_MAX_SPEED, 'clamped');
});

test('setBallSpeed leaves a motionless ball alone', () => {
  const b = createBall(5, 5, 0, 0);
  setBallSpeed(b, 400);
  assert.equal(b.vx, 0);
  assert.equal(b.vy, 0);
});

test('stepBall integrates position and returns the ball', () => {
  const b = createBall(100, 100, 50, -50);
  const r = stepBall(b, 0.1);
  assert.equal(r, b);
  near(b.x, 105, 'x');
  near(b.y, 95, 'y');
});

test('stepBall reflects off the left wall and lands tangent', () => {
  const b = createBall(10, 300, -200, 0);
  stepBall(b, 0.1);
  near(b.x, BALL_R, 'x corrected to tangent');
  near(b.vx, 200, 'vx now rightward');
});

test('stepBall reflects off the right wall', () => {
  const b = createBall(WORLD_W - 10, 300, 200, 0);
  stepBall(b, 0.1);
  near(b.x, WORLD_W - BALL_R, 'x corrected');
  near(b.vx, -200, 'vx now leftward');
});

test('stepBall reflects off the top wall', () => {
  const b = createBall(200, 10, 0, -200);
  stepBall(b, 0.1);
  near(b.y, BALL_R, 'y corrected');
  near(b.vy, 200, 'vy now downward');
});

test('a ball inside a wall but already moving away is not reflected back in', () => {
  const b = createBall(3, 300, 100, 0);
  stepBall(b, 0.001);
  near(b.x, BALL_R, 'pushed out to tangent');
  near(b.vx, 100, 'still moving right, not flipped back into the wall');
});

test('the bottom is not a wall', () => {
  const b = createBall(200, WORLD_H - 5, 0, 300);
  stepBall(b, 0.1);
  assert.ok(b.y > WORLD_H, `ball should pass the floor, got ${b.y}`);
  near(b.vy, 300, 'vy unchanged');
});

test('ballBelowFloor is true only once the ball is fully past the bottom', () => {
  assert.equal(ballBelowFloor({ x: 0, y: WORLD_H, vx: 0, vy: 0 }), false);
  assert.equal(ballBelowFloor({ x: 0, y: WORLD_H + BALL_R, vx: 0, vy: 0 }), false);
  assert.equal(ballBelowFloor({ x: 0, y: WORLD_H + BALL_R + 1, vx: 0, vy: 0 }), true);
});
