'use strict';

const { selectServer } = require('./probe');
const { activeWaiver } = require('./waiver');
const { estimateTokens } = require('./delegate');

/**
 * The PreToolUse decision: does this paid subagent get challenged?
 *
 * Model-agnostic on purpose. Gating on a cheap-tier model name breaks on
 * renames and waves the expensive subagents through unchallenged, which is
 * backwards — the point is that spawning ANY paid subagent while a free box
 * sits idle should cost one deliberate step.
 *
 * A paid call passes when either:
 *   - strictness allows it (off always, warn after saying so), or
 *   - a fresh waiver exists (someone recorded why the task is unfit), or
 *   - no live box could actually take the task — the reasons are named.
 *
 * Pure decision logic: probes and waivers come in as arguments, nothing here
 *touches the network or the filesystem, so every branch is testable without
 * a server.
 */

/** Claude Code has called its subagent tool both Task and Agent across versions. */
const SUBAGENT_TOOL = /^(task|agent)$/i;

function decideHook(input, config, { probes = [], waiver = null } = {}) {
  const toolName = input?.tool_name || '';
  if (!SUBAGENT_TOOL.test(toolName)) {
    return { action: 'allow', silent: true };
  }

  // The lanllm-dispatch subagent exists to carry raw material to a local box
  // and bring the answer back. Spawning it IS delegating, so it is never
  // challenged, whatever the strictness. The name is matched exactly: a paid
  // agent that merely mentions lanllm in its prompt still gets the nudge.
  if (String(input?.tool_input?.subagent_type || '') === 'lanllm-dispatch') {
    return { action: 'allow', message: '[lanllm] lanllm-dispatch subagent: carries the work to a local box' };
  }

  const strictness = config.strictness || 'warn';
  if (strictness === 'off') {
    return { action: 'allow', silent: true };
  }

  const prompt = String(input?.tool_input?.prompt || '');
  const promptTokens = estimateTokens(prompt);

  if (waiver) {
    return {
      action: 'allow',
      recordPaid: true,
      promptTokens,
      message:
        `[lanllm] paid subagent allowed under a waiver: "${waiver.reason}" ` +
        `(expires in ${Math.max(0, Math.round((waiver.expiresAt - Date.now()) / 60000))} min)`,
    };
  }

  const { chosen, rejected } = selectServer(probes, { tokens: promptTokens, vision: false });

  if (!chosen) {
    // Nothing local can take it. That IS a recorded reason — name it, so the
    // report says why the work went paid instead of silently letting it.
    const why = rejected.length
      ? rejected.map((r) => `${r.name}: ${r.reason}`).join('; ')
      : 'no servers configured';
    return {
      action: 'allow',
      recordPaid: true,
      promptTokens,
      message: `[lanllm] paid subagent allowed — no local box can take this task (${why})`,
    };
  }

  const boxLine =
    `${chosen.name} is up (${chosen.caps?.model || 'unknown model'}, ` +
    `${chosen.caps?.contextPerRequest || '?'} ctx/request` +
    (chosen.load?.busy != null ? `, ${chosen.load.busy}/${chosen.load.capacity} busy` : '') +
    ')';

  const howTo =
    'delegate: put raw material in a file (rg ... > raw.txt) and run in the background: ' +
    'lanllm run --profile=<code|review|critique|codegen|ingest> --prompt="<instructions>" --input-file=raw.txt. ' +
    'If this task is genuinely unfit for local (needs tools, vision, oversized), record why first: ' +
    'lanllm unfit "<reason>" — the hook passes for the next 10 minutes.';

  if (strictness === 'deny') {
    return {
      action: 'deny',
      promptTokens,
      message: `[lanllm] paid subagent blocked: ${boxLine}. ${howTo}`,
    };
  }

  // warn: the call proceeds, the nudge is visible, the tally records it.
  return {
    action: 'allow',
    recordPaid: true,
    promptTokens,
    message: `[lanllm] paid subagent proceeding, but ${boxLine} — consider delegating. ${howTo}`,
  };
}

/**
 * Shape the decision as Claude Code PreToolUse hook output.
 * https://docs.anthropic.com/claude-code hooks: stdout JSON with
 * hookSpecificOutput.permissionDecision allow|deny|ask.
 */
function toHookOutput(decision) {
  if (decision.silent) return null;
  const out = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: decision.action === 'deny' ? 'deny' : 'allow',
      permissionDecisionReason: decision.message || '',
    },
  };
  if (decision.action !== 'deny' && decision.message) {
    // Shown to the user; the reason above is what the model sees.
    out.systemMessage = decision.message;
  }
  return out;
}

module.exports = { decideHook, toHookOutput, SUBAGENT_TOOL };
