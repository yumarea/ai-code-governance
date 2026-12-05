import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_PATH } from '../../constants.mjs';
import { usageError } from '../../kernel/index.mjs';
import { assertNoLinkAncestor } from '../../preconditions.mjs';
import { sha256, stableJson } from '../../shared/index.mjs';
import { validateApprovedAgentTeam, validateSkillDecision } from '../skills/index.mjs';
import { planArtifacts } from './artifact-plan.mjs';
import { BUSINESS_CONSTRAINT_SKILL_PATH } from './business-constraints.mjs';
import { canonicalPath } from './layout.mjs';
import { WORKFLOW_KIND } from './workflow.mjs';

const COMPACTED_SEED_PATHS = ['docs/ai/bootstrap-prompt.md', 'reviews/.gitkeep', 'reports/.gitkeep', BUSINESS_CONSTRAINT_SKILL_PATH];

export function hasSkillManagement(config) {
  // Skill management is opt-in at every depth. The selection filter in
  // `artifact-selection.mjs` adds the `skill-management` capability only when both the
  // discovery decision and the project team are enabled, so an opted-out repository
  // carries the receipt without producing the management tree and
  // `buildArtifactsWithDefinitions` skips the cost gate entirely. team-orchestrator is the
  // exception: it is a `routing` artifact that a Standard or Complete repository emits
  // even when skill discovery is not enabled.
  return config.skillDiscovery?.enabled === true && config.agentTeam?.enabled === true;
}

export function rendersSkillManagementArtifacts(artifacts) {
  return artifacts.some((item) => ['skill-management-skill', 'skill-management-index', 'project-agent-team'].includes(item.kind));
}

export function hasCompactManagement(config) {
  return hasSkillManagement(config) && config.adaptiveDecisions !== undefined;
}

export function governanceContextHash(config) {
  const { skillDiscovery: _discovery, agentTeam: _team, ...base } = config;
  return sha256(stableJson(base));
}

export function skillGovernanceHash(config, artifactPlan) {
  return sha256(stableJson({ schemaVersion: 1, contextHash: artifactPlan.contextHash, decision: config.skillDiscovery.decision, bundledSkillImports: config.skillDiscovery.bundledSkillImports === true, agentTeam: config.agentTeam, cost: artifactPlan.cost }));
}

export function validateSkillGovernanceConfig(config, root = null) {
  for (const key of ['skillDiscovery', 'agentTeam']) {
    if (config[key] !== undefined && (!config[key] || typeof config[key] !== 'object' || typeof config[key].enabled !== 'boolean')) throw usageError(`${key}.enabled must be an explicit boolean.`);
  }
  if (config.agentTeam?.enabled) validateApprovedAgentTeam(config.agentTeam);
  if (false || (!config.skillDiscovery?.enabled && !config.agentTeam?.enabled)) return;
  if (!hasSkillManagement(config)) throw usageError('Skill management requires both an approved discovery decision and project agent team.');
  validateSkillDecision(config.skillDiscovery.decision, { root });
  const plan = config.skillDiscovery.artifactPlan;
  if (!plan || plan.contextHash !== governanceContextHash(config) || plan.planHash !== skillGovernanceHash(config, plan)
    || config.skillDiscovery.approvalPlanHash !== plan.planHash) throw usageError('Skill governance requires exact artifact planHash approval for the current config, decisions, team and costs.');
}

export function skillGovernanceCost(root, artifacts) {
  const transaction = planArtifacts(root, artifacts);
  if (transaction.conflicts.length) throw usageError(`Skill governance planning conflict: ${transaction.conflicts.join('; ')}`);
  // Budget by load class rather than by total size. The always-on set is read for every
  // Skill-management decision and the workflow document is read once per governed delivery;
  // folding both into one ceiling would either starve the workflow or inflate the always-on set.
  const managers = artifacts.filter((item) => item.kind === 'skill-management-skill');
  // The management surface is loaded for behavior-change work, not literally every session, so it
  // is named for its load class instead of the misleading "manager" wording.
  const managementProfileTokens = Math.ceil(managers.reduce((sum, item) => sum + Buffer.byteLength(item.content), 0) / 4);
  // The always rule is the one artifact reached on every session; it gets its own tight ceiling.
  const alwaysRuleTokens = Math.ceil(artifacts.filter((item) => item.path.endsWith('00_always.mdc')).reduce((sum, item) => sum + Buffer.byteLength(item.content), 0) / 4);
  const workflowTokens = Math.ceil(artifacts.filter((item) => item.kind === WORKFLOW_KIND).reduce((sum, item) => sum + Buffer.byteLength(item.content), 0) / 4);
  // The increment is the Skill-management increment and nothing else. The delivery loop is
  // a separate feature with its own two ceilings above; folding its artifacts in here both
  // duplicated those ceilings and made the approved Skill-governance receipt move when an
  // operator toggled `features.deliveryLoop`, forcing fresh Skill approval for a feature the
  // approval never covered. Counting it here also contradicted the load-class rule stated
  // below the ceilings, which exists precisely to keep these three classes apart.
  const extra = artifacts.filter((item) => ['skill-management-skill', 'skill-management-index', 'project-agent-team'].includes(item.kind));
  let retainedBytes = 0;
  let retainedFiles = 0;
  const config = JSON.parse(artifacts.find((item) => item.path === CONFIG_PATH).content);
  const accounted = new Set([...transaction.operations, ...transaction.retained].map((item) => item.path));
  // Seed ownership is intentionally absent from manifests. Omitted historical seeds still cost context/storage.
  const seedPaths = COMPACTED_SEED_PATHS.map((relative) => canonicalPath(relative, config.governanceFootprint ?? 'compact'));
  if (hasCompactManagement(config)) for (const relative of seedPaths) {
    if (accounted.has(relative)) continue;
    let stat;
    try { stat = fs.lstatSync(path.join(root, relative)); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    assertNoLinkAncestor(root, relative);
    if (!stat.isFile() || stat.isSymbolicLink()) throw usageError('Historical seed budget cannot be verified.');
    retainedFiles += 1;
    retainedBytes += stat.size;
  }
  // A retained entry that the new manifest omits is dropped from governance by this very
  // transaction, so counting it here made the receipt depend on the manifest the same
  // transaction rewrites. The pre-apply total then differed from the post-apply total and
  // every plan that changed the managed set failed its own verification with
  // "Skill governance costs changed". Account against the projected manifest instead.
  const projectedManifest = new Set((transaction.manifest.value?.files ?? []).map((entry) => entry.path));
  for (const entry of transaction.retained) {
    if (!projectedManifest.has(entry.path)) continue;
    const absolute = path.join(root, entry.path);
    if (!fs.existsSync(absolute)) continue;
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw usageError('Retained Skill governance budget cannot be verified.');
    retainedBytes += stat.size;
    retainedFiles += 1;
  }
  const managed = {
    files: transaction.operations.length + 1,
    bytes: transaction.operations.reduce((sum, item) => sum + Buffer.byteLength(item.desired), 0) + Buffer.byteLength(transaction.manifest.content),
  };
  const cost = {
    increment: { files: extra.length, bytes: extra.reduce((sum, item) => sum + Buffer.byteLength(item.content), 0), managementProfileTokens, alwaysRuleTokens, workflowTokens },
    // The governed footprint is what this transaction generates. `retained` is reported
    // separately because the transaction rewrites the manifest that produces it, so it
    // cannot be part of the receipt the same transaction has to satisfy.
    managed,
    total: { files: managed.files + retainedFiles, bytes: managed.bytes + retainedBytes },
    retained: { files: retainedFiles, bytes: retainedBytes },
  };
  // Skill governance budgets the increment it introduces, not the tree it lives in. Every
  // ceiling below is an advisory: a hard size cap on stored content truncates the evidence,
  // edge cases and negative examples that make a Skill complete, and it swaps the constraint
  // that actually matters (a precise trigger plus a bounded routed closure) for a byte target.
  //
  // The one hard load gate is the owner-declared startup budget in docs/ai/context-map.yaml,
  // enforced by the checker against the real closure. A per-artifact cap here would be a
  // second, hidden limit inside that budget, so nothing in this path blocks. The always rule is
  // where a project's unconditional floor lives; if a project needs a bigger floor it raises
  // the declared budget, and if a task needs more depth that belongs in a routed profile.
  const limits = {
    maximumFiles: 30,
    maximumBytes: 128 * 1024,
    maximumManagementProfileTokens: 2400,
    maximumAlwaysRuleTokens: 256,
    maximumWorkflowTokens: 2000,
  };
  return { cost, limits, advisories: evaluateGovernanceCost(cost, limits).advisories };
}

/**
 * Pure policy: every cost ceiling is an advisory. The single hard load gate is the declared
 * startup budget in docs/ai/context-map.yaml, enforced by the checker against the real closure.
 * The always-rule ceiling is reported here like any other footprint signal; making it a second
 * hard gate would hide a stricter limit inside the owner-visible budget.
 */
export function evaluateGovernanceCost(cost, limits) {
  const increment = cost?.increment ?? {};
  const advisories = [];
  const advise = (id, actual, limit, action) => {
    if (Number.isFinite(actual) && Number.isFinite(limit) && actual > limit) advisories.push({ id, actual, limit, action });
  };
  advise('management-increment-files', increment.files, limits.maximumFiles, 'Split the Skill-management increment by trigger, or review which candidates are adopted; the file and byte ceilings are curation signals, not gates.');
  advise('management-increment-bytes', increment.bytes, limits.maximumBytes, 'Prefer splitting a large Skill by trigger over trimming its evidence; stored size does not enter the startup closure.');
  advise('management-profile-tokens', increment.managementProfileTokens, limits.maximumManagementProfileTokens, 'Keep the routed management profile inside context_budget.profile_max_tokens instead of shrinking the Skill body.');
  advise('workflow-tokens', increment.workflowTokens, limits.maximumWorkflowTokens, 'Split the workflow document by phase or route it precisely; do not drop process steps to meet a size target.');
  advise('always-rule-tokens', increment.alwaysRuleTokens, limits.maximumAlwaysRuleTokens, 'The unconditional floor is already bounded by context_budget.startup_max_tokens; either shrink the always rule or raise the declared startup budget.');
  return { advisories };
}
