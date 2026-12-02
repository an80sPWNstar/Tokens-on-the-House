function epochOf(record) {
  return Date.parse(record.ts);
}

export function busiestWindow(records, windowMs) {
  if (records.length === 0) return null;
  let best = null;
  for (const anchor of records) {
    const t0 = epochOf(anchor);
    let tokens = 0;
    let calls = 0;
    for (const r of records) {
      const t = epochOf(r);
      if (t >= t0 && t < t0 + windowMs) {
        tokens += r.tokensIn + r.tokensOut;
        calls += 1;
      }
    }
    if (best === null || tokens > best.tokens || (tokens === best.tokens && t0 <= best.t0)) {
      best = { t0, start: anchor.ts, tokens, calls };
    }
  }
  return { start: best.start, tokens: best.tokens, calls: best.calls };
}

export function peakConcurrency(records) {
  const events = [];
  for (const r of records) {
    if (r.ms === 0) continue;
    const t0 = epochOf(r);
    events.push([t0, 1]);
    events.push([t0 + r.ms, -1]);
  }
  if (events.length === 0) return { peak: 0, at: null };
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let count = 0;
  let peak = 0;
  let at = null;
  for (const [t, delta] of events) {
    count += delta;
    if (count > peak) {
      peak = count;
      at = t;
    }
  }
  return { peak, at };
}
