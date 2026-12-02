import { readFileSync, existsSync, readdirSync } from 'node:fs';
const SP = process.env.SP, F = `${SP}/fixtures`, R = `${SP}/results`;
const strip = (s) => {
  if (!s) return '';
  let t = s.trim();
  const fence = t.match(/```(?:json|csv)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  return t;
};
const jsonOf = (s) => { try { return JSON.parse(strip(s)); } catch { const m = strip(s).match(/[{[][\s\S]*[}\]]/); try { return JSON.parse(m[0]); } catch { return null; } } };
const load = (test, who) => {
  const j = `${R}/${test}.${who}.json`, t = `${R}/${test}.${who}.txt`;
  if (existsSync(j)) { const o = JSON.parse(readFileSync(j, 'utf8')); return { raw: o.answer, meta: o }; }
  if (existsSync(t)) return { raw: readFileSync(t, 'utf8'), meta: {} };
  return null;
};
const graders = {
  t1_extract(raw) {
    const key = JSON.parse(readFileSync(`${F}/t1_extract.key.json`, 'utf8'));
    const a = jsonOf(raw); if (!a) return { score: 0, total: 12, notes: 'unparseable' };
    let s = 0; const miss = [];
    const eq = (k, v) => { if (JSON.stringify(a[k]) === JSON.stringify(v)) s++; else miss.push(k); };
    eq('host', key.host); eq('llama_pid', key.llama_pid); eq('model_size_gib', key.model_size_gib);
    eq('layers_offloaded', key.layers_offloaded); eq('n_ctx_slot', key.n_ctx_slot);
    eq('listen_url', key.listen_url); eq('failed_services', key.failed_services);
    eq('decode_tokens_per_second', key.decode_tokens_per_second);
    const errs = a.errors || [], warns = a.warnings || [];
    if (errs.length === 2) s++; else miss.push('error_count');
    if (JSON.stringify(errs.map(e => e.time)) === JSON.stringify(key.error_times)) s++; else miss.push('error_times');
    if (warns.length === 1) s++; else miss.push('warning_count');
    if (JSON.stringify(warns.map(w => w.time)) === JSON.stringify(key.warning_times)) s++; else miss.push('warning_times');
    return { score: s, total: 12, notes: miss.join(',') };
  },
  t2_classify(raw) {
    const key = JSON.parse(readFileSync(`${F}/t2_classify.key.json`, 'utf8'));
    const a = jsonOf(raw); if (!a) return { score: 0, total: 24, notes: 'unparseable' };
    let s = 0; const miss = [];
    for (const k of Object.keys(key)) { if (String(a[k]).toLowerCase() === key[k]) s++; else miss.push(`${k}:${a[k]}!=${key[k]}`); }
    return { score: s, total: 24, notes: miss.join(' ') };
  },
  t3_toolcall(raw) {
    const key = JSON.parse(readFileSync(`${F}/t3_toolcall.key.json`, 'utf8'));
    const argkey = JSON.parse(readFileSync(`${F}/t3_toolcall.argkey.json`, 'utf8'));
    const a = jsonOf(raw); if (!a) return { score: 0, total: 18, notes: 'unparseable' };
    let s = 0; const miss = [];
    for (const k of Object.keys(key)) {
      const got = a[k] || {}; const want = key[k].tool;
      if ((got.tool ?? null) === want) s++; else miss.push(`${k}:${got.tool}!=${want}`);
    }
    for (const k of Object.keys(argkey)) {
      const got = (a[k] || {}).args || {}; let ok = true;
      for (const [ak, av] of Object.entries(argkey[k])) if (String(got[ak]) !== String(av)) ok = false;
      if (ok) s++; else miss.push(`args${k}`);
    }
    return { score: s, total: 18, notes: miss.join(' ') };
  },
  t11_transform(raw) {
    const key = readFileSync(`${F}/t11_transform.key.txt`, 'utf8').trim().split(/\r?\n/);
    const got = strip(raw).split(/\r?\n/).map(l => l.trim()).filter(l => /^\d/.test(l));
    let s = 0; const miss = [];
    key.forEach((k, i) => { if (got[i] === k) s++; else miss.push(`row${i}:${got[i] ?? 'MISSING'}`); });
    return { score: s, total: key.length, notes: miss.join(' | ') };
  },
};
const tests = Object.keys(graders);
const whos = [...new Set(readdirSync(R).map(f => f.split('.')[1]).filter(Boolean))];
const rows = [];
for (const t of tests) for (const w of whos) {
  const got = load(t, w); if (!got) continue;
  const g = graders[t](got.raw);
  rows.push({ test: t, who: w, score: `${g.score}/${g.total}`, pct: Math.round(100 * g.score / g.total), wall_s: got.meta.wall_s ?? '-', tok: got.meta.completion_tokens ?? '-', notes: g.notes.slice(0, 110) });
}
console.table(rows.map(({ notes, ...r }) => r));
for (const r of rows) if (r.notes) console.log(`  ${r.test} ${r.who}: ${r.notes}`);
