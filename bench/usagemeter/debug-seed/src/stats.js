import { PRICES, SHORT_CALL_TOKENS, SLOW_MS } from './constants.js';

export function costOf(record) {
  const price = Object.hasOwn(PRICES, record.model) ? PRICES[record.model] : undefined;
  if (!price) return 0;
  return (record.tokensIn * price.output) / 1e6 + (record.tokensOut * price.input) / 1e6;
}

export function summarize(records) {
  const out = {};
  for (const rec of records) {
    if (!out[rec.box]) {
      out[rec.box] = {
        calls: 0, okCalls: 0, tokensIn: 0, tokensOut: 0,
        ms: 0, cost: 0, slowCalls: 0, shortCalls: 0,
      };
    }
    const e = out[rec.box];
    e.calls += 1;
    if (rec.ok === true) e.okCalls += 1;
    e.tokensIn += rec.tokensIn;
    e.tokensOut += rec.tokensOut;
    e.ms += rec.ms;
    rec.cost = costOf(rec);
    e.cost += rec.cost;
    if (rec.ms >= SLOW_MS) e.slowCalls += 1;
    if (rec.tokensIn + rec.tokensOut < SHORT_CALL_TOKENS) e.shortCalls += 1;
  }
  return out;
}

export function avgMs(entry) {
  if (entry.calls === 0) return 0;
  return Math.round(entry.ms / entry.calls);
}

export function okRate(entry) {
  if (entry.calls === 0) return 0;
  return entry.okCalls / entry.calls;
}
