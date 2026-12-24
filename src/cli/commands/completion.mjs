import { printVerification, verificationSummary } from '../verification-summary.mjs';
import { inspectCommitHook, installCommitHook, prepareCommitHookInstall, requiresObservation, runCompletion } from '../../commit-completion.mjs';
import { runReleaseAcceptance } from '../../release-acceptance.mjs';
import { usageError } from '../../kernel/index.mjs';
import { loadAdvancedCapabilities, resolveActiveRuntimeVector } from '../capability-loader.mjs';
import { withRuntimeVector } from '../../shared/index.mjs';
import path from 'node:path';
import { writeGateReport } from '../../adapters/filesystem/index.mjs';

function printCompletion(result, json) {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.preflight?.status === 'blocked') {
    console.log(`completion_gate=fail mode=${result.mode}`);
    console.log(`preflight=blocked code=${result.preflight.code}`);
    console.log(`PREFLIGHT_GAP: ${result.preflight.reason}`);
    console.log(`NEXT_ACTION: ${result.preflight.remediation}`);
    for (const boundary of result.boundaries) console.log(`BOUNDARY: ${boundary}`);
    return;
  }
  console.log(`PRODUCTION_READINESS=${result.productionReadiness.state} constraint_evidence=${result.productionReadiness.constraintEvidence.status}`);
  printVerification(result, {});
  console.log(`CLAIM_BOUNDARY: ${result.claimBoundary}`);
  console.log(`completion_gate=${result.ok ? 'pass' : 'fail'} mode=${result.mode}`);
  console.log(`task_route=${result.taskRoute.status} declared=${result.taskRoute.declaredLevel ?? 'omitted'} minimum=${result.taskRoute.minimumLevel}`);
  for (const reason of result.taskRoute.reasons) console.log(`TASK_ROUTE: ${reason}`);
  console.log(`task_approval=${result.taskApproval.status} review_mode=${result.taskApproval.review?.mode ?? 'unknown'} plan_hash=${result.taskApproval.plan?.planHash ?? 'unavailable'}`);
  for (const gap of result.taskApproval.gaps) console.log(`APPROVAL_GAP: ${gap}`);
  console.log(`work_unit=${result.workUnit.status}`);
  for (const issue of result.workUnit.issues) console.log(`WORK_UNIT_GAP: ${issue}`);
  if (result.observation) {
    console.log(`observation=${result.observation.status} run=${result.observation.runId ?? 'none'}`);
    console.log(`OBSERVATION_SCOPE: ${result.observation.scope}`);
    for (const item of result.observation.cases ?? []) console.log(`OBSERVATION_CASE: ${item.id} ${item.workUnitCaseId} ${item.status}`);
    for (const issue of result.observation.issues) console.log(`OBSERVATION_GAP: ${issue}`);
  }
  console.log(`flow_evidence=${result.flow?.status ?? 'missing'} requirement=${result.flow?.requirement?.path ?? 'none'} plan=${result.flow?.plan?.path ?? 'none'}`);
  for (const gap of result.flow?.gaps ?? []) console.log(`FLOW_GAP: ${gap}`);
  if (result.stagedFiles.length > 0) console.log(`staged_files=${result.stagedFiles.join(',')}`);
  console.log(`governance=${result.governance.ok ? 'pass' : 'fail'} project_verification=${result.projectVerification.status}`);
  for (const warning of result.governance.warnings) console.warn(`WARN: ${warning}`);
  for (const error of result.governance.errors) console.error(`FAIL: ${error}`);
  for (const boundary of result.boundaries) console.log(`BOUNDARY: ${boundary}`);
  console.log(`GENERATION: ${result.generation.boundary}`);
}

export async function completeCommand(target, options) {
  let result;
  const resolvedRoot = path.resolve(target);
  const fromGitHook = Boolean(options['from-git-hook']);
  const enforce = Boolean(options.enforce);
  const receipt = options.receipt ?? null;
  const needsObservation = receipt !== null || requiresObservation(resolvedRoot, receipt);
  const failClosed = receipt !== null || (!fromGitHook && needsObservation);
  let advancedCompletionHooks = null;
  let advancedHookError = null;
  if (!fromGitHook && needsObservation) {
    try {
      const loaded = await loadAdvancedCapabilities({ target: resolvedRoot, capability: 'delivery.test-case.replay' });
      advancedCompletionHooks = loaded.registration.completionHooks;
    } catch (error) {
      advancedHookError = error;
    }
  }
  let runtimeVector = null;
  if (!fromGitHook) {
    runtimeVector = await resolveActiveRuntimeVector(resolvedRoot);
  }
  try {
    result = withRuntimeVector(runtimeVector, () => runCompletion(target, { fromGitHook, enforce, receipt, advancedCompletionHooks, advancedHookError, verificationCommand: options.verify ?? null, taskLevel: options['task-level'] ?? null, reviewMode: options['review-mode'] ?? null, approvalEvidence: options['approval-evidence'] ?? null, approve: options.approve ?? null, workUnit: options['work-unit'] ?? null }));
  } catch (error) {
    result = { ok: false, status: 'error', errors: [error.message] };
  }
  result.summary = verificationSummary(result, 'complete');
  const reportPath = writeGateReport(resolvedRoot, 'complete', result);
  const output = { ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' };
  if (!options.summary || !printVerification(output, options)) {
    if (result.status === 'error') console.log(JSON.stringify(output, null, 2));
    else printCompletion(output, Boolean(options.json));
  }
  if (!options.json) console.log(`REPORT: ${reportPath}`);
  if ((enforce || failClosed || result.observation?.status === 'BLOCKED') && !result.ok) process.exitCode = 1;
}

export function hookCommand(target, action, options) {
  if (action === 'status') {
    const inspected = inspectCommitHook(target);
    console.log(JSON.stringify({ target: inspected.targetRoot, hookPath: inspected.hookPath, status: inspected.hookStatus, marker: 'ai-code-governance:pre-commit-v1' }, null, 2));
    return;
  }
  const plan = prepareCommitHookInstall(target);
  if (!options.yes) throw usageError('Installing a Git pre-commit hook requires --yes. Run aicg hook status first to inspect the target hook path.');
  const installed = installCommitHook(plan);
  console.log(JSON.stringify({ planHash: plan.planHash, installed, verification: plan.verification, boundaries: plan.boundaries }, null, 2));
}

export async function releaseCheckCommand(target, options) {
  const root = path.resolve(target);
  const strict = requiresObservation(root, options.receipt ?? null)
    || options.acceptance !== undefined || process.env.AICG_ACCEPTANCE_SHA256 !== undefined;
  if (!options.type) throw usageError('release-check requires --type bugfix, feature, or major.');
  let advancedReleaseHooks = null;
  let advancedHookError = null;
  if (strict) {
    try {
      const loaded = await loadAdvancedCapabilities({ target: root, capability: 'delivery.test-case.replay' });
      advancedReleaseHooks = loaded.registration.releaseHooks;
    } catch (error) {
      advancedHookError = error;
    }
  }
  let result;
  try {
    result = runReleaseAcceptance(target, {
      enforce: Boolean(options.enforce), receipt: options.receipt, workUnit: options['work-unit'], acceptance: options.acceptance,
      advancedReleaseHooks, advancedHookError,
      changeType: options.type,
      evidencePath: options.evidence ?? null,
      replayCommands: Boolean(options.replay),
      replayApproval: options.approve ?? null,
    });
  } catch (error) {
    result = { ok: false, status: 'error', errors: [error.message] };
  }
  const reportPath = writeGateReport(root, 'release-check', result);
  console.log(JSON.stringify({ ...result, reportPath, gateMode: options.enforce ? 'enforce' : 'report' }, null, 2));
  if ((options.enforce || strict) && !result.ok) process.exitCode = 1;
}
