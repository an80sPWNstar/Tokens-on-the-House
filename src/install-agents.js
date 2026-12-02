'use strict';
const fs = require('fs');
const path = require('path');

/** Basenames ending in .md directly inside dir, sorted; [] when dir is missing. */
function listAgentFiles(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
}

/** True when a and b resolve (fs.realpathSync) to the same directory; lower-case the
 *  comparison on win32; false on any error (either path missing). */
function sameDir(a, b) {
  const norm = (p) => (process.platform === 'win32' ? fs.realpathSync(p).toLowerCase() : fs.realpathSync(p));
  try { return norm(a) === norm(b); } catch { return false; }
}

/**
 * Copy every .md in <repoDir>/agents into <claudeDir>/agents, overwriting.
 * say(msg) receives one human line. Never delete or modify files in the
 * destination that are not in the source (the user keeps their own agents there).
 * Returns { copied, total, linked }.
 *  - source missing: say('WARNING: no agents/ in the repo - skipping agents install');
 *    return { copied: 0, total: 0, linked: false }
 *  - sameDir(src, dst): say(`agents linked to the repo: ${dst} (nothing to copy)`);
 *    return { copied: 0, total: n, linked: true }
 *  - otherwise mkdirSync(dst, { recursive: true }), copyFileSync each file,
 *    say(`agents installed: ${n} -> ${dst}`); return { copied: n, total: n, linked: false }
 */
function installAgents(repoDir, claudeDir, say) {
  const src = path.join(repoDir, 'agents');
  const dst = path.join(claudeDir, 'agents');
  if (!fs.existsSync(src)) {
    say('WARNING: no agents/ in the repo - skipping agents install');
    return { copied: 0, total: 0, linked: false };
  }
  const files = listAgentFiles(src);
  if (sameDir(src, dst)) {
    say(`agents linked to the repo: ${dst} (nothing to copy)`);
    return { copied: 0, total: files.length, linked: true };
  }
  fs.mkdirSync(dst, { recursive: true });
  for (const name of files) {
    fs.copyFileSync(path.join(src, name), path.join(dst, name));
  }
  say(`agents installed: ${files.length} -> ${dst}`);
  return { copied: files.length, total: files.length, linked: false };
}

/**
 * Compare without writing. Returns { present, total, missing } where present counts
 * repo agent files that exist in <claudeDir>/agents with byte-identical content and
 * missing lists (sorted) the basenames that are absent or differ. total 0 gives
 * { present: 0, total: 0, missing: [] }.
 */
function checkAgents(repoDir, claudeDir) {
  const src = path.join(repoDir, 'agents');
  const dst = path.join(claudeDir, 'agents');
  const files = listAgentFiles(src);
  const missing = [];
  for (const name of files) {
    let same = false;
    try {
      const a = fs.readFileSync(path.join(src, name));
      const b = fs.readFileSync(path.join(dst, name));
      same = a.equals(b);
    } catch {
      same = false;
    }
    if (!same) missing.push(name);
  }
  return { present: files.length - missing.length, total: files.length, missing: missing.sort() };
}

module.exports = { listAgentFiles, sameDir, installAgents, checkAgents };
