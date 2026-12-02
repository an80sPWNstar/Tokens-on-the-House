import { test } from 'node:test';
import assert from 'node:assert/strict';
import { circleRectOverlap, bounceOffPaddle, resolveBrickHits, sweptBallStep } from '../src/collide.js';
import { createBall, ballSpeed } from '../src/ball.js';
import { createPaddle } from '../src/paddle.js';
import { createField, brickAt } from '../src/bricks.js';
import {
  BALL_R, BALL_SPEED, BALL_MAX_SPEED, MAX_BOUNCE_RAD, PADDLE_Y, POINTS_PER_ROW,
  BRICK_ROWS, BRICK_COLS,
} from '../src/constants.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-7, `${m}: got ${a}, want ${b}`);
const RECT = { x: 100, y: 100, w: 44, h: 20 };

test('circleRectOverlap returns null when clear of the rect', () => {
  assert.equal(circleRectOverlap(122, 80, BALL_R, RECT), null);
  assert.equal(circleRectOverlap(50, 110, BALL_R, RECT), null);
});

test('circleRectOverlap is strict — exactly touching is not a hit', () => {
  assert.equal(circleRectOverlap(122, 100 - BALL_R, BALL_R, RECT), null);
  assert.ok(circleRectOverlap(122, 100 - BALL_R + 0.001, BALL_R, RECT));
});

test('circleRectOverlap reports depth and the y axis from above', () => {
  const h = circleRectOverlap(122, 95, BALL_R, RECT);
  assert.ok(h, 'should overlap');
  near(h.dx, 0, 'dx');
  near(h.dy, -5, 'dy');
  near(h.overlap, BALL_R - 5, 'overlap');
  assert.equal(h.axis, 'y');
});

test('circleRectOverlap reports the x axis from the side', () => {
  const h = circleRectOverlap(95, 110, BALL_R, RECT);
  near(h.dx, -5, 'dx');
  near(h.dy, 0, 'dy');
  near(h.overlap, BALL_R - 5, 'overlap');
  assert.equal(h.axis, 'x');
});

test('circleRectOverlap treats a dead tie, and fully inside, as the y axis', () => {
  assert.equal(circleRectOverlap(97, 97, BALL_R, RECT).axis, 'y');
  const inside = circleRectOverlap(122, 110, BALL_R, RECT);
  near(inside.dx, 0, 'dx inside');
  near(inside.dy, 0, 'dy inside');
  near(inside.overlap, BALL_R, 'overlap inside');
  assert.equal(inside.axis, 'y');
});

test('a dead-centre paddle hit sends the ball straight up at the same speed', () => {
  const p = createPaddle();
  const b = createBall(p.x + p.w / 2, PADDLE_Y - 2, 0, 300);
  const r = bounceOffPaddle(b, p);
  assert.equal(r, b);
  near(b.vx, 0, 'vx');
  near(b.vy, -300, 'vy');
  near(b.y, PADDLE_Y - BALL_R, 'lifted clear');
});

test('an edge hit leaves at the maximum bounce angle', () => {
  const p = createPaddle();
  const b = createBall(p.x + p.w, 590, 0, 400);
  bounceOffPaddle(b, p);
  near(ballSpeed(b), 400, 'speed preserved');
  near(b.vx, 400 * Math.sin(MAX_BOUNCE_RAD), 'vx at max angle');
  near(b.vy, -400 * Math.abs(Math.cos(MAX_BOUNCE_RAD)), 'vy still up');
});

test('a hit past the paddle edge clamps rather than exceeding the max angle', () => {
  const p = createPaddle();
  const far = createBall(p.x + p.w + 200, 590, 0, 400);
  bounceOffPaddle(far, p);
  const edge = createBall(p.x + p.w, 590, 0, 400);
  bounceOffPaddle(edge, p);
  near(far.vx, edge.vx, 'vx clamped to the edge case');
  near(far.vy, edge.vy, 'vy clamped to the edge case');
});

test('a left-half hit sends the ball left, and always upward', () => {
  const p = createPaddle();
  const b = createBall(p.x + p.w / 4, 590, 0, -100);
  bounceOffPaddle(b, p);
  assert.ok(b.vx < 0, `expected leftward vx, got ${b.vx}`);
  assert.ok(b.vy < 0, `paddle hits must go up, got ${b.vy}`);
  near(ballSpeed(b), 100, 'speed preserved');
});

test('resolveBrickHits returns null when nothing overlaps', () => {
  const f = createField(0);
  const b = createBall(240, 400, 0, -300);
  assert.deepEqual(resolveBrickHits(b, f), { hit: null, destroyed: false, points: 0 });
});

test('resolveBrickHits reflects on y, pushes out, and scores from below', () => {
  const f = createField(0);
  const brick = brickAt(f, 4, BRICK_ROWS - 1); // bottom row: nothing below it
  const b = createBall(brick.x + brick.w / 2, brick.y + brick.h + 5, 0, -300);
  const r = resolveBrickHits(b, f);
  assert.equal(r.hit, brick);
  assert.equal(r.destroyed, true);
  assert.equal(r.points, POINTS_PER_ROW[BRICK_ROWS - 1]);
  near(b.vy, 300, 'vy flipped down');
  near(b.y, brick.y + brick.h + 5 + (BALL_R - 5), 'pushed out along y');
  assert.equal(brick.alive, false);
});

test('resolveBrickHits reflects on x from the side', () => {
  const f = createField(0);
  const brick = brickAt(f, BRICK_COLS - 1, BRICK_ROWS - 1); // outer face, no neighbour
  const b = createBall(brick.x + brick.w + 5, brick.y + brick.h / 2, -300, 0);
  const r = resolveBrickHits(b, f);
  assert.equal(r.hit, brick);
  near(b.vx, 300, 'vx flipped');
  near(b.x, brick.x + brick.w + 5 + (BALL_R - 5), 'pushed out along x');
});

test('resolveBrickHits resolves ONE brick per call, deepest first', () => {
  const f = createField(0);
  const left = brickAt(f, 0, 0);
  const right = brickAt(f, 1, 0);
  // Sits in the gap between two bricks, deeper into the right one.
  const b = createBall(left.x + left.w + 3, left.y + left.h / 2, 300, 0);
  const r = resolveBrickHits(b, f);
  assert.equal(r.hit, right, 'the deeper brick is the one resolved');
  assert.equal(left.alive, true, 'the shallower brick survives this frame');
});

test('resolveBrickHits breaks a depth tie by field order', () => {
  const f = createField(0);
  const left = brickAt(f, 0, 0);
  const right = brickAt(f, 1, 0);
  const midGap = (left.x + left.w + right.x) / 2;
  const b = createBall(midGap, left.y + left.h / 2, 300, 0);
  const r = resolveBrickHits(b, f);
  assert.equal(r.hit, left, 'equal depth resolves the earlier brick in field order');
  assert.equal(right.alive, true);
});

test('resolveBrickHits does not destroy a two-hit brick on the first hit', () => {
  const f = createField(1);
  const brick = brickAt(f, 4, 0); // top row: nothing above it
  const b = createBall(brick.x + brick.w / 2, brick.y - 5, 0, 300);
  const r = resolveBrickHits(b, f);
  assert.equal(r.hit, brick);
  assert.equal(r.destroyed, false);
  assert.equal(r.points, 0);
  assert.equal(brick.alive, true);
  assert.equal(brick.hp, 1);
  near(b.vy, -300, 'vy flipped back up');
});

test('sweptBallStep splits a frame so no sub-step moves more than 4px', () => {
  const slow = sweptBallStep(createBall(0, 0, 0, -BALL_SPEED), 1 / 60);
  const dist = BALL_SPEED / 60;
  const steps = Math.ceil(dist / 4);
  assert.equal(slow.length, steps);
  slow.forEach((s, i) => near(s, 1 / 60 / steps, `sub-step ${i}`));

  const fast = sweptBallStep(createBall(0, 0, 0, -BALL_MAX_SPEED), 1 / 60);
  assert.equal(fast.length, Math.ceil(BALL_MAX_SPEED / 60 / 4));
  near(fast.reduce((a, s) => a + s, 0), 1 / 60, 'sub-steps sum to the frame');
});

test('sweptBallStep always returns at least one sub-step', () => {
  assert.deepEqual(sweptBallStep(createBall(0, 0, 0, 0), 1 / 60), [1 / 60]);
});

test('sweptBallStep honours a custom maxStep', () => {
  const one = sweptBallStep(createBall(0, 0, 0, -100), 0.1, 10);
  assert.equal(one.length, 1);
  const two = sweptBallStep(createBall(0, 0, 0, -100), 0.1, 5);
  assert.equal(two.length, 2);
});
