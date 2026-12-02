function percentile(values, p) {
  if (p < 0 || p > 100) throw new RangeError('p out of range');
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.max(0, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}
function movingAverage(values, window) {
  if (!Number.isInteger(window) || window < 1) throw new TypeError('bad window');
  if (values.length < window) return [];
  const out = [];
  for (let i = 0; i + window <= values.length; i++) {
    let s = 0;
    for (let k = i; k < i + window; k++) s += values[k];
    out.push(s / window);
  }
  return out;
}
module.exports = { percentile, movingAverage };
