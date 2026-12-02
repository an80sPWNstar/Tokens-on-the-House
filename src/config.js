'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const USER_CONFIG_DIR = path.join(os.homedir(), '.lanllm');
const USER_CONFIG_PATH = path.join(USER_CONFIG_DIR, 'config.json');
const PROJECT_CONFIG_NAME = '.lanllm.json';

const DEFAULTS = {
  servers: [],
  // off | warn | deny — how hard the hook pushes back on paid subagents
  strictness: 'warn',
  // compact | verbose
  reporting: 'compact',
  // milliseconds; a probe is a cheap GET, not a generation
  probeTimeoutMs: 4000,
  // how long a probe result stays trustworthy within a session
  probeTtlMs: 5 * 60 * 1000,
  // generation, not probing. Prefill alone runs to minutes on a big prompt,
  // which is why every delegation is a background job.
  requestTimeoutMs: 20 * 60 * 1000,
  // code | prose — used when the caller does not declare one. Code-safe by
  // default: a corrupted literal is worse than slightly repetitive prose.
  profile: 'code',
  // per-model quirk overrides, keyed by regex, merged over the shipped table
  quirks: {},
  // backstop against temp-0 repetition loops; deliberately high so it never
  // truncates real work. Hitting it means inspect the request, not raise it.
  maxTokens: 8192,
  // discovery is never implicit — this only gates whether `setup` may offer it
  allowDiscovery: true,
  discoveryPorts: [8080, 11434, 1234, 8000],
  // inclusive port range probed on every configured host, so a second model
  // on the same box (e.g. :8081) is found without a config entry; false disables
  scanPorts: [8080, 8090],
};

class ConfigError extends Error {}

function readJsonIfPresent(file) {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    // A malformed config must never be silently ignored — that turns into
    // "why is it using the wrong box" an hour later.
    throw new ConfigError(`${file} is not valid JSON: ${err.message}`);
  }
}

function normalizeServer(entry, index, source) {
  const where = `${source} servers[${index}]`;
  if (!entry || typeof entry !== 'object') {
    throw new ConfigError(`${where} must be an object`);
  }

  let { url, host, port } = entry;
  if (!url) {
    if (!host) throw new ConfigError(`${where} needs either "url" or "host"`);
    const scheme = entry.scheme || 'http';
    url = `${scheme}://${host}:${port || 8080}`;
  }
  url = String(url).replace(/\/+$/, '');

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ConfigError(`${where} has an unparseable url: ${url}`);
  }

  return {
    name: entry.name || parsed.hostname,
    url,
    host: parsed.hostname,
    port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
    // Optional. Skips detection entirely — LM Studio and vLLM are not always
    // distinguishable by probing, so declaring must always be possible.
    backend: entry.backend || null,
    apiKey: entry.apiKey || null,
    // Optional per-server model override for servers hosting several.
    model: entry.model || null,
    // Per-model quirk overrides take precedence over the shipped table.
    quirks: entry.quirks || null,
    enabled: entry.enabled !== false,
  };
}

function mergeConfig(base, override, source) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override || {})) {
    if (value === undefined) continue;
    if (!(key in DEFAULTS)) {
      // Unknown keys are kept rather than dropped, so a typo is visible in
      // `lanllm config` output instead of vanishing.
      out[key] = value;
      continue;
    }
    out[key] = value;
  }
  if (override && Array.isArray(override.servers)) {
    out.servers = override.servers.map((s, i) => normalizeServer(s, i, source));
  }
  return out;
}

/**
 * Load config: defaults <- user (~/.lanllm/config.json) <- project (./.lanllm.json).
 * A project file replaces the server list wholesale rather than appending, so
 * "at work, use these boxes" means exactly that.
 */
function loadConfig(cwd = process.cwd()) {
  let config = { ...DEFAULTS, servers: [] };
  const sources = [];

  const userRaw = readJsonIfPresent(USER_CONFIG_PATH);
  if (userRaw) {
    config = mergeConfig(config, userRaw, USER_CONFIG_PATH);
    sources.push(USER_CONFIG_PATH);
  }

  const projectPath = path.join(cwd, PROJECT_CONFIG_NAME);
  const projectRaw = readJsonIfPresent(projectPath);
  if (projectRaw) {
    config = mergeConfig(config, projectRaw, projectPath);
    sources.push(projectPath);
  }

  const validStrictness = ['off', 'warn', 'deny'];
  if (!validStrictness.includes(config.strictness)) {
    throw new ConfigError(
      `strictness must be one of ${validStrictness.join(', ')} (got "${config.strictness}")`
    );
  }

  // Kept in sync with PROFILES in quirks.js by the test suite rather than an
  // import — config must stay loadable even if quirks has a syntax error, so
  // `lanllm config` can help debug it.
  const validProfiles = ['code', 'prose', 'review', 'critique', 'codegen', 'ingest'];
  if (!validProfiles.includes(config.profile)) {
    throw new ConfigError(`profile must be one of ${validProfiles.join(', ')} (got "${config.profile}")`);
  }

  config.sources = sources;
  config.configured = sources.length > 0;
  return config;
}

function saveUserConfig(config) {
  fs.mkdirSync(USER_CONFIG_DIR, { recursive: true });
  const { sources, configured, ...persist } = config;
  const tmp = `${USER_CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(persist, null, 2) + '\n');
  fs.renameSync(tmp, USER_CONFIG_PATH);
  return USER_CONFIG_PATH;
}

module.exports = {
  DEFAULTS,
  ConfigError,
  USER_CONFIG_PATH,
  PROJECT_CONFIG_NAME,
  loadConfig,
  saveUserConfig,
  normalizeServer,
};
