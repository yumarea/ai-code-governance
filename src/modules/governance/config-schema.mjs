import fs from 'node:fs';
import path from 'node:path';
import { CLIENT_SUPPORT_MODES, CLIENT_SUPPORT_SOURCES, CONFIG_PATH, CONFIG_SCHEMA_VERSION, INVOCATION_MODES, SUPPORTED_CODE_DOCUMENTATION_POLICIES, SUPPORTED_CONFIRMED_RISK_SIGNALS, SUPPORTED_DEPTHS, SUPPORTED_EDITIONS, SUPPORTED_GOVERNANCE_FOOTPRINTS, SUPPORTED_GOVERNANCE_TRACKING, SUPPORTED_INTERACTION_LANGUAGES, SUPPORTED_LANGUAGES, SUPPORTED_OSES, SUPPORTED_TEST_CASE_FORMATS, TOOL_NAME, TOOL_VERSION } from '../../constants.mjs';
import { allBuiltInClientIds, resolveAgents, resolvePacks } from '../../catalogs/index.mjs';
import { validateArchitectureDecision } from '../architecture/index.mjs';
import { validateCapabilityEvolution, validateProjectCapabilities } from '../capabilities/index.mjs';
import { classifyProject, EXISTING_CODE_STRATEGIES, INITIALIZATION_LIFECYCLES, INITIALIZATION_SOURCES } from '../repository/index.mjs';
import { validateAdaptiveDecisions } from '../skills/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { isSafeRelative, normalizeRelative, stableJson } from '../../shared/index.mjs';
import { validateSkillGovernanceConfig } from './skill-governance.mjs';
import { validateWorkflowPreservation } from './workflow.mjs';

export function defaultCodeDocumentationPolicy(config, fallbackLifecycle = null) {
  const lifecycle = config.initialization?.lifecycle
    ?? config.initialClassification?.codebase?.lifecycle?.value
    ?? fallbackLifecycle;
  if (lifecycle === 'existing') return 'inherit-existing';
  if (!lifecycle && ['brownfield', 'monorepo', 'repository-family'].includes(config.projectMode)) return 'inherit-existing';
  return 'en';
}

export function governanceCommand(config, args = '') {
  const suffix = args ? ` ${args}` : '';
  if (config.invocationMode === 'project-local') return `npm exec -- aicg${suffix}`;
  // Pinned mode records bootstrap provenance; daily work requires an installed CLI.
  return `aicg${suffix}`;
}

export function governanceBootstrapCommand(config, args = 'help') {
  const suffix = args ? ` ${args}` : '';
  return `npm exec --yes --package=ai-code-governance@${config.toolVersion ?? TOOL_VERSION} -- aicg${suffix}`;
}

/**
 * Footprint of the managed configuration already recorded in this repository.
 *
 * A configuration created from scratch is `compact`. A repository that already carries a
 * managed configuration keeps the layout it recorded; a pre-footprint configuration with no
 * field at all is `preserve`, so an upgrade never silently converges an existing tree. Reading
 * the value from the recorded config (instead of just testing for the file) keeps regeneration
 * from defaults deterministic: applying a `compact` config and then rebuilding from defaults
 * must not flip the footprint to `preserve`.
 */
export function recordedGovernanceFootprint(root) {
  try {
    const existing = JSON.parse(fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8'));
    return SUPPORTED_GOVERNANCE_FOOTPRINTS.includes(existing?.governanceFootprint)
      ? existing.governanceFootprint
      : 'preserve';
  } catch {
    return 'compact';
  }
}

export function recordedEdition(root, projectMode = 'greenfield') {
  try {
    const existing = JSON.parse(fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8'));
    return SUPPORTED_EDITIONS.includes(existing?.edition) ? existing.edition : undefined;
  } catch {
    return projectMode === 'repository-family' ? 'advanced' : 'basic';
  }
}

export function recordedGovernanceTracking(root) {
  try {
    const existing = JSON.parse(fs.readFileSync(path.join(root, CONFIG_PATH), 'utf8'));
    return SUPPORTED_GOVERNANCE_TRACKING.includes(existing?.governanceTracking) ? existing.governanceTracking : undefined;
  } catch {
    return 'tracked';
  }
}

export function resolveGovernanceTracking(config) {
  return config?.governanceTracking === 'gitignored' ? 'gitignored' : 'tracked';
}

export function projectLocalAvailable(root) {
  if (!root) return false;
  try {
    const packageName = 'ai-code-governance';
    const packageRoot = path.join(root, 'node_modules', packageName);
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));
    if (manifest.name !== packageName || typeof manifest.bin?.aicg !== 'string') return false;
    const entry = path.resolve(packageRoot, manifest.bin.aicg);
    if (!entry.startsWith(`${packageRoot}${path.sep}`) || !fs.statSync(entry).isFile()) return false;
    const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'aicg.cmd' : 'aicg');
    if (!fs.statSync(bin).isFile()) return false;
    fs.accessSync(entry, fs.constants.R_OK);
    if (process.platform === 'win32') {
      const shim = fs.readFileSync(bin, 'utf8').replaceAll('\\', '/');
      return shim.includes(`../${packageName}/${manifest.bin.aicg.replace(/^\.\//, '')}`);
    }
    fs.accessSync(bin, fs.constants.X_OK);
    return fs.realpathSync(bin) === fs.realpathSync(entry);
  } catch {
    return false;
  }
}

export function defaultConfig(scan) {
  const assessment = classifyProject(scan);
  const requiredDecisions = [...assessment.requiredDecisions];
  if (assessment.codebase.lifecycle.value === 'greenfield') {
    requiredDecisions.push({
      id: 'architecture-not-established',
      status: 'not-established',
      question: 'Architecture is not established until implementation evidence exists and the owner confirms a stable pattern.',
      options: [],
    });
  }
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    generatedBy: TOOL_NAME,
    toolVersion: TOOL_VERSION,
    invocationMode: projectLocalAvailable(scan.root) ? 'project-local' : 'npm-exec-pinned',
    interactionLanguage: 'en',
    projectName: scan.projectName,
    projectMode: scan.projectMode,
    initialClassification: {
      codebase: assessment.codebase,
      implementationBoundary: assessment.implementationBoundary,
      requiredDecisions,
    },
    canonicalRoot: 'docs/ai',
    ...(recordedEdition(scan.root, scan.projectMode) ? { edition: recordedEdition(scan.root, scan.projectMode) } : {}),
    ...(recordedGovernanceTracking(scan.root) ? { governanceTracking: recordedGovernanceTracking(scan.root) } : {}),
    clients: ['codex', 'claude-code', 'cursor'],
    governanceFootprint: recordedGovernanceFootprint(scan.root),
    stacks: scan.stacks.map((stack) => stack.id),
    // The complete capability baseline is fixed; task routing controls context size.
    artifactLanguage: 'en',
    codeDocumentationPolicy: assessment.codebase.lifecycle.value === 'existing' ? 'inherit-existing' : 'en',
    testing: {
      schemaVersion: 1,
      caseFormat: 'aicg-json-v2',
      caseRoot: 'docs/ai/testing',
      reportRoot: 'reports/testing',
      reportLanguage: 'en',
      humanPerspective: 'ask',
    },
    supportedOs: ['macos', 'windows', 'linux'],
    technologyPackages: [],
    projectCapabilities: [],
    skillDiscovery: { enabled: false },
    agentTeam: { enabled: false },
    features: {
      knowledge: true,
      taskRuntime: false,
      hooks: false,
      externalWorkflows: false,
      ciIntegration: false,
      deliveryLoop: true,
      projectFlow: true,
      brownfieldEnrichment: 'ask',
      architectureDocumentation: true,
      aiAssist: false,
    },
    domainConstraints: [],
    confirmedRiskSignals: [],
    // The standing enrichment preference lives in features.brownfieldEnrichment; this record is
    // what the owner actually decided after being asked, kept separate so "already asked" is
    // auditable (who, when, bound to what evidence) and never overloads the preference.
    brownfieldEnrichmentDecision: null,
    scanExclusions: { schemaVersion: 1, policySha256: scan.scanIgnore?.sha256 ?? null, approvals: [] },
  };
}

export function normalizeConfigDefaults(config, scan) {
  if (config.governanceDepth !== undefined && !SUPPORTED_DEPTHS.includes(config.governanceDepth)) throw usageError(`Unsupported legacy governance depth: ${config.governanceDepth}`);
  const { governanceDepth: _legacyDepth, ...current } = config;
  config = { ...current, features: { ...current.features, architectureDocumentation: true } };
  const assessment = !config.initialClassification || config.codeDocumentationPolicy === undefined ? classifyProject(scan) : null;
  const initialClassification = config.initialClassification ?? {
    codebase: assessment.codebase,
    implementationBoundary: assessment.implementationBoundary,
    requiredDecisions: assessment.requiredDecisions,
  };
  const requiredDecisions = [...initialClassification.requiredDecisions];
  if (
    initialClassification.codebase.lifecycle.value === 'greenfield'
    && !requiredDecisions.some((decision) => decision.id === 'architecture-not-established')
  ) {
    requiredDecisions.push({
      id: 'architecture-not-established',
      status: 'not-established',
      question: 'Architecture is not established until implementation evidence exists and the owner confirms a stable pattern.',
      options: [],
    });
  }
  return {
    ...config,
    ...(config.optionalSkills !== undefined ? { optionalSkills: config.optionalSkills } : {}),
    ...(config.skillPaths !== undefined ? { skillPaths: config.skillPaths } : {}),
    governanceFootprint: config.governanceFootprint ?? 'preserve',
    testing: {
      schemaVersion: 1,
      caseFormat: 'aicg-json-v2',
      caseRoot: 'docs/ai/testing',
      reportRoot: 'reports/testing',
      reportLanguage: config.artifactLanguage === 'zh-CN' ? 'zh-CN' : 'en',
      humanPerspective: 'ask',
      ...(config.testing ?? {}),
    },
    codeDocumentationPolicy: config.codeDocumentationPolicy
      ?? defaultCodeDocumentationPolicy(config, assessment?.codebase.lifecycle.value),
    initialClassification: {
      ...initialClassification,
      requiredDecisions,
    },
  };
}

export function validateConfig(config) {
  if (config.taskRouting !== undefined) {
    const routing = config.taskRouting;
    const keys = routing && typeof routing === 'object' && !Array.isArray(routing) ? Object.keys(routing) : null;
    const allowed = ['productionMinimumLevel', 'securityPathLevel'];
    const invalid = !keys || keys.length === 0 || keys.some(key => !allowed.includes(key))
      || allowed.some(key => routing[key] !== undefined && !['L2', 'L3'].includes(routing[key]));
    if (invalid) throw usageError('taskRouting.productionMinimumLevel and taskRouting.securityPathLevel must be L2 or L3.');
  }
  if (config.adaptiveDecisions !== undefined) validateAdaptiveDecisions(config.adaptiveDecisions);
  if (config.scanExclusions !== undefined) {
    const policy = config.scanExclusions;
    if (!policy || policy.schemaVersion !== 1 || !Array.isArray(policy.approvals) || policy.approvals.length > 32
      || (policy.policySha256 !== null && !/^[a-f0-9]{64}$/.test(policy.policySha256 ?? ''))) throw usageError('scanExclusions must bind a valid .aicgignore policy digest and bounded approvals.');
    for (const approval of policy.approvals) {
      if (!approval || typeof approval.path !== 'string' || typeof approval.reason !== 'string' || !approval.reason.trim() || approval.reason.length > 500
        || !/^[a-f0-9]{64}$/.test(approval.evidenceHash ?? '')) throw usageError('scanExclusions approvals require path, reason, and evidenceHash.');
    }
  }
  if (config.codeDocumentationPolicy === undefined) {
    config = { ...config, codeDocumentationPolicy: defaultCodeDocumentationPolicy(config) };
  }
  if (config.schemaVersion !== CONFIG_SCHEMA_VERSION) throw usageError(`config.schemaVersion must be ${CONFIG_SCHEMA_VERSION}.`);
  if (!config.projectName || typeof config.projectName !== 'string') throw usageError('config.projectName is required.');
  if (!['greenfield', 'brownfield', 'monorepo', 'repository-family'].includes(config.projectMode)) {
    throw usageError(`Unsupported project mode: ${config.projectMode}`);
  }
  if (config.canonicalRoot !== 'docs/ai') throw usageError('The first CLI release requires canonicalRoot to be docs/ai.');
  validateWorkflowPreservation(config);
  if (config.edition !== undefined && !SUPPORTED_EDITIONS.includes(config.edition)) {
    throw usageError(`config.edition must be one of: ${SUPPORTED_EDITIONS.join(', ')}.`);
  }
  if (config.governanceTracking !== undefined && !SUPPORTED_GOVERNANCE_TRACKING.includes(config.governanceTracking)) {
    throw usageError(`config.governanceTracking must be one of: ${SUPPORTED_GOVERNANCE_TRACKING.join(', ')}.`);
  }
  config = { ...config, governanceFootprint: config.governanceFootprint ?? 'preserve' };
  if (!SUPPORTED_GOVERNANCE_FOOTPRINTS.includes(config.governanceFootprint)) {
    throw usageError(`config.governanceFootprint must be one of: ${SUPPORTED_GOVERNANCE_FOOTPRINTS.join(', ')}.`);
  }
  resolveAgents(config.clients ?? []);
  if (config.clientSupport !== undefined) {
    if (!config.clientSupport || typeof config.clientSupport !== 'object') throw usageError('config.clientSupport must be an object.');
    if (!CLIENT_SUPPORT_MODES.includes(config.clientSupport.mode)) throw usageError(`config.clientSupport.mode must be one of: ${CLIENT_SUPPORT_MODES.join(', ')}.`);
    if (!CLIENT_SUPPORT_SOURCES.includes(config.clientSupport.source)) throw usageError(`config.clientSupport.source must be one of: ${CLIENT_SUPPORT_SOURCES.join(', ')}.`);
    if (!Array.isArray(config.clientSupport.selectedClients) || config.clientSupport.selectedClients.length === 0) throw usageError('config.clientSupport.selectedClients must contain at least one client.');
    resolveAgents(config.clientSupport.selectedClients);
    if (stableJson(config.clientSupport.selectedClients) !== stableJson(config.clients ?? [])) throw usageError('config.clients must match config.clientSupport.selectedClients.');
    const builtIn = allBuiltInClientIds();
    if (config.clientSupport.mode === 'all-built-in') {
      const selected = stableJson(config.clientSupport.selectedClients);
      // The prior built-in snapshot stays valid without silently widening existing configs on sync.
      const previousBuiltIn = ['codex', 'claude-code', 'cursor', 'github-copilot'];
      if (selected !== stableJson(builtIn) && selected !== stableJson(previousBuiltIn)) {
        throw usageError(`config.clientSupport.mode all-built-in must select ${builtIn.join(', ')} in registry order.`);
      }
    }
  }
  if (config.externalGovernance !== undefined) {
    const external = config.externalGovernance;
    if (!external || typeof external !== 'object' || Array.isArray(external)) throw usageError('config.externalGovernance must be an object.');
    if (external.schemaVersion !== 1) throw usageError('config.externalGovernance.schemaVersion must be 1.');
    if (external.strategy !== 'adopt') throw usageError("config.externalGovernance.strategy must be 'adopt'.");
    if (!Array.isArray(external.adopted)
      || external.adopted.some((entry) => typeof entry !== 'string' || !isSafeRelative(entry) || normalizeRelative(entry) !== entry)) {
      throw usageError('config.externalGovernance.adopted must be an array of safe repository-relative paths.');
    }
    config = {
      ...config,
      externalGovernance: { schemaVersion: 1, strategy: 'adopt', adopted: [...new Set(external.adopted)].sort((left, right) => left.localeCompare(right)) },
    };
  }
  resolvePacks(config.stacks ?? []);
  if (config.governanceDepth !== undefined && !SUPPORTED_DEPTHS.includes(config.governanceDepth)) throw usageError(`Unsupported governance depth: ${config.governanceDepth}`);
  if (!SUPPORTED_LANGUAGES.includes(config.artifactLanguage)) throw usageError(`Unsupported artifact language: ${config.artifactLanguage}`);
  if (config.interactionLanguage !== undefined && !SUPPORTED_INTERACTION_LANGUAGES.includes(config.interactionLanguage)) throw usageError(`Unsupported interaction language: ${config.interactionLanguage}`);
  if (!SUPPORTED_CODE_DOCUMENTATION_POLICIES.includes(config.codeDocumentationPolicy)) throw usageError(`Unsupported code documentation policy: ${config.codeDocumentationPolicy}`);
  const testing = config.testing ?? {
    schemaVersion: 1,
    caseFormat: 'aicg-json-v2',
    caseRoot: 'docs/ai/testing',
    reportRoot: 'reports/testing',
    reportLanguage: config.artifactLanguage === 'zh-CN' ? 'zh-CN' : 'en',
    humanPerspective: 'ask',
  };
  if (!testing || typeof testing !== 'object' || Array.isArray(testing) || Object.keys(testing).some((key) => !['schemaVersion', 'caseFormat', 'caseRoot', 'reportRoot', 'reportLanguage', 'humanPerspective'].includes(key))) throw usageError('testing contains unsupported fields.');
  if (testing.schemaVersion !== 1 || !SUPPORTED_TEST_CASE_FORMATS.includes(testing.caseFormat)) throw usageError(`testing must use schemaVersion 1 and a supported caseFormat: ${SUPPORTED_TEST_CASE_FORMATS.join(', ')}.`);
  for (const [field, value] of [['caseRoot', testing.caseRoot], ['reportRoot', testing.reportRoot]]) {
    if (typeof value !== 'string' || !isSafeRelative(value) || normalizeRelative(value) !== value || value.split('/').some((part) => part.toLowerCase() === '.git')) throw usageError(`testing.${field} must be a safe repository-relative directory outside .git.`);
  }
  if (!['en', 'zh-CN'].includes(testing.reportLanguage)) throw usageError('testing.reportLanguage must be en or zh-CN.');
  if (!['ask', 'not-required', 'required'].includes(testing.humanPerspective)) throw usageError('testing.humanPerspective must be ask, not-required, or required.');
  config = { ...config, testing };
  if (config.invocationMode !== undefined && !INVOCATION_MODES.includes(config.invocationMode)) throw usageError(`Unsupported invocation mode: ${config.invocationMode}`);
  if (!Array.isArray(config.supportedOs) || config.supportedOs.some((value) => !SUPPORTED_OSES.includes(value))) {
    throw usageError('config.supportedOs contains an unsupported operating system.');
  }
  if (config.technologyPackages !== undefined && (!Array.isArray(config.technologyPackages) || config.technologyPackages.some((value) => typeof value !== 'string' || !value))) {
    throw usageError('technologyPackages must be an array of non-empty package names when provided.');
  }
  if (config.optionalSkills !== undefined) {
    if (!Array.isArray(config.optionalSkills) || config.optionalSkills.some((id) => typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,127}$/.test(id))) {
      throw usageError('config.optionalSkills must be an array of valid Skill ids.');
    }
    if (new Set(config.optionalSkills).size !== config.optionalSkills.length) {
      throw usageError('config.optionalSkills must not contain duplicate ids.');
    }
  }
  if (config.skillPaths !== undefined) {
    if (!Array.isArray(config.skillPaths) || config.skillPaths.length > 16
      || config.skillPaths.some((value) => typeof value !== 'string' || !value.trim() || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value))) {
      throw usageError('config.skillPaths must be an array of at most 16 non-empty single-line directory paths.');
    }
    if (new Set(config.skillPaths.map((value) => value.trim())).size !== config.skillPaths.length) {
      throw usageError('config.skillPaths must not contain duplicate paths.');
    }
  }
  validateProjectCapabilities(config.projectCapabilities);
  validateCapabilityEvolution(config.capabilityEvolution, config.projectCapabilities ?? []);
  validateArchitectureDecision(config.architecture, config.initialization ?? null);
  validateSkillGovernanceConfig(config);
  if (!config.features || typeof config.features !== 'object') throw usageError('config.features is required.');
  if (config.features.onDemand !== undefined && typeof config.features.onDemand !== 'boolean') {
    throw usageError('config.features.onDemand must be a boolean.');
  }
  if (config.features.knowledge !== undefined && typeof config.features.knowledge !== 'boolean') {
    throw usageError('config.features.knowledge must be a boolean.');
  }
  if (config.features.architectureDocumentation !== undefined && typeof config.features.architectureDocumentation !== 'boolean') {
    throw usageError('config.features.architectureDocumentation must be a boolean.');
  }
  if (config.features.brownfieldEnrichment !== undefined && !['ask', 'on', 'off'].includes(config.features.brownfieldEnrichment)) {
    throw usageError('config.features.brownfieldEnrichment must be one of: ask, on, off.');
  }
  if (config.brownfieldEnrichmentDecision !== undefined && config.brownfieldEnrichmentDecision !== null) {
    const decision = config.brownfieldEnrichmentDecision;
    if (!decision || typeof decision !== 'object' || Array.isArray(decision)
      || !['approved', 'declined'].includes(decision.status)
      || typeof decision.decidedBy !== 'string' || !decision.decidedBy.trim() || decision.decidedBy.length > 200
      || typeof decision.decidedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(decision.decidedAt)
      || !/^[a-f0-9]{64}$/.test(decision.evidenceHash ?? '')) {
      throw usageError('config.brownfieldEnrichmentDecision must be { status: approved|declined, decidedBy, decidedAt, evidenceHash }.');
    }
  }
  if (!Array.isArray(config.domainConstraints)) throw usageError('config.domainConstraints must be an array.');
  if (config.domainConstraints.some((value) => typeof value !== 'string' || !value.trim() || value.length > 1000 || /[\u0000-\u001f\u007f]/.test(value))) {
    throw usageError('config.domainConstraints must contain non-empty single-line strings of at most 1000 characters.');
  }
  const normalizedConstraints = config.domainConstraints.map((value) => value.trim());
  if (new Set(normalizedConstraints).size !== normalizedConstraints.length) throw usageError('config.domainConstraints must not contain duplicate normalized constraints.');
  if (config.confirmedRiskSignals !== undefined && (!Array.isArray(config.confirmedRiskSignals) || config.confirmedRiskSignals.some((value) => !SUPPORTED_CONFIRMED_RISK_SIGNALS.includes(value)))) {
    throw usageError(`config.confirmedRiskSignals contains an unsupported value; expected only: ${SUPPORTED_CONFIRMED_RISK_SIGNALS.join(', ')}.`);
  }
  if (Array.isArray(config.confirmedRiskSignals) && new Set(config.confirmedRiskSignals).size !== config.confirmedRiskSignals.length) throw usageError('config.confirmedRiskSignals must not contain duplicates.');
  if ((config.confirmedRiskSignals?.length ?? 0) > 0 && config.domainConstraints.length === 0) throw usageError('config.confirmedRiskSignals requires at least one owner-confirmed domain constraint.');
  if (config.initialClassification !== undefined) {
    if (!config.initialClassification?.codebase?.lifecycle?.value || typeof config.initialClassification.implementationBoundary !== 'string' || !Array.isArray(config.initialClassification.requiredDecisions)) {
      throw usageError('initialClassification must preserve a scanner classification snapshot.');
    }
  }
  if (config.initialization !== undefined) {
    const initialization = config.initialization;
    if (!initialization || typeof initialization !== 'object') throw usageError('initialization must be an object when provided.');
    if (initialization.lifecycle !== null && initialization.lifecycle !== undefined && !INITIALIZATION_LIFECYCLES.includes(initialization.lifecycle)) {
      throw usageError('initialization.lifecycle must be greenfield or existing.');
    }
    if (initialization.existingCodeStrategy !== null && initialization.existingCodeStrategy !== undefined && !EXISTING_CODE_STRATEGIES.includes(initialization.existingCodeStrategy)) {
      throw usageError(`initialization.existingCodeStrategy must be one of: ${EXISTING_CODE_STRATEGIES.join(', ')}.`);
    }
    if (initialization.lifecycle === 'greenfield' && initialization.existingCodeStrategy !== null && initialization.existingCodeStrategy !== undefined) {
      throw usageError('initialization.existingCodeStrategy must be null when initialization.lifecycle is greenfield.');
    }
    if (initialization.source !== null && initialization.source !== undefined && !INITIALIZATION_SOURCES.includes(initialization.source)) {
      throw usageError(`initialization.source must be one of: ${INITIALIZATION_SOURCES.join(', ')}.`);
    }
    if (initialization.lifecycle && !initialization.source) {
      throw usageError('initialization.source is required when initialization.lifecycle is set.');
    }
    if (initialization.lifecycle === 'existing' && !initialization.existingCodeStrategy) {
      throw usageError('initialization.existingCodeStrategy is required when initialization.lifecycle is existing.');
    }
    if (!initialization.lifecycle && initialization.existingCodeStrategy) {
      throw usageError('initialization.existingCodeStrategy requires initialization.lifecycle to be existing.');
    }
    if (!initialization.lifecycle && initialization.source) {
      throw usageError('initialization.source requires initialization.lifecycle.');
    }
  }
  return config;
}
