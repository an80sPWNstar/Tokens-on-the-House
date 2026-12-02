import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, input, update, circleHitsRect } from '../src/game.js';
import { createPipeField } from '../src/pipes.js';
import {
  WORLD_H, BIRD_X, BIRD_R, FLAP_VY, GRAVITY, PIPE_W, PIPE_GAP, WORLD_W,
} from '../src/constants.js';

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: got ${a}, want ${b}`);
const DT = 1 / 60;

test('createGame starts in ready with a scored-zero field', () => {
  const g = createGame(1);
  assert.equal(g.state, 'ready');
  assert.equal(g.score, 0);
  assert.equal(g.best, 0);
  assert.equal(g.bird.y, WORLD_H / 2);
  assert.equal(g.field.pipes.length, 3);
  near(g.field.pipes[0].x, WORLD_W, 'first pipe x');
});

test('update does nothing while ready', () => {
  const g = createGame(1);
  const y = g.bird.y;
  const x = g.field.pipes[0].x;
  const r = update(g, DT);
  assert.equal(r, g);
  assert.equal(g.bird.y, y);
  assert.equal(g.field.pipes[0].x, x);
  assert.equal(g.state, 'ready');
});

test('input starts the game and flaps', () => {
  const g = createGame(1);
  const r = input(g);
  assert.equal(r, g);
  assert.equal(g.state, 'playing');
  assert.equal(g.bird.vy, FLAP_VY);
});

test('input flaps again while playing', () => {
  const g = createGame(1);
  input(g);
  update(g, DT);
  assert.notEqual(g.bird.vy, FLAP_VY);
  input(g);
  assert.equal(g.bird.vy, FLAP_VY);
  assert.equal(g.state, 'playing');
});

test('update applies gravity and scrolls pipes while playing', () => {
  const g = createGame(1);
  g.state = 'playing';
  const y0 = g.bird.y;
  const x0 = g.field.pipes[0].x;
  update(g, DT);
  near(g.bird.vy, GRAVITY * DT, 'vy');
  assert.ok(g.bird.y > y0, 'bird should fall');
  assert.ok(g.field.pipes[0].x < x0, 'pipes should scroll left');
});

test('a pipe scores once when it clears the bird, never twice', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.field.pipes = [{ x: 52, gapY: WORLD_H / 2, scored: false }];
  update(g, DT);
  assert.equal(g.score, 1);
  assert.equal(g.field.pipes[0].scored, true);
  update(g, DT);
  assert.equal(g.score, 1);
  assert.equal(g.state, 'playing');
});

test('a pipe still overlapping the bird has not scored', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.field.pipes = [{ x: BIRD_X, gapY: WORLD_H / 2, scored: false }];
  update(g, DT);
  assert.equal(g.score, 0);
  assert.equal(g.field.pipes[0].scored, false);
});

test('hitting the floor ends the game and records best', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.score = 3;
  g.bird.y = WORLD_H - BIRD_R - 1;
  g.bird.vy = 200;
  update(g, DT);
  assert.equal(g.state, 'over');
  assert.equal(g.best, 3);
});

test('hitting the ceiling ends the game', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.bird.y = BIRD_R + 1;
  g.bird.vy = -400;
  update(g, DT);
  assert.equal(g.state, 'over');
});

test('flying into a pipe body ends the game', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.bird.y = 100;
  g.bird.vy = 0;
  g.field.pipes = [{ x: BIRD_X - 10, gapY: 320, scored: false }];
  update(g, DT);
  assert.equal(g.state, 'over');
});

test('flying through the gap does not end the game', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.bird.y = 320;
  g.bird.vy = 0;
  g.field.pipes = [{ x: BIRD_X - 10, gapY: 320, scored: false }];
  update(g, DT);
  assert.equal(g.state, 'playing');
});

test('update does nothing once the game is over', () => {
  const g = createGame(1);
  g.state = 'over';
  const y = g.bird.y;
  update(g, DT);
  assert.equal(g.bird.y, y);
  assert.equal(g.state, 'over');
});

test('input after death restarts into ready and keeps best', () => {
  const g = createGame(1);
  g.state = 'over';
  g.score = 5;
  g.best = 5;
  g.bird.y = 600;
  g.bird.vy = 700;
  input(g);
  assert.equal(g.state, 'ready');
  assert.equal(g.score, 0);
  assert.equal(g.best, 5);
  assert.equal(g.bird.y, WORLD_H / 2);
  assert.equal(g.bird.vy, 0);
  assert.equal(g.field.pipes.length, 3);
  near(g.field.pipes[0].x, WORLD_W, 'field reset');
  assert.equal(g.field.pipes[0].scored, false);
  const fresh = createPipeField(1);
  assert.deepEqual(g.field.pipes.map((p) => p.gapY), fresh.pipes.map((p) => p.gapY));
});

test('best survives a worse second run', () => {
  const g = createGame(1);
  g.state = 'playing';
  g.score = 4;
  g.bird.y = WORLD_H - BIRD_R;
  update(g, DT);
  assert.equal(g.best, 4);
  input(g);
  g.state = 'playing';
  g.score = 1;
  g.bird.y = WORLD_H - BIRD_R;
  update(g, DT);
  assert.equal(g.best, 4);
  assert.equal(g.score, 1);
});

test('circleHitsRect is a closest-point test, strict at the boundary', () => {
  const rect = { x: 3, y: 4, w: 10, h: 10 };
  assert.equal(circleHitsRect(0, 0, 5, rect), false);
  assert.equal(circleHitsRect(0, 0, 5.001, rect), true);
  assert.equal(circleHitsRect(8, 9, 1, rect), true);
  assert.equal(circleHitsRect(3 - 2, 9, 1.5, rect), false);
  assert.equal(circleHitsRect(3 - 2, 9, 2.5, rect), true);
  assert.equal(circleHitsRect(100, 100, BIRD_R, { x: 0, y: 0, w: PIPE_W, h: PIPE_GAP }), false);
});
