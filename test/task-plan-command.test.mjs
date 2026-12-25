import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { planTask } from '../src/cli/commands/task-plan.mjs';
import { CONFIG_PATH, MANIFEST_PATH } from '../src/constants.mjs';
import { readOnlyAssessment, semanticAssessment } from './helpers/task-assessment.mjs';

function project(context, overrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts({ ...defaultConfig(scan), clients: ['codex'], ...overrides }, scan)));
  return root;
}

test('missing or uncertain semantics never yields L0 or an implementation-ready plan', (context) => {
  const root = project(context);
  for (const text of ['Explain the current status', '网关鉴权', 'これをお願いします', '이것 좀 해 주세요', 'Occupe-toi de cela']) {
    const result = planTask(root, { text });
    assert.equal(result.route.level, 'L3');
    assert.equal(result.route.readiness, 'assessment-required');
    assert.equal(result.route.implementationAllowed, false);
    assert.equal(result.status, 'semantic-assessment-required');
    assert.equal(result.nextAction.id, 'host-semantic-assessment');
    const assessment = semanticAssessment(text, { intent: 'unknown', mutation: 'unknown', risk: 'unknown', uncertainties: ['The action is unspecified.'] });
    const unknown = planTask(root, { text, assessment });
    assert.equal(unknown.route.level, 'L3');
    assert.equal(unknown.status, 'semantic-clarification-required');
  }
});

test('manually labeled read-only equivalents across languages preserve L0 without keyword inference', (context) => {
  const root = project(context);
  for (const text of ['仅评估，不要修改文件', 'Review only; do not modify files.', '評価だけ行い、ファイルは変更しないでください。', '평가만 하고 파일을 수정하지 마세요.', 'Évalue seulement, sans modifier les fichiers.']) {
    const result = planTask(root, { text, assessment: readOnlyAssessment(text) });
    assert.equal(result.route.level, 'L0', text);
    assert.equal(result.process.implementationConsent, 'not-applicable');
    assert.equal(result.route.intentEvidence.classification, 'read-only');
    assert.equal(result.route.readiness, 'ready-for-owner-confirmation');
  }
});

test('host semantic mutations combine with path floors and preserve complete effective profiles', (context) => {
  const root = project(context);
  const text = 'Change the display.';
  const result = planTask(root, { text, paths: ['src/view.ts'], assessment: semanticAssessment(text) });
  assert.equal(result.route.level, 'L2');
  assert.equal(result.route.implementationAllowed, true);
  assert.deepEqual(result.route.requiredApprovals, ['requirements', 'plan']);
  const cross = planTask(root, { text, paths: ['web/view.tsx', 'server/handler.ts'], assessment: semanticAssessment(text) });
  assert.equal(cross.route.level, 'L3');
  assert.deepEqual(cross.route.requiredApprovals, ['requirements', 'design', 'plan']);
  assert.equal(cross.route.verificationClass, 'integrated');
  const docs = planTask(root, { text, paths: ['docs/guide.md'], assessment: semanticAssessment(text, { mutation: 'non-production' }) });
  assert.equal(docs.route.level, 'L1');
});

test('read-only/path conflicts and mixed intent require clarification', (context) => {
  const root = project(context);
  const text = 'Review only, but fix it now.';
  const mixed = planTask(root, { text, assessment: semanticAssessment(text, { intent: 'mixed', uncertainties: ['Conflicting action boundaries.'] }) });
  assert.equal(mixed.route.level, 'L3');
  assert.equal(mixed.route.implementationAllowed, false);
  const conflict = planTask(root, { text, paths: ['src/widget.ts'], assessment: readOnlyAssessment(text) });
  assert.equal(conflict.route.level, 'L2');
  assert.equal(conflict.route.readiness, 'clarification-required');
  assert.equal(conflict.route.implementationAllowed, false);
  assert.ok(conflict.route.reasonCodes.includes('semantic-assessment:path-intent-conflict'));
});

test('the bugfix fast track retains reproduction, scope and risk constraints', (context) => {
  const root = project(context);
  const text = 'Fix the session crash';
  const common = { text, paths: ['src/session.mjs'], assessment: semanticAssessment(text), taskKind: 'bugfix' };
  const fast = planTask(root, { ...common, bugfix: { reproducible: true, boundedFix: true } });
  assert.equal(fast.route.level, 'L1.5');
  assert.deepEqual(fast.route.requiredApprovals, []);
  assert.deepEqual(fast.route.requiredArtifacts, ['reproduction-case', 'fix', 'verification', 'report']);
  for (const bugfix of [{ reproducible: false, boundedFix: true }, { reproducible: true, boundedFix: false }, { reproducible: true, boundedFix: true, behaviorBeyondDefect: true }]) {
    assert.equal(planTask(root, { ...common, bugfix }).route.level, 'L2');
  }
  assert.equal(planTask(root, { ...common, paths: ['src/modules/a/x.ts', 'src/modules/b/y.ts'], bugfix: { reproducible: true, boundedFix: true } }).route.level, 'L2');
});

test('semantic consequences distinguish domain nouns, read-only discussion and external execution', (context) => {
  const root = project(context);
  const text = 'Update the deployment management display';
  assert.equal(planTask(root, { text, paths: ['src/control/view.ts'], assessment: semanticAssessment(text) }).route.level, 'L2');
  for (const riskDomain of ['security', 'payments', 'migration', 'deployment', 'legal']) {
    const request = `Work on ${riskDomain}`;
    assert.equal(planTask(root, { text: request, paths: ['src/generic.ts'], assessment: semanticAssessment(request, { riskDomains: [riskDomain] }) }).route.level, 'L3');
    assert.equal(planTask(root, { text: request, assessment: readOnlyAssessment(request, { riskDomains: [riskDomain] }) }).route.level, 'L0');
  }
  const deploy = 'Deploy to the production cluster';
  const external = planTask(root, { text: deploy, paths: ['scripts/deploy.sh'], assessment: semanticAssessment(deploy, { mutation: 'external-action', riskDomains: ['deployment'] }) });
  assert.equal(external.route.level, 'L3');
  assert.ok(external.route.requiredApprovals.includes('external-action'));
});

test('trusted security L2 remains configurable while payment and other path floors remain L3', (context) => {
  const root = project(context, { taskRouting: { securityPathLevel: 'L2' } });
  const text = 'Change the validation condition';
  const assessment = semanticAssessment(text, { riskDomains: ['security'] });
  const result = planTask(root, { text, paths: ['src/auth.ts'], assessment });
  assert.equal(result.route.level, 'L2');
  assert.ok(result.route.reasonCodes.includes('path-evidence:security-domain-l2-override'));
  assert.ok(result.warnings.some((warning) => /security-path floor to L2.*final route is L2/.test(warning)));
  for (const paths of [['src/auth.ts', 'src/payments/settle.mjs'], ['src/auth.ts', 'db/migrations/001.sql']]) {
    assert.equal(planTask(root, { text, paths, assessment }).route.level, 'L3');
  }
  assert.equal(planTask(root, { text, paths: ['src/auth.ts'], assessment: semanticAssessment(text, { risk: 'high-consequence', riskDomains: ['security'] }) }).route.level, 'L3');
});
test('an L2 security override requires managed configuration trust without architecture or adaptive decisions', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-trust-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'] };
  delete config.architecture;
  delete config.adaptiveDecisions;
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const file = path.join(root, CONFIG_PATH);
  const supplied = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete supplied.architecture;
  delete supplied.adaptiveDecisions;
  supplied.taskRouting = { securityPathLevel: 'L2' };
  fs.writeFileSync(file, JSON.stringify(supplied));
  const route = () => planTask(root, { assessment: semanticAssessment('修改判断逻辑'), text: '修改判断逻辑', paths: ['src/auth.ts'] });
  assert.throws(route, /configuration drifted/);
  fs.rmSync(path.join(root, MANIFEST_PATH));
  assert.throws(route, /security path level override requires a trusted managed configuration manifest/);
});

test('a recorded L2 override rejects invalid manifest provenance and linked configuration', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-override-trust-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], taskRouting: { securityPathLevel: 'L2' } };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const route = () => planTask(root, { assessment: semanticAssessment('修改判断逻辑'), text: '修改判断逻辑', paths: ['src/auth.ts'] });
  assert.equal(route().route.level, 'L2');
  const manifestFile = path.join(root, MANIFEST_PATH);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.generatedBy = 'unknown-generator';
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  assert.throws(route, /requires a trusted managed configuration manifest/);
  const file = path.join(root, CONFIG_PATH);
  fs.renameSync(file, `${file}.original`);
  fs.symlinkSync(`${file}.original`, file);
  assert.throws(route, /link/i);
});

test('the default security path level keeps security paths at L3', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-security-l3-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const result = planTask(root, { assessment: semanticAssessment('修改 guard.ts 的判断逻辑'), text: '修改 guard.ts 的判断逻辑', paths: ['apps/server/src/modules/gateway/auth.ts'] });
  assert.equal(result.route.level, 'L3');
  assert.ok(result.route.reasonCodes.includes('path-evidence:security-domain'));
  assert.equal(result.route.reasonCodes.includes('path-evidence:security-domain-l2-override'), false);
});


test('uncertainty in any read-only dimension retains the conservative L3 blocked route', (context) => {
  const root = project(context);
  const text = 'Review the current module';
  for (const dimension of ['scope', 'risk', 'uiImpact', 'architectureImpact', 'mutation']) {
    const assessment = readOnlyAssessment(text, { [dimension]: 'unknown', uncertainties: ['The requested scope is unclear.'] });
    const result = planTask(root, { text, assessment });
    assert.equal(result.route.level, 'L3', dimension);
    assert.equal(result.route.readiness, 'clarification-required');
    assert.equal(result.route.implementationAllowed, false);
  }
});

test('governance-only route caps at L1 without false role-gap', (context) => {
  const root = project(context);
  const text = 'Update governance conventions and development docs';
  const assessment = semanticAssessment(text, {
    intent: 'write',
    mutation: 'governance-only',
    scope: 'multi-module',
    risk: 'low',
    clarity: 'clear',
    roleCategories: [],
  });
  const result = planTask(root, {
    text,
    paths: ['AGENTS.md', 'docs/ai/context-map.yaml', 'docs/development/skills/services.md', '.ai-governance/config.json'],
    assessment,
  });
  assert.equal(result.route.level, 'L1');
  assert.deepEqual(result.roles.missingRoleCapabilities, []);
  assert.equal(result.status, 'plan-ready-for-owner-confirmation');
});
