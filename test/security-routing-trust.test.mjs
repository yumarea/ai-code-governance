import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { memoryFixture, baseline, write } from './helpers/memory-fixture.mjs';
import { unitFixture } from './helpers/work-unit-fixture.mjs';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { planWorkUnit } from '../src/modules/work-units/index.mjs';
import { runCompletion } from '../src/modules/completion/index.mjs';

function fixture(context, securityPathLevel) {
  const root = memoryFixture(context);
  const unit = unitFixture(root, ['src/auth.mjs']);
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], ...(securityPathLevel ? { taskRouting: { securityPathLevel } } : {}) };
  delete config.architecture;
  delete config.adaptiveDecisions;
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  baseline(root);
  write(root, 'src/auth.mjs', 'export function allowed() { return false; }\n');
  return { root, unit, config };
}

test('work-unit and completion routing retain a recorded security L2 configuration', (context) => {
  const { root, unit } = fixture(context, 'L2');
  assert.equal(planWorkUnit(root, unit).minimumTaskLevel, 'L2');
  assert.equal(runCompletion(root, { taskLevel: 'L2' }).taskRoute.minimumLevel, 'L2');
  write(root, 'src/payments/settle.mjs', 'export function settle() { return false; }\n');
  assert.equal(runCompletion(root, { taskLevel: 'L2' }).taskRoute.minimumLevel, 'L3');
  const paymentUnit = unitFixture(root, ['src/payments/settle.mjs']);
  assert.equal(planWorkUnit(root, paymentUnit).minimumTaskLevel, 'L3');
});

test('work-unit and completion routing reject an unrecorded security L2 edit', (context) => {
  const { root, unit } = fixture(context);
  const file = path.join(root, '.ai-governance/config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  config.taskRouting = { securityPathLevel: 'L2' };
  fs.writeFileSync(file, JSON.stringify(config));
  assert.throws(() => planWorkUnit(root, unit), /configuration drifted/);
  assert.throws(() => runCompletion(root, { taskLevel: 'L2' }), /configuration drifted/);
});

test('a supplied work-unit configuration cannot invent an override absent from the recorded file', (context) => {
  const { root, unit, config } = fixture(context);
  assert.throws(() => planWorkUnit(root, unit, { config: { ...config, taskRouting: { securityPathLevel: 'L2' } } }), /must match the recorded managed configuration/);
});
