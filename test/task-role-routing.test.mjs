import assert from 'node:assert/strict';
import test from 'node:test';
import { semanticAssessment } from './helpers/task-assessment.mjs';
import { recommendTaskRoles } from '../src/modules/governance/task-role-routing.mjs';

const roles = [
  { id: 'frontend-engineer', status: 'approved-available', approval: { source: 'user', evidenceId: 'approval-1' }, capabilities: ['frontend-engineering'] },
  { id: 'business-analyst', membershipStatus: 'approved-available', capabilities: ['business-analysis'] },
  { id: 'backend-engineer', status: 'recommended', capabilities: ['backend-engineering'] },
  { id: 'legal-specialist', status: 'approved-available', capabilities: ['legal-analysis'] },
];

test('a frontend bug recommends only an approved available frontend role', () => {
  const result = recommendTaskRoles({
    taskText: 'Fix the button layout bug',
    changedPaths: ['apps/web/src/components/Button.vue'],
    route: { level: 'L1', reasonCodes: ['mutation:product-behavior'] },
    availableRoles: roles,
  });
  assert.equal(result.routeEvidence.effectiveLevel, 'L2');
  assert.deepEqual(result.recommendedRoles, [{ roleId: 'frontend-engineer', categories: ['frontend'], status: 'recommended-not-activated' }]);
  assert.deepEqual(result.humanReviewRequirements, []);
  assert.deepEqual(result.actionsPerformed, []);
});

test('contract business analysis requests a BA and qualified human legal review', () => {
  const result = recommendTaskRoles({
    taskText: '分析合同业务需求与条款',
    route: { level: 'L2', semanticAssessment: semanticAssessment('分析合同业务需求与条款', { roleCategories: ['legalContract'] }) },
    availableRoles: roles,
  });
  assert.deepEqual(result.recommendedRoles, [{ roleId: 'business-analyst', categories: ['businessAnalysis'], status: 'recommended-not-activated' }]);
  assert.deepEqual(result.humanReviewRequirements, [{
    domain: 'contract-law', qualification: 'licensed-lawyer', status: 'required-unassigned',
    decisionAuthority: 'qualified-human-only', jurisdiction: 'must-be-confirmed',
  }]);
  assert.equal(result.recommendedRoles.some((role) => role.roleId === 'legal-specialist'), false);
  assert.equal(result.status, 'human-review-required');
});

test('API contracts do not imply legal review and unapproved roles stay gaps', () => {
  const result = recommendTaskRoles({
    taskText: 'Update the API contract',
    changedPaths: ['backend/api/contracts/order.yaml'],
    route: { level: 'L2' },
    availableRoles: roles,
  });
  assert.deepEqual(result.humanReviewRequirements, []);
  assert.deepEqual(result.recommendedRoles, []);
  assert.deepEqual(result.missingRoleCapabilities, [{ category: 'backend', status: 'approval-or-availability-required' }]);
  assert.equal(result.status, 'role-gap');
});

test('a project role status without owner approval evidence is not selectable', () => {
  const result = recommendTaskRoles({
    taskText: 'Fix frontend bug',
    route: { level: 'L1', semanticAssessment: semanticAssessment('Fix frontend bug', { roleCategories: ['frontend'] }) },
    availableRoles: [{ id: 'frontend-engineer', status: 'approved-available', capabilities: ['frontend-engineering'] }],
  });
  assert.deepEqual(result.recommendedRoles, []);
  assert.deepEqual(result.missingRoleCapabilities, [{ category: 'frontend', status: 'approval-or-availability-required' }]);
});

test('text-only questions do not create a team without relevant evidence', () => {
  const result = recommendTaskRoles({ taskText: 'Explain the current status', route: { level: 'L0' }, availableRoles: roles });
  assert.deepEqual(result.recommendedRoles, []);
  assert.deepEqual(result.signals, []);
  assert.equal(result.routeEvidence.effectiveLevel, 'L0');
});

test('invalid route, paths and role catalogs fail closed', () => {
  const base = { taskText: 'Fix frontend bug', route: { level: 'L1' }, availableRoles: roles };
  for (const input of [
    { ...base, route: { level: 'L9' } },
    { ...base, changedPaths: ['../outside.tsx'] },
    { ...base, availableRoles: [...roles, roles[0]] },
  ]) {
    assert.throws(() => recommendTaskRoles(input), (error) => error.code === 'AICG_USAGE');
  }
});


test('semantic role categories are language neutral and quoted role words do not infer assignments', () => {
  for (const text of ['画面を変更してください', '화면을 수정해 주세요', 'Modifier la page']) {
    const result = recommendTaskRoles({ taskText: text, route: { level: 'L2', semanticAssessment: semanticAssessment(text, { roleCategories: ['frontend'] }) }, availableRoles: roles });
    assert.equal(result.recommendedRoles[0].roleId, 'frontend-engineer');
    assert.equal(result.signals[0].source, 'host-semantic-assessment');
  }
  const result = recommendTaskRoles({ taskText: 'Explain the quoted phrase "legal contract frontend"', route: { level: 'L0' }, availableRoles: roles });
  assert.deepEqual(result.signals, []);
  assert.deepEqual(result.humanReviewRequirements, []);
  assert.throws(() => recommendTaskRoles({ taskText: 'Different request', route: { level: 'L2', semanticAssessment: semanticAssessment('Original request') }, availableRoles: roles }), /exact original task/);
});

test('governance-only paths with pages or services in names do not infer frontend/backend role gaps', () => {
  const paths = [
    'docs/development/skills/pages-boundary.md',
    'docs/ai/skills/project-conventions/services/SKILL.md',
    '.agents/skills/convention-pages/SKILL.md',
  ];
  const result = recommendTaskRoles({
    taskText: 'Refresh governance skills',
    changedPaths: paths,
    route: { level: 'L1', semanticAssessment: semanticAssessment('Refresh governance skills', { mutation: 'governance-only', intent: 'write', scope: 'single-module', risk: 'low', roleCategories: [] }) },
    availableRoles: [],
  });
  assert.deepEqual(result.missingRoleCapabilities, []);
  assert.equal(result.status, 'recommendation');
  assert.equal(result.routeEvidence.effectiveLevel, 'L1');
});
