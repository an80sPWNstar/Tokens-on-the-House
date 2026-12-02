import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, serve, moveBy, moveTo, update, nextLevel } from '../src/game.js';
import { ballSpeed } from '../src/ball.js';
import { brickAt, liveBricks, hitBrick, fieldCleared } from '../src/bricks.js';
import {
  WORLD_H, BALL_R, BALL_SPEED, PADDLE_Y, PADDLE_W, LIVES, SPEED_PER_BRICK, POINTS_PER_ROW,
  BRICK_ROWS, BRICK_COLS,
} from '../src/constants.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-6, `${m}: got ${a}, want ${b}`);
const DT = 1 / 60;

test('createGame parks the ball on the paddle', () => {
  const g = createGame();
  assert.equal(g.state, 'ready');
  assert.equal(g.score, 0);
  assert.equal(g.lives, LIVES);
  assert.equal(g.level, 0);
  assert.equal(g.cleared, 0);
  near(g.ball.x, g.paddle.x + g.paddle.w / 2, 'ball centred on paddle');
  near(g.ball.y, PADDLE_Y - BALL_R, 'ball resting on paddle');
  assert.equal(g.ball.vx, 0);
  assert.equal(g.ball.vy, 0);
  assert.equal(g.field.bricks.length, BRICK_ROWS * BRICK_COLS);
});

test('createGame takes a level and builds the matching field', () => {
  const g = createGame(1);
  assert.equal(g.level, 1);
  assert.equal(brickAt(g.field, 0, 0).hp, 2);
  assert.equal(brickAt(g.field, 0, 5).hp, 1);
});

test('serve launches the ball and starts play', () => {
  const g = createGame();
  const r = serve(g, 0);
  assert.equal(r, g);
  assert.equal(g.state, 'playing');
  near(g.ball.vy, -BALL_SPEED, 'launched upward');
  near(g.ball.vx, 0, 'straight up');
});

test('serve does nothing while already playing', () => {
  const g = createGame();
  serve(g, 0);
  const vy = g.ball.vy;
  serve(g, Math.PI / 3);
  near(g.ball.vy, vy, 'velocity untouched by a second serve');
});

test('a parked ball rides the paddle, a live ball does not', () => {
  const g = createGame();
  moveBy(g, 1, 0.1);
  near(g.ball.x, g.paddle.x + g.paddle.w / 2, 'parked ball follows');
  near(g.ball.y, PADDLE_Y - BALL_R, 'and stays on the paddle');

  serve(g, 0);
  const bx = g.ball.x;
  moveBy(g, -1, 0.1);
  near(g.ball.x, bx, 'live ball is independent of the paddle');
});

test('moveTo steers the paddle and carries a parked ball', () => {
  const g = createGame();
  moveTo(g, 100);
  near(g.paddle.x, 100 - PADDLE_W / 2, 'paddle centred');
  near(g.ball.x, g.paddle.x + g.paddle.w / 2, 'ball carried');
});

test('update does nothing outside playing', () => {
  const g = createGame();
  const snap = JSON.stringify(g.ball);
  update(g, DT);
  assert.equal(JSON.stringify(g.ball), snap);
  assert.equal(g.state, 'ready');
});

test('update moves a served ball', () => {
  const g = createGame();
  serve(g, 0);
  const y0 = g.ball.y;
  update(g, DT);
  assert.ok(g.ball.y < y0, 'ball should climb');
});

test('destroying a brick scores it and speeds the ball up', () => {
  const g = createGame();
  serve(g, 0);
  const brick = brickAt(g.field, 4, 5);
  g.ball.x = brick.x + brick.w / 2;
  g.ball.y = brick.y + brick.h + BALL_R - 1;
  g.ball.vx = 0;
  g.ball.vy = -BALL_SPEED;
  const before = ballSpeed(g.ball);
  update(g, 1 / 600);
  assert.equal(g.score, POINTS_PER_ROW[5], 'row 5 points');
  assert.equal(brick.alive, false);
  near(ballSpeed(g.ball), before + SPEED_PER_BRICK, 'ball sped up');
  assert.ok(g.ball.vy > 0, 'ball deflected downward');
});

test('the paddle only bounces a ball that is coming down', () => {
  const g = createGame();
  serve(g, 0);
  g.ball.x = g.paddle.x + g.paddle.w / 2;
  g.ball.y = PADDLE_Y - BALL_R + 2;
  g.ball.vy = -300;
  g.ball.vx = 0;
  update(g, 1 / 600);
  assert.ok(g.ball.vy < 0, 'a ball already moving up is not re-bounced');
});

test('a ball coming down onto the paddle bounces up', () => {
  const g = createGame();
  serve(g, 0);
  g.ball.x = g.paddle.x + g.paddle.w / 2;
  g.ball.y = PADDLE_Y - BALL_R + 2;
  g.ball.vy = 300;
  g.ball.vx = 0;
  update(g, 1 / 600);
  assert.ok(g.ball.vy < 0, `expected an upward bounce, got vy ${g.ball.vy}`);
  assert.equal(g.state, 'playing');
});

test('losing the ball costs a life and re-parks it', () => {
  const g = createGame();
  serve(g, 0);
  g.ball.x = 240;
  g.ball.y = WORLD_H + BALL_R + 5;
  g.ball.vy = 300;
  update(g, DT);
  assert.equal(g.lives, LIVES - 1);
  assert.equal(g.state, 'lifeLost');
  near(g.ball.y, PADDLE_Y - BALL_R, 'ball parked again');
  near(g.ball.x, g.paddle.x + g.paddle.w / 2, 'parked on the paddle');
  assert.equal(g.ball.vy, 0);
});

test('serve works again after a lost life', () => {
  const g = createGame();
  serve(g, 0);
  g.ball.y = WORLD_H + BALL_R + 5;
  g.ball.vy = 300;
  update(g, DT);
  assert.equal(g.state, 'lifeLost');
  serve(g, 0);
  assert.equal(g.state, 'playing');
  near(g.ball.vy, -BALL_SPEED, 'served again');
});

test('the last life ends the game', () => {
  const g = createGame();
  g.lives = 1;
  serve(g, 0);
  g.ball.y = WORLD_H + BALL_R + 5;
  g.ball.vy = 300;
  update(g, DT);
  assert.equal(g.lives, 0);
  assert.equal(g.state, 'over');
  const snap = JSON.stringify(g.ball);
  update(g, DT);
  assert.equal(JSON.stringify(g.ball), snap, 'a finished game is frozen');
});

test('clearing the field sets levelClear and counts it', () => {
  const g = createGame();
  serve(g, 0);
  const last = brickAt(g.field, 9, 5);
  for (const b of g.field.bricks) if (b !== last) hitBrick(g.field, b);
  assert.equal(liveBricks(g.field).length, 1);
  g.ball.x = last.x + last.w / 2;
  g.ball.y = last.y + last.h + BALL_R - 1;
  g.ball.vx = 0;
  g.ball.vy = -BALL_SPEED;
  update(g, 1 / 600);
  assert.equal(fieldCleared(g.field), true);
  assert.equal(g.state, 'levelClear');
  assert.equal(g.cleared, 1);
});

test('nextLevel advances the field and keeps score and lives', () => {
  const g = createGame();
  g.score = 500;
  g.lives = 2;
  g.state = 'levelClear';
  nextLevel(g);
  assert.equal(g.level, 1);
  assert.equal(g.state, 'ready');
  assert.equal(g.score, 500);
  assert.equal(g.lives, 2);
  assert.equal(liveBricks(g.field).length, BRICK_ROWS * BRICK_COLS);
  assert.equal(brickAt(g.field, 0, 0).hp, 2, 'level 1 hardens the top rows');
  near(g.ball.y, PADDLE_Y - BALL_R, 'ball parked for the new level');
});

test('nextLevel does nothing unless the level is clear', () => {
  const g = createGame();
  nextLevel(g);
  assert.equal(g.level, 0);
  assert.equal(g.state, 'ready');
});
