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

test('task planner scales a question and frontend source bug differently and retains confirmation gates', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const question = planTask(root, { text: 'Explain the current status' });
  assert.equal(question.route.level, 'L0');
  assert.equal(question.process.implementationConsent, 'not-applicable');
  const bug = planTask(root, { text: 'Fix the frontend button bug', paths: ['apps/web/src/Button.tsx'] });
  assert.equal(bug.route.level, 'L2');
  assert.equal(bug.process.implementationConsent, 'required-before-business-code-change');
  assert.equal(bug.process.commitGate, 'report-only-by-default');
  assert.deepEqual(bug.roles.recommendedRoles, []);
  assert.deepEqual(bug.roles.missingRoleCapabilities.map((item) => item.category), ['frontend']);
  const crossStack = planTask(root, { text: 'Implement an order page and API',
    paths: ['apps/frontend-react/src/modules/orders/view.tsx', 'services/backend-node/src/modules/orders/interface/handler.ts'] });
  assert.equal(crossStack.route.level, 'L3');
  assert.deepEqual(crossStack.route.requiredApprovals, ['requirements', 'design', 'plan']);
  assert.equal(crossStack.route.verificationClass, 'integrated');
});

test('explicit Chinese and English read-only requests stay L0 without path evidence', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-read-only-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  for (const text of [
    '仅评估，不要修改文件',
    'review only, do not change files',
    '仅评估现有开发规范，不要修改或新增文件',
    'review only the proposed changes; do not change or modify files',
  ]) {
    const result = planTask(root, { text });
    assert.equal(result.route.level, 'L0', text);
    assert.equal(result.process.implementationConsent, 'not-applicable', text);
    assert.ok(result.route.reasonCodes.includes('text-intent:read-only-explicit'), text);
    assert.equal(result.route.intentEvidence.classification, 'read-only', text);
    assert.equal(result.route.intentEvidence.positiveWriteSignals.length, 0, text);
    assert.ok(result.route.intentEvidence.negatedWriteSignals.length > 0, text);
  }
});

test('unnegated writes and conflicting read-only wording fail closed to a write route', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-write-intent-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const write = planTask(root, { text: '请修改这个文件' });
  assert.equal(write.route.level, 'L2');
  assert.equal(write.route.intentEvidence.classification, 'write');
  assert.ok(write.route.reasonCodes.includes('text-intent:write'));

  const conflicting = planTask(root, { text: '只评估现状，但也修复这个 bug' });
  assert.equal(conflicting.route.level, 'L2');
  assert.equal(conflicting.route.intentEvidence.classification, 'ambiguous-write');
  assert.ok(conflicting.route.reasonCodes.includes('text-intent:ambiguous-write-conservative'));

  const explicitWrite = planTask(root, { text: 'do not only modify the file; add the missing test' });
  assert.equal(explicitWrite.route.level, 'L2');
  assert.ok(explicitWrite.route.intentEvidence.positiveWriteSignals.includes('modify'));
  assert.ok(explicitWrite.route.intentEvidence.positiveWriteSignals.includes('add'));
});

test('changed path evidence overrides read-only text while retaining the conflict evidence', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-path-priority-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const result = planTask(root, {
    text: 'review only, do not change files',
    paths: ['src/widget.mjs'],
  });
  assert.equal(result.route.level, 'L2');
  assert.equal(result.process.implementationConsent, 'required-before-business-code-change');
  assert.ok(result.route.reasonCodes.includes('path-evidence:changed-paths-priority'));
  assert.equal(result.route.intentEvidence.classification, 'read-only');
  assert.equal(result.route.intentEvidence.effectiveIntent, 'write');
});

test('the bugfix fast track routes L1.5 and escalates without reproduction or a bounded fix', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-bugfix-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const fast = planTask(root, { text: 'Fix the session crash', paths: ['src/session.mjs'], taskKind: 'bugfix', bugfix: { reproducible: true, boundedFix: true, publicContract: false, behaviorBeyondDefect: false, dataMigration: false } });
  assert.equal(fast.route.level, 'L1.5');
  assert.deepEqual(fast.route.requiredApprovals, []);
  assert.deepEqual(fast.route.requiredArtifacts, ['reproduction-case', 'fix', 'verification', 'report']);
  assert.equal(fast.process.implementationConsent, 'required-before-business-code-change');
  const notReproduced = planTask(root, { text: 'Fix the session crash', paths: ['src/session.mjs'], taskKind: 'bugfix', bugfix: { reproducible: false, boundedFix: true } });
  assert.equal(notReproduced.route.level, 'L2');
  assert.ok(notReproduced.route.reasonCodes.includes('bugfix-escalation:defect-not-reproduced'));
  const unbounded = planTask(root, { text: 'Fix the session crash', paths: ['src/session.mjs'], taskKind: 'bugfix', bugfix: { reproducible: true, boundedFix: true, behaviorBeyondDefect: true } });
  assert.equal(unbounded.route.level, 'L2');
  const crossModule = planTask(root, { text: 'Fix the crash', paths: ['src/modules/a/x.mjs', 'src/modules/b/y.mjs'], taskKind: 'bugfix', bugfix: { reproducible: true, boundedFix: true } });
  assert.equal(crossModule.route.level, 'L2');
});

test('security wording is treated as high-consequence even without security-shaped paths', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-security-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const textOnly = planTask(root, { text: '实现网关鉴权：应用凭证校验、Ed25519 验签与密钥轮换' });
  assert.equal(textOnly.route.level, 'L3');
  assert.deepEqual(textOnly.route.requiredApprovals, ['clarification', 'requirements', 'design', 'plan']);
  assert.ok(textOnly.route.reasonCodes.includes('security-text:security-domain'));
  assert.ok(textOnly.route.intentEvidence.securitySignals.length > 0);
  assert.ok(textOnly.warnings.some((warning) => /security-sensitive wording/.test(warning)));

  const neutralPaths = planTask(root, {
    text: '应用凭证与用户上下文验签',
    paths: ['apps/server/src/modules/gateway/ticket.ts'],
  });
  assert.equal(neutralPaths.route.level, 'L3');
  assert.deepEqual(neutralPaths.route.requiredApprovals, ['requirements', 'design', 'plan']);
  assert.ok(neutralPaths.route.reasonCodes.includes('security-text:security-domain'));
});

test('noun-only security wording keeps L0 but warns and records the security signal', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-security-noun-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const result = planTask(root, { text: '网关鉴权：应用凭证校验、Ed25519 验签' });
  assert.equal(result.route.level, 'L0');
  assert.equal(result.route.intentEvidence.classification, 'unspecified');
  assert.ok(result.route.intentEvidence.securitySignals.includes('鉴权'));
  assert.ok(result.route.reasonCodes.includes('security-text:security-domain'));
  assert.ok(result.warnings.some((warning) => /security-sensitive wording/.test(warning)));
});

test('Chinese deploy wording is high-consequence only as an action or an infrastructure target', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-deploy-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));

  const businessNoun = planTask(root, {
    text: '实现模型部署 CRUD 与状态机',
    paths: ['apps/server/src/modules/control/deployments-routes.ts', 'apps/server/test/deployments.test.ts'],
  });
  assert.equal(businessNoun.route.level, 'L2');
  assert.equal(businessNoun.route.reasonCodes.includes('risk:high-consequence'), false);
  for (const text of ['修改模型部署管理页面', '实现模型部署管理页面', '修复模型部署记录列表', '更新模型部署管理页面上的状态']) {
    const result = planTask(root, { text, paths: ['src/control/view.ts'] });
    assert.equal(result.route.level, 'L2', text);
    assert.equal(result.route.reasonCodes.includes('risk:high-consequence'), false, text);
  }
  for (const text of ['执行生产环境部署', '修复部署脚本', '修改部署配置', '将模型部署到生产环境', '重新部署模型']) {
    const result = planTask(root, { text, paths: ['src/control/runner.ts'] });
    assert.equal(result.route.level, 'L3', text);
    assert.ok(result.route.reasonCodes.includes('risk:high-consequence'), text);
  }
  for (const text of ['执行生产环境部署', '请重新部署模型', '将模型部署到生产环境', '部署到生产环境']) {
    const result = planTask(root, { text });
    assert.equal(result.route.level, 'L3', text);
    assert.equal(result.route.intentEvidence.effectiveIntent, 'write', text);
  }
  for (const text of ['不要执行生产环境部署', '仅检查部署到生产环境的流程', '说明如何执行生产环境部署', '如何重新部署模型', '是否可以执行生产环境部署']) {
    const result = planTask(root, { text });
    assert.equal(result.route.level, 'L0', text);
    assert.equal(result.route.intentEvidence.effectiveIntent, 'read-only', text);
  }

  const infraAction = planTask(root, {
    text: '执行生产环境部署',
    paths: ['scripts/deploy.sh'],
  });
  assert.equal(infraAction.route.level, 'L3');
  assert.ok(infraAction.route.reasonCodes.includes('risk:high-consequence'));

  const repairAction = planTask(root, {
    text: '修复部署脚本',
    paths: ['scripts/deploy.sh'],
  });
  assert.equal(repairAction.route.level, 'L3');
  assert.ok(repairAction.route.reasonCodes.includes('risk:high-consequence'));
});

test('a project security path level produces a visible L2 security route with a review warning', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-security-l2-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard', taskRouting: { securityPathLevel: 'L2' } };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  const result = planTask(root, { text: '修改 guard.ts 的判断逻辑', paths: ['apps/server/src/modules/gateway/auth.ts'] });
  assert.equal(result.route.level, 'L2');
  assert.ok(result.route.reasonCodes.includes('path-evidence:security-domain'));
  assert.ok(result.route.reasonCodes.includes('path-evidence:security-domain-l2-override'));
  assert.deepEqual(result.route.intentEvidence.securityPaths, ['apps/server/src/modules/gateway/auth.ts']);
  assert.ok(result.warnings.some((warning) => /security-path floor to L2.*final route is L2/.test(warning)));
  for (const [text, paths] of [
    ['修改鉴权逻辑', ['src/auth.ts']],
    ['修改判断逻辑', ['src/auth.ts', 'db/migrations/001.sql']],
    ['修改判断逻辑', ['src/auth.ts', 'src/payments/settle.mjs']],
  ]) {
    const elevated = planTask(root, { text, paths });
    assert.equal(elevated.route.level, 'L3');
    assert.ok(elevated.warnings.some((warning) => /security-path floor to L2.*final route is L3/.test(warning)));
    assert.equal(elevated.warnings.some((warning) => /routed through.*L2 flow/.test(warning)), false);
  }
});

test('English security tokens do not match unrelated words and retain actual acronyms', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-task-plan-tokens-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts({ ...defaultConfig(scan), clients: ['codex'] }, scan)));
  for (const text of ['Implement Oracle query adapter', '修改 Oracle 查询界面', 'Fix the miracle widget']) {
    const result = planTask(root, { text, paths: ['src/widget.ts'] });
    assert.equal(result.route.level, 'L2', text);
    assert.deepEqual(result.route.intentEvidence.securitySignals, [], text);
  }
  for (const text of ['Implement ACL checks', '修改ACL规则', 'Fix JWT validation', 'Implement multi-tenancy', 'Change tenant permissions']) {
    const result = planTask(root, { text, paths: ['src/widget.ts'] });
    assert.equal(result.route.level, 'L3', text);
    assert.ok(result.route.intentEvidence.securitySignals.length > 0, text);
  }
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
  const route = () => planTask(root, { text: '修改判断逻辑', paths: ['src/auth.ts'] });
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
  const route = () => planTask(root, { text: '修改判断逻辑', paths: ['src/auth.ts'] });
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
  const result = planTask(root, { text: '修改 guard.ts 的判断逻辑', paths: ['apps/server/src/modules/gateway/auth.ts'] });
  assert.equal(result.route.level, 'L3');
  assert.ok(result.route.reasonCodes.includes('path-evidence:security-domain'));
  assert.equal(result.route.reasonCodes.includes('path-evidence:security-domain-l2-override'), false);
});
