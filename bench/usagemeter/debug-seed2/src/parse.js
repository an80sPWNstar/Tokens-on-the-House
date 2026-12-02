function nonEmptyString(v) {
  return typeof v === 'string' && v.length >= 1;
}

function nonNegInt(v) {
  return Number.isInteger(v) && v >= 0;
}

export function parseLine(line) {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) return null;
  if (!nonEmptyString(obj.ts)) return null;
  if (!nonEmptyString(obj.box)) return null;
  if (!nonEmptyString(obj.type)) return null;
  if (!nonNegInt(obj.tokens_in)) return null;
  if (!nonNegInt(obj.tokens_out)) return null;
  if (!Number.isInteger(obj.ms)) return null;
  if (typeof obj.ok !== 'boolean') return null;
  let model = 'unknown';
  if ('model' in obj) {
    if (!nonEmptyString(obj.model)) return null;
    model = obj.model;
  }
  return {
    ts: obj.ts,
    box: obj.box,
    type: obj.type,
    model,
    tokensIn: obj.tokens_in,
    tokensOut: obj.tokens_out,
    ms: obj.ms,
    ok: obj.ok,
  };
}

export function parseLog(text) {
  const records = [];
  let skipped = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') {
      skipped += 1;
      continue;
    }
    const rec = parseLine(line);
    if (rec === null) skipped += 1;
    else records.push(rec);
  }
  return { records, skipped };
}
