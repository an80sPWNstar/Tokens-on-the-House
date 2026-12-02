import { writeFileSync } from 'node:fs';
const SP = process.env.SP;
const services = ['auth','billing','search','ingest','render','notify','sync','report'];
const verbs = ['started','completed','retried','queued','flushed','rotated','compacted'];
const lines = [];
for (let i = 0; i < 950; i++) {
  const s = services[i % services.length], v = verbs[i % verbs.length];
  lines.push(`2026-08-2${i % 5} 0${i % 9}:${String(i % 60).padStart(2,'0')}:${String((i*7) % 60).padStart(2,'0')} ${s}-worker[${1000 + (i % 400)}]: job ${10000 + i} ${v} in ${(i % 900) + 12}ms, queue depth ${i % 40}`);
}
// three needles at 18%, 54%, 91%
lines[Math.floor(lines.length * 0.18)] = '2026-08-23 04:17:09 ingest-worker[1183]: MANIFEST checksum recorded as 7f3c9a21e4 for batch QX-4417';
lines[Math.floor(lines.length * 0.54)] = '2026-08-24 06:02:44 billing-worker[1290]: reconciliation deferred by operator kestrel until 2026-09-02';
lines[Math.floor(lines.length * 0.91)] = '2026-08-24 08:55:13 render-worker[1355]: fallback font PACIFIC-SANS-7 substituted for 412 glyphs';
writeFileSync(`${SP}/fixtures/t4_needle.input.txt`, lines.join('\n'));
const words = lines.join('\n').length / 4;
console.log(`lines=${lines.length} approx_tokens=${Math.round(words)}`);
