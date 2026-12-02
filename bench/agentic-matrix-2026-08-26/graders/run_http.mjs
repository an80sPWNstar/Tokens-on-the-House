import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
const [,, test, box, boxName, think] = process.argv;
const F = `${process.env.SP}/fixtures`;
const prompt = readFileSync(`${F}/${test}.prompt.txt`, 'utf8');
const ip = `${F}/${test}.input.txt`;
const content = existsSync(ip) ? `${prompt}\n\n---\n${readFileSync(ip, 'utf8')}` : prompt;
const kwargs = think === 'think' ? (process.env.THINK_KW ? JSON.parse(process.env.THINK_KW) : { reasoning_effort: 'medium' }) : { enable_thinking: false };
const payload = JSON.stringify({ model: 'local', messages: [{ role: 'user', content }], temperature: 0,
  max_tokens: 12288, chat_template_kwargs: kwargs });
const t0 = Date.now();
const body = await new Promise((res, rej) => {
  const req = http.request({ host: box, port: +(process.env.PORT || 8080), path: '/v1/chat/completions', method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
    (r) => { let d=''; r.setEncoding('utf8'); r.on('data', c => d+=c); r.on('end', () => res(d)); });
  req.setTimeout(0); req.on('error', rej); req.end(payload);
});
const j = JSON.parse(body);
const out = { test, box: boxName, wall_s: +((Date.now()-t0)/1000).toFixed(1),
  prompt_tokens: j.usage?.prompt_tokens, completion_tokens: j.usage?.completion_tokens,
  tps: j.timings?.predicted_per_second ? +j.timings.predicted_per_second.toFixed(1) : null,
  answer: j.choices?.[0]?.message?.content ?? null, finish: j.choices?.[0]?.finish_reason, error: j.error?.message ?? null };
writeFileSync(`${process.env.SP}/results/${test}.${boxName}.json`, JSON.stringify(out, null, 2));
console.log(`${test} ${boxName}: ${out.wall_s}s ${out.completion_tokens}tok ${out.tps}tps finish=${out.finish} ${out.error ?? ''}`);
