'use strict';

const { discoverConfigs, planSync, formatPlan, applySync } = require('../syncconfig');

function cmdSync(args) {
  const apply = args.includes('--apply');
  const configs = discoverConfigs();
  if (configs.length === 0) {
    console.log('  no Claude config directories found');
    return 1;
  }
  if (configs.length === 1) {
    console.log('  only one config directory found; nothing to sync against');
    return 0;
  }
  console.log('');
  console.log('  config locations:');
  configs.forEach((c) => {
    console.log('    ' + c.name + (c.isMaster ? ' (master)' : ''));
  });
  const plan = planSync(configs);
  console.log('');
  formatPlan(plan).forEach((line) => {
    console.log('    ' + line);
  });
  const nothingToDo = plan.settings.length === 0 && plan.skills.length === 0;
  if (!apply) {
    if (nothingToDo) {
      console.log('');
      console.log('  everything is in sync');
      return 0;
    }
    console.log('');
    console.log('  preview only - run `lanllm sync --apply` to write these changes');
    return 0;
  }
  if (nothingToDo) {
    console.log('');
    console.log('  nothing to apply');
    return 0;
  }
  const result = applySync(configs, plan);
  console.log('');
  console.log('  applied:');
  result.changed.forEach((item) => {
    console.log('      ' + item);
  });
  if (result.failed.length > 0) {
    console.log('  failed:');
    result.failed.forEach((item) => {
      console.log('      ' + item);
    });
    return 1;
  }
  return 0;
}

module.exports = { cmdSync };
