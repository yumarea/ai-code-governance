import { readTaskAssessment, taskSemanticRequest, semanticAssessmentReadiness } from '../../modules/governance/task-semantics.mjs';
import path from 'node:path';
import { CONFIG_PATH } from '../../constants.mjs';
import { lstatSafe, readJson } from '../../adapters/filesystem/index.mjs';
import { defaultConfig, validateConfig } from '../../generator.mjs';
import { usageError } from '../../kernel/index.mjs';
import { buildGovernanceHandoff } from '../../modules/governance/handoff-prompt.mjs';
import { scanProject } from '../../scanner.mjs';
import { loadExistingConfig, mergeConfig, normalizeClientSupport, normalizeConfiguredDraft } from '../shared.mjs';
import { planTask } from './task-plan.mjs';
import { classifyTaskRoute } from '../../modules/governance/task-routing.mjs';
import { buildDeliveryCapabilityPlan } from '../../modules/governance/delivery-capabilities.mjs';
import { buildTaskHandoff } from '../../modules/governance/task-handoff.mjs';

function configuredInput(root, options, allowMissing = false) {
  if (options.config) {
    const absolute = path.isAbsolute(options.config) ? options.config : path.join(root, options.config);
    return { raw: readJson(absolute), phase: absolute === path.join(root, CONFIG_PATH) ? 'applied' : 'configured', configPath: path.relative(root, absolute) || CONFIG_PATH };
  }
  const managed = loadExistingConfig(root);
  if (managed) return { raw: managed, phase: 'applied', configPath: CONFIG_PATH };
  const draft = path.join(root, 'aicg.config.json');
  if (!lstatSafe(draft)?.isFile()) {
    if (allowMissing) return null;
    throw usageError('Governance handoff requires an applied .ai-governance/config.json or a saved aicg.config.json. Complete the base configuration first.');
  }
  return { raw: readJson(draft), phase: 'configured', configPath: 'aicg.config.json' };
}

export function handoffCommand(target, options = {}) {
  const root = path.resolve(target);
  const scan = scanProject(root, { probeEnvironment: false });
  if (options.text !== undefined) {
    if (typeof options.text !== 'string' || !options.text.trim() || options.text.length > 4000) throw usageError('handoff --text requires a nonempty task of at most 4000 characters.');
    if (!/^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(options.scope ?? '')) throw usageError('Task handoff requires --scope with 1-64 uppercase letters, digits, underscores or dashes.');
    const paths = options.paths?.split(',').map((value) => value.trim()).filter(Boolean) ?? [];
    const input = configuredInput(scan.root, options, true);
    const config = input
      ? validateConfig(mergeConfig(defaultConfig(scan), input.phase === 'configured' ? normalizeConfiguredDraft(input.raw) : normalizeClientSupport(input.raw)))
      : null;
    let bugfix = null;
    if (options.bugfix !== undefined) {
      try { bugfix = JSON.parse(options.bugfix); } catch { throw usageError('handoff --bugfix must be a JSON object of booleans.'); }
    }
    const assessment = readTaskAssessment(root, options.assessment, options.text);
    const readiness = semanticAssessmentReadiness(assessment);
    let task = input?.phase === 'applied' ? planTask(scan.root, { text: options.text, assessment, paths, taskKind: options['task-kind'] ?? 'feature', bugfix }) : null;
    if (!task && readiness !== 'ready-for-owner-confirmation') {
      task = { assessment, semanticRequest: taskSemanticRequest(options.text), route: { level: 'L3', readiness, implementationAllowed: false },
        status: assessment ? 'semantic-clarification-required' : 'semantic-assessment-required',
        nextAction: { id: assessment ? 'host-semantic-clarification' : 'host-semantic-assessment', instruction: 'The host must read the semantic prompt, interpret the original task and rerun with --assessment; resolve uncertainty before implementation.' } };
    } else if (!task && !paths.length && assessment.intent === 'read-only') {
      const route = { ...classifyTaskRoute({ mutation: 'none', scope: 'single-file', risk: 'low', clarity: 'clear' }), readiness, implementationAllowed: false };
      task = { route, assessment, semanticRequest: taskSemanticRequest(options.text), delivery: buildDeliveryCapabilityPlan({ route, assessment }) };
    }
    const result = buildTaskHandoff({ root: scan.root, config, phase: input?.phase, configPath: input?.configPath, task, text: options.text, scope: options.scope, paths, locale: options.locale,
      approvalEvidence: options['approval-evidence'], approve: options.approve });
    result.semanticAssessment ??= assessment;
    result.semanticRequest ??= taskSemanticRequest(options.text);
    console.log(options.json ? JSON.stringify(result, null, 2) : result.prompt);
    return result;
  }
  const input = configuredInput(scan.root, options);
  const config = validateConfig(mergeConfig(defaultConfig(scan), input.phase === 'configured' ? normalizeConfiguredDraft(input.raw) : normalizeClientSupport(input.raw)));
  const handoff = buildGovernanceHandoff({ root: scan.root, config, scan, phase: input.phase, configPath: input.configPath, locale: options.locale });
  if (options.json) console.log(JSON.stringify(handoff, null, 2));
  else console.log(`handoff_status=${handoff.status} framework_status=${handoff.frameworkStatus}\n${handoff.prompt}`);
  return handoff;
}
