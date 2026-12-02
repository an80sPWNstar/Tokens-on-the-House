'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

/**
 * Keep the machine's several Claude config locations in step.
 *
 * This machine has more than one: ~/.claude (what Orca launches read) and one
 * directory per claude-swap profile. They are separate files, so a hook or a
 * skill installed into one is invisible in the others — which is how an
 * account ended up running for weeks with no delegation rules at all.
 *
 * ~/.claude is the master. Nothing is ever deleted from a target: a key or a
 * skill that exists only in a profile is reported as a warning and left alone.
 * Syncing must never be able to destroy work.
 */

/**
 * Settings that are SUPPOSED to differ per profile and must never be copied.
 * Each account runs its own default model on purpose.
 */
const PER_PROFILE_KEYS = [
  'model',        // each account runs its own default model on purpose
  'modelSettings',
  'statusLine',   // Orca installs its own; it no-ops outside Orca but does not belong in other profiles
  'autoMode',     // machine-generated per-context notes, including where this machine's secrets live
];

/**
 * Directories under skills/ that are Claude Code's own machinery, not skills.
 * 'synced' is an org-sync bucket keyed to one account; '.trash' is deletion
 * staging. Copying either between profiles moves account state, not a skill.
 */
const IGNORE_SKILLS = ['.trash', 'synced'];

/**
 * Settings that are merged item by item rather than copied wholesale.
 * Replacing a profile's whole `hooks` object with the master's would
 * overwrite hooks that profile legitimately owns.
 */
const GRANULAR_KEYS = ['hooks'];

/**
 * Find every Claude config directory on this machine.
 * Always includes <home>/.claude when it exists, then every immediate
 * subdirectory of <home>/.claude-swap-backup/sessions that contains a
 * settings.json.
 *
 * @returns array of { name, dir, isMaster } — the ~/.claude entry has
 *          isMaster true and comes first. Returns [] if nothing is found.
 */
function discoverConfigs(home = os.homedir()) {
  const configs = [];
  const masterPath = path.join(home, '.claude');
  if (fs.existsSync(masterPath) && fs.statSync(masterPath).isDirectory()) {
    configs.push({ name: '.claude', dir: masterPath, isMaster: true });
  }

  let orcaNames = [];
  try {
    orcaNames = fs.readdirSync(home)
      .filter((entry) => entry.startsWith('.claude-orca'))
      .sort();
  } catch (e) {
    orcaNames = [];
  }
  for (const entry of orcaNames) {
    const entryPath = path.join(home, entry);
    try {
      if (fs.statSync(entryPath).isDirectory() && fs.existsSync(path.join(entryPath, 'settings.json'))) {
        configs.push({ name: entry, dir: entryPath, isMaster: false });
      }
    } catch (e) {
      // unreadable entry: skip it
    }
  }

  const swapPath = path.join(home, '.claude-swap-backup', 'sessions');
  if (fs.existsSync(swapPath) && fs.statSync(swapPath).isDirectory()) {
    const entries = fs.readdirSync(swapPath);
    for (const entry of entries) {
      const entryPath = path.join(swapPath, entry);
      if (fs.statSync(entryPath).isDirectory()) {
        const settingsPath = path.join(entryPath, 'settings.json');
        if (fs.existsSync(settingsPath)) {
          configs.push({ name: entry, dir: entryPath, isMaster: false });
        }
      }
    }
  }

  return configs;
}

/**
 * Read and parse a settings.json. Returns null when the file is absent or
 * does not parse — a target that cannot be read must be skipped, not guessed at.
 */
function readSettings(dir) {
  const settingsPath = path.join(dir, 'settings.json');
  if (!fs.existsSync(settingsPath)) {
    return null;
  }
  try {
    const content = fs.readFileSync(settingsPath, 'utf8');
    return JSON.parse(content);
  } catch (e) {
    return null;
  }
}

/**
 * List the real skill directory names under <dir>/skills, excluding
 * IGNORE_SKILLS and anything that is not a directory.
 * Returns [] when there is no skills directory.
 */
function listSkills(dir) {
  const skillsPath = path.join(dir, 'skills');
  if (!fs.existsSync(skillsPath) || !fs.statSync(skillsPath).isDirectory()) {
    return [];
  }
  const entries = fs.readdirSync(skillsPath);
  return entries.filter(name => {
    if (IGNORE_SKILLS.includes(name)) {
      return false;
    }
    const fullPath = path.join(skillsPath, name);
    return fs.statSync(fullPath).isDirectory();
  });
}

/**
 * Work out what a sync would change, without changing anything.
 *
 * @param configs from discoverConfigs()
 * @returns {
 *   settings: array of { target, key, from, to },   // shared keys that differ
 *   skills:   array of { target, skill },           // skills missing from a target
 *   warnings: array of string,                      // things found only in a target
 *   unreadable: array of string                     // targets whose settings.json failed to parse
 * }
 */
function planSync(configs) {
  const plan = {
    settings: [],
    skills: [],
    warnings: [],
    unreadable: [],
    hooks: []
  };

  const masterConfig = configs.find(c => c.isMaster);
  if (!masterConfig) {
    plan.warnings.push('No master config found; nothing to sync.');
    return plan;
  }

  const masterSettings = readSettings(masterConfig.dir);
  if (!masterSettings) {
    plan.warnings.push(`Master config ${masterConfig.name} settings.json is unreadable; cannot sync.`);
    return plan;
  }

  const masterSkills = listSkills(masterConfig.dir);

  for (const config of configs) {
    if (config.isMaster) continue;

    const targetSettings = readSettings(config.dir);
    if (!targetSettings) {
      plan.unreadable.push(config.name);
      continue;
    }

    const targetSkills = listSkills(config.dir);

    // Settings diff
    for (const key of Object.keys(masterSettings)) {
      if (PER_PROFILE_KEYS.includes(key)) continue;
      if (GRANULAR_KEYS.includes(key)) continue;

      const masterVal = masterSettings[key];
      const targetVal = targetSettings[key];

      if (targetVal === undefined) {
        plan.settings.push({
          target: config.name,
          key,
          from: undefined,
          to: masterVal
        });
      } else if (JSON.stringify(masterVal) !== JSON.stringify(targetVal)) {
        plan.settings.push({
          target: config.name,
          key,
          from: targetVal,
          to: masterVal
        });
      }
    }

    // Skills diff
    for (const skill of masterSkills) {
      if (!targetSkills.includes(skill)) {
        plan.skills.push({
          target: config.name,
          skill
        });
      }
    }

    // Warnings: keys in target but not master (excluding per-profile)
    for (const key of Object.keys(targetSettings)) {
      if (PER_PROFILE_KEYS.includes(key)) continue;
      if (GRANULAR_KEYS.includes(key)) continue;
      if (!(key in masterSettings)) {
        plan.warnings.push(`${config.name}: ${key} exists here but not in the master; left alone`);
      }
    }

    // Warnings: skills in target but not master
    for (const skill of targetSkills) {
      if (!masterSkills.includes(skill)) {
        plan.warnings.push(`${config.name}: ${skill} exists here but not in the master; left alone`);
      }
    }

    // Hooks diff
    const hookAdditions = planHooks(masterSettings.hooks, targetSettings.hooks);
    for (const item of hookAdditions) {
      plan.hooks.push({
        target: config.name,
        event: item.event,
        matcher: item.matcher,
        hook: item.hook
      });
    }
  }

  return plan;
}

/**
 * Render a plan as human-readable lines. Returns an array of strings.
 * When the plan changes nothing, the only line is 'nothing to sync'.
 */
function formatPlan(plan) {
  const lines = [];

  if (plan.settings.length === 0 && plan.skills.length === 0 && plan.hooks.length === 0 && plan.warnings.length === 0 && plan.unreadable.length === 0) {
    return ['nothing to sync'];
  }

  // Group settings by target
  const settingsByTarget = {};
  for (const item of plan.settings) {
    if (!settingsByTarget[item.target]) settingsByTarget[item.target] = [];
    settingsByTarget[item.target].push(item);
  }

  for (const target of Object.keys(settingsByTarget).sort()) {
    lines.push(`[${target}] Settings:`);
    for (const item of settingsByTarget[target]) {
      const fromStr = item.from === undefined ? 'missing' : JSON.stringify(item.from);
      const toStr = JSON.stringify(item.to);
      lines.push(`  ${item.key}: ${fromStr} -> ${toStr}`);
    }
  }

  // Group skills by target
  const skillsByTarget = {};
  for (const item of plan.skills) {
    if (!skillsByTarget[item.target]) skillsByTarget[item.target] = [];
    skillsByTarget[item.target].push(item);
  }

  for (const target of Object.keys(skillsByTarget).sort()) {
    lines.push(`[${target}] Skills:`);
    for (const item of skillsByTarget[target]) {
      lines.push(`  ${item.skill}`);
    }
  }

  // Group hooks by target
  const hooksByTarget = {};
  for (const item of plan.hooks) {
    if (!hooksByTarget[item.target]) hooksByTarget[item.target] = [];
    hooksByTarget[item.target].push(item);
  }

  for (const target of Object.keys(hooksByTarget).sort()) {
    lines.push(`[${target}] Hooks:`);
    for (const item of hooksByTarget[target]) {
      lines.push(`  ${item.event}: ${item.hook}`);
    }
  }

  // Warnings
  if (plan.warnings.length > 0) {
    lines.push('Warnings:');
    for (const warning of plan.warnings) {
      lines.push(`  ${warning}`);
    }
  }

  // Unreadable
  if (plan.unreadable.length > 0) {
    lines.push('Unreadable:');
    for (const target of plan.unreadable) {
      lines.push(`  ${target}`);
    }
  }

  return lines;
}

/**
 * Apply a plan. Backs up each settings.json it is about to change to
 * "<path>.bak.sync" first, then writes the merged object with
 * JSON.stringify(obj, null, 2). Copies each missing skill directory
 * recursively.
 *
 * Never deletes anything. Never touches PER_PROFILE_KEYS.
 *
 * @returns { changed: array of string, failed: array of string }
 */
function applySync(configs, plan) {
  const changed = [];
  const failed = [];

  const masterConfig = configs.find(c => c.isMaster);
  if (!masterConfig) {
    failed.push('No master config found.');
    return { changed, failed };
  }

  const masterSettings = readSettings(masterConfig.dir);
  if (!masterSettings) {
    failed.push('Master settings unreadable.');
    return { changed, failed };
  }

  const masterSkills = listSkills(masterConfig.dir);

  for (const config of configs) {
    if (config.isMaster) continue;

    try {
      const targetSettings = readSettings(config.dir);
      if (!targetSettings) {
        failed.push(`${config.name}: settings.json unreadable or missing.`);
        continue;
      }

      // Apply settings changes
      let settingsChanged = false;
      for (const item of plan.settings) {
        if (item.target !== config.name) continue;
        if (PER_PROFILE_KEYS.includes(item.key)) continue;
        targetSettings[item.key] = item.to;
        settingsChanged = true;
      }

      // Apply hooks changes
      let hooksAdded = 0;
      const targetHooks = plan.hooks.filter(h => h.target === config.name);
      if (targetHooks.length > 0) {
        hooksAdded = applyHookAdditions(targetSettings, targetHooks);
        if (hooksAdded > 0) {
          settingsChanged = true;
          changed.push(`${config.name}: ${hooksAdded} hook(s) added`);
        }
      }

      if (settingsChanged) {
        const settingsPath = path.join(config.dir, 'settings.json');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = `${settingsPath}.bak.sync.${stamp}`;
        if (fs.existsSync(settingsPath)) {
          fs.copyFileSync(settingsPath, backupPath);
        }
        fs.writeFileSync(settingsPath, JSON.stringify(targetSettings, null, 2), 'utf8');
        if (hooksAdded === 0) {
          changed.push(`${config.name}: settings updated`);
        }
      }

      // Apply skills changes
      for (const item of plan.skills) {
        if (item.target !== config.name) continue;
        const srcSkillPath = path.join(masterConfig.dir, 'skills', item.skill);
        const dstSkillPath = path.join(config.dir, 'skills', item.skill);
        if (!fs.existsSync(dstSkillPath)) {
          copyDirSync(srcSkillPath, dstSkillPath);
          changed.push(`${config.name}: skill ${item.skill} copied`);
        }
      }

    } catch (e) {
      failed.push(`${config.name}: ${e.message}`);
    }
  }

  return { changed, failed };
}

/** Recursively copy a directory. Creates the destination if missing. */
function copyDirSync(src, dst) {
  if (!fs.existsSync(dst)) {
    fs.mkdirSync(dst, { recursive: true });
  }
  const entries = fs.readdirSync(src);
  for (const entry of entries) {
    const srcPath = path.join(src, entry);
    const dstPath = path.join(dst, entry);
    const stat = fs.statSync(srcPath);
    if (stat.isDirectory()) {
      copyDirSync(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

/**
 * Option C hook merging: individual hook commands propagate between configs,
 * Orca's own hooks do not, and nothing is ever removed.
 */
function planHooks(masterHooks, targetHooks) {
  if (!masterHooks) return [];
  if (!targetHooks) targetHooks = {};

  var result = [];
  var eventNames = Object.keys(masterHooks);

  for (var i = 0; i < eventNames.length; i++) {
    var event = eventNames[i];
    var masterEntries = masterHooks[event];
    if (!Array.isArray(masterEntries)) continue;

    var targetEntries = targetHooks[event];
    var targetCommands = [];
    if (Array.isArray(targetEntries)) {
      for (var j = 0; j < targetEntries.length; j++) {
        var tEntry = targetEntries[j];
        if (tEntry && Array.isArray(tEntry.hooks)) {
          for (var k = 0; k < tEntry.hooks.length; k++) {
            var tHook = tEntry.hooks[k];
            if (tHook && typeof tHook.command === 'string') {
              targetCommands.push(tHook.command);
            }
          }
        }
      }
    }

    for (var m = 0; m < masterEntries.length; m++) {
      var mEntry = masterEntries[m];
      if (!mEntry || !Array.isArray(mEntry.hooks)) continue;

      var matcher = mEntry.matcher || '';

      for (var n = 0; n < mEntry.hooks.length; n++) {
        var hook = mEntry.hooks[n];
        if (!hook || typeof hook.command !== 'string') continue;

        if (hook.command.indexOf('.orca/agent-hooks') !== -1) continue;

        var isPresent = false;
        for (var p = 0; p < targetCommands.length; p++) {
          if (targetCommands[p] === hook.command) {
            isPresent = true;
            break;
          }
        }

        if (!isPresent) {
          result.push({
            event: event,
            matcher: matcher,
            hook: hook
          });
        }
      }
    }
  }

  return result;
}

function applyHookAdditions(settings, additions) {
  if (!additions || !Array.isArray(additions) || additions.length === 0) return 0;
  if (!settings.hooks) settings.hooks = {};

  var count = 0;

  for (var i = 0; i < additions.length; i++) {
    var plan = additions[i];
    var event = plan.event;
    var matcher = plan.matcher;
    var hook = plan.hook;

    if (!settings.hooks[event]) settings.hooks[event] = [];

    var entries = settings.hooks[event];
    var foundEntry = null;

    for (var j = 0; j < entries.length; j++) {
      var entry = entries[j];
      if (entry && (entry.matcher || '') === matcher) {
        foundEntry = entry;
        break;
      }
    }

    if (!foundEntry) {
      foundEntry = {};
      if (matcher !== '') {
        foundEntry.matcher = matcher;
      }
      entries.push(foundEntry);
    }

    if (!foundEntry.hooks) foundEntry.hooks = [];

    var commandExists = false;
    for (var e = 0; e < entries.length && !commandExists; e++) {
      var scan = entries[e];
      if (!scan || !Array.isArray(scan.hooks)) continue;
      for (var k = 0; k < scan.hooks.length; k++) {
        if (scan.hooks[k] && scan.hooks[k].command === hook.command) {
          commandExists = true;
          break;
        }
      }
    }

    if (!commandExists) {
      foundEntry.hooks.push(hook);
      count++;
    }
  }

  return count;
}

module.exports = {
  discoverConfigs, readSettings, listSkills, planSync, formatPlan, applySync,
  copyDirSync, PER_PROFILE_KEYS, IGNORE_SKILLS, GRANULAR_KEYS, planHooks, applyHookAdditions,
};
