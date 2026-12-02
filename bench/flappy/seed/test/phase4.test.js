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

/** Every line of JS the page actually loads: inline module scripts plus any
 *  local script files it references. */
function moduleCode() {
  const h = html();
  const parts = [];
  for (const m of h.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] || '';
    const srcMatch = attrs.match(/src\s*=\s*["']([^"']+)["']/i);
    if (srcMatch) {
      const p = path.join(root, srcMatch[1].replace(/^\.?\//, ''));
      if (fs.existsSync(p)) parts.push(fs.readFileSync(p, 'utf8'));
    } else {
      parts.push(m[2] || '');
    }
  }
  assert.ok(parts.join('').trim().length > 0, 'the page must load some JavaScript');
  return parts.join('\n;\n');
}

test('index.html has a 480x640 canvas', () => {
  const h = html();
  const tag = h.match(/<canvas\b[^>]*>/i);
  assert.ok(tag, 'no <canvas> element found');
  assert.match(tag[0], /width\s*=\s*["']?480\b/, 'canvas width must be 480');
  assert.match(tag[0], /height\s*=\s*["']?640\b/, 'canvas height must be 640');
});

test('the page loads its script as an ES module', () => {
  assert.match(html(), /<script[^>]*type\s*=\s*["']module["']/i, 'need <script type="module">');
});

test('the page drives the phase 3 game module instead of its own physics', () => {
  const js = moduleCode();
  assert.match(js, /from\s+["'][^"']*src\/game\.js["']/, 'must import ./src/game.js');
  assert.match(js, /\bcreateGame\s*\(/, 'must call createGame');
  assert.match(js, /\bupdate\s*\(/, 'must call update');
  assert.match(js, /\binput\s*\(/, 'must call input');
});

test('the page animates and takes input', () => {
  const js = moduleCode();
  assert.match(js, /requestAnimationFrame/, 'must drive frames with requestAnimationFrame');
  assert.match(js, /addEventListener\s*\(\s*["']keydown["']/, 'must listen for keydown');
  assert.match(
    js,
    /addEventListener\s*\(\s*["'](mousedown|click|pointerdown|touchstart)["']/,
    'must accept a pointer/touch input too'
  );
});

test('the page draws with a 2d canvas context', () => {
  const js = moduleCode();
  assert.match(js, /getContext\s*\(\s*["']2d["']\s*\)/, 'must get a 2d context');
  assert.match(js, /\bfillRect\s*\(|\bfill\s*\(|\barc\s*\(/, 'must actually draw something');
  assert.match(js, /\bfillText\s*\(/, 'must draw the score as text');
});

test('the page exposes the live game object as window.game for the harness', () => {
  assert.match(moduleCode(), /window\s*\.\s*game\s*=/, 'must assign window.game = <the game object>');
});

test('the page JavaScript parses', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'flappy-p4-')), 'page.mjs');
  fs.writeFileSync(tmp, moduleCode(), 'utf8');
  const r = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
  assert.equal(r.status, 0, `syntax error in the page script:\n${(r.stderr || '').slice(0, 800)}`);
});
