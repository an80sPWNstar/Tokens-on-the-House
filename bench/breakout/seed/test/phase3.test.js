import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createField, brickAt, liveBricks, hitBrick, fieldCleared } from '../src/bricks.js';
import {
  BRICK_COLS, BRICK_ROWS, BRICK_W, BRICK_H, BRICK_GAP, BRICK_LEFT, BRICK_TOP, POINTS_PER_ROW,
} from '../src/constants.js';

const near = (a, b, m) => assert.ok(Math.abs(a - b) < 1e-9, `${m}: got ${a}, want ${b}`);

test('createField builds a full grid in row-major order', () => {
  const f = createField(0);
  assert.equal(f.level, 0);
  assert.equal(f.bricks.length, BRICK_ROWS * BRICK_COLS);
  f.bricks.forEach((b, i) => {
    assert.equal(b.row, Math.floor(i / BRICK_COLS), `brick ${i} row`);
    assert.equal(b.col, i % BRICK_COLS, `brick ${i} col`);
  });
});

test('brick geometry comes from the constants', () => {
  for (const b of createField(0).bricks) {
    near(b.x, BRICK_LEFT + b.col * (BRICK_W + BRICK_GAP), `col ${b.col} x`);
    near(b.y, BRICK_TOP + b.row * (BRICK_H + BRICK_GAP), `row ${b.row} y`);
    assert.equal(b.w, BRICK_W);
    assert.equal(b.h, BRICK_H);
  }
});

test('level 0 is all one-hit bricks', () => {
  for (const b of createField(0).bricks) {
    assert.equal(b.hp, 1, `row ${b.row} hp`);
    assert.equal(b.alive, true);
  }
});

test('level 1 hardens the top two rows', () => {
  for (const b of createField(1).bricks) {
    assert.equal(b.hp, b.row <= 1 ? 2 : 1, `row ${b.row} hp`);
  }
});

test('level 2 and beyond harden the top three rows', () => {
  for (const level of [2, 3, 7]) {
    for (const b of createField(level).bricks) {
      assert.equal(b.hp, b.row <= 2 ? 2 : 1, `level ${level} row ${b.row} hp`);
    }
  }
});

test('brickAt finds bricks and refuses the outside', () => {
  const f = createField(0);
  const b = brickAt(f, 3, 2);
  assert.equal(b.col, 3);
  assert.equal(b.row, 2);
  assert.equal(brickAt(f, -1, 0), null);
  assert.equal(brickAt(f, 0, -1), null);
  assert.equal(brickAt(f, BRICK_COLS, 0), null);
  assert.equal(brickAt(f, 0, BRICK_ROWS), null);
});

test('hitBrick destroys a one-hit brick and pays its row', () => {
  const f = createField(0);
  const b = brickAt(f, 0, 3);
  assert.deepEqual(hitBrick(f, b), { destroyed: true, points: POINTS_PER_ROW[3] });
  assert.equal(b.hp, 0);
  assert.equal(b.alive, false);
});

test('a two-hit brick takes two hits and pays only on the second', () => {
  const f = createField(1);
  const b = brickAt(f, 5, 0);
  assert.equal(b.hp, 2);
  assert.deepEqual(hitBrick(f, b), { destroyed: false, points: 0 });
  assert.equal(b.alive, true);
  assert.equal(b.hp, 1);
  assert.deepEqual(hitBrick(f, b), { destroyed: true, points: POINTS_PER_ROW[0] });
  assert.equal(b.alive, false);
});

test('hitting a dead brick changes nothing', () => {
  const f = createField(0);
  const b = brickAt(f, 1, 1);
  hitBrick(f, b);
  assert.deepEqual(hitBrick(f, b), { destroyed: false, points: 0 });
  assert.equal(b.hp, 0);
});

test('liveBricks tracks the survivors in field order', () => {
  const f = createField(0);
  assert.equal(liveBricks(f).length, BRICK_ROWS * BRICK_COLS);
  hitBrick(f, brickAt(f, 0, 0));
  hitBrick(f, brickAt(f, 2, 0));
  const live = liveBricks(f);
  assert.equal(live.length, BRICK_ROWS * BRICK_COLS - 2);
  assert.ok(!live.some((b) => b.row === 0 && (b.col === 0 || b.col === 2)));
  const idx = live.map((b) => b.row * BRICK_COLS + b.col);
  assert.deepEqual(idx, [...idx].sort((a, z) => a - z), 'field order preserved');
});

test('fieldCleared only once every brick is gone', () => {
  const f = createField(0);
  assert.equal(fieldCleared(f), false);
  for (const b of [...f.bricks]) hitBrick(f, b);
  assert.equal(fieldCleared(f), true);
});
