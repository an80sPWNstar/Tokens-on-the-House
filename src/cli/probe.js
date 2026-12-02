'use strict';

const { USER_CONFIG_PATH } = require('../config');
const { probeAllCached, selectServer, clearCache } = require('../probe');
const { request } = require('../http');
const { resolveThinkingControl, getCachedThinking } = require('../thinking');
const { fmtTokens } = require('./util');

function printProbe(p, thinking) {
  const status = p.alive ? 'UP  ' : 'DOWN';
  console.log(`\n  ${status} ${p.name}  ${p.url}${p.discovered ? '  (discovered)' : ''}`);

  if (!p.alive) {
    console.log(`       error: ${p.error}`);
    if (p.hint) console.log(`       hint:  ${p.hint}`);
    return;
  }

  const c = p.caps;
  console.log(`       backend: ${p.backend}${p.cached ? ' (cached)' : ''}`);
  console.log(`       model:   ${c.model || 'unknown'}`);
  console.log(
    `       context: ${fmtTokens(c.contextPerRequest)} per request` +
      (c.contextPooled && c.slots > 1 ? `  (${fmtTokens(c.contextPooled)} pooled / ${c.slots} slots)` : '') +
      `  [${c.confidence}]`
  );
  console.log(`       vision:  ${c.vision ? 'yes' : 'no'}`);

  const l = p.load;
  if (!l) {
    console.log('       load:    unknown (live read failed)');
  } else {
    const busy = l.busy != null && l.capacity != null ? `${l.busy}/${l.capacity} busy` : `${Math.round(l.score * 100)}%`;
    console.log(`       load:    ${busy} via ${l.source}${l.latencyMs != null ? ` (${l.latencyMs}ms)` : ''}`);
  }

  // Print thinking control status if available
  // null = detection was requested and failed; undefined = not requested.
  if (thinking === null) {
    console.log(`       thinking: detection failed`);
  } else if (thinking) {
    if (thinking.state === 'controllable') {
      const via = thinking.assumed ? ' (assumed)' : '';
      console.log(`       thinking: controllable via ${thinking.method}${via}${thinking.cached ? ' (cached)' : ''}`);
    } else if (thinking.state === 'uncontrollable') {
      const triedIds = (thinking.tried || []).map((t) => t.id).join(', ');
      console.log(`       thinking: UNCONTROLLABLE (tried ${triedIds}) — turn it off in the server's settings before long generation${thinking.cached ? ' (cached)' : ''}`);
    } else if (thinking.state === 'none') {
      console.log(`       thinking: not a thinking model${thinking.cached ? ' (cached)' : ''}`);
    }
  }

  for (const note of c.notes || []) console.log(`       note:    ${note}`);
}

async function cmdProbe(config, args) {
  if (!config.servers.length) {
    console.log(`\nNo servers configured. Add some to ${USER_CONFIG_PATH}:\n`);
    console.log(JSON.stringify({ servers: [{ name: 'box1', host: '10.0.0.10', port: 8080 }] }, null, 2));
    process.exitCode = 1;
    return;
  }

  const fresh = args.includes('--fresh');
  if (fresh) clearCache();

  const showThinking = args.includes('--thinking');

  console.log(`\nProbing ${config.servers.length} server(s)...`);
  // Cached on disk too: the hook is a fresh process per Agent call and reads
  // this cache instead of paying a network probe every time.
  const probes = await probeAllCached(config, { fresh });

  // Probe thinking control if requested
  let thinkingResults = {};
  if (!showThinking) {
    // No detection requested: show a verdict only if one is already cached.
    for (const p of probes) {
      const hit = p.alive && getCachedThinking(p.url, p.caps?.model || 'unknown');
      if (hit) thinkingResults[p.url] = { ...hit, cached: true };
    }
  } else {
    console.log(`Detecting thinking control for each model...\n`);
    for (const p of probes) {
      if (!p.alive) continue;
      const model = p.caps?.model || 'unknown';
      const server = config.servers.find((s) => s.url === p.url) || {};
      try {
        const result = await resolveThinkingControl({
          url: p.url,
          model,
          backend: p.backend,
          request,
          // Detection runs real generations; the 4 s probe timeout kills
          // them and the result silently becomes null.
          timeoutMs: config.requestTimeoutMs ?? 20 * 60 * 1000,
          fresh: true,
        });
        thinkingResults[p.url] = result;
      } catch (err) {
        thinkingResults[p.url] = null;
      }
    }
  }

  probes.forEach((p) => printProbe(p, thinkingResults[p.url]));

  const up = probes.filter((p) => p.alive);
  console.log(`\n  ${up.length}/${probes.length} live\n`);

  const tokensArg = args.find((a) => a.startsWith('--tokens='));
  if (tokensArg) {
    const tokens = Number(tokensArg.split('=')[1]);
    const vision = args.includes('--vision');
    const { chosen, rejected } = selectServer(probes, { tokens, vision });
    console.log(`  Routing a ${tokens}-token${vision ? ' vision' : ''} task:`);
    console.log(`    -> ${chosen ? chosen.name : 'NO LOCAL BOX CAN TAKE THIS'}`);
    for (const r of rejected) console.log(`       skip ${r.name}: ${r.reason}`);
    console.log('');
  }
}

module.exports = { printProbe, cmdProbe };
