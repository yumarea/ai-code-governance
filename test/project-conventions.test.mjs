import assert from 'node:assert/strict';
import test from 'node:test';
import { scanProject } from '../src/scanner.mjs';
import { scanProjectMemoryFacts } from '../src/modules/memory/index.mjs';
import { buildProjectConventionArtifacts, discoverProjectConventionCandidates, projectConventionIssues, sharedLiteralIssues, surfaceCorrectShape } from '../src/modules/standards/project-conventions.mjs';
import { adaptiveDecisionEvidenceHash, reconcileAdaptiveDecisions } from '../src/modules/skills/index.mjs';
import { auditSkillQuality } from '../src/modules/standards/skill-quality.mjs';
import { memoryFixture, write } from './helpers/memory-fixture.mjs';
import { prepareInit } from '../src/cli/commands/init.mjs';
import { spawnSync } from 'node:child_process';
import { applyArtifactPlan } from '../src/managed-files.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkProject } from '../src/checker.mjs';
import { artifactDefinitions, buildArtifacts, defaultConfig, selectedArtifactDefinitions } from '../src/generator.mjs';
import { planArtifacts } from '../src/managed-files.mjs';
import { validateManifestRemovalAuthority } from '../src/modules/governance/manifest-trust.mjs';

test('repeated project-local calls yield evidence-bound candidates with stale approvals', (t) => {
  const root = memoryFixture(t);
  const discover = () => { const scan = scanProject(root); return discoverProjectConventionCandidates(scan, scanProjectMemoryFacts(scan)); };
  const { candidates } = discover();
  const candidate = candidates.find((entry) => entry.id === 'project-api-client');
  assert.ok(candidate);
  for (const key of ['trigger', 'purpose', 'why', 'example', 'verificationBoundary']) assert.ok(candidate[key]);
  assert.match(candidate.example, /fetch\('\/api\/widgets'\)/);
  assert.ok(candidate.evidencePaths.includes('src/api/widgets.mjs'));
  assert.match(candidate.sourceDigests['src/api/widgets.mjs'], /^[a-f0-9]{64}$/);
  assert.equal(candidate.status, 'candidate');
  const definitions = artifactDefinitions(defaultConfig(scanProject(root)), scanProject(root));
  assert.equal(definitions.find((entry) => entry.path === candidate.skill), undefined);
  const catalogDefinition = definitions.find((entry) => entry.path.endsWith('/project-conventions.json'));
  assert.deepEqual(catalogDefinition.routeProfiles, []);
  assert.equal(catalogDefinition.ownership, 'seed');
  const receipts = reconcileAdaptiveDecisions(candidates, [{ id: candidate.id, action: 'add' }]);
  write(root, 'src/api/widgets.mjs', "export function listWidgets() { return fetch('/api/widgets', { method: 'GET' }); }\nexport function getWidget() { return fetch('/api/widgets/one'); }\n");
  const changed = discover().candidates.find((entry) => entry.id === candidate.id);
  assert.notEqual(adaptiveDecisionEvidenceHash(candidate), adaptiveDecisionEvidenceHash(changed));
  assert.equal(reconcileAdaptiveDecisions([changed], [], receipts)[0].action, 'defer');
});

test('convention receipts bind the evidence surface, not the presentational prose', (t) => {
  const root = memoryFixture(t);
  const scan = scanProject(root);
  const candidate = discoverProjectConventionCandidates(scan, scanProjectMemoryFacts(scan)).candidates.find((entry) => entry.id === 'project-api-client');
  assert.ok(candidate);
  // A reworded claim about identical evidence keeps the approval: trigger, why, example and
  // the freshness note are prose, and a generator rewording must not reset owner decisions.
  const reworded = { ...candidate, trigger: 'Reworded trigger.', why: 'Reworded summary.', example: "fetch('/rewritten')", staleOnChange: 'Reworded freshness note.' };
  assert.equal(adaptiveDecisionEvidenceHash(reworded), adaptiveDecisionEvidenceHash(candidate));
  // Changing the evidence itself still invalidates the receipt.
  const rewrittenDigests = Object.fromEntries(Object.keys(candidate.sourceDigests).map((relative) => [relative, '0'.repeat(64)]));
  assert.notEqual(adaptiveDecisionEvidenceHash({ ...candidate, sourceDigests: rewrittenDigests }), adaptiveDecisionEvidenceHash(candidate));
  // Skill candidates are machine evidence rather than prose, so their metadata stays
  // deny-list bound: a permission change there genuinely changes what was approved.
  const skill = { id: 'offline-skill', permissions: ['read-project'] };
  assert.notEqual(adaptiveDecisionEvidenceHash({ ...skill, permissions: ['network'] }), adaptiveDecisionEvidenceHash(skill));
});

test('conflicting API client styles produce a visible gap instead of a standard', (t) => {
  const root = memoryFixture(t);
  write(root, 'src/api/other.mjs', "import axios from 'axios';\nexport function other() { return axios.get('/api/widgets'); }\n");
  const scan = scanProject(root);
  const result = discoverProjectConventionCandidates(scan, scanProjectMemoryFacts(scan));
  assert.equal(result.candidates.some((entry) => entry.id === 'project-api-client'), false);
  assert.ok(result.gaps.some((entry) => entry.reason.includes('conflicting')));
});

test('initialization previews convention choices, preserves evidence receipts and marks source drift', async (t) => {
  const root = memoryFixture(t);
  const answers = { clients: ['codex'], initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' }, adaptiveGovernance: { installedRoots: [], decisions: { skills: [{ id: 'project-api-client', action: 'add' }], roles: [] } } };
  write(root, 'answers.json', JSON.stringify(answers));
  const prepared = await prepareInit(root, { config: path.join(root, 'answers.json'), yes: true, 'dry-run': true, 'no-assist': true });
  assert.ok(prepared.plan.adaptiveGovernance.skills.candidates.some((entry) => entry.id === 'project-api-client'));
  assert.equal(prepared.config.adaptiveDecisions.skills.find((entry) => entry.id === 'project-api-client').action, 'add');
  assert.equal(fs.existsSync(path.join(root, 'docs/memory/INDEX.json')), false);
  applyArtifactPlan(root, prepared.plan);
  const generated = fs.readFileSync(path.join(root, 'docs/ai/skills/project-conventions/project-api-client/SKILL.md'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/manifest.json'), 'utf8'));
  assert.equal(manifest.files.find((entry) => entry.path === 'docs/ai/skills/project-conventions/project-api-client/SKILL.md')?.ownership, 'full');
  assert.match(generated, /adaptiveDecisions\.skills/);
  assert.doesNotMatch(generated, /Current decision|Current decision: add/);
  assert.match(generated, /owner-approved for new code/);
  write(root, 'docs/ai/skills/project-conventions/project-api-client/SKILL.md', `${generated}\nunauthorized change\n`);
  assert.ok(checkProject(scanProject(root)).errors.some((entry) => entry.includes('managed content drift')));
  write(root, 'docs/ai/skills/project-conventions/project-api-client/SKILL.md', generated);
  write(root, 'src/api/widgets.mjs', "export function listWidgets() { return fetch('/api/widgets', { method: 'GET' }); }\nexport function getWidget() { return fetch('/api/widgets/one'); }\n");
  delete answers.adaptiveGovernance.decisions;
  write(root, 'answers.json', JSON.stringify(answers));
  const refreshed = await prepareInit(root, { config: path.join(root, 'answers.json'), yes: true, 'dry-run': true, 'no-assist': true });
  assert.equal(refreshed.plan.adaptiveGovernance.skills.candidates.filter((entry) => entry.id.startsWith('project-api-client')).length, 1);
  assert.equal(refreshed.config.adaptiveDecisions.skills.find((entry) => entry.id === 'project-api-client').action, 'defer');
  assert.ok(checkProject(scanProject(root)).warnings.some((entry) => /convention.*stale/.test(entry)));
});

test('stale memory cannot endorse a new digest with an obsolete example', (t) => {
  const root = memoryFixture(t);
  const scan = scanProject(root);
  const memory = scanProjectMemoryFacts(scan);
  write(root, 'src/api/widgets.mjs', "export function listWidgets() { return fetch('/new'); }\n");
  const result = discoverProjectConventionCandidates(scanProject(root), memory);
  assert.equal(result.candidates.length, 0);
  assert.ok(result.gaps.some((entry) => /stale/.test(entry.reason)));
});

test('repeated project layout becomes an evidence-backed project Skill candidate', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const relative of [
    'src/main/java/example/controller/AlphaController.java',
    'src/main/java/example/controller/BetaController.java',
    'src/main/java/example/controller/GammaController.java',
    'src/main/java/example/service/AlphaService.java',
    'src/main/java/example/service/BetaService.java',
    'src/test/java/example/AlphaTest.java',
  ]) write(root, relative, 'class Example {}\n');
  write(root, 'pom.xml', '<project><properties><skipTests>false</skipTests></properties></project>\n');
  const scan = scanProject(root);
  const memory = scanProjectMemoryFacts(scan);
  const candidate = discoverProjectConventionCandidates(scan, memory).candidates.find((entry) => entry.kind === 'project-layout');
  assert.ok(candidate);
  assert.ok(candidate.observations.some((entry) => entry.id === 'http-entrypoints' && entry.count === 3));
  assert.equal(candidate.verificationCommands[0].trust.level, 'structurally-trusted');
  assert.equal(candidate.verificationCommands[0].source.path, 'pom.xml');
  assert.match(candidate.verificationCommands[0].source.sha256, /^[a-f0-9]{64}$/);
  const config = {
    ...defaultConfig(scan),
    adaptiveDecisions: { schemaVersion: 1, skills: [{ id: candidate.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(candidate) }], roles: [] },
  };
  const skill = buildProjectConventionArtifacts(config, scan, memory).artifacts.find((entry) => entry.path === candidate.skill).content;
  for (const heading of ['When to use', 'When not to use', 'Required invariants', 'Decision flow', 'Observed current implementation (unreviewed)', 'Boundaries not to assume from layout', 'Exceptions and escalation', 'Verification matrix', 'Project evidence boundary', 'Sources']) assert.match(skill, new RegExp(`## ${heading.replace(/[()]/g, '\\$&')}`));
  assert.doesNotMatch(skill, /## Correct implementation shape/);
  assert.match(skill, /owner-approved for new code/);
  assert.match(skill, process.platform === 'win32' ? /mvn\.cmd test.*\| `\.`/s : /mvn test.*\| `\.`/s);
  write(root, '.ai-governance/state/project-conventions.json', JSON.stringify({ schemaVersion: 1, candidates: [candidate], gaps: [] }));
  write(root, 'src/main/java/example/controller/DeltaController.java', 'class DeltaController {}\n');
  assert.ok(projectConventionIssues(root, scanProject(root)).some((entry) => entry.status === 'stale' && entry.reason.includes('observed project convention evidence changed')));
});

test('repeated source roles are decomposed into bounded project-surface candidates', (t) => {
  const root = memoryFixture(t);
  write(root, 'src/server/controller/First.mjs', 'export const first = true;\n');
  write(root, 'src/server/controller/Second.mjs', 'export const second = true;\n');
  write(root, 'src/server/controller/Third.mjs', 'export const third = true;\n');
  write(root, 'src/server/service/First.mjs', 'export const first = true;\n');
  write(root, 'src/server/service/Second.mjs', 'export const second = true;\n');
  const scan = scanProject(root);
  const discovery = discoverProjectConventionCandidates(scan, scanProjectMemoryFacts(scan));
  const surfaces = discovery.candidates.filter((candidate) => candidate.kind === 'project-surface');
  assert.ok(surfaces.some((candidate) => candidate.surface === 'http-entrypoints'));
  assert.ok(surfaces.some((candidate) => candidate.surface === 'services'));
  assert.ok(surfaces.length <= 8);
});

test('project layout decision hash binds the verification command source digest', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-layout-command-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const relative of [
    'src/controllers/Alpha.ts',
    'src/controllers/Beta.ts',
    'src/controllers/Gamma.ts',
    'src/services/Alpha.ts',
  ]) write(root, relative, 'export const value = true;\n');
  write(root, 'package.json', JSON.stringify({ scripts: { test: 'node --test' } }));
  const beforeScan = scanProject(root);
  const before = discoverProjectConventionCandidates(beforeScan, scanProjectMemoryFacts(beforeScan)).candidates.find((entry) => entry.kind === 'project-layout');
  assert.ok(before);
  write(root, 'package.json', JSON.stringify({ scripts: { test: 'node --test test/unit.test.mjs' } }));
  const afterScan = scanProject(root);
  const after = discoverProjectConventionCandidates(afterScan, scanProjectMemoryFacts(afterScan)).candidates.find((entry) => entry.kind === 'project-layout');
  assert.ok(after);
  assert.notEqual(before.verificationCommands[0].source.sha256, after.verificationCommands[0].source.sha256);
  assert.notEqual(adaptiveDecisionEvidenceHash(before), adaptiveDecisionEvidenceHash(after));
});

test('an exact add decision safely promotes a convention seed into a routed managed Skill', (t) => {
  const root = memoryFixture(t);
  const initialScan = scanProject(root);
  const initialConfig = defaultConfig(initialScan);
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(initialConfig, initialScan)));
  const initialManifest = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/manifest.json'), 'utf8'));
  const initialAuthority = validateManifestRemovalAuthority(root, initialManifest);
  assert.equal(initialAuthority.trusted, true, JSON.stringify(initialAuthority.errors));
  const refreshedScan = scanProject(root);
  const candidate = discoverProjectConventionCandidates(refreshedScan, scanProjectMemoryFacts(refreshedScan)).candidates
    .find((entry) => entry.id === 'project-api-client');
  assert.ok(candidate);
  const seedPath = path.join(root, candidate.skill);
  // Without adaptiveDecisions.skills add receipts, no convention SKILL.md is materialized.
  assert.equal(fs.existsSync(seedPath), false);
  assert.equal(initialManifest.files.some((entry) => entry.path === candidate.skill), false);
  assert.equal(fs.readFileSync(path.join(root, 'docs/ai/context-map.yaml'), 'utf8').includes(candidate.skill), false);
  const config = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/config.json'), 'utf8'));
  config.adaptiveDecisions = {
    schemaVersion: 1,
    skills: [{ id: candidate.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(candidate) }],
    roles: [],
  };
  assert.deepEqual(artifactDefinitions(config, refreshedScan).find((entry) => entry.path === candidate.skill)?.routeProfiles, ['behavior_change:project_conventions_api_client']);
  assert.ok(selectedArtifactDefinitions(config, refreshedScan).some((entry) => entry.path === candidate.skill));
  write(root, candidate.skill, '---\nname: owner-custom\ndescription: Owner custom unowned guidance.\n---\n\n# Owner custom\n');
  const rejectedPlan = planArtifacts(root, buildArtifacts(config, refreshedScan));
  assert.ok(rejectedPlan.conflicts.some((entry) => entry === `${candidate.skill}: existing unowned file will not be overwritten`));
  fs.rmSync(seedPath);
  const plan = planArtifacts(root, buildArtifacts(config, refreshedScan));
  assert.deepEqual(plan.conflicts, []);
  assert.match(plan.operations.find((entry) => entry.path === 'docs/ai/context-map.yaml').desired, new RegExp(candidate.skill.replaceAll('/', '\\/')));
  applyArtifactPlan(root, plan);
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/manifest.json'), 'utf8'));
  const skill = manifest.files.find((entry) => entry.path === candidate.skill);
  assert.equal(skill?.ownership, 'full');
  assert.equal(skill?.kind, 'project-convention-skill');
  assert.equal(validateManifestRemovalAuthority(root, manifest).trusted, true);
  const checked = checkProject(scanProject(root));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
});

test('deferred and unreceipted candidates never materialize a Skill; add does', (t) => {
  const root = memoryFixture(t);
  const scan = scanProject(root);
  const memory = scanProjectMemoryFacts(scan);
  const candidates = discoverProjectConventionCandidates(scan, memory).candidates;
  const candidate = candidates.find((entry) => entry.id === 'project-api-client');
  assert.ok(candidate);
  const base = defaultConfig(scan);
  // Without adaptive decisions, only the catalog is written and no convention SKILL.md is materialized.
  const unapproved = buildProjectConventionArtifacts(base, scan, memory).artifacts;
  assert.equal(unapproved.some((artifact) => artifact.path.endsWith('/SKILL.md')), false);
  assert.ok(unapproved.some((artifact) => artifact.path === 'docs/ai/project-conventions.json' && artifact.content.includes(candidate.id)));
  // A defer receipt keeps the candidate in the catalog but stops emitting the Skill file.
  const deferred = { ...base, adaptiveDecisions: { schemaVersion: 1, skills: reconcileAdaptiveDecisions(candidates, [{ id: candidate.id, action: 'defer' }]), roles: [] } };
  const deferredArtifacts = buildProjectConventionArtifacts(deferred, scan, memory).artifacts;
  assert.ok(!deferredArtifacts.some((artifact) => artifact.path === candidate.skill));
  assert.ok(deferredArtifacts.some((artifact) => artifact.path === 'docs/ai/project-conventions.json' && artifact.content.includes(candidate.id)));
  // An add receipt emits the Skill and marks it adopted.
  const added = { ...base, adaptiveDecisions: { schemaVersion: 1, skills: reconcileAdaptiveDecisions(candidates, [{ id: candidate.id, action: 'add' }]), roles: [] } };
  const addedArtifact = buildProjectConventionArtifacts(added, scan, memory).artifacts.find((artifact) => artifact.path === candidate.skill);
  assert.ok(addedArtifact);
  assert.equal(addedArtifact.adopted, true);
});
test('a single-file component excerpt starts at its script block, not a long template', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-sfc-shape-'));
  const templateRows = Array.from({ length: 40 }, (_, index) => '  <div>row' + index + '</div>');
  fs.mkdirSync(path.join(root, 'src', 'views'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'views', 'Big.vue'), [
    '<template>', ...templateRows, '</template>', '',
    '<script setup lang="ts">', 'const value = ref(1)', '</script>', '',
  ].join(String.fromCharCode(10)));
  const shape = surfaceCorrectShape(root, 'src/views/Big.vue');
  assert.equal(shape.language, 'vue');
  assert.match(shape.body, /<script setup/);
  assert.match(shape.body, /const value/);
  assert.doesNotMatch(shape.body, /^<template>/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('adopted project conventions route per surface on demand without loading full project-conventions.json', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conventions-budget-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-portal', scripts: { test: 'node --test' } }));
  const sampleFiles = [
    'src/services/orders.ts', 'src/services/billing.ts', 'src/services/catalog.ts',
    'src/store/ordersStore.ts', 'src/store/billingStore.ts',
    'src/pages/OrdersPage.tsx', 'src/pages/BillingPage.tsx',
    'src/components/OrderCard.tsx', 'src/components/BillingCard.tsx',
  ];
  for (const relative of sampleFiles) {
    write(root, relative, `export function handle${path.basename(relative, path.extname(relative))}() {\n  return true;\n}\n`);
  }

  for (const footprint of ['compact', 'preserve']) {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), `aicg-conv-${footprint}-`));
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
    write(repo, 'package.json', JSON.stringify({ name: 'sample-portal', scripts: { test: 'node --test' } }));
    for (const relative of sampleFiles) {
      write(repo, relative, `export function handle${path.basename(relative, path.extname(relative))}() {\n  return true;\n}\n`);
    }
    const scan = scanProject(repo, { probeEnvironment: false });
    const memory = scanProjectMemoryFacts(scan);
    const candidates = discoverProjectConventionCandidates(scan, memory).candidates;
    assert.ok(candidates.length >= 5, `expected layout + 4 surfaces, got ${candidates.length}`);

    // 1. No adopted conventions: index is generated, not routed in context-map.yaml.
    const noneConfig = {
      ...defaultConfig(scan),
      clients: ['codex'],
      governanceFootprint: footprint,
      adaptiveDecisions: { schemaVersion: 1, skills: reconcileAdaptiveDecisions(candidates, []), roles: [] },
    };
    const noneArtifacts = buildArtifacts(noneConfig, scan);
    const indexPath = footprint === 'compact' ? '.ai-governance/state/project-conventions.json' : 'docs/ai/project-conventions.json';
    assert.ok(noneArtifacts.some((artifact) => artifact.path === indexPath));
    const noneMap = noneArtifacts.find((artifact) => artifact.path === 'docs/ai/context-map.yaml').content;
    assert.equal(noneMap.includes('project-conventions.json'), false);
    assert.equal(noneMap.includes('project_conventions'), false);

    // 2. Multiple adopted conventions: each surface gets its own condition; index stays unrouted and budget stays <= 7000.
    const multiConfig = {
      ...noneConfig,
      adaptiveDecisions: {
        schemaVersion: 1,
        skills: reconcileAdaptiveDecisions(candidates, candidates.map((entry) => ({ id: entry.id, action: 'add' }))),
        roles: [],
      },
    };
    applyArtifactPlan(repo, planArtifacts(repo, buildArtifacts(multiConfig, scan)));
    assert.equal(fs.existsSync(path.join(repo, indexPath)), true);
    const contextMap = fs.readFileSync(path.join(repo, 'docs/ai/context-map.yaml'), 'utf8');
    assert.equal(contextMap.includes('project-conventions.json'), false);
    for (const expectedCondition of [
      'project_conventions_layout:',
      'project_conventions_services:',
      'project_conventions_state:',
      'project_conventions_screens:',
      'project_conventions_components:',
    ]) {
      assert.ok(contextMap.includes(`      ${expectedCondition}`), `missing ${expectedCondition} in ${footprint} context-map`);
    }
    // Every adopted Skill is referenced once (no duplicates) and points to project-conventions.json on demand.
    for (const candidate of candidates) {
      const matches = contextMap.split(candidate.skill).length - 1;
      assert.equal(matches, 1, `expected ${candidate.skill} once in context-map, found ${matches}`);
      const skillBody = fs.readFileSync(path.join(repo, candidate.skill), 'utf8');
      assert.match(skillBody, /project-conventions\.json/);
    }

    const checked = checkProject(scanProject(repo, { probeEnvironment: false }));
    assert.equal(checked.ok, true, JSON.stringify(checked.errors));
    assert.equal(checked.telemetry.context.declared.profile, 7000);
    assert.ok(
      checked.telemetry.context.conditional.effectiveSingleConditionTokens <= 7000,
      `expected single-condition tokens <= 7000, got ${checked.telemetry.context.conditional.effectiveSingleConditionTokens}`,
    );
    assert.equal(checked.warnings.some((warning) => warning.includes('project-conventions.json')), false);

    // 3. Legacy route warning + non-destructive migration via planArtifacts.
    const legacyMap = contextMap.replace(
      '    conditional:\n',
      `    conditional:\n      project_conventions:\n        # Owner convention note\n        - ${indexPath}\n        - ${candidates[0].skill}\n        - docs/custom-conventions.md\n`,
    );
    write(repo, 'docs/ai/context-map.yaml', legacyMap);
    const legacyCheck = checkProject(scanProject(repo, { probeEnvironment: false }));
    assert.ok(legacyCheck.warnings.some((warning) => warning.includes('project-conventions.json') && warning.includes('context budget')));

    const migrationPlan = planArtifacts(repo, buildArtifacts(multiConfig, scanProject(repo, { probeEnvironment: false })));
    assert.deepEqual(migrationPlan.conflicts, []);
    applyArtifactPlan(repo, migrationPlan);
    const migratedMap = fs.readFileSync(path.join(repo, 'docs/ai/context-map.yaml'), 'utf8');
    assert.match(migratedMap, /# Owner convention note/);
    assert.match(migratedMap, /docs\/custom-conventions\.md/);
    assert.equal(migratedMap.includes('project-conventions.json'), false);
    assert.equal(migratedMap.split(candidates[0].skill).length - 1, 1);
  }
});

test('a Chinese convention candidate names its evidence scope so adoption passes the quality gate', (t) => {
  const root = memoryFixture(t);
  const scan = scanProject(root);
  const memory = scanProjectMemoryFacts(scan);
  const { candidates } = discoverProjectConventionCandidates(scan, memory);
  const candidate = candidates.find((entry) => entry.id === 'project-api-client');
  assert.ok(candidate, 'the fixture must yield an API-client candidate');
  const config = {
    ...defaultConfig(scan),
    artifactLanguage: 'zh-CN',
    adaptiveDecisions: { schemaVersion: 1, roles: [], skills: candidates.map((entry) => ({ id: entry.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(entry) })) },
  };
  // The regression: the Chinese front-matter description carried no path or identifier, so the
  // requireScope quality gate refused every adoption while the English one passed. This call
  // asserts skill quality internally and must not throw.
  const { artifacts } = buildProjectConventionArtifacts(config, scan, memory);
  const skill = artifacts.find((entry) => entry.path === candidate.skill);
  assert.ok(skill, 'the add receipt must materialize the adopted Skill');
  assert.match(skill.content, /description: [^\n]*证据路径/);
  assert.match(skill.content, /description: [^\n]*\//, 'the description must contain a concrete path');
});

test('observation profile enforces unreviewed observation sections and localizes disclaimers', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conv-observation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'obs-app', scripts: { test: 'node --test' } }));
  for (const relative of [
    'src/services/orders.ts', 'src/services/billing.ts', 'src/services/catalog.ts',
    'src/components/OrderCard.tsx', 'src/components/BillingCard.tsx',
  ]) {
    write(root, relative, `export function handle${path.basename(relative, path.extname(relative))}() {\n  return true;\n}\n`);
  }
  const scan = scanProject(root, { probeEnvironment: false });
  const memory = scanProjectMemoryFacts(scan);
  const candidates = discoverProjectConventionCandidates(scan, memory).candidates;
  for (const [language, pattern] of [['en', /unreviewed/i], ['zh-CN', /现状实现观察（未审核）|未审核/]]) {
    const config = {
      ...defaultConfig(scan),
      artifactLanguage: language,
      adaptiveDecisions: { schemaVersion: 1, roles: [], skills: candidates.map((c) => ({ id: c.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(c) })) },
    };
    const skill = buildProjectConventionArtifacts(config, scan, memory).artifacts.find((entry) => entry.kind === 'project-convention-skill');
    assert.ok(skill);
    assert.match(skill.content, /^## Observed current implementation \(unreviewed\)/m);
    assert.match(skill.content, /^## Boundaries not to assume from layout/m);
    assert.match(skill.content, pattern);
    assert.doesNotMatch(skill.content, /^## Correct implementation shape/m);
    const report = auditSkillQuality(skill.content, { profile: 'observation', id: 'obs-test', requireScope: true });
    assert.deepEqual(report.issues, [], JSON.stringify(report));
  }
  const missingObs = `---\nname: bad-obs\ndescription: Use for src/services/orders.ts.\n---\n\n## When to use\n\n- Case.\n\n## When not to use\n\n- Other.\n\n## Required invariants\n\n- Keep.\n\n## Decision flow\n\n1. A.\n2. B.\n3. C.\n\n## Correct implementation shape\n\n\`\`\`ts\nexport const x = 1;\n\`\`\`\n\n## Exceptions and escalation\n\n- Ask.\n\n## Verification matrix\n\n| Scenario | Expected |\n| --- | --- |\n| S | unverified |\n\n## Project evidence boundary\n\n- Read \`src/services/orders.ts\`.\n\n## Sources\n\n- \`docs/ai/project-conventions.json\`.\n`;
  const failed = auditSkillQuality(missingObs, { profile: 'observation', id: 'bad-obs' });
  assert.equal(failed.status, 'fail');
  assert.ok(failed.issues.some((issue) => issue.includes('Observed current implementation')));
});

test('init --config adaptiveGovernance.decisions works on an already-initialized repo and preserves config', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conv-reinit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'reinit-app', scripts: { test: 'node --test' } }));
  for (const relative of [
    'src/services/orders.ts', 'src/services/billing.ts', 'src/services/catalog.ts',
    'src/components/OrderCard.tsx', 'src/components/BillingCard.tsx',
  ]) {
    write(root, relative, `export function handle${path.basename(relative, path.extname(relative))}() {\n  return true;\n}\n`);
  }
  const cli = path.join(process.cwd(), 'bin/aicg.js');
  const initCfg = path.join(os.tmpdir(), `aicg-init-cfg-${process.pid}-${Date.now()}.json`);
  const decCfg = path.join(os.tmpdir(), `aicg-dec-cfg-${process.pid}-${Date.now()}.json`);
  t.after(() => { fs.rmSync(initCfg, { force: true }); fs.rmSync(decCfg, { force: true }); });
  write(root, '.gitkeep', '');
  fs.writeFileSync(initCfg, JSON.stringify({ clients: ['codex'], domainConstraints: ['preserve-order-id'], initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' } }));
  const first = spawnSync(process.execPath, [cli, 'init', root, '--config', initCfg, '--yes', '--no-assist'], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr || first.stdout);

  const catalog = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/state/project-conventions.json'), 'utf8'));
  const targetId = catalog.candidates[0].id;
  fs.writeFileSync(decCfg, JSON.stringify({ adaptiveGovernance: { installedRoots: [], decisions: { skills: [{ id: targetId, action: 'reject' }] } } }));
  const preview = spawnSync(process.execPath, [cli, 'init', root, '--config', decCfg, '--yes', '--no-assist', '--dry-run'], { encoding: 'utf8' });
  assert.equal(preview.status, 0, preview.stderr || preview.stdout);
  const hash = preview.stdout.match(/"planHash":\s*"([a-f0-9]{64})"/)?.[1] ?? '';
  assert.match(hash, /^[a-f0-9]{64}$/, preview.stdout);
  const applied = spawnSync(process.execPath, [cli, 'init', root, '--config', decCfg, '--yes', '--no-assist', '--approve', hash], { encoding: 'utf8' });
  assert.equal(applied.status, 0, applied.stderr || applied.stdout);

  const persisted = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/config.json'), 'utf8'));
  assert.deepEqual(persisted.clients, ['codex']);
  assert.deepEqual(persisted.domainConstraints, ['preserve-order-id']);
  assert.equal(persisted.adaptiveDecisions.skills.find((entry) => entry.id === targetId)?.action, 'reject');
});

test('cross-skill conflict and stale warnings surface actionable official decision command', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conv-conflict-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'conflict-app', scripts: { test: 'node --test' } }));
  write(root, 'src/services/orders.ts', 'export function submitLegacyMixedTransportPayloadNow() {\n  return fetch("/api/orders");\n}\n');
  write(root, 'src/services/billing.ts', 'export function submitBilling() {\n  return true;\n}\n');
  write(root, 'src/services/catalog.ts', 'export function submitCatalog() {\n  return true;\n}\n');
  write(root, 'src/components/OrderCard.tsx', 'export function OrderCard() {\n  return null;\n}\n');
  write(root, 'src/components/BillingCard.tsx', 'export function BillingCard() {\n  return null;\n}\n');

  const scan = scanProject(root, { probeEnvironment: false });
  const memory = scanProjectMemoryFacts(scan);
  const candidates = discoverProjectConventionCandidates(scan, memory).candidates;
  const services = candidates.find((c) => c.surface === 'services');
  assert.ok(services);
  const config = {
    ...defaultConfig(scan),
    clients: ['codex'],
    adaptiveDecisions: { schemaVersion: 1, roles: [], skills: [{ id: services.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(services) }] },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  // 1. Development skill Incorrect implementation shape cites convention evidence path
  write(root, 'docs/development/skills/order-layering.md', '---\nname: order-layering\ndescription: Order layering rules.\n---\n\n## Incorrect implementation shape\n\n```ts\n// Anti-pattern observed in src/services/orders.ts\n```\n');
  // 2. Compiled development skill matches >=25-char line from evidence
  write(root, 'docs/ai/skills/development/billing/SKILL.md', '---\nname: dev-billing\ndescription: Billing rules.\n---\n\n## Incorrect implementation shape\n\n```ts\nexport function submitLegacyMixedTransportPayloadNow() {\n```\n');

  const checked = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.ok(checked.warnings.some((w) => w.includes('order-layering.md') && w.includes(services.id) && w.includes('aicg init . --config')));
  assert.ok(checked.warnings.some((w) => w.includes('billing/SKILL.md') && w.includes(services.id) && w.includes('aicg init . --config')));

  // 3. Stale source warning also cites official non-interactive decision command
  write(root, 'src/services/orders.ts', 'export function submitCleanOrders() {\n  return true;\n}\n');
  const staleIssues = projectConventionIssues(root, scanProject(root, { probeEnvironment: false }));
  assert.ok(staleIssues.some((issue) => issue.status === 'stale' && issue.reason.includes('aicg init . --config') && issue.reason.includes('adaptiveGovernance.decisions.skills')));
});

test('unmanaged legacy Correct implementation shape convention seed is preserved safely without add receipt and refuses overwrite on add', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conv-legacy-seed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'legacy-seed-app', scripts: { test: 'node --test' } }));
  for (const relative of [
    'src/services/orders.ts', 'src/services/billing.ts', 'src/services/catalog.ts',
    'src/components/OrderCard.tsx', 'src/components/BillingCard.tsx',
  ]) {
    write(root, relative, `export function handle${path.basename(relative, path.extname(relative))}() {\n  return true;\n}\n`);
  }
  const scan = scanProject(root, { probeEnvironment: false });
  const memory = scanProjectMemoryFacts(scan);
  const candidates = discoverProjectConventionCandidates(scan, memory).candidates;
  const services = candidates.find((c) => c.surface === 'services');
  assert.ok(services);

  const legacySeed = `---\nname: ${services.id}\ndescription: Legacy seed.\n---\n\n## Correct implementation shape\n\n\`\`\`ts\nexport const legacy = true;\n\`\`\`\n`;
  write(root, services.skill, legacySeed);

  // Without an add receipt, legacy unowned seed is untouched (no conflict, no remove).
  const basePlan = planArtifacts(root, buildArtifacts({ ...defaultConfig(scan), clients: ['codex'] }, scan));
  assert.deepEqual(basePlan.conflicts, []);
  assert.equal(basePlan.operations.some((op) => op.path === services.skill && op.remove), false);
  assert.equal(fs.readFileSync(path.join(root, services.skill), 'utf8'), legacySeed);

  // With an add receipt, unowned legacy seed triggers conflict instead of silent overwrite.
  const addConfig = {
    ...defaultConfig(scan),
    clients: ['codex'],
    adaptiveDecisions: { schemaVersion: 1, roles: [], skills: [{ id: services.id, action: 'add', evidenceHash: adaptiveDecisionEvidenceHash(services) }] },
  };
  const addPlan = planArtifacts(root, buildArtifacts(addConfig, scan));
  assert.ok(addPlan.conflicts.some((c) => c.includes(services.skill) && c.includes('existing unowned file will not be overwritten')));
});

test('sharedLiteralIssues flags repeated cross-module literals across >=3 source files while ignoring 2 files, tests, and imports', (t) => {
  const rootThree = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-lit-3-'));
  const rootTwo = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-lit-2-'));
  const rootIgnored = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-lit-ign-'));
  t.after(() => {
    for (const r of [rootThree, rootTwo, rootIgnored]) fs.rmSync(r, { recursive: true, force: true });
  });

  // 3 source files -> 1 issue + surfaced by checkProject
  write(rootThree, 'package.json', JSON.stringify({ name: 'lit-three', scripts: { test: 'node --test' } }));
  write(rootThree, 'src/a.ts', "export const k = 'app.session.v1';\n");
  write(rootThree, 'src/b.ts', "export function getKey() { return 'app.session.v1'; }\n");
  write(rootThree, 'src/c.ts', 'localStorage.getItem("app.session.v1");\n');
  const scanThree = scanProject(rootThree, { probeEnvironment: false });
  const cfgThree = { ...defaultConfig(scanThree), clients: ['codex'] };
  applyArtifactPlan(rootThree, planArtifacts(rootThree, buildArtifacts(cfgThree, scanThree)));

  const threeReport = sharedLiteralIssues(scanProject(rootThree, { probeEnvironment: false }));
  assert.equal(threeReport.total, 1);
  assert.equal(threeReport.issues.length, 1);
  assert.equal(threeReport.issues[0].status, 'warning');
  assert.match(threeReport.issues[0].reason, /app\.session\.v1/);
  assert.match(threeReport.issues[0].reason, /3 source files/);

  const checked = checkProject(scanProject(rootThree, { probeEnvironment: false }));
  assert.ok(checked.warnings.some((w) => w.includes('shared constants:') && w.includes('app.session.v1')));
  assert.equal(checked.counts.sharedLiterals, 1);

  // 2 source files -> none
  write(rootTwo, 'src/a.ts', "export const k = 'app.session.v1';\n");
  write(rootTwo, 'src/b.ts', "export const k2 = 'app.session.v1';\n");
  assert.equal(sharedLiteralIssues(scanProject(rootTwo, { probeEnvironment: false })).total, 0);

  // tests/ and import lines -> none
  write(rootIgnored, 'tests/a.test.ts', "const k = 'app.session.v1';\n");
  write(rootIgnored, 'tests/b.test.ts', "const k = 'app.session.v1';\n");
  write(rootIgnored, 'tests/c.test.ts', "const k = 'app.session.v1';\n");
  write(rootIgnored, 'src/i1.ts', "import 'app.session.v1';\n");
  write(rootIgnored, 'src/i2.ts', "export * from 'app.session.v1';\n");
  write(rootIgnored, 'src/i3.ts', "const x = require('app.session.v1');\n");
  assert.equal(sharedLiteralIssues(scanProject(rootIgnored, { probeEnvironment: false })).total, 0);
});

test('module-boundaries standard includes shared-constants leaf-layer invariant in en and zh-CN', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-mb-constants-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'mb-app', scripts: { test: 'node --test' } }));
  const scan = scanProject(root, { probeEnvironment: false });
  for (const [language, needle] of [
    ['en', /Cross-module shared constants/],
    ['zh-CN', /跨模块共享常量/],
  ]) {
    const artifacts = buildArtifacts({ ...defaultConfig(scan), clients: ['codex'], artifactLanguage: language }, scan);
    const skill = artifacts.find((a) => a.path === 'docs/ai/skills/standards/module-boundaries/SKILL.md');
    assert.ok(skill, language);
    assert.match(skill.content, needle, language);
  }
});


