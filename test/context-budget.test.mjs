import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';
import { checkProject } from '../src/checker.mjs';
import { doctor } from '../src/doctor.mjs';
import { applyArtifactPlan, planArtifacts, renderManagedBlock } from '../src/managed-files.mjs';

// These are documentation contracts requested for the adaptive-flow migration;
// they prove discoverable guidance, never actual client execution.
test('installation documentation exposes adaptive routing and independent artifact language', () => {
  for (const relative of ['README.md', 'SKILL.md', 'docs/internal/reference/initializer.md']) {
    const doc = fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
    assert.match(doc, /Agent-first/);
    assert.match(doc, /artifact-language-second/);
    assert.match(doc, /artifactLanguage.{0,40}en/);
    assert.match(doc, /zh-CN/);
    assert.match(doc, /L0[\s\S]*L1[\s\S]*L2[\s\S]*L3/);
    assert.match(doc, /sync \. --prune --dry-run/);
    assert.match(doc, /sync \. --prune --approve <planHash>/);
    assert.doesNotMatch(doc, /自动完整模式|每个有行为变化的任务.*自动运行|用户当前语言作为交互与产物语言/);
  }
});

test('evolution documentation keeps verified completion candidate-only and promotion explicit', () => {
  const doc = fs.readFileSync(new URL('../docs/internal/reference/continuous-skill-evolution.md', import.meta.url), 'utf8');
  assert.match(doc, /verified/);
  assert.match(doc, /candidate-only/);
  assert.match(doc, /no automatic promotion/i);
  assert.match(doc, /not-applicable/);
  assert.match(doc, /no-skill-with-reason/);
  assert.doesNotMatch(doc, /自动晋升判据|每次有行为变化的任务完成前自动执行|生成或升级 Skill.*才能 complete/);
});

test('every preset retains the same bounded ordinary context closure', (context) => {
  const root = fixture('presets');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  for (const governanceDepth of ['minimal', 'standard', 'complete']) for (const invocationMode of ['global', 'project-local']) {
    const artifacts = buildArtifacts({ ...defaultConfig(scan), clients: ['codex'], governanceDepth, invocationMode }, scan);
    const closure = contextClosure(artifacts, 'ordinary');
    const text = closure.join('\n');
    assert.equal(closure.length, 3);
    assert.ok(closure.every(Boolean));
    assert.ok(Buffer.byteLength(text) <= 3600, `${governanceDepth}/${invocationMode}: ordinary byte budget`);
    assert.ok(Math.ceil(text.length / 4) <= 900, `${governanceDepth}/${invocationMode}: ordinary token estimate`);
    assert.doesNotMatch(text, /release-check|harvest|promote|reviews\/|reports\/|technical-standards|hooks?/i);
  }
});

function fixture(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `aicg-context-budget-${name}-`));
}

function content(artifacts, relative) {
  return artifacts.find((artifact) => artifact.path === relative)?.content ?? '';
}

function profileBlock(contextMap, profile) {
  const lines = contextMap.split(/\r?\n/);
  const start = lines.findIndex((line) => line === `  ${profile}:`);
  if (start === -1) return '';
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^  [A-Za-z0-9_-]+:\s*$/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

function ordinaryProfile(contextMap) {
  return [
    contextMap.slice(0, contextMap.indexOf('profiles:')),
    profileBlock(contextMap, 'ordinary'),
  ].join('\n');
}

function requiredPaths(block) {
  const required = block.match(/^ {2,4}required:\s*\n((?: {4,6}-\s+[^\n]+\n?)*)/m)?.[1] ?? '';
  return [...required.matchAll(/^ {4,6}-\s+([A-Za-z0-9._/-]+)\s*$/gm)].map((match) => match[1]);
}

function contextClosure(artifacts, profile) {
  const contextMap = content(artifacts, 'docs/ai/context-map.yaml');
  const baseText = contextMap.slice(contextMap.indexOf('base:'), contextMap.indexOf('profiles:'));
  const profiles = [];
  const paths = [];
  const visit = (name) => {
    if (name === 'base') {
      paths.push(...requiredPaths(baseText));
      return;
    }
    const block = profileBlock(contextMap, name);
    const parent = block.match(/^    extends:\s+([A-Za-z0-9_-]+)\s*$/m)?.[1];
    if (parent) visit(parent);
    profiles.push(block);
    paths.push(...requiredPaths(block));
  };
  visit(profile);
  const selectedMap = `${contextMap.slice(0, contextMap.indexOf('base:'))}${baseText}profiles:\n${profiles.join('\n')}\n`;
  const uniquePaths = [...new Set(paths)];
  return [content(artifacts, 'AGENTS.md'), selectedMap, ...uniquePaths.map((relative) => content(artifacts, relative))];
}

test('ordinary context excludes release harvest hooks and full standards', (context) => {
  const root = fixture('ordinary');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const artifacts = buildArtifacts({
    ...defaultConfig(scan),
    governanceDepth: 'standard',
    features: {
      ...defaultConfig(scan).features,
      hooks: true,
    },
  }, scan);
  const agents = content(artifacts, 'AGENTS.md');
  const always = content(artifacts, 'docs/ai/policies/00_always.mdc');
  const contextMap = content(artifacts, 'docs/ai/context-map.yaml');

  for (const value of [agents, always, ordinaryProfile(contextMap)]) {
    assert.doesNotMatch(value, /release-check|harvest|promote|reviews\/|reports\/|capability-evolution|technical-standards|hooks?/i);
  }
});

test('ordinary behavior and release profiles form an incremental context map', (context) => {
  const root = fixture('incremental');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { react: '19.0.0' } }));
  const scan = scanProject(root);
  scan.governanceUsage = ['release'];
  const artifacts = buildArtifacts({
    ...defaultConfig(scan),
    governanceDepth: 'standard',
    domainConstraints: ['Only active members may edit a project.'],
  }, scan);
  const contextMap = content(artifacts, 'docs/ai/context-map.yaml');
  const ordinary = profileBlock(contextMap, 'ordinary');
  const behavior = profileBlock(contextMap, 'behavior_change');
  const release = profileBlock(contextMap, 'release');

  assert.match(contextMap, /^base:\n  required:\n    - docs\/ai\/policies\/00_always\.mdc$/m);
  assert.match(ordinary, /^  ordinary:\n    extends: base\n    required: \[\]$/m);
  assert.match(behavior, /conditional:/);
  assert.doesNotMatch(behavior, /architecture-profile/, 'unconfirmed architecture does not enter a route');
  assert.match(behavior, /stack:\n        - .ai-governance\/state\/stack-profile\.json\n        - docs\/ai\/policies\/20_stack\.mdc\n        - .ai-governance\/state\/technical-standards\.json/);
  assert.match(behavior, /docs\/ai\/skills\/standards\/react-component-purity\/SKILL\.md/);
  assert.match(behavior, /business:\n\s+- docs\/ai\/rules\/30_business\.mdc/);
  assert.match(behavior, /- docs\/ai\/policies\/business-constraints\.json/);
  assert.match(behavior, /- docs\/ai\/skills\/business-constraints\/SKILL\.md/);
  assert.doesNotMatch(behavior, /release-acceptance-policy/);
  assert.match(release, /required:\n      - docs\/ai\/evidence\/release-acceptance-policy\.json/);
  assert.doesNotMatch(release, /technical-standards|business-constraints|architecture-profile/);

  const ordinaryClosure = contextClosure(artifacts, 'ordinary');
  assert.equal(ordinaryClosure.length, 3);
  assert.ok(ordinaryClosure.every(Boolean));
  assert.doesNotMatch(ordinaryClosure.join('\n'), /release-check|harvest|promote|reviews\/|reports\/|capability-evolution|technical-standards|hooks?/i);
  assert.equal(contextClosure(artifacts, 'release').length, 4);
});

test('explicitly selected capabilities remain available outside ordinary context', (context) => {
  const root = fixture('retained');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  scan.governanceUsage = ['release'];
  const artifacts = buildArtifacts({
    ...defaultConfig(scan),
    governanceDepth: 'complete',
    features: {
      ...defaultConfig(scan).features,
      hooks: true,
      knowledge: true,
    },
  }, scan);
  const paths = new Set(artifacts.map((artifact) => artifact.path));

  for (const relative of [
    'docs/ai/integrations/hooks.md',
    'docs/ai/evidence/release-acceptance-policy.json',
    '.ai-governance/state/technical-standards.json',
    'docs/memory/INDEX.json',
    'docs/memory/SCHEMA.md',
  ]) {
    assert.ok(paths.has(relative), `missing dormant artifact ${relative}`);
  }
  assert.equal(paths.has('.ai-governance/state/capability-evolution.json'), false);
  assert.equal(paths.has('docs/ai/policies/lifecycle.md'), false);
  assert.doesNotMatch(contextClosure(artifacts, 'ordinary').join('\n'), /docs\/memory\/|project-conventions/);
});

test('owner-confirmed invariants generate a project business rule', (context) => {
  const root = fixture('business-rule');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard', domainConstraints: ['Only approved actors may edit contracts.'] };
  const artifacts = buildArtifacts(config, scan);
  const rule = artifacts.find((artifact) => artifact.path === 'docs/ai/rules/30_business.mdc');
  assert.ok(rule, 'owner-confirmed invariants must generate a business rule');
  assert.match(rule.content, /Only approved actors may edit contracts\./);
  assert.match(rule.content, /docs\/ai\/policies\/business-constraints\.json/);
  const contextMap = artifacts.find((artifact) => artifact.path === 'docs/ai/context-map.yaml').content;
  assert.match(contextMap, /business:\n\s+- docs\/ai\/rules\/30_business\.mdc/);
});
test('generated context-map budget is enforced by the checker', (context) => {
  const root = fixture('budget-enforced');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const contextPath = path.join(root, 'docs/ai/context-map.yaml');
  const fresh = checkProject(scanProject(root));
  assert.equal(fresh.ok, true, 'a fresh generation satisfies its own declared budget');
  // The declared budget is now a measured sensor, not only a gate: the report carries the
  // actual closure cost so the equilibrium loop has a number to act on.
  assert.ok(fresh.telemetry.context.startup > 0);
  assert.equal(fresh.telemetry.context.declared.startup, 3500);
  assert.ok(Object.keys(fresh.telemetry.context.profiles).length >= 3);
  assert.equal(fresh.telemetry.findings.structure, 0);

  const generated = fs.readFileSync(contextPath, 'utf8');
  assert.match(generated, /context_budget:\n  startup_max_tokens: \d+\n  profile_max_tokens: \d+\n  max_required_files: \d+/);

  fs.writeFileSync(contextPath, generated.replace(/max_required_files: \d+/, 'max_required_files: 1'));
  const overBudget = checkProject(scanProject(root));
  assert.equal(overBudget.ok, false);
  assert.ok(overBudget.errors.some((error) => error.includes('above context_budget.max_required_files')), overBudget.errors.join('\n'));

  fs.writeFileSync(contextPath, generated.replace(/startup_max_tokens: \d+/, 'startup_max_tokens: 1'));
  const overStartup = checkProject(scanProject(root));
  assert.equal(overStartup.ok, false);
  assert.ok(overStartup.errors.some((error) => error.includes('above context_budget.startup_max_tokens')), overStartup.errors.join('\n'));

  fs.writeFileSync(contextPath, generated.replace(/profile_max_tokens: \d+/, 'profile_max_tokens: 1'));
  const overProfile = checkProject(scanProject(root));
  assert.equal(overProfile.ok, false);
  assert.ok(overProfile.errors.some((error) => error.includes('above context_budget.profile_max_tokens')), overProfile.errors.join('\n'));

  fs.writeFileSync(contextPath, generated.replace(/context_budget:\n(?:  .*\n)+/, ''));
  const missingBudget = checkProject(scanProject(root));
  assert.equal(missingBudget.ok, false);
  assert.ok(missingBudget.errors.some((error) => error.includes('context_budget container')), missingBudget.errors.join('\n'));
});

test('all 18 brownfield startup combinations with active enrichmentNotice stay within 3600 B and 900 estimated tokens', (context) => {
  for (const artifactLanguage of ['en', 'zh-CN', 'bilingual']) {
    for (const invocationMode of ['global', 'project-local']) {
      for (const governanceDepth of ['minimal', 'standard', 'complete']) {
        const root = fixture(`bf-${artifactLanguage}-${invocationMode}-${governanceDepth}`);
        context.after(() => fs.rmSync(root, { recursive: true, force: true }));
        fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sample-app', version: '1.0.0' }));
        fs.mkdirSync(path.join(root, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, 'src/index.js'), 'export const value = 1;\n');
        const scan = scanProject(root);
        const config = {
          ...defaultConfig(scan),
          clients: ['codex'],
          artifactLanguage,
          invocationMode,
          governanceDepth,
          initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
        };
        const artifacts = buildArtifacts(config, scan);
        applyArtifactPlan(root, planArtifacts(root, artifacts));
        const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
        assert.match(agents, /docs\/ai\/skills\/brownfield-enrichment\/SKILL\.md/, 'brownfield notice must be active');
        const closure = contextClosure(artifacts, 'ordinary');
        assert.equal(closure.length, 3);
        const joined = closure.join('\n');
        const measuredBytes = Buffer.byteLength(joined, 'utf8');
        const estimatedTokens = Math.ceil(joined.length / 4);
        assert.ok(measuredBytes <= 3600, `${artifactLanguage}/${invocationMode}/${governanceDepth}: ${measuredBytes} B > 3600 B`);
        assert.ok(estimatedTokens <= 900, `${artifactLanguage}/${invocationMode}/${governanceDepth}: ${estimatedTokens} tokens > 900`);
        const diagnosed = doctor(scanProject(root), { config });
        assert.equal(diagnosed.contextHealth.status, 'healthy');
        assert.equal(diagnosed.contextHealth.startup.activeManagedBytes, measuredBytes);
        assert.equal(diagnosed.contextHealth.startup.activeEstimatedTokens, estimatedTokens);
        assert.equal(diagnosed.contextHealth.startup.activeHeadroomBytes, 3600 - measuredBytes);
        assert.ok(diagnosed.contextHealth.startup.activeHeadroomBytes >= 0);
      }
    }
  }
});

test('doctor enforces activeManagedBytes boundaries, enrichment off toggle, and ignores user AGENTS.md prose', (context) => {
  const root = fixture('doctor-boundaries');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sample-app', version: '1.0.0' }));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/index.js'), 'export const value = 1;\n');
  const longUserHeader = `# Project Charter\n\n${'Owner domain reference line outside the managed governance block.\n'.repeat(80)}\n`;
  fs.writeFileSync(path.join(root, 'AGENTS.md'), longUserHeader);

  const scan = scanProject(root);
  const baseConfig = {
    ...defaultConfig(scan),
    clients: ['codex'],
    artifactLanguage: 'en',
    invocationMode: 'global',
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(baseConfig, scan)));

  // 1. Long user-owned AGENTS.md content does not count against managed startup budget.
  const withUserProse = doctor(scanProject(root), { config: baseConfig });
  assert.equal(withUserProse.contextHealth.status, 'healthy');
  assert.ok(withUserProse.contextHealth.startup.userPreservedAgentsBytes > 4096);
  assert.ok(withUserProse.contextHealth.startup.activeManagedBytes <= 3600);

  // 2. Ordinary baseline <= 3600 B while activeManagedBytes > 3600 B must return over-budget + warning.
  const agentsPath = path.join(root, 'AGENTS.md');
  const rawAgents = fs.readFileSync(agentsPath, 'utf8');
  const inflatedAgents = rawAgents.replace(
    /(- [^\n]*docs\/ai\/skills\/brownfield-enrichment\/SKILL\.md[^\n]*)/,
    `$1 ${'x'.repeat(500)}`,
  );
  fs.writeFileSync(agentsPath, inflatedAgents);
  const activeExceeded = doctor(scanProject(root), { config: baseConfig });
  assert.ok(activeExceeded.contextHealth.startup.bytes <= 3600, 'ordinary baseline stays <= 3600 B');
  assert.ok(activeExceeded.contextHealth.startup.activeManagedBytes > 3600, 'active slice exceeds 3600 B');
  assert.equal(activeExceeded.contextHealth.status, 'over-budget');
  assert.ok(activeExceeded.contextHealth.advisories.some((item) => item.id === 'active-startup-bytes-exceeded' && item.severity === 'warning'));

  // 3. Exact 3600 B ceiling vs 3601 B overflow boundary.
  fs.writeFileSync(agentsPath, rawAgents);
  const baselineCheck = doctor(scanProject(root), { config: baseConfig });
  const deltaTo3600 = 3600 - baselineCheck.contextHealth.startup.activeManagedBytes;
  assert.ok(deltaTo3600 > 1);
  const exact3600 = rawAgents.replace(
    /(- [^\n]*docs\/ai\/skills\/brownfield-enrichment\/SKILL\.md[^\n]*)/,
    `$1${'y'.repeat(deltaTo3600)}`,
  );
  fs.writeFileSync(agentsPath, exact3600);
  const at3600 = doctor(scanProject(root), { config: baseConfig });
  assert.equal(at3600.contextHealth.startup.activeManagedBytes, 3600);
  assert.ok(at3600.contextHealth.startup.activeEstimatedTokens <= 900);
  assert.equal(at3600.contextHealth.status, 'healthy');

  const over3601 = rawAgents.replace(
    /(- [^\n]*docs\/ai\/skills\/brownfield-enrichment\/SKILL\.md[^\n]*)/,
    `$1${'y'.repeat(deltaTo3600 + 1)}`,
  );
  fs.writeFileSync(agentsPath, over3601);
  const at3601 = doctor(scanProject(root), { config: baseConfig });
  assert.equal(at3601.contextHealth.startup.activeManagedBytes, 3601);
  assert.equal(at3601.contextHealth.status, 'over-budget');

  // 4. Turning brownfieldEnrichment off restores ordinary startup budget (active === baseline).
  const offConfig = { ...baseConfig, features: { ...baseConfig.features, brownfieldEnrichment: 'off' } };
  fs.writeFileSync(agentsPath, longUserHeader);
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(offConfig, scanProject(root)), { force: true }));
  const enrichmentOff = doctor(scanProject(root), { config: offConfig });
  assert.equal(enrichmentOff.contextHealth.status, 'healthy');
  assert.equal(enrichmentOff.contextHealth.startup.activeManagedBytes, enrichmentOff.contextHealth.startup.bytes);
});

test('project_guidance routes canonical development skills only, strips legacy adapter entries on sync, and warns when client adapters appear in context-map', (context) => {
  const root = fixture('project-guidance-no-adapters');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'sample-web-stack', dependencies: { react: '19.0.0' } }));
  fs.mkdirSync(path.join(root, 'docs/development/skills'), { recursive: true });
  for (let index = 1; index <= 6; index += 1) {
    fs.writeFileSync(
      path.join(root, `docs/development/skills/guide-${index}.md`),
      [
        `---`,
        `name: guide-${index}`,
        `description: Guide ${index} conventions`,
        `---`,
        ``,
        `# Guide ${index}`,
        ``,
        `## When to use`,
        `- When editing module ${index}.`,
        ``,
        `## When not to use`,
        `- Unrelated tasks.`,
        ``,
        `## Required invariants`,
        `- ${'Keep domain modules decoupled and verify state boundaries. '.repeat(20)}`,
        ``,
        `## Decision flow`,
        `1. Check boundaries before editing.`,
        ``,
        `## Correct implementation shape`,
        `\`\`\`ts\nexport const guide${index} = () => true;\n\`\`\``,
        ``,
        `## Incorrect implementation shape`,
        `\`\`\`ts\nexport const bad${index} = () => false;\n\`\`\``,
        ``,
        `## Exceptions and escalation`,
        `- Escalate conflicts.`,
        ``,
        `## Verification matrix`,
        `- Run \`npm test\`.`,
        ``,
        `## Sources`,
        `- \`src/index.ts\``,
        ``,
      ].join('\n'),
    );
  }
  const scan = scanProject(root);
  const config = {
    ...defaultConfig(scan),
    clients: ['codex', 'deepseek'],
    clientSupport: { mode: 'selected', selectedClients: ['codex', 'deepseek'], source: 'cli' },
  };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const mapPath = path.join(root, 'docs/ai/context-map.yaml');
  const generatedMap = fs.readFileSync(mapPath, 'utf8');
  assert.doesNotMatch(generatedMap, /\.agents\/|\.dsh\//, 'generated context-map must not route client adapters');
  assert.match(generatedMap, /project_guidance:\n(?: {8}- .*\n)* {8}- docs\/ai\/skills\/development\/guide-1\/SKILL\.md/);

  const checkedClean = checkProject(scanProject(root));
  assert.equal(checkedClean.ok, true, checkedClean.errors.join('\n'));
  assert.ok(checkedClean.telemetry.context.conditional.effectiveSingleConditionTokens < 7000);

  // Simulate a legacy context-map where project_guidance contained generated .agents/.dsh adapter routes
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/manifest.json'), 'utf8'));
  assert.ok(manifest.files.some((entry) => entry.path === '.agents/skills/development-guide-1/SKILL.md'));
  const legacyInjected = generatedMap.replace(
    '        - docs/ai/skills/development/guide-1/SKILL.md',
    '        - docs/ai/skills/development/guide-1/SKILL.md\n        - .agents/skills/development-guide-1/SKILL.md\n        - .dsh/skills/development-guide-1/SKILL.md',
  );
  fs.writeFileSync(mapPath, legacyInjected);
  const checkedWithAdapters = checkProject(scanProject(root));
  assert.ok(
    checkedWithAdapters.warnings.some((entry) => entry.includes('.agents/skills/development-guide-1/SKILL.md')),
    `expected warning for routed client adapter, got: ${checkedWithAdapters.warnings.join('; ')}`,
  );

  // Syncing must remove the manifest-proven generated adapter routes cleanly without throwing a conflict
  const syncPlan = planArtifacts(root, buildArtifacts(config, scanProject(root)));
  assert.deepEqual(syncPlan.conflicts, []);
  applyArtifactPlan(root, syncPlan);
  const syncedMap = fs.readFileSync(mapPath, 'utf8');
  assert.doesNotMatch(syncedMap, /\.agents\/|\.dsh\//, 'sync must remove legacy generated adapter entries from project_guidance');
});

