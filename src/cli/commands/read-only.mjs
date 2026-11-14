import path from 'node:path';
import { readText, writeGateReport } from '../../adapters/filesystem/index.mjs';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { assessArchitecture } from '../../architecture-assessment.mjs';
import { checkProject, printCheck } from '../../checker.mjs';
import { doctor, printDoctor } from '../../doctor.mjs';
import { assessmentSummary } from '../../project-assessment.mjs';
import { scanProject } from '../../scanner.mjs';
import { technicalStandardsSummary } from '../../technical-standards.mjs';
import { readTeamConfig, teamRecommendation } from '../../team-recommendation.mjs';
import { checkTaskTeamDelivery, planTaskTeam } from '../../modules/team/task-delivery.mjs';
import { TASK_TEAM_SKILL_BUNDLE_ENTRY } from '../../modules/governance/task-team-skill.mjs';
import { usageError } from '../../kernel/index.mjs';
import { addReadOnlyGuidance, printHumanGuidance, resolveLocale } from '../read-only-guidance.mjs';
import { configForStandards, loadExistingConfig } from '../shared.mjs';

function existingConfigForGuidance(scan) {
  try {
    return loadExistingConfig(scan.root);
  } catch {
    return null;
  }
}

export function doctorCommand(target, options) {
  let result;
  try {
    const scan = scanProject(target, { probeEnvironment: true });
    const config = existingConfigForGuidance(scan);
    const locale = resolveLocale(options.locale, config);
    result = addReadOnlyGuidance('doctor', doctor(scan, { locale }), scan, { locale, config });
  } catch (error) { result = { ok: false, status: 'error', errors: [error.message] }; }
  const reportPath = writeGateReport(path.resolve(target), 'doctor', result);
  if (result.status === 'error') console.log(JSON.stringify({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, null, 2));
  else if (options.json) printDoctor({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, true);
  else { printHumanGuidance(result); console.log(`REPORT: ${reportPath}`); }
  if (options.enforce && !result.ok) process.exitCode = 1;
}

export function assessCommand(target, options) {
  const scan = scanProject(target);
  const result = addReadOnlyGuidance('assess', assessmentSummary(scan), scan, { locale: options.locale, config: existingConfigForGuidance(scan) });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printHumanGuidance(result);
}

export function architectureCommand(target, options) {
  const scan = scanProject(target);
  const result = addReadOnlyGuidance('architecture', assessArchitecture(scan), scan, { locale: options.locale, config: existingConfigForGuidance(scan) });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printHumanGuidance(result);
}

export function standardsCommand(target) {
  const scan = scanProject(target);
  console.log(JSON.stringify(technicalStandardsSummary(scan, configForStandards(scan)), null, 2));
}

export function teamCommand(target, options) {
  if (options.guide) {
    if (options.config || options.evidence || options.enforce || options.json) {
      throw usageError('Team --guide only accepts --locale.');
    }
    const locale = resolveLocale(options.locale, null);
    const filename = locale === 'zh-CN' ? 'task-team-delivery.zh-CN.md' : 'task-team-delivery.md';
    process.stdout.write(readText(path.join(PACKAGE_ROOT, 'docs/internal/reference', filename)));
    process.stdout.write(`\n${TASK_TEAM_SKILL_BUNDLE_ENTRY}\n`);
    return;
  }
  if (options.locale) throw usageError('Team --locale requires --guide.');
  const root = path.resolve(target);
  const config = readTeamConfig(root, options.config);
  if (config?.teamScope !== 'task') {
    if (options.evidence || options.enforce) throw usageError('Team --evidence and --enforce require teamScope "task".');
    console.log(JSON.stringify(teamRecommendation(root, config), null, 2));
    return;
  }
  if (options.enforce && !options.evidence) throw usageError('Team --enforce requires --evidence.');
  const plan = planTaskTeam(config);
  const result = options.evidence ? checkTaskTeamDelivery(root, plan, options.evidence) : plan;
  console.log(JSON.stringify(result, null, 2));
  if (options.enforce && result.status !== 'delivery-checked') process.exitCode = 1;
}

export function checkCommand(target, options) {
  let result;
  try { result = checkProject(scanProject(target)); }
  catch (error) { result = { ok: false, status: 'error', errors: [error.message], warnings: [] }; }
  const reportPath = writeGateReport(path.resolve(target), 'check', result);
  if (result.status === 'error') console.log(JSON.stringify({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, null, 2));
  else printCheck({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, Boolean(options.json));
  if (!options.json) console.log(`REPORT: ${reportPath}`);
  if (options.enforce && !result.ok) process.exitCode = 1;
}
