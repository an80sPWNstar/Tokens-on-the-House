'use strict';

const os = require('os');
const path = require('path');
const readline = require('readline/promises');

const { normalizeServer, saveUserConfig, USER_CONFIG_PATH } = require('./config');
const { probeServer } = require('./probe');
const { tryGet } = require('./http');

/**
 * The setup wizard: servers in, strictness chosen, hook snippet out.
 *
 * Interactive on purpose — this runs once, and every value it writes changes
 * how hard the hook pushes on every future Agent call. The questions carry
 * their own explanations so a stranger can answer them without reading the
 * design doc.
 *
 * Discovery is never silent: it asks before scanning, and every host found
 * must be confirmed individually before it enters config. A network scan a
 * user did not knowingly consent to is how a plugin gets uninstalled.
 */

const HOOK_PATH = path.resolve(__dirname, '..', 'bin', 'lanllm-hook.js');

function hookSnippet() {
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: 'Agent|Task',
            // Quoted: a stranger's install path can contain spaces.
            hooks: [{ type: 'command', command: `node "${HOOK_PATH}"` }],
          },
        ],
      },
    },
    null,
    2
  );
}

/** IPv4 /24 prefixes of this machine's non-internal interfaces. */
function localSubnets() {
  const subnets = new Set();
  for (const addrs of Object.values(os.networkInterfaces() || {})) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      subnets.add(a.address.split('.').slice(0, 3).join('.'));
    }
  }
  return [...subnets];
}

/**
 * Scan one /24 for OpenAI-compatible servers on the given ports.
 * Short timeout, bounded concurrency; a scan is a courtesy knock, not a probe.
 */
async function discoverServers(subnet, { ports, timeoutMs = 300, concurrency = 64, hosts = null } = {}) {
  const targets = [];
  for (const h of hosts || Array.from({ length: 254 }, (_, i) => i + 1)) {
    for (const port of ports) targets.push(`http://${subnet}.${h}:${port}`);
  }

  const found = [];
  let next = 0;
  async function worker() {
    while (next < targets.length) {
      const url = targets[next++];
      const res = await tryGet(`${url}/v1/models`, { timeoutMs });
      if (res && res.json) found.push(url);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, worker));
  return found.sort();
}

/* ------------------------------------------------------------------ *
 * The wizard
 * ------------------------------------------------------------------ */

const STRICTNESS_EXPLANATION = `
  How hard should lanllm push back when a paid subagent is spawned while a
  local box sits idle?

    off   never challenge — lanllm is a CLI only
    warn  let the call through with a visible nudge and a tally entry (default;
          right for a first install)
    deny  block the call until the work is delegated locally or
          "lanllm unfit <reason>" records why it can't be
`;

/**
 * Interactive input uses readline; piped input is read whole and answered
 * from a queue. readline silently DROPS lines that arrive while no question
 * is pending, so a scripted `printf 'a\nb\n' | lanllm setup` loses every
 * answer after the first — found by the phase-2 smoke test. Running out of
 * queued answers aborts the wizard rather than hanging it.
 */
async function makeAsk(input, output) {
  if (input.isTTY) {
    const rl = readline.createInterface({ input, output });
    return {
      ask: async (q, def = '') => (await rl.question(q)).trim() || def,
      close: () => rl.close(),
    };
  }
  const text = await new Promise((resolve) => {
    let buf = '';
    input.setEncoding('utf8');
    input.on('data', (d) => (buf += d));
    input.on('end', () => resolve(buf));
  });
  const lines = text.split(/\r?\n/);
  let i = 0;
  return {
    ask: async (q, def = '') => {
      if (i >= lines.length) {
        throw Object.assign(new Error('input closed before the wizard finished'), { code: 'ABORT_ERR' });
      }
      const a = lines[i++].trim();
      output.write(`${q}${a}\n`);
      return a || def;
    },
    close: () => {},
  };
}

async function runSetup(config, { input = process.stdin, output = process.stderr } = {}) {
  const { ask, close } = await makeAsk(input, output);
  const say = (s) => output.write(s + '\n');

  try {
    say('\nlanllm setup — answers are written to ' + USER_CONFIG_PATH + '\n');

    // --- servers -----------------------------------------------------
    if (config.servers.length) {
      say('Configured servers:');
      for (const s of config.servers) say(`  ${s.name}  ${s.url}`);
    } else {
      say('No servers configured yet.');
    }

    for (;;) {
      const spec = await ask('\nAdd a server (host[:port]), or Enter to continue: ');
      if (!spec) break;
      const [host, port] = spec.split(':');
      const name = await ask(`  name for it [${host}]: `, host);
      let entry;
      try {
        entry = normalizeServer({ host, port: port ? Number(port) : 8080, name }, config.servers.length, 'setup');
      } catch (err) {
        say(`  ${err.message}`);
        continue;
      }
      if (config.servers.some((s) => s.url === entry.url)) {
        say(`  ${entry.url} is already configured.`);
        continue;
      }
      say(`  probing ${entry.url} ...`);
      const p = await probeServer(entry, { timeoutMs: config.probeTimeoutMs });
      if (p.alive) {
        say(`  UP — ${p.backend}, ${p.caps.model || 'unknown model'}, ${p.caps.contextPerRequest || '?'} ctx/request`);
      } else {
        say(`  DOWN — ${p.error}${p.hint ? ` (${p.hint})` : ''}`);
        const keep = await ask('  keep it anyway? [y/N]: ', 'n');
        if (!/^y/i.test(keep)) continue;
      }
      config.servers.push(entry);
      say(`  added ${entry.name}.`);
    }

    // --- discovery ---------------------------------------------------
    if (config.allowDiscovery !== false) {
      const subnets = localSubnets();
      if (subnets.length) {
        const consent = await ask(
          `\nScan the local network for LLM servers? This knocks on ports ` +
            `${config.discoveryPorts.join('/')} across ${subnets.join('.*, ')}.* [y/N]: `,
          'n'
        );
        if (/^y/i.test(consent)) {
          for (const subnet of subnets) {
            say(`  scanning ${subnet}.* ...`);
            const hits = await discoverServers(subnet, { ports: config.discoveryPorts });
            for (const url of hits) {
              if (config.servers.some((s) => s.url === url)) continue;
              const add = await ask(`  found ${url} — add it? [y/N]: `, 'n');
              if (!/^y/i.test(add)) continue;
              const name = await ask(`    name for it [${new URL(url).hostname}]: `, new URL(url).hostname);
              config.servers.push(normalizeServer({ url, name }, config.servers.length, 'discovery'));
              say(`    added ${name}.`);
            }
            if (!hits.length) say('  nothing answered.');
          }
        }
      }
    }

    // --- strictness & reporting --------------------------------------
    say(STRICTNESS_EXPLANATION);
    for (;;) {
      const s = (await ask(`strictness [${config.strictness}]: `, config.strictness)).toLowerCase();
      if (['off', 'warn', 'deny'].includes(s)) {
        config.strictness = s;
        break;
      }
      say('  off, warn or deny.');
    }

    const r = (await ask(`\nreporting, compact or verbose [${config.reporting}]: `, config.reporting)).toLowerCase();
    if (['compact', 'verbose'].includes(r)) config.reporting = r;

    // --- save & hook snippet ------------------------------------------
    const saved = saveUserConfig(config);
    say(`\nSaved ${saved}`);

    if (config.strictness === 'off') {
      say('\nStrictness is off, so no hook is needed. Re-run setup to change that.');
    } else {
      say(
        '\nTo activate the hook, merge this into your Claude Code settings.json\n' +
          '(user: ~/.claude/settings.json, or per-project .claude/settings.json):\n'
      );
      say(hookSnippet());
      say(
        '\nThe hook fails open: any error in it allows the call. Verify it with:\n' +
          `  echo '{"tool_name":"Agent","tool_input":{"prompt":"test"}}' | node "${HOOK_PATH}"`
      );
    }
    say('');
  } finally {
    close();
  }
  return config;
}

module.exports = { runSetup, makeAsk, discoverServers, localSubnets, hookSnippet, HOOK_PATH };
