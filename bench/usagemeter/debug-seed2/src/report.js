import { avgMs, okRate } from './stats.js';

function row(c1, c2, c3, c4, c5, c6, c7) {
  return c1.padEnd(10) + c2.padStart(6) + c3.padStart(5)
    + c4.padStart(10) + c5.padStart(10) + c6.padStart(8) + c7.padStart(10);
}

export function renderReport(summary, skipped) {
  const lines = [row('box', 'calls', 'ok%', 'tok_in', 'tok_out', 'avg_ms', 'cost')];
  for (const box of Object.keys(summary).sort()) {
    const e = summary[box];
    lines.push(row(
      box.slice(0, 10),
      String(e.calls),
      String(Math.round(okRate(e) * 100)) + '%',
      String(e.tokensIn),
      String(e.tokensOut),
      String(avgMs(e)),
      '$' + e.cost.toFixed(4),
    ));
  }
  lines.push('skipped: ' + skipped);
  return lines.join('\n') + '\n';
}
