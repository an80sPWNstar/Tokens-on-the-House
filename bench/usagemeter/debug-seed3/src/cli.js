import fs from 'node:fs';
import { parseLog } from './parse.js';
import { summarize } from './stats.js';
import { renderReport } from './report.js';

const file = process.argv[2];
let text;
try {
  text = fs.readFileSync(file, 'utf8');
} catch {
  process.stderr.write('error: cannot read ' + file + '\n');
  process.exit(1);
}
if (text.trim() === '') {
  process.exit(0);
}
const { records, skipped } = parseLog(text);
process.stdout.write(renderReport(summarize(records), skipped));
