import { readFileSync, existsSync } from 'node:fs';
const SP = process.env.SP;
const key = JSON.parse(readFileSync(`${SP}/fixtures/t4_needle.key.json`, 'utf8'));
for (const who of process.argv.slice(2)) {
  const p = `${SP}/results/t4_needle.${who}.json`;
  if (!existsSync(p)) { console.log(`${who}: no result`); continue; }
  const o = JSON.parse(readFileSync(p, 'utf8'));
  let a; try { a = JSON.parse((o.answer || '').replace(/```json|```/g, '').trim()); } catch { a = null; }
  if (!a) { console.log(`${who}: unparseable (${o.wall_s}s)`); continue; }
  const hits = Object.keys(key).filter(k => String(a[k]) === String(key[k]));
  const missed = Object.keys(key).filter(k => !hits.includes(k)).map(k => `${k}=${a[k]}`);
  console.log(`${who}: ${hits.length}/5  wall=${o.wall_s}s in=${o.prompt_tokens} out=${o.completion_tokens}  ${missed.length ? 'missed: ' + missed.join(', ') : ''}`);
}
