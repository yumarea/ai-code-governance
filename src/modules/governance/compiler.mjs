import path from 'node:path';
import { CONFIG_PATH, PACKAGE_ROOT } from '../../constants.mjs';
import { clientGovernanceHomeDirectories, resolvePacks, selectedSkillDirectories, skillDirectoryOwners } from '../../catalogs/index.mjs';
import { architectureProfileDocument, architectureRule, moduleGraphDeclaration } from '../architecture/index.mjs';
import { buildCapabilityArtifacts } from '../capabilities/index.mjs';
import { buildDecisionLedger, buildDevelopmentDocumentationArtifacts, buildGreenfieldLayoutArtifacts, discoverDevelopmentUnits, hasDocumentableDevelopmentUnit, resolveGreenfieldDevelopmentUnits, surfaceVerificationProfiles } from '../repository/index.mjs';
import { buildTechnicalStandardArtifacts, buildProjectConventionArtifacts, loadTechnicalStandardRegistry, selectTechnicalStandards } from '../standards/index.mjs';
import { businessMemoryEnabled, buildMemoryArtifacts, buildRefreshedMemoryArtifacts } from '../memory/index.mjs';
import { buildProjectDocumentSkills, validateApprovedAgentTeam, validateSkillDecision } from '../skills/index.mjs';
import { readText } from '../../adapters/filesystem/index.mjs';
import { usageError } from '../../kernel/index.mjs';
import { adapterSkillSuffix, computeRevisionTag, normalizeRelative, sha256, skillAdapterContent, stableJson } from '../../shared/index.mjs';
import { BUSINESS_CONSTRAINT_SKILL_PATH, BUSINESS_CONSTRAINTS_PATH, businessConstraintRegistryContent, businessConstraintSkill } from './business-constraints.mjs';
import { hasArtifactEvidence, hasGovernanceUsage, selectArtifactDefinitions } from './artifact-selection.mjs';
import { taskRoutingPolicy } from './task-routing.mjs';
import { buildDeliveryLoopArtifacts } from './delivery-loop.mjs';
import { buildProjectFlowArtifacts } from './project-flow.mjs';
import { buildWorkflowArtifacts, WORKFLOW_DOC, WORKFLOW_KIND } from './workflow.mjs';
import { buildAgentArtifacts } from './agents.mjs';
import { FIXED_TEAM_ROSTER_KIND, FIXED_TEAM_ROSTER_PATH, fixedTeamRoster } from './fixed-team-roster.mjs';
import { buildBrownfieldEnrichmentArtifacts } from './brownfield-enrichment.mjs';
import { canonicalPath, relativeReference, remapContentPaths } from './layout.mjs';
import { buildGitignoreBody } from './local-governance-ignore.mjs';
import { clientProjectionDefinitions, PROJECTION_TEMPLATE_VERSION, resolveArtifactContent, SKILL_ADAPTER_FLAG } from './projections.mjs';
import { ARCHITECTURE_DOCUMENT, architectureDocument, architectureDocumentSource } from './architecture-documentation.mjs';
import {
  defaultConfig,
  governanceBootstrapCommand,
  governanceCommand,
  normalizeConfigDefaults,
  projectLocalAvailable,
  validateConfig,
} from './config-schema.mjs';
import {
  alwaysRule,
  antiPatterns,
  bootstrapPrompt,
  businessRule,
  checkedRule,
  contextMap,
  cursorRule,
  enrichmentNotice,
  governanceReadme,
  languageTitle,
  managementSkill,
  rootInstructions,
  stackRule,
  stackSkill,
  standardsForPack,
  verificationProfiles,
} from './templates.mjs';
import {
  evaluateGovernanceCost,
  governanceContextHash,
  hasCompactManagement,
  hasSkillManagement,
  rendersSkillManagementArtifacts,
  skillGovernanceCost,
  skillGovernanceHash,
  validateSkillGovernanceConfig,
} from './skill-governance.mjs';

export {
  defaultConfig,
  evaluateGovernanceCost,
  governanceBootstrapCommand,
  governanceCommand,
  projectLocalAvailable,
  validateConfig,
};

function stableFamilyMembers(family, governanceUnits = []) {
  return (family?.members ?? []).map((member) => {
    const unit = governanceUnits.find((candidate) => candidate.path === member.path);
    return {
      id: member.id,
      path: member.path,
      repositoryKind: member.repositoryKind,
      governanceMode: 'autonomous',
      members: stableFamilyMembers(unit?.repositoryFamily, unit?.governanceUnits),
    };
  });
}

/**
 * Every Skill written into a declared client directory is a projection of one canonical
 * Skill. Compiler-generated adapters (delivery loop, business constraints, standards,
 * capability Skills) predate the projections module, so tag each of them with the same
 * receipt shape here instead of re-writing every generator site. canonicalContent is read
 * back from the canonical artifact so a tampered source becomes a source mismatch.
 */
// The canonical Skill an adapter projects, kept out of the public definition shape.
const SKILL_CANONICAL_SOURCE = Symbol('skillCanonicalSource');

function tagClientSkillProjections(definitions, config, scan) {
  const selected = new Set(config.clients ?? []);
  const owners = skillDirectoryOwners();
  const canonicalByPath = new Map(definitions.map((definition) => [definition.path, definition]));
  const footprint = config.governanceFootprint ?? 'compact';
  for (const definition of definitions) {
    if (definition.projection || typeof definition.path !== 'string') continue;
    const match = [...owners.entries()].find(([directory]) => definition.path.startsWith(directory + '/') && definition.path.endsWith('/SKILL.md'));
    if (!match) continue;
    const [directory, directoryOwners] = match;
    const clientIds = directoryOwners.filter((id) => selected.has(id));
    if (clientIds.length === 0) continue;
    const suffix = definition.path.slice(directory.length + 1);
    // The adapter's `source` is the canonical Skill it projects. Reconstructing the canonical
    // path from the adapter path only works while the two trees mirror each other; a flat
    // projection (standard-<id>, convention-<name>, capability-<name>) would name a
    // non-existent canonical path and every projection receipt would look like a source mismatch.
    const declaredSource = definition[SKILL_CANONICAL_SOURCE];
    const canonicalPath = typeof declaredSource === 'string'
      && declaredSource.startsWith('docs/ai/skills/')
      && declaredSource.endsWith('/SKILL.md')
      ? declaredSource
      : 'docs/ai/skills/' + suffix;
    const canonicalDefinition = canonicalByPath.get(canonicalPath);
    const originalBuild = definition.build;
    definition.build = (selectedDefinitions) => {
      const artifact = originalBuild(selectedDefinitions);
      const generated = canonicalDefinition ? resolveArtifactContent(canonicalDefinition, selectedDefinitions) : null;
      const fallback = generated == null ? null : remapContentPaths(generated, footprint);
      let canonicalContent = fallback;
      try { canonicalContent = readText(path.join(scan.root, canonicalPath), fallback); } catch { canonicalContent = fallback; }
      return {
        ...artifact,
        projection: {
          clientIds,
          surfaceId: 'skills',
          canonicalPath,
          canonicalContent,
          templateVersion: PROJECTION_TEMPLATE_VERSION,
          template: typeof artifact.source === 'string' && artifact.source.startsWith('template:') ? artifact.source : 'template:skill-adapter',
        },
      };
    };
  }
}

export function artifactDefinitions(config, scan, options = {}) {
  const packs = resolvePacks(config.stacks);
  const definitions = [];
  const footprint = config.governanceFootprint ?? 'compact';
  const locate = (relative) => canonicalPath(relative, footprint);
  const add = (legacyRelative, capability, content, { activation = 'selected', requires = [], ownership = 'seed', routeProfiles = [], gateAssertions = [], kind = 'canonical', source = 'template:governance' } = {}) => {
    const relative = locate(legacyRelative);
    const mappedSource = typeof source === 'string' ? locate(source) : source;
    definitions.push({
      id: relative, path: relative, capability, activation, requires, ownership, routeProfiles,
      // The projection tagger needs the canonical Skill an adapter projects. Keep it on a symbol
      // so the public definition shape stays exactly the documented key set.
      [SKILL_CANONICAL_SOURCE]: mappedSource,
      gateAssertions: [...gateAssertions, ...(routeProfiles.some((route) => route.startsWith('behavior_change:')) ? ['conditional-route'] : [])],
      build: (selected) => ({ path: relative, content: content(selected), ownership, kind, source: mappedSource }),
    });
  };
  const core = { activation: 'eager-core' };
  const architecture = (value) => ['approved', 'active', 'advisory'].includes(value.architecture?.status);
  const business = (value) => value.domainConstraints.length > 0;
  const stack = (value) => value.stacks.length > 0;
  const complete = () => true;
  const usage = (name) => (_config, snapshot) => hasGovernanceUsage(snapshot, name);
  // Adapter roots come from the agent registry, so a new client is one registry entry rather
  // than a new `clients.includes(...)` branch at every generator site.
  const adapterDirs = selectedSkillDirectories(config.clients);
  const addSkillAdapters = (legacyCanonicalPath, content, capability, requires) => {
    const skillPath = locate(legacyCanonicalPath);
    // Mark the canonical Skill so projections can derive the same discovery adapters.
    if (definitions.at(-1)?.path === skillPath) definitions.at(-1)[SKILL_ADAPTER_FLAG] = true;
    const suffix = adapterSkillSuffix(skillPath);
    for (const directory of adapterDirs) {
      add(`${directory}/${suffix}`, capability, () => skillAdapterContent(skillPath, readText(path.join(scan.root, skillPath), content())), {
        requires, ownership: 'full', kind: 'adapter-skill', source: skillPath,
      });
    }
  };

  add(CONFIG_PATH, 'core', () => stableJson(config), { ...core, ownership: 'full', kind: 'configuration', source: 'confirmed-decisions' });
  add('AGENTS.md', 'core', () => rootInstructions(config) + enrichmentNotice(config), { ...core, ownership: 'managed-block', kind: 'entrypoint', source: 'template:agents', gateAssertions: ['shared-entrypoint'] });
  add('docs/ai/README.md', 'core', (selected) => governanceReadme(config, scan, packs, selected), { ...core, source: 'template:canon-readme' });
  add('docs/ai/context-map.yaml', 'core', (selected) => contextMap(config, selected), { ...core, source: 'template:context-map', gateAssertions: ['context-map'] });
  add('docs/ai/rules/00_always.mdc', 'core', () => checkedRule(alwaysRule(config), '00_always'), { ...core, source: 'template:always-rule' });
  add('docs/ai/verification-profiles.yaml', 'routing', () => verificationProfiles(config, scan), { source: 'template:runtime-verification' });
  add('docs/ai/task-routing-policy.json', 'routing', () => stableJson(taskRoutingPolicy(config)), { ownership: 'full', kind: 'task-routing-policy', source: 'template:task-routing-policy' });
  const existingDevelopment = config.initialization?.lifecycle === 'existing' && hasDocumentableDevelopmentUnit(scan);
  add('docs/ai/routing/task-semantics.md', 'routing', () => readText(path.join(PACKAGE_ROOT, 'assets/task-semantics/host-prompt.md')).replaceAll('assets/task-semantics/assessment.schema.json', 'docs/ai/routing/task-assessment.schema.json').replaceAll('`assessment.schema.json`', '`docs/ai/routing/task-assessment.schema.json`').replaceAll('(assessment.schema.json)', '(task-assessment.schema.json)').replaceAll('aicg route', governanceCommand(config, 'route')), { ownership: 'full', kind: 'task-semantic-guide', source: 'asset:task-semantics' });
  add('docs/ai/routing/task-assessment.schema.json', 'routing', () => readText(path.join(PACKAGE_ROOT, 'assets/task-semantics/assessment.schema.json')), { ownership: 'full', kind: 'task-semantic-schema', source: 'asset:task-semantics' });
  // Role routing ships at Standard and Complete when the approved discovery decision and
  // project team are both enabled (the `skill-management` capability gate). The roster and
  // the skill-discovery surface stay tied to that same gate, and skill-discovery plus the
  // skill index additionally stay Complete-only. A disabled `agent-team.json` is never
  // generated, because an existing roster file is read as an approved team by completion and
  // must not be a placeholder.
  // Roles are agent definitions (docs/ai/agents/*.md) now, so skill-discovery is the only
  // management Skill. The team-orchestrator process Skill no longer ships; an approved team is
  // read from agent-team.json by completion instead of from a Skill.
  add('docs/ai/skills/skill-discovery/SKILL.md', 'skill-management', () => managementSkill(config, 'skill-discovery'), {
    requires: [(value) => true],
    ownership: 'full', kind: 'skill-management-skill', source: 'approved-skill-governance-plan', routeProfiles: ['behavior_change:skill_discovery'],
  });
  // The discovery Skill is the first hop of the adaptive chain, so it needs the same first-level
  // projection as every other canonical Skill; without it the chain never starts.
  addSkillAdapters('docs/ai/skills/skill-discovery/SKILL.md', () => managementSkill(config, 'skill-discovery'), 'skill-management', [(value) => true]);
  add(FIXED_TEAM_ROSTER_PATH, 'routing', () => fixedTeamRoster(), {
    ownership: 'full', kind: FIXED_TEAM_ROSTER_KIND, source: 'team-role-registry',
  });
  add('docs/ai/skill-index.json', 'skill-management', () => stableJson(config.skillDiscovery.decision), {
    requires: [(value) => true],
    ownership: 'full', kind: 'skill-management-index', source: 'approved-skill-governance-plan', routeProfiles: ['behavior_change:skill_discovery'],
  });
  add('docs/ai/agent-team.json', 'skill-management', () => stableJson({ ...config.agentTeam, roles: config.agentTeam.roleProposals }), {
    requires: [(value) => true],
    ownership: 'full', kind: 'project-agent-team', source: 'approved-skill-governance-plan', routeProfiles: ['behavior_change:team_orchestrator'],
  });
  {
    for (const artifact of buildBrownfieldEnrichmentArtifacts(config).artifacts) {
      const index = definitions.length;
      add(artifact.path, 'routing', () => artifact.content, {
        ownership: artifact.ownership, kind: artifact.kind, source: artifact.source,
        routeProfiles: ['behavior_change:brownfield_enrichment'],
      });
      definitions[index].build = () => artifact;
      if (artifact.path.endsWith('SKILL.md')) addSkillAdapters(artifact.path, () => artifact.content, 'routing', []);
    }
  }
  add('docs/ai/decision-ledger.json', 'routing', () => stableJson(buildDecisionLedger(scan, config)), { ownership: 'full', source: 'project-classification-and-governance-config' });
  // The governed delivery process is one human-readable document, docs/WORKFLOW.md: requirement
  // analysis, optional page design, architect PK and plan, decomposition and development,
  // testing, and repair. It replaces the previous family of phase Skills, so the process is
  // read once instead of loaded one Skill at a time. Runtime progress stays in the two machine
  // ledgers under .ai-governance/state/, which remain seeds and are never overwritten.
  const workflowArtifact = buildWorkflowArtifacts(config, scan.root).artifacts[0];
  add(WORKFLOW_DOC, 'core', () => workflowArtifact.content, {
    requires: [(value) => true],
    ownership: workflowArtifact.ownership, kind: WORKFLOW_KIND, source: 'template:project-workflow',
  });
  // Roles are agent definitions, one file per role, so the delivery workflow can call a role
  // without loading a process Skill. A specialised requirement adds a human specialist; it is
  // never invented as a generated role.
  {
    for (const artifact of buildAgentArtifacts(config, scan).artifacts) {
      const index = definitions.length;
      add(artifact.path, 'routing', () => artifact.content, { ownership: artifact.ownership, kind: artifact.kind, source: artifact.source });
      definitions[index].build = () => artifact;
    }
  }
  // An owner who does not want the runtime ledgers sets features.deliveryLoop or
  // features.projectFlow to false, which keeps that repository's artifact set intact.
  if (config.features?.deliveryLoop !== false) {
    for (const artifact of buildDeliveryLoopArtifacts(config).artifacts) {
      const index = definitions.length;
      add(artifact.path, 'routing', () => artifact.content, {
        ownership: artifact.ownership, kind: artifact.kind, source: artifact.source,
        requires: [(value, current) => value.features?.deliveryLoop !== false
          && (!value.features.onDemand || hasGovernanceUsage(current, 'delivery-loop') || hasArtifactEvidence(current, artifact.path))],
      });
      definitions[index].build = () => artifact;
    }
  }
  if (config.features?.projectFlow !== false) {
    for (const artifact of buildProjectFlowArtifacts(config).artifacts) {
      const index = definitions.length;
      add(artifact.path, 'routing', () => artifact.content, {
        ownership: artifact.ownership, kind: artifact.kind, source: artifact.source,
        requires: [(value) => value.features?.projectFlow !== false],
      });
      definitions[index].build = () => artifact;
    }
  }
  add('docs/ai/repository-family.json', 'routing', () => stableJson({
    schemaVersion: 1,
    role: 'orchestrator',
    observedTopology: {
      kind: scan.repositoryFamily?.kind ?? null,
      source: scan.repositoryFamily?.source ?? null,
    },
    authority: {
      root: 'orchestrator',
      members: 'autonomous',
    },
    members: stableFamilyMembers(scan.repositoryFamily, scan.governanceUnits),
    boundaries: {
      parentOwnsMemberFiles: false,
      memberFactsAreRuntimeEvidence: true,
    },
  }), { requires: [(value) => value.projectMode === 'repository-family'], ownership: 'full', kind: 'repository-family-index', source: 'repository-family-scan', routeProfiles: ['behavior_change:repository_family'] });
  // The bootstrap prompt is a hand-off seed for AI-assisted completion. It is deliberately not
  // gated on features.aiAssist: `--no-assist` means "invoke no agent now", not "never provide a
  // completion prompt". The canonical README references it so it is discoverable instead of an
  // orphaned seed.
  add('docs/ai/bootstrap-prompt.md', 'routing', () => bootstrapPrompt(config), { requires: [(value) => !hasCompactManagement(value)], source: 'template:bootstrap-prompt' });
  add('.gitignore', 'routing', (selected) => buildGitignoreBody({ root: scan.root, config, selected, footprint }), { ownership: 'gitignore-block', kind: 'local-output-ignore', source: 'template:local-output-layout' });

  // Development documentation explains code-backed behavior. A repository with neither
  // code nor a build manifest - a repository-family orchestrator parent, or a
  // documentation-only repository - has nothing to document, so no development artifacts
  // are generated. brownfieldProgress reports those contracts as not applicable instead
  // of demanding placeholder pages that describe the absence of the code.
  if (config.features?.architectureDocumentation
    && (existingDevelopment || config.initialization?.lifecycle === 'greenfield')) {
    const existingSource = architectureDocumentSource(scan);
    const units = config.initialization?.lifecycle === 'greenfield'
      ? resolveGreenfieldDevelopmentUnits(config, scan).map((unit) => ({ path: unit.root }))
      : discoverDevelopmentUnits(scan);
    const content = existingSource && existingSource !== ARCHITECTURE_DOCUMENT
      ? `# ${languageTitle(config, '项目架构与业务流程', 'Project architecture and business flow')}\n\n[${languageTitle(config, '已有权威设计', 'Existing authoritative design')}](${path.posix.relative('docs/development', existingSource)})\n\n${languageTitle(config, '保留原设计；按需求补全系统总览、模块架构、业务流程及证据引用，不另建重复设计。', 'Preserve the original design. Complete system overview, module architecture, business flow and evidence references there; do not create a competing design.')}\n`
      : architectureDocument({ lifecycle: config.initialization.lifecycle, language: config.artifactLanguage, units });
    add(ARCHITECTURE_DOCUMENT, 'core', () => content, { ownership: 'seed', kind: 'architecture-documentation',
      source: 'repository-and-requirements', routeProfiles: ['behavior_change:architecture_documentation'] });
  }
  if (existingDevelopment) {
    const unitTechnicalSelection = selectTechnicalStandards(scan, config).selected;
    const adoptedConventions = businessMemoryEnabled(config)
      ? buildProjectConventionArtifacts(config, scan, (options.memoryOverride ?? buildMemoryArtifacts(config, scan)).discoveryFacts)
      : { candidates: [], artifacts: [] };
    const adoptedPaths = new Set(adoptedConventions.artifacts.filter((item) => item.adopted === true).map((item) => item.path));
    const unitPackageNames = (unit) => {
      const manifests = new Set(unit.manifests ?? []);
      return new Set((scan.dependencyFacts ?? [])
        .filter((fact) => manifests.has(fact.sourcePath))
        .map((fact) => fact.name));
    };
    const standardMatchesUnit = (entry, unit, ownedStackIds, unitPackages) => {
      if (entry.standard.appliesTo.always) return true;
      const matchesPack = ownedStackIds.some((id) => standardsForPack({ id }, [entry]).length > 0);
      if (!matchesPack) return false;
      if ((unit.manifests?.length ?? 0) === 0 || unitPackages.size === 0) return true;
      const pkgs = entry.standard.appliesTo.packagesAny ?? [];
      const deps = (entry.standard.appliesTo.dependenciesAny ?? []).map((dep) => dep.name);
      if (pkgs.length === 0 && deps.length === 0) return true;
      return pkgs.some((name) => unitPackages.has(name)) || deps.some((name) => unitPackages.has(name));
    };
    const development = buildDevelopmentDocumentationArtifacts(config, scan, {
      guidanceForUnit: (unit) => {
        const ownedStackIds = [...new Set(unit.stacks ?? [])];
        if (unit.manifests.some((relative) => /\.(?:csproj|fsproj|vbproj)$/i.test(relative)) && !ownedStackIds.includes('platform-dotnet')) {
          ownedStackIds.push('platform-dotnet');
        }
        const unitPackages = unitPackageNames(unit);
        const standards = unitTechnicalSelection
          .filter((entry) => standardMatchesUnit(entry, unit, ownedStackIds, unitPackages))
          .map((entry) => `docs/ai/skills/standards/${entry.standard.id}/SKILL.md`);
        const projectSkills = adoptedConventions.candidates
          .filter((candidate) => adoptedPaths.has(candidate.skill)
            && (unit.path === '.' || candidate.evidencePaths.every((relative) => relative.startsWith(`${unit.path}/`))))
          .map((candidate) => candidate.skill);
        return [...standards, ...projectSkills];
      },
    });
    for (const artifact of development.artifacts) {
      const isSkill = artifact.kind.includes('skill');
      const isLocalGovernance = ['development-unit-rule', 'development-unit-skill', 'development-unit-entrypoint'].includes(artifact.kind);
      const isCanonicalRoute = artifact.path === 'docs/ai/development/index.json';
      const capability = isSkill && clientGovernanceHomeDirectories().some((home) => artifact.path.startsWith(`${home}/`)) ? 'integration' : 'core';
      add(artifact.path, capability, () => artifact.content, {
        requires: isSkill || isLocalGovernance ? [(value) => true] : [],
        ownership: artifact.ownership,
        kind: artifact.kind,
        source: artifact.source,
        routeProfiles: isCanonicalRoute
          ? ['behavior_change:brownfield_understanding']
          // The unit rule and Skill were generated but never routed, so the development unit's
          // guidance reached no agent. Route the canonical copies; client adapters stay unrouted.
          : isLocalGovernance && artifact.path.startsWith('docs/ai/') ? ['behavior_change:development'] : [],
      });
      definitions.at(-1).build = () => artifact;
    }
  }

  {
    const layoutConfig = { ...config, initialization: { ...config.initialization, lifecycle: 'greenfield' } };
    for (const artifact of buildGreenfieldLayoutArtifacts(layoutConfig, config.initialization?.lifecycle === 'greenfield' ? scan : undefined).artifacts) {
      add(artifact.path, 'core', () => artifact.content, {
        requires: [(value) => value.initialization?.lifecycle === 'greenfield'],
        ownership: artifact.ownership,
        kind: artifact.kind,
        source: artifact.source,
        routeProfiles: artifact.path === 'docs/ai/development/index.json' ? ['behavior_change:architecture'] : [],
      });
      definitions.at(-1).build = () => artifact;
    }
  }

  const antiPatternsActive = (value, current) => (!value.features.onDemand && !hasSkillManagement(value)) || hasGovernanceUsage(current, 'anti-patterns') || hasArtifactEvidence(current, 'docs/ai/anti-patterns.md');
  add('docs/ai/anti-patterns.md', 'policy', () => antiPatterns(config), { requires: [antiPatternsActive], routeProfiles: ['behavior_change:anti_patterns'], source: 'template:anti-patterns' });
  add('docs/ai/stack-profile.json', 'policy', () => stableJson({
    schemaVersion: 1,
    profileRevision: computeRevisionTag('stacks', packs.map((pack) => pack.id).join(',')),
    packs: packs.map((pack) => ({ id: pack.id, lifecycle: pack.lifecycle, evidence: pack.evidence, validationSources: pack.validation_sources })),
  }), { requires: [stack], ownership: 'full', source: 'capability-pack-registry', routeProfiles: ['behavior_change:stack'] });
  add('docs/ai/rules/20_stack.mdc', 'policy', () => checkedRule(stackRule(config, packs, scan), '20_stack'), { requires: [stack], source: 'capability-pack-registry', routeProfiles: ['behavior_change:stack'] });
  add('docs/ai/architecture-profile.json', 'policy', () => stableJson(architectureProfileDocument(config)), { requires: [architecture], ownership: 'full', kind: 'architecture-profile', source: 'architecture-profile-registry-and-initialization-decision', gateAssertions: ['architecture-placement', 'architecture-route'], routeProfiles: ['behavior_change:architecture'] });
  const rulePath = 'docs/ai/rules/15_architecture.mdc';
  const profileHref = relativeReference(locate(rulePath), locate('docs/ai/architecture-profile.json'));
  add(rulePath, 'policy', () => checkedRule(architectureRule(config, profileHref), '15_architecture'), { requires: [architecture], ownership: 'full', kind: 'architecture-rule', source: 'architecture-profile-registry-and-initialization-decision', routeProfiles: ['behavior_change:architecture'] });
  add('docs/ai/module-graph.json', 'policy', () => stableJson(moduleGraphDeclaration(config)), { requires: [architecture, (value) => Boolean(moduleGraphDeclaration(value))], ownership: 'full', kind: 'architecture-module-graph', source: 'architecture-profile-registry-and-initialization-decision', gateAssertions: ['module-graph'] });
  add('docs/ai/rules/30_business.mdc', 'policy', () => checkedRule(businessRule(config), '30_business'), { requires: [business], ownership: 'full', kind: 'business-rule', source: 'owner-confirmed-config', routeProfiles: ['behavior_change:business'] });
  add(BUSINESS_CONSTRAINTS_PATH, 'policy', () => businessConstraintRegistryContent(config), { requires: [business], ownership: 'full', kind: 'business-constraint-registry', source: 'owner-confirmed-config', gateAssertions: ['business-route'], routeProfiles: ['behavior_change:business'] });
  const separateBusinessSkill = (value) => !hasCompactManagement(value);
  add(BUSINESS_CONSTRAINT_SKILL_PATH, 'policy', () => businessConstraintSkill(config), { requires: [business, separateBusinessSkill], kind: 'canonical-skill', source: 'owner-confirmed-config', gateAssertions: ['business-skill-route'], routeProfiles: ['behavior_change:business'] });
  addSkillAdapters(BUSINESS_CONSTRAINT_SKILL_PATH, () => businessConstraintSkill(config), 'policy', [business, separateBusinessSkill]);

  for (const artifact of buildProjectDocumentSkills(config, scan).artifacts) {
    const isCanonicalGuidance = (artifact.kind === 'project-document-skill' && artifact.path.startsWith('docs/ai/'))
      || artifact.path === 'docs/ai/development/skills.json';
    add(artifact.path, 'core', () => artifact.content, {
      ownership: artifact.ownership,
      kind: artifact.kind,
      source: artifact.source,
      routeProfiles: isCanonicalGuidance ? ['behavior_change:project_guidance'] : [],
    });
  }
  const humanUnits = existingDevelopment ? discoverDevelopmentUnits(scan) : [];
  if (!definitions.some(entry => entry.path === 'docs/development/README.md')) {
    add('docs/development/README.md', 'core', () => '# Development guide\n\nHuman-readable project documentation, architecture and business-flow diagrams belong here.\n\n- [Architecture and business flow](architecture.md)\n'
      + humanUnits.map(unit => `- [${unit.path}](${path.posix.relative('docs/development', unit.documentation)})`).join('\n')
      + '\n\nAction-specific standards are documented in `standards/`; authored project implementation guides belong in `skills/`. Their complete instructions are compiled into `docs/ai/skills/`. The task route selects Skills and role responsibilities. Source inventories are evidence, not executable instructions or accepted behavior.\n',
      { ownership: 'seed', kind: 'development-human-index', source: 'development-guidance' });
  }

  // Discover metadata without rendering the bundle; only selected definitions call it.
  let standards;
  let standardRegistry;
  let technicalSelection = null;
  const standardArtifacts = () => (standards ??= buildTechnicalStandardArtifacts(config, scan, standardRegistry).artifacts);
  {
    // Selection and rendering share this invocation's validated snapshot, never a cross-call cache.
    standardRegistry = loadTechnicalStandardRegistry();
    const selection = selectTechnicalStandards(scan, config, standardRegistry);
    technicalSelection = selection;
    const standardManifestPath = locate('docs/ai/technical-standards.json');
    const standardPaths = [standardManifestPath];
    // Each technical standard gets its own route condition instead of sharing `stack`. Sharing
    // it loaded every selected standard for any stack change, so a backend-only task pulled in a
    // React-specific rule. The manifest stays on `stack` as the index of what was selected.
    const standardConditions = new Map();
    const standardSources = new Map();
    for (const { standard } of selection.selected) {
      const canonicalSkill = `docs/ai/skills/standards/${standard.id}/SKILL.md`;
      standardConditions.set(canonicalSkill, `behavior_change:standard_${standard.id.replaceAll('-', '_')}`);
      standardSources.set(canonicalSkill, null);
      standardPaths.push(canonicalSkill);
      for (const directory of adapterDirs) {
        const adapter = `${directory}/${adapterSkillSuffix(canonicalSkill)}`;
        standardPaths.push(adapter);
        standardSources.set(adapter, canonicalSkill);
      }
    }
    for (const { standard } of selection.selected) {
      const document = `docs/development/standards/${standard.id}.md`;
      add(document, 'core', () => standardArtifacts().find(artifact => artifact.path === document).content,
        { ownership: 'seed', kind: 'development-guidance-document', source: 'development-guidance' });
    }
    for (const relative of standardPaths) {
      const canonicalSource = standardSources.get(relative) ?? null;
      const isAdapter = typeof canonicalSource === 'string';
      const routeProfiles = relative === standardManifestPath
        ? ['behavior_change:stack']
        : standardConditions.has(relative) ? [standardConditions.get(relative)] : [];
      add(relative, 'policy', () => standardArtifacts().find((artifact) => artifact.path === relative).content, {
        requires: [stack], ownership: 'full',
        kind: relative === standardManifestPath ? 'technical-standard-manifest' : isAdapter ? 'technical-standard-adapter-skill' : 'technical-standard-skill',
        // An adapter's source is the canonical Skill it projects; projection receipts depend on
        // this to name the real canonical path instead of a non-existent flat one.
        source: isAdapter ? canonicalSource : 'technical-standard-registry',
        routeProfiles,
      });
      definitions.at(-1).build = () => standardArtifacts().find((artifact) => artifact.path === relative);
    }
  }

  for (const pack of packs) {
    const canonicalPath = `docs/ai/skills/${pack.id}/SKILL.md`;
    // `generic-unknown` is the fallback orchestrator stack. Without an explicit stack
    // usage or a previously installed file we must still emit it under `complete`, so
    // the post-init tree stays byte-identical for any depth that opts in via planHash
    // approval. The repository-family migration check below re-trusts any adapter that
    // was installed before the topology change, so a single-repo install that later
    // migrates does not leave orphans behind.
    const stackGuidanceActive = (value, current) => value.projectMode !== 'repository-family'
      && (pack.id !== 'generic-unknown' || (!value.features.onDemand && !hasSkillManagement(value)) || hasGovernanceUsage(current, 'stack') || hasArtifactEvidence(current, canonicalPath));
    const selectedForPack = standardsForPack(pack, technicalSelection?.selected ?? []).map((entry) => entry.standard);
    add(canonicalPath, 'policy', () => stackSkill(config, pack, scan, selectedForPack), { requires: [complete, stackGuidanceActive], routeProfiles: [`behavior_change:pack_${pack.id.replaceAll('-', '_')}`], kind: 'canonical-skill', source: 'capability-pack-registry' });
    addSkillAdapters(canonicalPath, () => stackSkill(config, pack, scan, selectedForPack), 'policy', [complete, stackGuidanceActive]);
  }

  let capabilities;
  const capabilityArtifacts = () => (capabilities ??= buildCapabilityArtifacts(config).artifacts);
  const capabilityPaths = ['docs/ai/capability-evolution.json'];
  const capabilitySources = new Map();
  for (const capability of (config.projectCapabilities ?? []).filter((entry) => ['candidate', 'adopted'].includes(entry.status))) {
    capabilityPaths.push(capability.skill);
    capabilitySources.set(capability.skill, null);
    for (const directory of adapterDirs) {
      const adapter = `${directory}/${adapterSkillSuffix(capability.skill)}`;
      capabilityPaths.push(adapter);
      capabilitySources.set(adapter, capability.skill);
    }
  }
  for (const relative of capabilityPaths) {
    const canonicalSource = capabilitySources.get(relative) ?? null;
    const isAdapter = typeof canonicalSource === 'string';
    add(relative, 'lifecycle', () => capabilityArtifacts().find((artifact) => artifact.path === relative).content, {
      ownership: 'full',
      kind: relative === 'docs/ai/capability-evolution.json' ? 'capability-evolution-catalog' : isAdapter ? 'project-capability-adapter-skill' : 'project-capability-skill',
      source: isAdapter ? canonicalSource : 'project-capability-harvest',
      gateAssertions: ['capability-evidence'],
    });
    definitions.at(-1).build = () => capabilityArtifacts().find((artifact) => artifact.path === relative);
  }
  const requireMemory = businessMemoryEnabled(config);
  add('docs/ai/lifecycle.md', 'lifecycle', () => config.artifactLanguage === 'zh-CN' ? '# 治理生命周期\n\n一个功能使用一个工作单元，包含页面、API、服务、数据和测试，不按端点拆分。L0 无工作单元；L1 保持轻量。L2/L3 生产交付使用 `aicg work-unit plan . --work-unit <relative-json>` 和 `status` 预览校验，然后 `aicg complete . --work-unit <relative-json>` 绑定精确批准与一次显式验证。\n\n需求、计划、初始测试、QA 补充案例、' + (requireMemory ? 'Memory 实体覆盖和 no-memory-impact 决策' : '源码覆盖') + '均绑定计划。验证输出逐项 `AICG_QA_RESULT`；缺失、重复、失败或 blocked 必需案例阻断完成。验证后把返回的 recordedEvidence 与 recordedResults 写回同一文档，hook 只检查当前输入绑定，不重复执行；重放为 operator-declared 结构证据。' + (requireMemory ? '行为变更必须同步 Memory。' : '') + '\n\n将重复出现且有证据支持的指引提升为候选规则或技能；保留唯一维护者，不自动提升或执行。\n' : '# Governance lifecycle\n\nOne feature uses one work unit across pages, APIs, services, data and tests, never one task per endpoint. L0 has no unit; L1 stays lightweight. L2/L3 production delivery uses `aicg work-unit plan . --work-unit <relative-json>` and `status` for preview, then `aicg complete . --work-unit <relative-json>` with exact approval and one explicit verification run.\n\nRequirements, plan, initial tests, QA additions, ' + (requireMemory ? 'canonical Memory coverage and no-memory-impact decisions' : 'and source coverage') + ' bind the plan. Verification emits per-case `AICG_QA_RESULT` markers; missing, duplicate, failed or blocked required cases prevent completion. Copy returned recordedEvidence and recordedResults into the same document after verification. Hooks check current input bindings without rerunning; replay is operator-declared structural evidence.' + (requireMemory ? ' Behavior changes synchronize Memory.' : '') + '\n\nPromote repeated evidence-backed guidance as candidates with one owner; never auto-promote or execute.\n', { source: 'template:lifecycle' });
  if (businessMemoryEnabled(config)) {
    const memory = options.memoryOverride ?? buildMemoryArtifacts(config, scan);
    for (const artifact of memory.artifacts) add(artifact.path, 'core', () => artifact.content, {
      ownership: artifact.ownership, kind: artifact.kind, source: artifact.source,
      routeProfiles: artifact.path === 'docs/memory/README.md' ? ['behavior_change:memory'] : [],
    });
    for (const artifact of buildProjectConventionArtifacts(config, scan, memory.discoveryFacts).artifacts) {
      add(artifact.path, 'core', () => artifact.content, {
        ownership: artifact.ownership, kind: artifact.kind, source: artifact.source,
        routeProfiles: artifact.adopted === true ? [`behavior_change:${artifact.routeCondition ?? 'project_conventions'}`] : [],
      });
      definitions.at(-1).build = () => artifact;
      // An adopted project convention is a loadable project Skill, so it needs the same
      // first-level client projection every other canonical Skill gets.
      if (artifact.kind === 'project-convention-skill') addSkillAdapters(artifact.path, () => artifact.content, 'core', [(value) => true]);
    }
  }
  add('docs/ai/long-running/README.md', 'lifecycle', () => config.artifactLanguage === 'zh-CN' ? '# 长期任务状态\n\n每项已批准的长期工作建立一个任务目录。运行时状态引用正典计划与外部变更，不复制这些内容。\n' : '# Long-running task state\n\nCreate one task directory per approved long-running effort. Runtime state references canonical plans and external changes instead of copying them.\n', { requires: [(value) => value.features.taskRuntime], source: 'template:task-runtime' });

  add('docs/ai/workflow-integrations.yaml', 'integration', () => 'schema_version: 1\nmode: project-native\nproviders: {}\nauthority:\n  current_product_behavior: project-code-and-tests\n  active_change: project-native\n  project_ai_governance: docs/ai\n  implementation_task_list: project-native\n  runtime_state: docs/ai/long-running\n  delivery_evidence: docs/ai/acceptance-results.json\n', { requires: [(value) => value.features.externalWorkflows] });
  add('docs/ai/hooks.md', 'integration', () => config.artifactLanguage === 'zh-CN' ? '# 钩子集成候选\n\n已选择安装钩子，但各代理使用不同的生命周期 API。在真实客户端入口调用项目交付检查、且负向与恢复探针通过前，保持此能力为 `unverified`。不得安装仅适用于特定 shell 的适配器或绕过既有钩子链。\n' : '# Hook integration candidate\n\nHook installation was selected, but each agent uses a different lifecycle API. Keep this capability `unverified` until a real client entrypoint calls the project delivery check and a negative/recovery probe passes. Do not install a shell-specific adapter or bypass an existing hook chain.\n', { requires: [(value) => value.features.hooks] });
  add('docs/ai/ci-integration.md', 'integration', () => config.artifactLanguage === 'zh-CN' ? `# CI 集成候选\n\n工具具备固定版本的安装来源后，才将 \`${governanceCommand(config, 'check .')}\` 加入仓库既有的 CI 任务执行器。在真实工作流完成重放、验证故意引入的漂移失败和恢复之前，将 CI 强制执行状态报告为 \`unverified\`。\n` : `# CI integration candidate\n\nAdd \`${governanceCommand(config, 'check .')}\` to the repository's existing CI task runner only after the tool has a pinned installation source. Until the real workflow is replayed with a deliberate drift failure and recovery, report CI enforcement as \`unverified\`.\n`, { requires: [(value) => value.features.ciIntegration] });

  const evidenceLocale = config.artifactLanguage === 'zh-CN' ? 'zh-CN/' : '';
  add('docs/ai/release-acceptance-policy.json', 'evidence', () => readText(path.join(PACKAGE_ROOT, `assets/policies/${evidenceLocale}release-acceptance-policy.json`)), { activation: 'first-use', requires: [usage('release')], ownership: 'full', kind: 'release-policy', source: 'asset:release-acceptance-policy', routeProfiles: ['release'], gateAssertions: ['release-route'] });
  add('docs/ai/surface-verification-profiles.json', 'evidence', () => stableJson(surfaceVerificationProfiles(config)), { activation: 'first-use', requires: [usage('surface')], ownership: 'full', kind: 'surface-verification-profiles', source: 'asset:surface-verification-contract' });
  add('docs/ai/acceptance-contract.json', 'evidence', () => readText(path.join(PACKAGE_ROOT, `assets/contracts/${evidenceLocale}acceptance-contract.json`)), { activation: 'first-use', requires: [usage('acceptance')], source: 'asset:acceptance-contract', gateAssertions: ['acceptance-evidence'] });
  for (const relative of ['docs/ai/acceptance-results.json', 'docs/ai/surface-results.json', 'docs/ai/certification-evidence.json']) add(relative, 'evidence', () => readText(path.join(scan.root, locate(relative))), { activation: 'evidence-produced', kind: 'evidence', source: 'runtime-evidence' });

  // Thin client projections come from the agent registry and the canonical definitions above.
  // Paths already generated by a module-level adapter (standards, development, capability) are
  // kept as-is so the projection step only fills genuine gaps.
  {
    const projected = clientProjectionDefinitions(config, definitions);
    const existing = new Set(definitions.map((definition) => definition.path));
    for (const definition of projected) {
      if (existing.has(definition.path)) continue;
      definitions.push(definition);
      existing.add(definition.path);
    }
  }
  tagClientSkillProjections(definitions, config, scan);
  return definitions;
}

export function prepareSelectedArtifactDefinitions(config, scan) {
  config = normalizeConfigDefaults(config, scan);
  return prepareArtifactDefinitions(config, scan);
}

export function selectedArtifactDefinitions(config, scan) {
  return prepareSelectedArtifactDefinitions(config, scan).selected;
}

function prepareArtifactDefinitions(config, scan, options = {}) {
  validateConfig(config);
  validateSkillGovernanceConfig(config, scan.root);
  const definitions = artifactDefinitions(config, scan, options);
  return { definitions, selected: selectArtifactDefinitions(config, scan, definitions) };
}

export function buildArtifacts(config, scan) {
  return buildArtifactsWithDefinitions(config, scan).artifacts;
}

/** Keep definition metadata and rendering in one invocation for callers that need both. */
export function buildArtifactsWithDefinitions(config, scan, prepared = null, options = {}) {
  config = normalizeConfigDefaults(config, scan);
  const memoryOverride = !prepared && options.refreshMemory === true && businessMemoryEnabled(config)
    ? buildRefreshedMemoryArtifacts(config, scan)
    : null;
  const { definitions, selected } = prepared ?? prepareArtifactDefinitions(config, scan, memoryOverride ? { memoryOverride } : {});
  const artifacts = renderDefinitions(selected, config.governanceFootprint ?? 'compact');
  let governanceCostDrift = null;
  if (hasSkillManagement(config) && rendersSkillManagementArtifacts(artifacts)) {
    const { cost } = skillGovernanceCost(scan.root, artifacts);
    const recorded = config.skillDiscovery.artifactPlan.cost;
    // The governed receipt is the Skill-governance increment plus the artifacts this
    // transaction generates. Both must match the approved receipt exactly, so a scan or
    // generator change that adds or removes artifacts still requires fresh approval. We
    // only enter this branch when the build actually emits a management artifact (by
    // kind), so a config that opts in but does not emit one carries no receipt obligation.
    if (recorded?.managed) {
      const governed = (value) => stableJson({ increment: value.increment, managed: value.managed });
      if (governed(cost) !== governed(recorded)) throw usageError(`Skill governance costs changed; exact planHash approval is required again. Computed ${governed(cost)} but the approval recorded ${governed(recorded)}.`);
    } else if (stableJson(cost.total) !== stableJson(recorded?.total)) {
      // Receipts written before the retained/managed split folded the tree into `total`,
      // which this transaction moves by itself. Report the difference instead of blocking
      // every command, including read-only check; the next approved init or sync records
      // the current receipt and the strict comparison applies again.
      governanceCostDrift = { computed: cost.total, recorded: recorded?.total ?? null, migrated: true };
    }
    if (recorded?.managed && stableJson(cost.total) !== stableJson(recorded.total) && !governanceCostDrift) {
      governanceCostDrift = { computed: cost.total, recorded: recorded.total, migrated: false };
    }
  }
  return {
    artifacts,
    definitions,
    selected,
    governanceCostDrift,
    ...(memoryOverride?.refreshSummary ? { memoryRefresh: memoryOverride.refreshSummary } : {}),
  };
}

/**
 * An approved receipt binds the artifact set it was approved against. A tool upgrade or a
 * generator change can move that set without touching the configuration, which leaves the
 * receipt stale: buildArtifacts then throws for every caller and no command can re-approve.
 * Recomputing the receipt here turns that into an ordinary exact-planHash approval. The
 * caller must surface the returned refresh in the plan it asks the operator to approve.
 */
export function refreshSkillGovernanceReceipt(config, scan) {
  if (!hasSkillManagement(config) || !config.skillDiscovery.artifactPlan) return null;
  const previousCost = config.skillDiscovery.artifactPlan.cost ?? null;
  const approval = prepareSkillGovernancePlan(config, scan);
  if (stableJson(approval.cost.increment) === stableJson(previousCost?.increment)
    && stableJson(approval.cost.total) === stableJson(previousCost?.total)
    && approval.planHash === config.skillDiscovery.approvalPlanHash) return null;
  return {
    config: { ...config, skillDiscovery: { ...approval.skillDiscovery, approvalPlanHash: approval.planHash }, agentTeam: approval.agentTeam },
    refresh: { reason: 'skill-governance-receipt-refresh', previousCost, cost: approval.cost, planHash: approval.planHash },
  };
}

/** Render selected definitions through the layout mapping. Exposed for footprint-aware checkers. */
export function renderSelectedArtifacts(selected, footprint = 'compact') {
  return renderDefinitions(selected, footprint);
}

function renderDefinitions(selected, footprint = 'compact') {
  return selected.map((definition) => definition.build(selected)).map((artifact) => ({
    ...artifact,
    path: canonicalPath(normalizeRelative(artifact.path), footprint),
    content: remapContentPaths(artifact.content, footprint),
  }));
}

/** Preview only: the caller must explicitly approve the returned hash before normal generation. */
export function prepareSkillGovernancePlan(config, scan) {
  config = normalizeConfigDefaults(structuredClone(config), scan);
  validateConfig({ ...config, skillDiscovery: { enabled: false }, agentTeam: { enabled: false } });
  if (!hasSkillManagement(config)) throw usageError('Skill governance approval is available only for enabled Standard/Complete decisions and team.');
  validateSkillDecision(config.skillDiscovery.decision, { root: scan.root });
  validateApprovedAgentTeam(config.agentTeam);
  config.skillDiscovery = { enabled: true, bundledSkillImports: config.skillDiscovery.bundledSkillImports === true, decision: config.skillDiscovery.decision, artifactPlan: {
    contextHash: governanceContextHash(config), planHash: '0'.repeat(64),
    cost: { increment: { files: 0, bytes: 0, managementProfileTokens: 0, alwaysRuleTokens: 0 }, total: { files: 0, bytes: 0 } },
  }, approvalPlanHash: '0'.repeat(64) };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const selected = selectArtifactDefinitions(config, scan, artifactDefinitions(config, scan));
    const { cost, advisories } = skillGovernanceCost(scan.root, renderDefinitions(selected, config.governanceFootprint ?? 'compact'));
    if (stableJson(cost) === stableJson(config.skillDiscovery.artifactPlan.cost)) {
      const planHash = skillGovernanceHash(config, config.skillDiscovery.artifactPlan);
      config.skillDiscovery.artifactPlan.planHash = planHash;
      // A placeholder cannot authorize buildArtifacts; only the user's exact hash may do so.
      return { planHash, cost, advisories, skillDiscovery: config.skillDiscovery, agentTeam: config.agentTeam, actionsPerformed: [] };
    }
    config.skillDiscovery.artifactPlan.cost = cost;
  }
  throw usageError('Skill governance cost calculation did not stabilize.');
}
