import { readFileSync, existsSync } from 'node:fs';
const SP = process.env.SP;
const cases = JSON.parse(readFileSync(`${SP}/fixtures/t12_regex.cases.json`, 'utf8'));
const strip = (s) => { let t = (s||'').trim(); const f = t.match(/```(?:json)?\s*([\s\S]*?)```/); if (f) t = f[1].trim(); return t; };
const jsonOf = (s) => { try { return JSON.parse(strip(s)); } catch { const m = strip(s).match(/[{][\s\S]*[}]/); try { return JSON.parse(m[0]); } catch { return null; } } };
for (const who of process.argv.slice(2)) {
  const p1 = `${SP}/results/t12_regex.${who}.json`, p2 = `${SP}/results/t12_regex.${who}.txt`;
  if (!existsSync(p1) && !existsSync(p2)) { console.log(`${who}: no result`); continue; }
  const meta = existsSync(p1) ? JSON.parse(readFileSync(p1, 'utf8')) : {};
  const raw = existsSync(p1) ? meta.answer : readFileSync(p2, 'utf8');
  const a = jsonOf(raw);
  if (!a) { console.log(`${who}: unparseable`); continue; }
  let ok = 0; const fails = [];
  for (const [n, c] of Object.entries(cases)) {
    let re; try { re = new RegExp(a[n]); } catch { fails.push(`${n}:invalid-regex`); continue; }
    const good = c.pass.every(s => re.test(s)) && c.fail.every(s => !re.test(s));
    if (good) ok++; else {
      const bad = [...c.pass.filter(s => !re.test(s)).map(s => `missed ${JSON.stringify(s)}`),
                   ...c.fail.filter(s => re.test(s)).map(s => `wrongly matched ${JSON.stringify(s)}`)];
      fails.push(`${n}: ${bad[0]}`);
    }
  }
  console.log(`${who}: ${ok}/8  wall=${meta.wall_s ?? '-'}s tok=${meta.completion_tokens ?? '-'}`);
  fails.forEach(f => console.log(`    ${f}`));
}
