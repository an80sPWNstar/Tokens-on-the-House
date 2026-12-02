'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Quote validation for review findings.
 *
 * Measured precision of local review is 13–40%, so most findings are wrong.
 * The forced line format ends in a verbatim quote of the offending line, and
 * that quote is the cheap check: if it does not appear in the referenced file,
 * the finding dies on a string match with nothing read and no model involved.
 * This converts the majority case — a rejection — from an expensive re-read
 * into a grep. (Measured 2026-07-31; the highest-value mechanism in the
 * field-use list.)
 *
 * The format the review profile forces:
 *
 *   N. path:line -- problem -- fix -- verbatim quote -- confidence(high|low)
 *
 * UNKNOWN is an allowed value in every field. A model told it may not say
 * UNKNOWN invents the nearest plausible thing instead; a finding whose quote
 * is UNKNOWN cannot be validated, so it is kept but marked unverified rather
 * than dropped — dropping it would punish the honesty the format asks for.
 */

// `N. path:line -- rest`. Separator is ` -- ` (also tolerates em-dash).
const FINDING_LINE = /^\s*\d+\.\s+(.+?):(\d+|UNKNOWN)\s+(?:--|—)\s+(.+)$/;

function splitFields(rest) {
  return rest
    .split(/\s+(?:--|—)\s+/)
    .map((f) => f.trim())
    .filter(Boolean);
}

/** Strip wrapping quotes/backticks the model may add around the quote field. */
function unwrapQuote(text) {
  return String(text || '')
    .trim()
    .replace(/^["'`]+/, '')
    .replace(/["'`]+$/, '');
}

/**
 * Parse a constrained-decoding response: {"findings":[{file,line,problem,fix,quote,confidence}]}.
 *
 * Returns null when the text is not that shape, so the caller can fall back to
 * the line-format parser. Detection is deliberately strict — a model that
 * merely mentions JSON should not be mistaken for a structured response.
 *
 * A synthesized `raw` line is attached so reports render identically whether
 * the finding arrived as JSON or as a forced line.
 */
function parseFindingsJson(text) {
  const src = String(text || '').trim();
  if (!src) return null;
  let obj = null;
  try {
    obj = JSON.parse(src);
  } catch {
    // Tolerate a fenced or prose-wrapped object; take the outermost braces.
    const first = src.indexOf('{');
    const last = src.lastIndexOf('}');
    if (first === -1 || last <= first) return null;
    try {
      obj = JSON.parse(src.slice(first, last + 1));
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.findings)) return null;

  const findings = [];
  for (const f of obj.findings) {
    if (!f || typeof f !== 'object') continue;
    const file = String(f.file ?? '').trim();
    const lineRaw = String(f.line ?? '').trim();
    const quote = unwrapQuote(f.quote);
    const confidence = String(f.confidence ?? '').trim().toLowerCase() || null;
    const problem = String(f.problem ?? '').trim();
    const fix = String(f.fix ?? '').trim();
    const n = /^\d+$/.test(lineRaw) ? Number(lineRaw) : null;
    findings.push({
      raw: `${findings.length + 1}. ${file}:${lineRaw || 'UNKNOWN'} -- ${problem} -- ${fix} -- ${quote} -- confidence(${confidence || 'unknown'})`,
      file,
      line: n,
      quote,
      confidence,
      problem,
      fix,
      structured: true,
    });
  }
  return { findings, prose: [] };
}

/**
 * Parse finding lines out of a review response. Non-matching lines are
 * preserved as prose so a summary paragraph survives validation.
 */
function parseFindings(text) {
  const findings = [];
  const prose = [];
  for (const line of String(text || '').split('\n')) {
    const m = FINDING_LINE.exec(line);
    if (!m) {
      if (line.trim()) prose.push(line);
      continue;
    }
    const fields = splitFields(m[3]);
    // problem -- fix -- quote -- confidence is 4 fields; the quote is the
    // second-to-last when a confidence field is present, last otherwise.
    const last = fields[fields.length - 1] || '';
    const hasConfidence = /^confidence\s*\(/i.test(last) || /^(high|low|unknown)$/i.test(last);
    const quote = unwrapQuote(hasConfidence ? fields[fields.length - 2] : last);
    const confidence = hasConfidence ? last.replace(/^confidence\s*\(|\)$/gi, '').toLowerCase() : null;

    findings.push({
      raw: line,
      file: m[1].trim(),
      line: m[2] === 'UNKNOWN' ? null : Number(m[2]),
      quote,
      confidence,
    });
  }
  return { findings, prose };
}

/**
 * Whitespace-insensitive containment check. Models normalize indentation and
 * collapse runs of spaces; the identity of the line survives that, so the
 * check must too.
 */
function containsQuote(fileText, quote) {
  const squash = (s) => s.replace(/\s+/g, ' ').trim();
  return squash(fileText).includes(squash(quote));
}

/**
 * Validate parsed findings against the files they cite.
 *
 * Returns { kept, dropped, unverified } plus a `content` string with only the
 * surviving lines, and a one-line summary for the report. Files are resolved
 * against baseDir; a path that escapes baseDir is treated as unverifiable,
 * not read — findings come from a model, and a model-supplied path must not
 * read files outside the tree under review.
 */
/**
 * Resolve a model-cited path to a readable file.
 *
 * The model cites the filename it can see — typically the bare name from a
 * `# file: sync.py` header in the material — not the path we read it from. So
 * resolving against cwd alone drops every finding with "cannot read" whenever
 * lanllm is run from anywhere but the material's own directory (hit 2026-08-23).
 *
 * Roots are tried in order. A path that escapes the root it is being resolved
 * against is skipped for that root, never read: the path comes from a model,
 * and a model-supplied path must not reach outside a tree the caller named.
 * The basename fallback is what makes a bare `sync.py` resolve inside an
 * --input-file directory.
 */
function resolveCited(file, roots) {
    const path_ = require('path');
    const fs_ = require('fs');
    // Tracked separately so "you pointed outside the tree" stays a distinct
    // signal from "that file is not here". The first is a model trying to read
    // something it must not; collapsing them into one message hides that.
    // Judged on the CITED path only. The basename fallback below always lands
    // inside a root by construction, so counting it here would mask a genuine
    // escape attempt (../../etc/passwd reduces to passwd, which looks local).
    let citedEscapedEveryRoot = true;
    for (const r of roots) {
        const root = path_.resolve(r);
        const direct = path_.resolve(root, file);
        if (direct.startsWith(root)) {
            citedEscapedEveryRoot = false;
            try {
                if (fs_.statSync(direct).isFile()) return { path: direct };
            } catch {
                /* fall through to the basename attempt */
            }
        }
        const byName = path_.resolve(root, path_.basename(file));
        if (byName.startsWith(root)) {
            try {
                if (fs_.statSync(byName).isFile()) return { path: byName };
            } catch {
                /* next root */
            }
        }
    }
    return citedEscapedEveryRoot
        ? { path: null, reason: 'path escapes the review directory' }
        : { path: null, reason: null };
}

function validateFindings(text, { baseDir = process.cwd(), searchDirs = [] } = {}) {
  // Structured first. A constrained-decoding response cannot be parsed by the
  // line regex, and a line-format response cannot be parsed as JSON, so
  // auto-detection lets both coexist without the caller knowing which it got.
  const structured = parseFindingsJson(text);
  const { findings, prose } = structured || parseFindings(text);
  const kept = [];
  const dropped = [];
  const unverified = [];
  const fileCache = new Map();

  // cwd first, then any directory the caller named (the --input-file dirs).
  const roots = [path.resolve(baseDir), ...searchDirs.map((d) => path.resolve(d))]
    .filter((d, i, a) => a.indexOf(d) === i);
  for (const f of findings) {
    if (!f.quote || f.quote.toUpperCase() === 'UNKNOWN') {
      unverified.push(f);
      kept.push(f);
      continue;
    }
    const hit = resolveCited(f.file, roots);
    if (!hit.path) {
      dropped.push({
        ...f,
        reason: hit.reason || `cannot read ${f.file} (searched ${roots.length} dir(s))`,
      });
      continue;
    }
    const resolved = hit.path;
    if (!fileCache.has(resolved)) {
      try {
        fileCache.set(resolved, fs.readFileSync(resolved, 'utf8'));
      } catch {
        fileCache.set(resolved, null);
      }
    }
    const fileText = fileCache.get(resolved);
    if (fileText == null) {
      dropped.push({ ...f, reason: `cannot read ${f.file}` });
      continue;
    }
    if (!containsQuote(fileText, f.quote)) {
      dropped.push({ ...f, reason: 'quote not found in file' });
      continue;
    }
    kept.push(f);
  }

  const survivors = kept.map((f) => f.raw);
  const summary =
    `quote check: ${kept.length} kept` +
    (unverified.length ? ` (${unverified.length} unverified — quote UNKNOWN)` : '') +
    `, ${dropped.length} dropped` +
    (dropped.length ? ` (${dropped.map((d) => `${d.file}:${d.line ?? '?'} ${d.reason}`).join('; ')})` : '');

  return {
    kept,
    dropped,
    unverified,
    prose,
    content: [...prose, ...(prose.length && survivors.length ? [''] : []), ...survivors].join('\n'),
    summary: (structured ? 'structured (json_schema) — ' : '') + summary,
    structured: Boolean(structured),
    checked: findings.length > 0,
  };
}

module.exports = { parseFindings, parseFindingsJson, validateFindings, resolveCited, containsQuote, FINDING_LINE };
