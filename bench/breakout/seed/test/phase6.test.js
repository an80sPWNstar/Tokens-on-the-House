import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'index.html');

function html() {
  assert.ok(fs.existsSync(htmlPath), 'index.html must exist at the workspace root');
  return fs.readFileSync(htmlPath, 'utf8');
}

/** Every line of JS the page actually loads: inline modules plus local scripts. */
function moduleCode() {
  const h = html();
  const parts = [];
  for (const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const src = (m[1] || '').match(/src\s*=\s*["']([^"']+)["']/i);
    if (src) {
      const p = path.join(root, src[1].replace(/^\.?\//, ''));
      if (fs.existsSync(p)) parts.push(fs.readFileSync(p, 'utf8'));
    } else {
      parts.push(m[2] || '');
    }
  }
  assert.ok(parts.join('').trim().length > 0, 'the page must load some JavaScript');
  return parts.join('\n;\n');
}

test('index.html has a 480x640 canvas', () => {
  const tag = html().match(/<canvas\b[^>]*>/i);
  assert.ok(tag, 'no <canvas> element found');
  assert.match(tag[0], /width\s*=\s*["']?480\b/, 'canvas width must be 480');
  assert.match(tag[0], /height\s*=\s*["']?640\b/, 'canvas height must be 640');
});

test('the page loads its script as an ES module', () => {
  assert.match(html(), /<script[^>]*type\s*=\s*["']module["']/i, 'need <script type="module">');
});

test('the page drives the phase 5 game module instead of its own rules', () => {
  const js = moduleCode();
  assert.match(js, /from\s+["'][^"']*src\/game\.js["']/, 'must import ./src/game.js');
  assert.match(js, /\bcreateGame\s*\(/, 'must call createGame');
  assert.match(js, /\bupdate\s*\(/, 'must call update');
  assert.match(js, /\b(serve|moveBy|moveTo)\s*\(/, 'must call at least one of serve/moveBy/moveTo');
});

test('the page animates and takes both kinds of input', () => {
  const js = moduleCode();
  assert.match(js, /requestAnimationFrame/, 'must drive frames with requestAnimationFrame');
  assert.match(js, /addEventListener\s*\(\s*["']keydown["']/, 'must listen for keydown');
  assert.match(js, /addEventListener\s*\(\s*["']mousemove["']/, 'must steer with mousemove');
});

test('the page draws bricks, text and the ball with a 2d context', () => {
  const js = moduleCode();
  assert.match(js, /getContext\s*\(\s*["']2d["']\s*\)/, 'must get a 2d context');
  assert.match(js, /\bfillRect\s*\(/, 'must draw rectangles for bricks and paddle');
  assert.match(js, /\bfillText\s*\(/, 'must draw the score as text');
  assert.match(js, /\balive\b/, 'must consult brick.alive so dead bricks are not drawn');
  assert.match(js, /\bhp\b/, 'must distinguish a 2-hp brick from a 1-hp one');
});

test('the page exposes the live game object as window.game', () => {
  assert.match(moduleCode(), /window\s*\.\s*game\s*=/, 'must assign window.game = <the game object>');
});

test('the page JavaScript parses', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'breakout-p6-')), 'page.mjs');
  fs.writeFileSync(tmp, moduleCode(), 'utf8');
  const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
  assert.equal(r.status, 0, `syntax error in the page script:\n${(r.stderr || '').slice(0, 800)}`);
});
