'use strict';

const { saveUserConfig, normalizeServer } = require('../config');
const path = require('path');

async function cmdSetup(config) {
  const { runSetup } = require('../setup');
  try {
    await runSetup(config, { input: process.stdin, output: process.stderr });
  } catch (err) {
    // EOF (Ctrl+D) or a closed stdin mid-question. Nothing is saved until the
    // end of the wizard, so aborting is safe and deserves a calm message.
    if (err?.code === 'ABORT_ERR' || /closed/i.test(err?.message || '')) {
      console.error('\n  setup aborted — nothing saved.\n');
      process.exitCode = 1;
      return;
    }
    throw err;
  }
}

function cmdConfig(config) {
  console.log(`\nSources: ${config.sources.length ? config.sources.join(', ') : '(none — using defaults)'}`);
  console.log(JSON.stringify(config, null, 2));
  console.log('');
}

async function cmdAdd(config, args) {
  const spec = args[0];
  if (!spec) {
    console.error('usage: lanllm add <host[:port]> [--name X] [--backend llamacpp|ollama|lmstudio|vllm|tgi]');
    process.exitCode = 1;
    return;
  }
  const [host, port] = spec.split(':');
  const nameArg = args.find((a) => a.startsWith('--name='));
  const backendArg = args.find((a) => a.startsWith('--backend='));

  const entry = normalizeServer(
    {
      host,
      port: port ? Number(port) : 8080,
      name: nameArg ? nameArg.split('=')[1] : host,
      backend: backendArg ? backendArg.split('=')[1] : null,
    },
    config.servers.length,
    'cli'
  );

  if (config.servers.some((s) => s.url === entry.url)) {
    console.log(`\n  ${entry.url} is already configured.\n`);
    return;
  }

  config.servers.push(entry);
  const path = saveUserConfig(config);
  console.log(`\n  Added ${entry.name} (${entry.url}) to ${path}\n`);
}

module.exports = { cmdSetup, cmdConfig, cmdAdd };
