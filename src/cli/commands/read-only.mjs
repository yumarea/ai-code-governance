import { printVerification, verificationSummary } from '../verification-summary.mjs';
import path from 'node:path';
import { readText, writeGateReport } from '../../adapters/filesystem/index.mjs';
import { PACKAGE_ROOT } from '../../constants.mjs';
import { checkProject, printCheck } from '../../checker.mjs';
import { scanProject } from '../../scanner.mjs';
import { usageError } from '../../kernel/index.mjs';
import { withRuntimeVector } from '../../shared/index.mjs';
import { resolveActiveRuntimeVector } from '../capability-loader.mjs';

async function loadExistingConfigSafe(root) {
  try {
    const { loadExistingConfig } = await import('../shared.mjs');
    return loadExistingConfig(root);
  } catch {
    return null;
  }
}

export async function doctorCommand(target, options) {
  const [
    { doctor, printDoctor },
    { loadRepositoryConfigForEdition, probeAdvancedProviderStatus },
    { addReadOnlyGuidance, printHumanGuidance, resolveLocale },
  ] = await Promise.all([
    import('../../doctor.mjs'),
    import('../capability-loader.mjs'),
    import('../read-only-guidance.mjs'),
  ]);
  let result;
  try {
    const scan = scanProject(target, { probeEnvironment: true });
    const config = (await loadExistingConfigSafe(scan.root)) ?? loadRepositoryConfigForEdition(scan.root);
    const locale = resolveLocale(options.locale, config);
    const advancedEdition = await probeAdvancedProviderStatus({ target: scan.root, config });
    result = addReadOnlyGuidance('doctor', doctor(scan, { locale, extraSkillRoots: config?.skillPaths ?? [], config, advancedEdition }), scan, { locale, config });
  } catch (error) { result = { ok: false, status: 'error', errors: [error.message] }; }
  const reportPath = options['no-write-report'] ? null : writeGateReport(path.resolve(target), 'doctor', result);
  if (result.status === 'error') console.log(JSON.stringify({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, null, 2));
  else if (options.json) printDoctor({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, true);
  else { printHumanGuidance(result); if (reportPath) console.log(`REPORT: ${reportPath}`); }
  if (options.enforce && !result.ok) process.exitCode = 1;
}

export async function assessCommand(target, options) {
  const [{ assessmentSummary }, { addReadOnlyGuidance, printHumanGuidance }] = await Promise.all([
    import('../../project-assessment.mjs'),
    import('../read-only-guidance.mjs'),
  ]);
  const scan = scanProject(target);
  const result = addReadOnlyGuidance('assess', assessmentSummary(scan), scan, { locale: options.locale, config: await loadExistingConfigSafe(scan.root) });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printHumanGuidance(result);
}

export async function architectureCommand(target, options) {
  const [{ assessArchitecture }, { addReadOnlyGuidance, printHumanGuidance }] = await Promise.all([
    import('../../architecture-assessment.mjs'),
    import('../read-only-guidance.mjs'),
  ]);
  const scan = scanProject(target);
  const result = addReadOnlyGuidance('architecture', assessArchitecture(scan), scan, { locale: options.locale, config: await loadExistingConfigSafe(scan.root) });
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else printHumanGuidance(result);
}

export async function standardsCommand(target) {
  const [{ technicalStandardsSummary }, { configForStandards }] = await Promise.all([
    import('../../technical-standards.mjs'),
    import('../shared.mjs'),
  ]);
  const scan = scanProject(target);
  console.log(JSON.stringify(technicalStandardsSummary(scan, configForStandards(scan)), null, 2));
}

export async function teamCommand(target, options) {
  const { resolveLocale } = await import('../read-only-guidance.mjs');
  if (options.guide) {
    if (options.config || options.evidence || options.enforce || options.json) {
      throw usageError('Team --guide only accepts --locale.');
    }
    const { findLocalSkill } = await import('../../modules/skills/index.mjs');
    const locale = resolveLocale(options.locale, null);
    const filename = locale === 'zh-CN' ? 'task-team-delivery.zh-CN.md' : 'task-team-delivery.md';
    process.stdout.write(readText(path.join(PACKAGE_ROOT, 'docs/internal/reference', filename)));
    const localTaskTeam = findLocalSkill('task-team', { root: process.cwd() });
    if (localTaskTeam) {
      process.stdout.write(`\n${localTaskTeam.entryPath}\n`);
    } else {
      const hint = locale === 'zh-CN'
        ? 'task-team Skill：本地未安装（可从 https://github.com/yumarea/task-team 独立安装到 ~/.agents/skills/task-team 或客户端的 Skills 目录）。'
        : 'task-team Skill: not installed locally (install independently from https://github.com/yumarea/task-team into ~/.agents/skills/task-team or your client\'s Skills directory).';
      process.stdout.write(`\n${hint}\n`);
    }
    return;
  }
  if (options.locale) throw usageError('Team --locale requires --guide.');
  const [{ readTeamConfig, teamRecommendation }, { checkTaskTeamDelivery, planTaskTeam }] = await Promise.all([
    import('../../team-recommendation.mjs'),
    import('../../modules/team/task-delivery.mjs'),
  ]);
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

export async function checkCommand(target, options) {
  let result;
  try {
    const runtimeVector = await resolveActiveRuntimeVector(target);
    result = withRuntimeVector(runtimeVector, () => checkProject(scanProject(target)));
  } catch (error) { result = { ok: false, status: 'error', errors: [error.message], warnings: [] }; }
  result.summary = verificationSummary(result, 'check');
  const reportPath = options['no-write-report'] ? null : writeGateReport(path.resolve(target), 'check', result);
  const output = { ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' };
  if (!printVerification(output, options)) {
    if (result.status === 'error') console.log(JSON.stringify(output, null, 2));
    else printCheck(output, Boolean(options.json));
  }
  if (!options.json && reportPath) console.log(`REPORT: ${reportPath}`);
  if (options.enforce && !result.ok) process.exitCode = 1;
}
