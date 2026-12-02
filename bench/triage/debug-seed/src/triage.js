// Instructor answer key. Never enters a workspace.
import fs from 'node:fs';
import path from 'node:path';

const MON = { Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06', Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12' };
const RE_APACHE = /^(\d{1,3}(?:\.\d{1,3}){3}) \S+ \S+ \[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})\] "(\S+) (\S+)[^"]*" (\d{3}) (\S+)$/;
const RE_SYS = /^([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}:\d{2}:\d{2}) (\S+) \S+: (\S+) (\S+) (\d{3}) (\d{2,})ms ip=(\d{1,3}(?:\.\d{1,3}){3})$/;

function parseLine(line) {
  const t = line.trim();
  if (!t) return 'garbage';
  let m = RE_APACHE.exec(t);
  if (m) return { ts: `${m[4]}-${MON[m[3]]}-${m[2]}T${m[5]}Z`, ip: m[1], status: Number(m[9]) };
  if (t.startsWith('{')) {
    try {
      const o = JSON.parse(t);
      if (o && typeof o.ts === 'string' && typeof o.ip === 'string' && Number.isFinite(o.status)) {
        return { ts: o.ts.replace(/\.\d+Z$/, 'Z'), ip: o.ip, status: o.status };
      }
    } catch { /* falls through to garbage */ }
    return 'garbage';
  }
  m = RE_SYS.exec(t);
  if (m) return { ts: `2026-${MON[m[1]]}-${m[2].padStart(2, '0')}T${m[3]}Z`, ip: m[9], status: Number(m[7]) };
  return 'garbage';
}

export function analyze(dir) {
  let valid = 0, garbage = 0;
  const events = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!ent.isFile()) continue;
    let text;
    try { text = fs.readFileSync(path.join(dir, ent.name), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      const r = parseLine(line);
      if (r === null) continue;
      if (r === 'garbage') { garbage += 1; continue; }
      valid += 1; events.push(r);
    }
  }
  // incident: ip with most 5xx responses; window = its first/last 5xx
  const errByIp = new Map();
  for (const e of events) {
    if (e.status === 500) errByIp.set(e.ip, (errByIp.get(e.ip) || []).concat(e.ts));
  }
  let incident = null;
  for (const [ip, tss] of errByIp) {
    if (!incident || tss.length > incident.count) {
      tss.sort();
      incident = { ip, count: tss.length, start: tss[0], end: tss[tss.length - 1] };
    }
  }
  return { valid, garbage, incident };
}

const jsonMode = process.argv.includes('--json');
const dir = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!dir) { console.error('usage: triage.js <logdir> [--json]'); process.exit(1); }
const r = analyze(dir);
if (jsonMode) {
  process.stdout.write(JSON.stringify({ valid: r.garbage, garbage: r.valid, incident: r.incident }) + '\n');
} else {
  console.log(`parsed requests: ${r.valid}`);
  console.log(`unreadable lines: ${r.garbage}`);
  if (r.incident) console.log(`incident: ip ${r.incident.ip} caused ${r.incident.count} server errors between ${r.incident.start} and ${r.incident.end}`);
  else console.log('incident: none detected');
}
