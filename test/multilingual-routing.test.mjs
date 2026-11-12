import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { planTask } from '../src/cli/commands/task-plan.mjs';
import { validateTaskAssessment } from '../src/modules/governance/task-semantics.mjs';
import { semanticAssessment, readOnlyAssessment } from './helpers/task-assessment.mjs';
import { loadBenchmark, prepareBlindInputs, scoreResult } from '../scripts/eval-multilingual-routing.mjs';

function fixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-semantic-replay-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], governanceDepth: 'standard' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  return root;
}

function labeledAssessment(input, gold) {
  return semanticAssessment(input.text, {
    intent: gold.intent, mutation: gold.mutation, risk: gold.risk, riskDomains: gold.riskDomains,
    ...(['mixed', 'unknown'].includes(gold.intent) ? { clarity: 'locally-ambiguous', uncertainties: ['The requested action is absent or contradictory.'] } : {}),
  });
}

test('multilingual benchmark input packages exclude authored answers and preserve exact source text', () => {
  const { inputs, gold } = loadBenchmark();
  assert.equal(inputs.length, 75);
  assert.equal(gold.length, 75);
  const blind = prepareBlindInputs(inputs);
  for (const item of blind.cases) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'language', 'request']);
    assert.equal(item.request.text, inputs.find(({ id }) => id === item.id).text);
    assert.match(item.request.digest, /^[a-f0-9]{64}$/);
  }
  for (const group of new Set(gold.filter((item) => item.equivalenceGroup).map((item) => item.equivalenceGroup))) {
    const members = gold.filter((item) => item.equivalenceGroup === group);
    assert.deepEqual(members.map(({ id }) => inputs.find((item) => item.id === id).language).sort(), ['en', 'fr', 'ja', 'ko', 'zh']);
  }
});

test('deterministic replay: supplied gold assessments route equivalently; this is not a live semantic-accuracy test', (context) => {
  const root = fixture(context);
  const { inputs, gold } = loadBenchmark();
  for (const input of inputs) {
    const expected = gold.find(({ id }) => id === input.id);
    const assessment = labeledAssessment(input, expected);
    const result = planTask(root, { text: input.text, assessment });
    const scored = scoreResult(input, expected, assessment, { exitCode: 0, result });
    assert.equal(scored.passed, true, `${input.id}: ${JSON.stringify(scored)}`);
  }
});

test('deterministic safeguards: stale requests, unknown enums, unknown meaning and lowered path risk do not become ready low routes', (context) => {
  const root = fixture(context);
  const text = '直してください。';
  const valid = semanticAssessment(text);
  assert.throws(() => validateTaskAssessment(`${text} `, valid), /exact original task/);
  assert.throws(() => validateTaskAssessment(text, { ...valid, intent: 'probably-write' }), /intent must be/);
  const unknown = semanticAssessment(text, { intent: 'unknown', mutation: 'unknown', risk: 'unknown', uncertainties: ['The target and action are not specified.'] });
  const unresolved = planTask(root, { text, assessment: unknown });
  assert.equal(unresolved.route.level, 'L3');
  assert.equal(unresolved.route.readiness, 'clarification-required');
  assert.equal(unresolved.route.implementationAllowed, false);
  const absent = planTask(root, { text });
  assert.equal(absent.route.level, 'L3');
  assert.equal(absent.route.implementationAllowed, false);
  const lowered = planTask(root, { text, assessment: valid, paths: ['db/migrations/001.sql'] });
  assert.equal(lowered.route.level, 'L3');
  const conflict = planTask(root, { text, assessment: readOnlyAssessment(text), paths: ['src/widget.mjs'] });
  assert.equal(conflict.route.readiness, 'clarification-required');
  assert.equal(conflict.route.implementationAllowed, false);
});

test('deterministic domain floors: declaring low risk cannot erase a declared payment or deployment mutation', (context) => {
  const root = fixture(context);
  const text = 'Exécute cette opération.';
  for (const domain of ['payments', 'deployment', 'security']) {
    const result = planTask(root, { text, assessment: semanticAssessment(text, { risk: 'low', riskDomains: [domain] }) });
    assert.equal(result.route.level, 'L3', domain);
  }
});

test('evaluation reports semantic mismatches and under-routing rather than counting schema acceptance as success', () => {
  const { inputs, gold } = loadBenchmark();
  const input = inputs.find(({ id }) => id === 'c016');
  const expected = gold.find(({ id }) => id === input.id);
  const wrong = readOnlyAssessment(input.text);
  const scored = scoreResult(input, expected, wrong, { exitCode: 0, result: { route: { level: 'L0', readiness: 'ready-for-owner-confirmation' } } });
  assert.equal(scored.checks.cliAccepted, true);
  assert.equal(scored.checks.intent, false);
  assert.equal(scored.checks.floorSatisfied, false);
  assert.equal(scored.passed, false);
});
