import { PRICES, SHORT_CALL_TOKENS, SLOW_MS } from './constants.js';

export function costOf(record) {
  const price = Object.hasOwn(PRICES, record.model) ? PRICES[record.model] : undefined;
  if (!price) return 0;
  return (record.tokensIn * price.input) / 1e6 + (record.tokensOut * price.output) / 1e6;
}

export function summarize(records) {
  const out = {};
  for (const rec of records) {
    if (!Object.hasOwn(out, rec.box)) {
      // defineProperty so a box literally named "__proto__" becomes an own key
      // instead of silently swapping the prototype.
      Object.defineProperty(out, rec.box, {
        value: {
          calls: 0, okCalls: 0, tokensIn: 0, tokensOut: 0,
          ms: 0, cost: 0, slowCalls: 0, shortCalls: 0,
        },
        enumerable: true, writable: true, configurable: true,
      });
    }
    const e = out[rec.box];
    e.calls += 1;
    if (rec.ok === true) e.okCalls += 1;
    e.tokensIn += rec.tokensIn;
    e.tokensOut += rec.tokensOut;
    e.ms += rec.ms;
    e.cost += costOf(rec);
    if (rec.ms > SLOW_MS) e.slowCalls += 1;
    if (rec.tokensIn + rec.tokensOut < SHORT_CALL_TOKENS) e.shortCalls += 1;
  }
  return out;
}

export function avgMs(entry) {
  if (entry.calls === 0) return 0;
  return Math.trunc(entry.ms / entry.calls);
}

export function okRate(entry) {
  if (entry.calls === 0) return 0;
  return entry.okCalls / entry.calls;
}
