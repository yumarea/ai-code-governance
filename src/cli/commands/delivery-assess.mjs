import { readTaskAssessment } from '../../modules/governance/task-semantics.mjs';
import path from 'node:path';
import { planTask } from './task-plan.mjs';
import { assessDeliveryArtifacts } from '../../modules/governance/delivery-assessment.mjs';
import { loadExistingConfig } from '../shared.mjs';
import { usageError } from '../../kernel/index.mjs';

export function deliveryAssessCommand(target, options) {
  if (!options.text || !options.scope) throw usageError('delivery assess requires --text and --scope matching the prepared task.');
  const root = path.resolve(target);
  const config = loadExistingConfig(root) ?? {};
  const task = planTask(root, { text: options.text, assessment: readTaskAssessment(root, options.assessment, options.text), paths: options.paths?.split(',').filter(Boolean) ?? [], taskKind: options['task-kind'] ?? 'feature', bugfix: options.bugfix ? JSON.parse(options.bugfix) : null });
  if (task.route.readiness !== 'ready-for-owner-confirmation') {
    const result = { status: task.status, readiness: task.route.readiness, implementationReadiness: task.route.readiness, route: task.route, semanticAssessment: task.assessment, semanticRequest: task.semanticRequest, nextAction: task.nextAction, findings: [{ code: task.status, message: 'Host semantic interpretation is required before delivery preparation or assessment.' }], execution: 'not-run', verification: 'unverified' };
    console.log(JSON.stringify(result, null, 2));
    if (options.enforce) process.exitCode = 1;
    return result;
  }
  const result = assessDeliveryArtifacts(root, { delivery: task.delivery, scope: options.scope, text: options.text,
    caseRoot: config.testing?.caseRoot, caseFormat: config.testing?.caseFormat, reportRoot: config.testing?.reportRoot, language: config.artifactLanguage,
    approvalEvidence: options['approval-evidence'], approve: options.approve });
  result.semanticAssessment = task.assessment;
  result.route = task.route;
  console.log(JSON.stringify(result, null, 2));
  if (options.enforce && (result.findings.length || ['awaiting-customer-confirmation', 'blocked-on-homepage-design', 'blocked-on-owner-decisions'].includes(result.implementationReadiness))) process.exitCode = 1;
  return result;
}
