'use strict';

const fs = require('fs');

function flag(args, name) {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return null;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}

/** --think=off|on. Anything else is a typo, and a typo here silently costs a
 *  whole delegation, so it is refused up front. */
function thinkFlag(args) {
  const v = flag(args, 'think');
  if (v === null) return null;
  if (v !== 'off' && v !== 'on') {
    console.error(`[lanllm] --think must be off or on (got "${v}")`);
    process.exit(2);
  }
  return v;
}

/** Repeatable flags: --lens=a --lens=b. */
function multiFlag(args, name) {
  return args.filter((a) => a.startsWith(`--${name}=`)).map((a) => a.slice(name.length + 3));
}

function readStdin() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

/**
 * Prompts come from a file or stdin, never from a shell heredoc. Heredoc JSON
 * mangling is the original bug; --prompt is here for one-liners only.
 */
function resolvePrompt(args) {
  const file = flag(args, 'prompt-file');
  if (file && file !== true) return fs.readFileSync(file, 'utf8');
  const inline = flag(args, 'prompt');
  if (inline && inline !== true) return inline;
  if (!process.stdin.isTTY) return readStdin();
  return null;
}

function fmtTokens(n) {
  if (n == null) return '?';
  return n >= 1000 ? `${Math.round(n / 1024)}k` : String(n);
}

module.exports = { flag, thinkFlag, multiFlag, readStdin, resolvePrompt, fmtTokens };
