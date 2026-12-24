import path from 'node:path';
import { buildDevelopmentGuidance } from '../../modules/governance/development-guidance.mjs';
import { queryProjectMemory } from '../../modules/memory/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { scanProject } from '../../scanner.mjs';
import { classifyTaskRoute, minimumTaskLevelFromPaths, securityDomainPaths } from '../../modules/governance/task-routing.mjs';
import { recommendTaskRoles } from '../../modules/governance/task-role-routing.mjs';
import { buildDeliveryCapabilityPlan, readDeliveryAuthority } from '../../modules/governance/delivery-capabilities.mjs';
import { discoverLocalSkills, recommendLocalSkillsForTask, resolveTaskExecutionMode } from '../../modules/skills/index.mjs';
import { assertManagedArchitectureConfigTrusted, loadExistingConfig, mergeConfig } from '../shared.mjs';
import { defaultConfig, validateConfig } from '../../generator.mjs';

import { readTaskAssessment, semanticAssessmentReadiness, taskSemanticRequest, validateTaskAssessment } from '../../modules/governance/task-semantics.mjs';

const LEVELS = ['L0', 'L1', 'L1.5', 'L2', 'L3'];
export function classifyTaskTextIntent(text, assessment) {
  const value = validateTaskAssessment(text, assessment);
  return {
    classification: !value ? 'unknown' : value.intent === 'mixed' ? 'ambiguous-write' : value.intent,
    source: value ? 'host-semantic-assessment' : 'assessment-required',
    evidence: value?.evidence.filter((item) => item.field === 'intent') ?? [],
  };
}

export function planTask(root, { text, paths = [], taskKind = 'feature', bugfix = null, assessment = null, home = null, env = process.env } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.length > 4000) throw usageError('route --text requires a nonempty task of at most 4000 characters.');
  const scan = scanProject(root);
  const existing = loadExistingConfig(scan.root);
  if (!existing) throw usageError('Task role routing requires initialized governance. Run aicg init first.');
  const config = validateConfig(mergeConfig(defaultConfig(scan), existing));
  assertManagedArchitectureConfigTrusted(scan.root, config);
  if (!Array.isArray(paths) || paths.length > 128) throw usageError('route paths must be an array of at most 128 repository-relative paths.');
  const pathLevel = paths.length ? minimumTaskLevelFromPaths(paths, config, { taskKind, bugfix }) : 'L0';
  const securityPaths = securityDomainPaths(paths);
  const securityPathLevel = config.taskRouting?.securityPathLevel;
  const validated = validateTaskAssessment(text, assessment);
  const readiness = semanticAssessmentReadiness(validated);
  const unresolved = readiness !== 'ready-for-owner-confirmation';
  const textIntent = classifyTaskTextIntent(text, validated);
  // Paths describe planned mutations. A conflicting read-only assessment cannot authorize them.
  const conflict = paths.length > 0 && validated?.intent === 'read-only';
  const wantsWrite = paths.length > 0 || !validated || validated.intent !== 'read-only';
  const pathEvidenceMissing = wantsWrite && paths.length === 0;
  const domains = validated?.riskDomains ?? [];
  const securityDomainText = domains.includes('security');
  const domainHigh = wantsWrite && (domains.some((domain) => ['payments', 'migration', 'deployment', 'legal'].includes(domain))
    || (securityDomainText && securityPathLevel !== 'L2'));
  const input = {
    mutation: unresolved ? 'product-behavior' : !wantsWrite ? 'none' : validated.mutation === 'none' ? 'product-behavior' : validated.mutation,
    scope: !wantsWrite ? 'single-file' : validated?.scope === 'unknown' || !validated ? 'single-module' : validated.scope,
    risk: unresolved ? 'high-consequence' : !wantsWrite ? 'low' : domainHigh || pathLevel === 'L3' ? 'high-consequence' : validated.risk,
    clarity: unresolved || conflict ? 'locally-ambiguous' : validated.clarity,
    taskKind, bugfix,
  };
  let classifiedRoute = classifyTaskRoute(input);
  // Recompute the complete profile when deterministic path floors raise the semantic route.
  // Level, approvals and verification must describe the same effective route.
  if (LEVELS.indexOf(pathLevel) > LEVELS.indexOf(classifiedRoute.level)) {
    classifiedRoute = classifyTaskRoute({ ...input,
      mutation: LEVELS.indexOf(pathLevel) >= LEVELS.indexOf('L1.5') ? 'product-behavior' : 'non-production',
      scope: pathLevel === 'L2' ? 'multi-module' : input.scope,
      risk: pathLevel === 'L3' ? 'high-consequence' : input.risk,
    });
  }
  const finalReadiness = conflict ? 'clarification-required' : readiness;
  const route = {
    ...classifiedRoute,
    readiness: finalReadiness,
    implementationAllowed: finalReadiness === 'ready-for-owner-confirmation' && wantsWrite && !pathEvidenceMissing,
    semanticAssessment: validated,
    reasonCodes: [
      ...classifiedRoute.reasonCodes,
      `semantic-assessment:${finalReadiness}`,
      ...(paths.length ? ['path-evidence:changed-paths-priority'] : []),
      ...(conflict ? ['semantic-assessment:path-intent-conflict'] : []),
      ...(pathEvidenceMissing ? ['path-evidence:missing-route-may-underestimate'] : []),
      ...(securityDomainText ? ['semantic-risk:security-domain'] : []),
      ...(securityPaths.length ? ['path-evidence:security-domain'] : []),
      ...(securityPaths.length && securityPathLevel === 'L2' ? ['path-evidence:security-domain-l2-override'] : []),
      ...(paths.length && config.taskRouting?.productionMinimumLevel && ['L2', 'L3'].includes(pathLevel) ? ['path-evidence:project-production-floor'] : []),
    ],
    intentEvidence: {
      ...textIntent,
      effectiveIntent: unresolved ? 'unknown' : wantsWrite ? 'write' : 'read-only',
      changedPathCount: paths.length, pathEvidenceMissing,
      securitySignals: securityDomainText ? ['security'] : [], securityPaths,
    },
  };
  const recommendation = recommendTaskRoles({ taskText: text, changedPaths: paths, route, assessment: validated, availableRoles: config.agentTeam?.enabled ? config.agentTeam.roleProposals : [], taskKind, bugfix, config });
  const effectiveLevel = recommendation.routeEvidence.effectiveLevel;
  const executionPlan = resolveTaskExecutionMode({
    level: effectiveLevel,
    text,
    paths,
    assessment: validated,
  });
  const localDiscovery = discoverLocalSkills({ root: scan.root, extraRoots: config.skillPaths ?? [], home, env });
  const lifecycle = config.initialization?.lifecycle ?? (config.projectMode === 'greenfield' ? 'greenfield' : 'existing');
  const localSkills = recommendLocalSkillsForTask({
    config,
    localSkills: localDiscovery,
    level: effectiveLevel,
    text,
    paths,
    lifecycle,
    assessment: validated,
  });
  const warnings = [];
  if (pathEvidenceMissing) {
    warnings.push('route was planned without --paths; text-only routing cannot see production, security or migration surfaces, so level/risk/approvals may be underestimated. Re-run with --paths <repository-relative paths> before acting.');
  }
  if (securityPaths.length && securityPathLevel === 'L2') {
    warnings.push(`The project sets the security-path floor to L2 (taskRouting.securityPathLevel=L2); the final route is ${effectiveLevel} after all text, path and risk rules. Record the security review (threat/abuse cases, authorization matrix, rotation/expiry) in the task report before completion.`);
  }
  return {
    schemaVersion: 1,
    task: text,
    assessment: validated,
    semanticRequest: taskSemanticRequest(text),
    ...(finalReadiness !== 'ready-for-owner-confirmation' ? { nextAction: { id: validated ? 'host-semantic-clarification' : 'host-semantic-assessment', reason: 'Interpret the exact original request using the host prompt; unresolved meaning does not permit implementation.' } } : {}),
    route: { ...route, level: effectiveLevel, executionMode: executionPlan.mode },
    executionMode: executionPlan.mode,
    executionStrategy: executionPlan,
    ...(warnings.length ? { warnings } : {}),
    roles: recommendation,
    localSkills,
    memory: queryProjectMemory(scan.root, { config, paths, text }),
    developmentGuidance: buildDevelopmentGuidance(scan.root, config, scan, effectiveLevel, paths),
    delivery: buildDeliveryCapabilityPlan({ text, paths, route: { ...route, level: effectiveLevel }, config, scan, assessment: validated, authority: readDeliveryAuthority(scan.root) }),
    process: {
      [effectiveLevel]: {
        L0: 'Answer or analyze using read-only evidence; no implementation or test run is required.',
        L1: 'Confirm the local change scope, apply a small reversible change, run targeted verification, and write a test result report.',
        'L1.5': 'Reproduce the defect, apply a bounded fix, rerun the reproduction and the affected cases, and write the fix report; requirements, design and architect PK approvals are skipped.',
        L2: 'Confirm requirements and the implementation plan, obtain user approval before code changes, implement one vertical feature, run behavior tests, and write a test result report.',
        L3: 'Confirm requirements and design, obtain user approval before code changes and external actions, run integrated verification, and write a test result report.',
      }[effectiveLevel],
      implementationConsent: wantsWrite ? 'required-before-business-code-change' : 'not-applicable',
      governanceApplicationConsent: 'exact-plan-approval-before-application',
      skillGrowth: 'candidate-only-until-user-approval',
      commitGate: 'report-only-by-default',
    },
    status: finalReadiness === 'assessment-required' ? 'semantic-assessment-required' : finalReadiness === 'clarification-required' ? 'semantic-clarification-required' : recommendation.status === 'role-gap' || recommendation.status === 'human-review-required' ? recommendation.status : 'plan-ready-for-owner-confirmation',
    boundary: 'This command plans work only. It does not launch Agents, edit code, run tests, or satisfy a professional human review requirement.',
  };
}

export function taskPlanCommand(target, options) {
  if (!options.text) throw usageError('route requires --text.');
  const paths = options.paths ? options.paths.split(',').map((value) => value.trim()).filter(Boolean) : [];
  const taskKind = options['task-kind'] ?? 'feature';
  let bugfix = null;
  if (options.bugfix !== undefined) {
    try { bugfix = JSON.parse(options.bugfix); } catch { throw usageError('route --bugfix must be a JSON object of booleans.'); }
  }
  const root = path.resolve(target);
  const assessment = readTaskAssessment(root, options.assessment, options.text);
  const result = planTask(root, { text: options.text, paths, taskKind, bugfix, assessment });
  console.log(JSON.stringify(result, null, 2));
  return result;
}
