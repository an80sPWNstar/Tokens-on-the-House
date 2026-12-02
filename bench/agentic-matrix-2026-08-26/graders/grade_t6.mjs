import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
const SP = process.env.SP;
const strip = (s) => { let t=(s||'').trim(); const f=t.match(/```(?:js|javascript)?\s*([\s\S]*?)```/); if(f) t=f[1].trim(); return t; };
const MUTANTS = ['m1_rank','m2_mutate','m3_noThrow','m4_window'];
const runIn = (dir) => {
  try { execSync('node --test mytest.test.js', { cwd: dir, stdio: 'pipe', timeout: 60000 }); return 'pass'; }
  catch { return 'fail'; }
};
for (const who of process.argv.slice(2)) {
  const j = `${SP}/results/t6_testauthor.${who}.json`, x = `${SP}/results/t6_testauthor.${who}.txt`;
  if (!existsSync(j) && !existsSync(x)) { console.log(`${who}: no result`); continue; }
  const meta = existsSync(j) ? JSON.parse(readFileSync(j,'utf8')) : {};
  const code = strip(existsSync(j) ? meta.answer : readFileSync(x,'utf8')).replace(/require\(['"]\.\/stats['"]\)/g, "require('./stats')");
  const dir = `${SP}/t6/run_${who}`; rmSync(dir,{recursive:true,force:true}); mkdirSync(dir,{recursive:true});
  writeFileSync(`${dir}/mytest.test.js`, code);
  writeFileSync(`${dir}/stats.js`, readFileSync(`${SP}/t6/ref/stats.js`,'utf8'));
  const onRef = runIn(dir);
  const killed = [];
  for (const m of MUTANTS) {
    writeFileSync(`${dir}/stats.js`, readFileSync(`${SP}/t6/mutants/${m}.js`,'utf8'));
    if (runIn(dir) === 'fail') killed.push(m);
  }
  console.log(`${who}: ref=${onRef}  mutants_killed=${killed.length}/4 [${killed.join(',')}]  wall=${meta.wall_s ?? '-'}s tok=${meta.completion_tokens ?? '-'}`);
}
