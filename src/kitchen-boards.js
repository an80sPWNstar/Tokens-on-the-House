'use strict';
/**
 * Where the Orchestrator's Kitchen boards live.
 *
 * This repo is published, so addresses are read from the environment or from
 * the user's untracked config - never hardcoded. Returning an empty list is a
 * valid answer and means "no boards configured", which every caller treats as
 * a no-op rather than an error.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

function kitchenBoardMap() {
  try {
    if (process.env.KITCHEN_BOARDS) {
      const result = {};
      for (const entry of process.env.KITCHEN_BOARDS.split(',')) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const eq = trimmed.indexOf('=');
        if (eq === -1) {
          result[trimmed] = trimmed;
        } else {
          const name = trimmed.substring(0, eq);
          const url = trimmed.substring(eq + 1);
          if (!url) continue;
          result[name] = url;
        }
      }
      return result;
    }
    const cfg = path.join(os.homedir(), '.lanllm', 'kitchen.json');
    const raw = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    const boards = raw && raw.boards;
    if (!boards) return {};
    const result = {};
    for (const k of Object.keys(boards)) {
      result[k] = String(boards[k]);
    }
    return result;
  } catch {
    return {};
  }
}

function kitchenBoards() {
  return Object.values(kitchenBoardMap());
}

module.exports = { kitchenBoards, kitchenBoardMap };
