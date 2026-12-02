#!/usr/bin/env node
'use strict';

/**
 * Install lanllm on this machine: config, skill, agents, and Claude Code hooks.
 *
 *   node install.js --server tesla=http://10.0.0.10:8080   (address is an example)
 *
 * Written in node rather than PowerShell on purpose. node is already a hard
 * requirement (lanllm is node stdlib only), whereas a shell script has to pick
 * a side: Windows PowerShell 5.1 has no `ConvertFrom-Json -AsHashtable`, pwsh 7
 * is not installed everywhere, and bash is not on Windows by default. One node
 * file works on every machine that can run lanllm at all, which is the whole
 * set of machines that matter here.
 *
 * Everything machine-specific is derived from where this file sits, so the repo
 * can live at any path. Re-running is safe: hooks pointing into this repo are
 * rewritten in place rather than appended, and an existing config is left alone
 * unless --force is given.
 *
 * Flags:
 *   --server NAME=URL     repeatable; writes ~/.lanllm/config.json non-interactively
 *   --strictness LEVEL    off | warn | deny  (default warn)
 *   --skip-hooks          leave settings.json alone
 *   --check               report config/skill/hook state and exit; 0 if ready, 1 if not
 *
 * With no --server flags and no existing config, boxes are read from
 * $LANLLM_SERVERS ("name=url,name=url") or from boxes.local.json beside this
 * script. LAN addresses stay out of the tracked tree on purpose.
 *   --force               overwrite an existing config
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { installAgents, checkAgents } = require('./src/install-agents');

const REPO = __dirname;
const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, '.claude');
const SETTINGS = path.join(CLAUDE_DIR, 'settings.json');
const LANLLM_DIR = path.join(HOME, '.lanllm');
const CONFIG = path.join(LANLLM_DIR, 'config.json');
const SKILL_DST = path.join(CLAUDE_DIR, 'skills', 'lanllm');
const CLI = path.join(REPO, 'bin', 'lanllm.js');

function say(msg) { console.log(`  ${msg}`); }
function die(msg) { console.error(`\nlanllm install: ${msg}`); process.exit(1); }

// --- args ----------------------------------------------------------------
const args = process.argv.slice(2);
const servers = [];
let strictness = 'warn';
let skipHooks = false;
let checkOnly = false;
let force = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const valueOf = (flag) => {
    const eq = a.indexOf('=');
    if (a.startsWith(`${flag}=`)) return a.slice(eq + 1);
    const next = args[++i];
    if (next === undefined) die(`${flag} needs a value`);
    return next;
  };
  if (a === '--server' || a.startsWith('--server=')) servers.push(valueOf('--server'));
  else if (a === '--strictness' || a.startsWith('--strictness=')) strictness = valueOf('--strictness');
  else if (a === '--skip-hooks') skipHooks = true;
  else if (a === '--force') force = true;
  else if (a === '--check') checkOnly = true;
  else if (a === '-h' || a === '--help') {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*\*/, ''));
    process.exit(0);
  } else die(`unknown argument: ${a}`);
}

if (!['off', 'warn', 'deny'].includes(strictness)) {
  die(`--strictness must be off, warn or deny (got '${strictness}')`);
}

console.log('\nlanllm install');
say(`repo: ${REPO}`);
say(`node: ${process.version}`);

if (!fs.existsSync(CLI)) die(`not found: ${CLI} — is install.js still in the repo root?`);

// --- --check: report state and exit, touching nothing ----------------------
if (checkOnly) {
  const hasConfig = fs.existsSync(CONFIG);
  let hookCount = 0;
  if (fs.existsSync(SETTINGS)) {
    try {
      const st = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
      for (const groups of Object.values(st.hooks || {})) {
        for (const g of groups || []) {
          hookCount += (g.hooks || []).filter((h) => /lanllm/i.test(h.command || '')).length;
        }
      }
    } catch {
      // An unreadable settings.json is the installer's problem, not --check's.
      hookCount = -1;
    }
  }
  const skillInstalled = fs.existsSync(path.join(SKILL_DST, 'SKILL.md'));
  say(`config: ${hasConfig ? CONFIG : 'MISSING'}`);
  say(`skill:  ${skillInstalled ? SKILL_DST : 'MISSING'}`);
  const agents = checkAgents(REPO, CLAUDE_DIR);
  say(`agents: ${agents.present} of ${agents.total} installed${agents.missing.length ? ' (missing: ' + agents.missing.join(', ') + ')' : ''}`);
  say(`hooks:  ${hookCount < 0 ? 'settings.json unreadable' : `${hookCount} registered`}`);
  const ready = hasConfig && skillInstalled && hookCount > 0 && agents.missing.length === 0;
  say(ready ? 'READY' : 'NOT INSTALLED — run: node install.js');
  process.exit(ready ? 0 : 1);
}

// --- config --------------------------------------------------------------
/**
 * Zero-argument install. Typing two --server flags from memory on every machine
 * is exactly the step that gets skipped, so with no flags we look for the box
 * list in three places, cheapest first:
 *
 *   1. an existing ~/.lanllm/config.json  — re-running install is then a no-op
 *      for config and still refreshes the skill and hooks, which is the common
 *      case on a machine that already works
 *   2. $LANLLM_SERVERS — "tesla=http://host:8080,rtx=http://other:8080"
 *   3. boxes.local.json beside this script — {"servers":{"tesla":"http://..."}}
 *
 * Addresses live in 2 and 3 rather than in the repo on purpose: this tree is
 * published, and a LAN address in a tracked file is what the pre-commit guard
 * exists to stop. boxes.local.json is gitignored.
 */
function serversFromEnv() {
  const raw = (process.env.LANLLM_SERVERS || '').trim();
  if (!raw) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function serversFromLocalFile() {
  const file = path.join(REPO, 'boxes.local.json');
  if (!fs.existsSync(file)) return [];
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    // A malformed local file is a typo to fix, not a reason to install half a
    // setup and let the user discover it at the first delegation.
    die(`boxes.local.json is not valid JSON:
  ${file}
  ${err.message}`);
  }
  const entries = parsed && parsed.servers;
  if (!entries || typeof entries !== 'object') {
    die(`boxes.local.json needs a "servers" object, e.g. {"servers":{"tesla":"http://host:8080"}}`);
  }
  return Object.entries(entries).map(([name, url]) => `${name}=${url}`);
}

if (!servers.length && !fs.existsSync(CONFIG)) {
  const fromEnv = serversFromEnv();
  const fromFile = fromEnv.length ? [] : serversFromLocalFile();
  const found = fromEnv.length ? fromEnv : fromFile;
  if (found.length) {
    servers.push(...found);
    say(`boxes from ${fromEnv.length ? '$LANLLM_SERVERS' : 'boxes.local.json'}: ${found.length} server(s)`);
  }
}

if (servers.length) {
  if (fs.existsSync(CONFIG) && !force) {
    say(`config exists, leaving it alone (--force to overwrite): ${CONFIG}`);
  } else {
    const entries = servers.map((s) => {
      const m = /^([^=]+)=(.+)$/.exec(s);
      if (!m) die(`bad --server '${s}'. Expected NAME=URL, e.g. tesla=http://10.0.0.10:8080`);
      const name = m[1].trim();
      const url = m[2].trim().replace(/\/+$/, '');
      let parsed;
      try { parsed = new URL(url); } catch { die(`unparseable url in --server '${s}'`); }
      return {
        name,
        url,
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 8080,
        backend: null,
        apiKey: null,
        model: null,
        quirks: null,
        enabled: true,
      };
    });
    fs.mkdirSync(LANLLM_DIR, { recursive: true });
    fs.writeFileSync(CONFIG, JSON.stringify({
      servers: entries,
      strictness,
      reporting: 'compact',
      probeTimeoutMs: 4000,
      probeTtlMs: 300000,
      requestTimeoutMs: 2700000,
      maxTokens: 8192,
      allowDiscovery: true,
      discoveryPorts: [8080, 11434, 1234, 8000],
    }, null, 2) + '\n');
    say(`config written: ${CONFIG} (${entries.length} server(s))`);
  }
} else if (fs.existsSync(CONFIG)) {
  say(`config found: ${CONFIG}`);
} else {
  say(`NO CONFIG. Run: node "${CLI}" setup   (or re-run with --server NAME=URL)`);
}

// --- skill ---------------------------------------------------------------
// Copied, not symlinked: a symlink on Windows needs admin or developer mode,
// and an install that demands elevation is an install people skip.
const skillSrc = path.join(REPO, 'skills', 'lanllm');
// A skill dir that is a junction or symlink to the repo's own copy is already
// current, and cpSync onto itself throws "src and dest cannot be the same"
// (hit on rtx 2026-09-25, which aborted the install before the hooks step).
const sameDir = (a, b) => {
  const norm = (p) => (process.platform === 'win32' ? fs.realpathSync(p).toLowerCase() : fs.realpathSync(p));
  try { return norm(a) === norm(b); } catch { return false; }
};
if (fs.existsSync(skillSrc) && sameDir(skillSrc, SKILL_DST)) {
  say(`skill linked to the repo: ${SKILL_DST} (nothing to copy)`);
} else if (fs.existsSync(skillSrc)) {
  fs.mkdirSync(SKILL_DST, { recursive: true });
  fs.cpSync(skillSrc, SKILL_DST, { recursive: true, force: true });
  say(`skill installed: ${SKILL_DST}`);
} else {
  say('WARNING: no skills/lanllm in the repo — skipping skill install');
}

// --- agents --------------------------------------------------------------
installAgents(REPO, CLAUDE_DIR, say);

// --- local hardware -------------------------------------------------------
// Detect what THIS machine is, once, at install time. Local only: nothing is
// read over the network beyond 127.0.0.1. The point is that a machine describes
// its own metal, so the record cannot go stale about somebody else's box.
// The loaded model is deliberately NOT saved -- that is a live fact, probed.
(async () => {
  try {
    const { detectLocalHardware } = require(path.join(REPO, 'src', 'hardware'));
    const hw = await detectLocalHardware({ port: 8080 });
    if (hw.cards.length) {
      say(`local GPUs: ${hw.cards.map((c) => c.name).join(', ')}`);
      for (const line of hw.summary) say(`  ${line}`);
    } else {
      say('no local GPU detected -- this machine is a client');
    }
    if (fs.existsSync(CONFIG)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
      cfg.localHardware = { ...hw, server: undefined };
      fs.writeFileSync(CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
      say('recorded under localHardware in the config');
    }
  } catch (err) {
    // Hardware detection is a nicety. An install that works is worth more than
    // one that refuses because nvidia-smi moved.
    say(`hardware detection skipped: ${err.message}`);
  }
})();

// --- hooks ---------------------------------------------------------------
if (skipHooks) {
  say('hooks skipped (--skip-hooks)');
} else {
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });

  let settings = {};
  if (fs.existsSync(SETTINGS)) {
    const raw = fs.readFileSync(SETTINGS, 'utf8');
    // One backup per machine, not per run: overwriting the only good copy of
    // settings.json is the single unrecoverable thing this script could do,
    // and a second run must not overwrite the backup with already-patched JSON.
    const backup = `${SETTINGS}.bak-lanllm`;
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw);
    try {
      settings = JSON.parse(raw);
    } catch (err) {
      die(`settings.json is not valid JSON, refusing to touch it:\n  ${SETTINGS}\n  ${err.message}`);
    }
  }

  // Both commands are absolute and point into THIS repo. That is exactly why a
  // settings.json cannot be copied between machines, and why install runs per box.
  const asCmd = (p) => `node "${p.split(path.sep).join('/')}"`;
  const probeCmd = asCmd(path.join(REPO, 'hooks', 'session-probe.js'));
  const agentCmd = asCmd(path.join(REPO, 'bin', 'lanllm-hook.js'));

  if (!settings.hooks || typeof settings.hooks !== 'object') settings.hooks = {};

  function setHook(event, matcher, command, timeout) {
    const existing = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    // Drop anything already running out of a lanllm checkout, so a re-run
    // updates the path instead of stacking a second copy of the hook.
    const kept = existing
      .map((group) => {
        const inner = (group.hooks || []).filter((h) => !/lanllm/i.test(h.command || ''));
        return inner.length ? { ...group, hooks: inner } : null;
      })
      .filter(Boolean);
    const entry = { hooks: [{ type: 'command', command, timeout }] };
    if (matcher) entry.matcher = matcher;
    settings.hooks[event] = [...kept, entry];
  }

  setHook('SessionStart', 'startup|resume|clear', probeCmd, 20);
  setHook('PreToolUse', 'Agent|Task', agentCmd, 15);

  fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  say(`hooks registered: ${SETTINGS}`);
  say('  SessionStart -> hooks/session-probe.js');
  say(`  PreToolUse   -> bin/lanllm-hook.js  (strictness: ${strictness})`);
}

// --- prove it ------------------------------------------------------------
console.log('\nprobe:');
const r = spawnSync(process.execPath, [CLI, 'probe'], { stdio: 'inherit' });
if (r.status !== 0) {
  console.log(`\nProbe reported a problem. Config is at ${CONFIG} — check the address and that the box is up.`);
} else {
  console.log('\nDone. Restart Claude Code so the SessionStart hook runs.');
}
