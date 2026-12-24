import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildAdvancedProviderServices } from '../src/cli/capability-loader.mjs';
import { scanProjectMemoryFacts } from '../src/modules/memory/index.mjs';
import { scanProject } from '../src/scanner.mjs';
import { buildArtifacts, defaultConfig, validateConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { checkProject } from '../src/checker.mjs';
import { runCompletion } from '../src/commit-completion.mjs';
import { buildGovernanceHandoff } from '../src/modules/governance/handoff-prompt.mjs';
import { recommendLocalSkillsForTask } from '../src/modules/skills/index.mjs';
import { checkWorkUnit, planWorkUnit, workUnitPlanDigest } from '../src/modules/work-units/index.mjs';
import { baseline, memoryFixture, write } from './helpers/memory-fixture.mjs';
import { unitFixture } from './helpers/work-unit-fixture.mjs';

const source = 'src/server/service.mjs';
function setup(t, knowledge, brownfieldEnrichment) {
  const root = memoryFixture(t);
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  config.clients = ['codex'];
  config.artifactLanguage = 'en';
  config.governanceDepth = 'standard';
  config.initialization = { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' };
  Object.assign(config.features, { knowledge, brownfieldEnrichment });
  const artifacts = buildArtifacts(config, scan);
  applyArtifactPlan(root, planArtifacts(root, artifacts));
  return { root, config, artifacts };
}

test('explicit opt-out suppresses historical import and ongoing memory even with a work unit', (t) => {
  const { root, config, artifacts } = setup(t, false, 'on');
  assert.deepEqual(artifacts.filter((item) => /docs\/memory\/|brownfield-enrichment/.test(item.path)).map((item) => item.path), []);
  for (const item of artifacts) assert.doesNotMatch(item.content, /owning memory page|synchronize memory|brownfield-enrichment\/SKILL/i, item.path);
  assert.equal(fs.existsSync(path.join(root, 'docs/memory')), false);
  const skills = recommendLocalSkillsForTask({ config, level: 'L2', localSkills: { skills: [{ id: 'project-memory' }, { id: 'professional-testing' }] } });
  assert.deepEqual(skills.recommended.map((entry) => entry.id), ['professional-testing']);
  write(root, 'docs/memory/INDEX.json', 'Unmanaged legacy record');
  const check = checkProject(scanProject(root));
  assert.equal(check.ok, true, JSON.stringify(check.errors));
  assert.equal(check.brownfield.businessMemory, 'disabled');
  assert.doesNotMatch(check.brownfield.gaps.join(' '), /memory/i);
  assert.doesNotMatch(check.warnings.join(' '), /ask once/i);
  assert.match(check.brownfield.gaps.join(' '), /development workflow/);
  baseline(root);
  fs.appendFileSync(path.join(root, source), 'export function count() { return 2; }\n');
  const withoutUnit = runCompletion(root, { taskLevel: 'L2' });
  assert.equal(withoutUnit.workUnit.ok, false);
  assert.deepEqual(withoutUnit.memory, { status: 'disabled', issues: [] });
  const unit = unitFixture(root, [source]);
  assert.equal(workUnitPlanDigest(unit, config), workUnitPlanDigest(unit));
  delete unit.memory;
  unit.status = 'verified';
  const workUnit = 'docs/unit.json';
  write(root, workUnit, JSON.stringify(unit));
  assert.match(planWorkUnit(root, unit).planDigest, /^[a-f0-9]{64}$/);
  const withUnit = runCompletion(root, { taskLevel: 'L2', workUnit });
  assert.deepEqual(withUnit.memory, withoutUnit.memory);
  assert.equal(withUnit.ok, false);
  assert.doesNotMatch(withUnit.workUnit.issues.join(' '), /memory/i);
  assert.match(withUnit.workUnit.issues.join(' '), /approval/);
  assert.match(withUnit.workUnit.issues.join(' '), /verification/);
  assert.match(withUnit.workUnit.issues.join(' '), /missing QA/);
  assert.equal(fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8'), 'Unmanaged legacy record');
});

test('declining historical import still checks new behavior and rejects missing work-unit memory', (t) => {
  const { root, config } = setup(t, true, 'off');
  assert.match(buildGovernanceHandoff({ root, config, locale: 'en' }).prompt, /Future behavior changes still require/);
  assert.throws(() => validateConfig({ ...config, features: { ...config.features, knowledge: 'false' } }), /knowledge/);
  baseline(root);
  fs.appendFileSync(path.join(root, source), 'export function count() { return 2; }\n');
  const result = runCompletion(root, { taskLevel: 'L2' });
  assert.equal(result.memory.status, 'blocked');
  assert.match(result.memory.issues.join(' '), /unowned/);
  const unit = unitFixture(root, [source]);
  delete unit.memory;
  assert.match(checkWorkUnit(root, unit, { config }).issues.join(' '), /memory/);
});

test('opting out preserves legacy records without reading or rewriting them', (t) => {
  const { root, config } = setup(t, true, 'ask');
  const legacy = 'Legacy record kept for later reconciliation.\n';
  write(root, 'docs/memory/INDEX.json', legacy);
  config.features.knowledge = false;
  const artifacts = buildArtifacts(config, scanProject(root));
  const plan = planArtifacts(root, artifacts);
  applyArtifactPlan(root, plan);
  const result = checkProject(scanProject(root));
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(fs.readFileSync(path.join(root, 'docs/memory/INDEX.json'), 'utf8'), legacy);
  assert.doesNotMatch(result.brownfield.gaps.join(' '), /memory/i);
});

test('source discovery reads bytes once, rejects invalid UTF-8 and rechecks the next scan', (t) => {
  const root = memoryFixture(t);
  const file = path.join(root, source);
  fs.writeFileSync(file, Buffer.from([0xff, 0xc0]));
  const scan = scanProject(root);
  const open = fs.openSync;
  let reads = 0;
  t.mock.method(fs, 'openSync', (name, ...args) => {
    if (name === file) reads++;
    return open(name, ...args);
  });
  const first = scanProjectMemoryFacts(scan);
  assert.equal(reads, 1);
  assert.ok(first.gaps.some((g) => g.path === source && g.reason.includes('UTF-8')));
  const digest = (facts) => facts.sources.find((s) => s.path === source).sha256;
  fs.writeFileSync(file, 'export function count() { return 1; }\n');
  reads = 0;
  const next = scanProjectMemoryFacts(scan);
  assert.equal(reads, 1);
  assert.notEqual(digest(first), digest(next));
  assert.ok(!next.gaps.some((g) => g.path === source && g.reason.includes('UTF-8')));
});

test('the advanced provider reads the local policy for each work unit and rejects invalid policy', (t) => {
  const services = buildAdvancedProviderServices();
  for (const enabled of [true, false, true]) {
    const { root } = setup(t, enabled, 'off');
    const unit = unitFixture(root, [source]);
    delete unit.memory;
    write(root, 'docs/unit.json', JSON.stringify(unit));
    const read = () => services.readWorkUnit(root, 'docs/unit.json');
    if (enabled) assert.throws(read, /memory/);
    else assert.equal(read().id, unit.id);
    write(root, '.ai-governance/config.json', '{');
    assert.throws(read, SyntaxError);
  }
});

test('removing the last generated conditional path preserves comments and custom entries', (t) => {
  const { root, config } = setup(t, true, 'off');
  const name = 'docs/ai/context-map.yaml';
  const get = () => fs.readFileSync(path.join(root, name), 'utf8');
  const replace = (text, block) => text.replace(/(  behavior_change:\n    extends: ordinary\n)    conditional:[^\n]*\n(?:      .*\n)*/, '$1' + block);
  config.features.knowledge = false;
  const artifacts = buildArtifacts(config, scanProject(root));
  const map = artifacts.find((a) => a.path === name);
  map.content = replace(map.content, '    conditional: {}\n');
  assert.match(map.content, /conditional: \{\}/);
  for (const custom of ['', '        - docs/my-note.md\n']) {
    write(root, name, replace(get(), '    conditional:\n      memory:\n        # User note\n' + custom + '        - docs/memory/INDEX.json\n'));
    applyArtifactPlan(root, planArtifacts(root, artifacts));
    const current = get();
    assert.doesNotMatch(current, /docs\/memory\/INDEX.json/);
    assert.match(current, /# User note/);
    assert.match(current, custom ? /memory:\n.*\n        - docs\/my-note.md/ : /conditional: \{\}/);
  }
});
