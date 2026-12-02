'use strict';

const { selectServer } = require('./probe');
const { estimateTokens } = require('./delegate');

/**
 * The PreToolUse decision for file-authoring tools (Write / Edit / NotebookEdit).
 *
 * The user's delegation threshold, made mechanical instead of advisory:
 *   DELEGATE (challenge) if ANY of these is true:
 *     - the call creates a NEW FILE
 *     - the new content is 20 or more lines
 *   Otherwise allow silently.
 *
 * Pure decision logic: probes, waivers and file existence come in as
 * arguments. Nothing here touches the network or the filesystem, so every
 * branch is testable without a server or a temp directory.
 */

/** Claude Code's file-authoring tools. */
const WRITE_TOOLS = /^(write|edit|notebookedit)$/i;

/** The user set this threshold on 2026-09-06; it is deliberately not a judgment call. */
const LINE_THRESHOLD = 20;

/**
 * The text this call would introduce into the file.
 * Write  -> tool_input.content
 * Edit   -> tool_input.new_string
 * NotebookEdit -> tool_input.new_source
 * Returns '' when no such field is present.
 */
function newContentOf(toolInput) {
  if (!toolInput || typeof toolInput !== 'object') return '';
  if (typeof toolInput.content === 'string') return toolInput.content;
  if (typeof toolInput.new_string === 'string') return toolInput.new_string;
  if (typeof toolInput.new_source === 'string') return toolInput.new_source;
  return '';
}

/** Number of lines in a string. An empty string is 0 lines, not 1. */
function lineCount(text) {
  if (!text) return 0;
  return text.split('\n').length;
}

/**
 * @param input   the parsed PreToolUse stdin payload
 * @param config  from loadConfig()
 * @param opts    { probes = [], waiver = null, fileExists = null }
 *                fileExists is true / false, or null when it could not be determined.
 * @returns decision object, one of:
 *   { action: 'allow', silent: true }
 *   { action: 'allow', message: string }
 *   { action: 'deny',  message: string }
 */
function decideWriteGate(input, config, { probes = [], waiver = null, fileExists = null } = {}) {
  if (!WRITE_TOOLS.test(input.tool_name || '')) {
    return { action: 'allow', silent: true };
  }

  if (config.strictness === 'off' || !config.servers.length) {
    return { action: 'allow', silent: true };
  }

  const text = newContentOf(input.tool_input);
  const lines = lineCount(text);
  const tokens = estimateTokens(text);

  const isNewFile = /^write$/i.test(input.tool_name || '') && fileExists === false;

  if (!isNewFile && lines < LINE_THRESHOLD) {
    return { action: 'allow', silent: true };
  }

  if (waiver) {
    const minutesLeft = Math.ceil((waiver.expiresAt - Date.now()) / 60000);
    return {
      action: 'allow',
      message: `[lanllm] Waiver active: ${waiver.reason} (${minutesLeft} minutes remaining)`
    };
  }

  const { chosen, rejected } = selectServer(probes, { tokens, vision: false });

  if (!chosen) {
    const reason = rejected.length > 0
      ? rejected.map(r => `${r.name}: ${r.reason}`).join('; ')
      : 'no servers configured';
    const ti = input.tool_input || {};
    const filePath = ti.file_path || ti.notebook_path || 'this file';
    let trigger = '';
    if (isNewFile) {
      trigger = 'new file creation';
    } else {
      trigger = `${lines} lines (threshold: ${LINE_THRESHOLD})`;
    }
    return {
      action: 'allow',
      message: `[lanllm] Challenge: ${trigger} for ${filePath} (~${tokens} tokens). No local box can take it: ${reason}. Standing rule 2: escalate to at least Haiku (Agent tool with model: haiku) or a DeepSeek worker (dsw --tier flash) — do not keep this on the expensive model.`
    };
  }

  const ti = input.tool_input || {};
  const filePath = ti.file_path || ti.notebook_path || 'this file';
  let trigger = '';
  if (isNewFile) {
    trigger = 'new file creation';
  } else {
    trigger = `${lines} lines (threshold: ${LINE_THRESHOLD})`;
  }

  const message = `[lanllm] Challenge: ${trigger} for ${filePath} (~${tokens} tokens). ${chosen.name} is up and can take it. Delegate the generation, or record a waiver saying why it is unfit.`;

  if (config.strictness === 'strict') {
    return { action: 'deny', message };
  }

  return { action: 'allow', message };
}

module.exports = { decideWriteGate, newContentOf, lineCount, WRITE_TOOLS, LINE_THRESHOLD };
