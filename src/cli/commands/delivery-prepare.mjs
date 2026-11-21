import path from 'node:path';
import { readTaskAssessment } from '../../modules/governance/task-semantics.mjs';
import { planTask } from './task-plan.mjs';
import { prepareDeliveryArtifacts } from '../../modules/governance/delivery-preparation.mjs';
import { recordOwnerDecision } from '../../modules/governance/owner-decisions.mjs';
import { assessDeliveryOwnerDecisions } from '../../modules/governance/project-direction.mjs';
import { assessHomepageDesign, recordHomepageDesign } from '../../modules/governance/homepage-design.mjs';
import { loadExistingConfig } from '../shared.mjs';
import { usageError } from '../../kernel/index.mjs';

function routeDelivery(root, options) {
  return planTask(root, { text: options.text, assessment: readTaskAssessment(root, options.assessment, options.text), paths: options.paths?.split(',').filter(Boolean) ?? [],
    taskKind: options['task-kind'] ?? 'feature', bugfix: options.bugfix ? JSON.parse(options.bugfix) : null });
}

export function deliveryPrepareCommand(target, options) {
  if (!options.text || !options.scope) throw usageError('delivery prepare requires --text and --scope; --yes creates missing drafts, otherwise preview only.');
  const root = path.resolve(target);
  const config = loadExistingConfig(root) ?? {};
  const task = routeDelivery(root, options);
  if (task.route.readiness !== 'ready-for-owner-confirmation') {
    const result = { status: task.status, readiness: task.route.readiness, implementationReadiness: task.route.readiness, route: task.route, semanticAssessment: task.assessment, semanticRequest: task.semanticRequest, nextAction: task.nextAction, findings: [{ code: task.status, message: 'Host semantic interpretation is required before delivery preparation or assessment.' }], execution: 'not-run', verification: 'unverified' };
    console.log(JSON.stringify(result, null, 2));
    if (options.enforce) process.exitCode = 1;
    return result;
  }
  const result = prepareDeliveryArtifacts(root, { delivery: task.delivery, scope: options.scope, text: options.text,
    caseRoot: config.testing?.caseRoot, caseFormat: config.testing?.caseFormat, reportRoot: config.testing?.reportRoot, language: config.artifactLanguage, write: options.yes === true });
  result.semanticAssessment = task.assessment;
  result.route = task.route;
  console.log(JSON.stringify({ ...result, delivery: task.delivery }, null, 2));
  return result;
}

export function deliverySelectDesignCommand(target, options) {
  if (!options.text || !options.scope) throw usageError('delivery select-design requires --text and --scope matching the reviewed task.');
  const root = path.resolve(target);
  const task = routeDelivery(root, options);
  if (task.route.readiness !== 'ready-for-owner-confirmation') throw usageError('Host semantic interpretation is required before recording a choice. Repeat with --assessment.');
  if (!task.delivery.homepageDesignRequired) throw usageError('The selected route does not require a homepage design selection.');
  const ownerDecisions = assessDeliveryOwnerDecisions(root, options.scope, task.delivery).review;
  const homepageDesign = recordHomepageDesign(root, { scope: options.scope,
    choice: options.choice, approve: options.approve, dimensions: task.delivery.homepageDesignDimensions });
  const result = { homepageDesign, ownerDecisions,
    planningReadiness: ownerDecisions.pending.length ? 'blocked-on-owner-decisions' : 'ready-for-planning' };
  console.log(JSON.stringify(result, null, 2));
  return result;
}

export function deliveryChooseCommand(target, options) {
  if (!options.text || !options.scope) throw usageError('delivery choose requires --text and --scope matching the reviewed task.');
  const root = path.resolve(target);
  const { route, delivery } = routeDelivery(root, options);
  if (route.readiness !== 'ready-for-owner-confirmation') throw usageError('Host semantic interpretation is required before recording a choice. Repeat with --assessment.');
  if (!['L2', 'L3'].includes(delivery.level)) throw usageError('The selected task route does not have a material owner decision stage.');
  const { proposed } = assessDeliveryOwnerDecisions(root, options.scope, delivery);
  const homepageDesign = delivery.homepageDesignRequired
    ? assessHomepageDesign(root, options.scope, { dimensions: delivery.homepageDesignDimensions }) : null;
  recordOwnerDecision(root, { scope: options.scope, proposed, id: options.id, choice: options.choice, approve: options.approve });
  const ownerDecisions = assessDeliveryOwnerDecisions(root, options.scope, delivery).review;
  const planningReadiness = ownerDecisions.pending.length ? 'blocked-on-owner-decisions'
    : homepageDesign && homepageDesign.status !== 'selected' ? 'blocked-on-homepage-design' : 'ready-for-planning';
  const result = { ownerDecisions, planningReadiness, ...(homepageDesign ? { homepageDesign } : {}) };
  console.log(JSON.stringify(result, null, 2));
  return result;
}
