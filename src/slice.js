'use strict';

// One estimator for the whole tool (gaps §7): this copy had lost the
// null guard, so slice(null) counted the string "null".
const { estimateTokens } = require('./delegate');

/**
 * Split text into contiguous slices respecting top-level code boundaries.
 * @param {string} text
 * @param {object} [opts]
 * @param {number} [opts.maxTokens=3000]
 * @param {function} [opts.estimate]
 * @returns {Array<{content: string, startLine: number, endLine: number}>}
 */
function slice(text, opts) {
  if (text === '') return [];

  opts = opts || {};
  const maxTokens = opts.maxTokens !== undefined ? opts.maxTokens : 3000;

  if (
    typeof maxTokens !== 'number' ||
    !Number.isFinite(maxTokens) ||
    maxTokens < 1 ||
    maxTokens !== Math.floor(maxTokens)
  ) {
    throw new RangeError('maxTokens must be a positive integer');
  }

  const est = opts.estimate || estimateTokens;

  // Split into lines keeping terminators
  const lines = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      lines.push(text.substring(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.substring(start));
  }

  const numLines = lines.length;

  // Group into blocks: new block at every col-0 non-blank line
  const blocks = [];
  let blockStart = 0;
  for (let i = 0; i < numLines; i++) {
    const line = lines[i];
    const isBlank = line.trim() === '';
    const hasLeadingWhitespace = line.length > 0 && /^\s/.test(line);
    if (i > 0 && !isBlank && !hasLeadingWhitespace) {
      blocks.push([blockStart, i - 1]);
      blockStart = i;
    }
  }
  blocks.push([blockStart, numLines - 1]);

  // Build slices
  const slices = [];

  for (let b = 0; b < blocks.length; b++) {
    const [bStart, bEnd] = blocks[b];
    const blockText = lines.slice(bStart, bEnd + 1).join('');
    const blockTokens = est(blockText);

    if (blockTokens > maxTokens) {
      // Hard-split by lines within this block only
      let pieceStart = bStart;
      let pieceTokens = 0;

      for (let i = bStart; i <= bEnd; i++) {
        const lineTokens = est(lines[i]);

        if (lineTokens > maxTokens) {
          // Single line over limit: emit any accumulated piece first, then this line alone
          if (pieceTokens > 0) {
            slices.push({
              content: lines.slice(pieceStart, i).join(''),
              startLine: pieceStart + 1,
              endLine: i,
            });
            pieceStart = i + 1;
            pieceTokens = 0;
          }
          slices.push({
            content: lines[i],
            startLine: i + 1,
            endLine: i + 1,
          });
          // FIX: always advance past this oversized line
          pieceStart = i + 1;
        } else if (pieceTokens + lineTokens > maxTokens) {
          // This line doesn't fit; emit current piece, start new one with this line
          slices.push({
            content: lines.slice(pieceStart, i).join(''),
            startLine: pieceStart + 1,
            endLine: i,
          });
          pieceStart = i;
          pieceTokens = lineTokens;
        } else {
          pieceTokens += lineTokens;
        }
      }

      // Emit remaining piece from this block
      if (pieceTokens > 0) {
        slices.push({
          content: lines.slice(pieceStart, bEnd + 1).join(''),
          startLine: pieceStart + 1,
          endLine: bEnd + 1,
        });
      }
    } else {
      // Normal greedy append
      if (slices.length === 0) {
        slices.push({
          content: blockText,
          startLine: bStart + 1,
          endLine: bEnd + 1,
        });
      } else {
        const last = slices[slices.length - 1];
        const combined = last.content + blockText;
        if (est(combined) > maxTokens) {
          slices.push({
            content: blockText,
            startLine: bStart + 1,
            endLine: bEnd + 1,
          });
        } else {
          last.content = combined;
          last.endLine = bEnd + 1;
        }
      }
    }
  }

  return slices;
}

module.exports = { slice, estimateTokens };
