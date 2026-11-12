import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readTaskAssessment, semanticAssessmentReadiness, taskSemanticRequest, validateTaskAssessment, TASK_SEMANTIC_ENUMS } from '../src/modules/governance/task-semantics.mjs';
import { readOnlyAssessment, semanticAssessment } from './helpers/task-assessment.mjs';

const text = '  Résume cela sans modifier les fichiers.\n';
test('request binding preserves exact original Unicode and whitespace', () => {
  const request = taskSemanticRequest(text);
  assert.equal(request.digest, crypto.createHash('sha256').update(text, 'utf8').digest('hex'));
  const assessment = readOnlyAssessment(text);
  assert.deepEqual(validateTaskAssessment(text, assessment), assessment);
  assert.throws(() => validateTaskAssessment(text.trim(), assessment), /exact original task/);
  assert.throws(() => validateTaskAssessment(text.normalize('NFD'), assessment), /exact original task/);
  assert.equal(validateTaskAssessment(text, null), null);
});

test('schema is fixed and evidence must bind every supplied meaning to original quotes', () => {
  for (const mutate of [
    (value) => { value.intent = 'readonly'; },
    (value) => { value.approved = true; },
    (value) => { value.request.approved = true; },
    (value) => { value.request.digest = '0'.repeat(64); },
    (value) => { value.evidence[0].quote = 'Translated text not in original'; },
    (value) => { value.evidence[0].rationale = ' '; },
    (value) => { value.evidence[0].field = 'unknown'; },
    (value) => { value.evidence[0].approved = true; },
    (value) => { value.evidence.pop(); },
    (value) => { value.roleCategories = ['frontend']; },
    (value) => { value.riskDomains = ['security', 'security']; },
    (value) => { value.intent = 'read-only'; },
    (value) => { value.mutation = 'none'; },
    (value) => { value.uiImpact = 'unknown'; },
    (value) => { value.uncertainties = ['']; },
  ]) {
    const value = semanticAssessment(text);
    mutate(value);
    assert.throws(() => validateTaskAssessment(text, value), /Task semantic assessment/);
  }
});

test('any unknown or uncertainty blocks, including roles and UI uncertainty', () => {
  assert.equal(semanticAssessmentReadiness(null), 'assessment-required');
  for (const field of ['intent', 'mutation', 'scope', 'risk', 'clarity', 'uiImpact', 'architectureImpact']) {
    const value = semanticAssessment(text, { [field]: 'unknown', uncertainties: ['The request leaves this dimension unspecified.'] });
    assert.equal(semanticAssessmentReadiness(validateTaskAssessment(text, value)), 'clarification-required');
  }
  assert.equal(semanticAssessmentReadiness(validateTaskAssessment(text, semanticAssessment(text, { uncertainties: ['Need to confirm scope.'] }))), 'clarification-required');
});

test('local assessment loading rejects malformed, stale, oversized, linked and escaping files', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-semantic-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const value = semanticAssessment(text);
  fs.mkdirSync(path.join(root, 'local'));
  const file = path.join(root, 'local', 'assessment.json');
  fs.writeFileSync(file, JSON.stringify(value));
  assert.deepEqual(readTaskAssessment(root, 'local/assessment.json', text), value);
  assert.equal(readTaskAssessment(root, undefined, text), null);
  for (const relative of ['../assessment.json', file, 'local\\assessment.json']) assert.throws(() => readTaskAssessment(root, relative, text), /safe repository-relative/);
  assert.throws(() => readTaskAssessment(root, 'local/assessment.json', 'different request'), /exact original/);
  fs.symlinkSync(file, path.join(root, 'linked.json'));
  fs.symlinkSync(path.join(root, 'local'), path.join(root, 'linked-dir'));
  assert.throws(() => readTaskAssessment(root, 'linked.json', text), /symbolic link/);
  assert.throws(() => readTaskAssessment(root, 'linked-dir/assessment.json', text), /symbolic link/);
  assert.throws(() => readTaskAssessment(root, 'local', text), /regular JSON file/);
  fs.writeFileSync(file, '{');
  assert.throws(() => readTaskAssessment(root, 'local/assessment.json', text), /valid JSON/);
  fs.writeFileSync(file, ' '.repeat(65537));
  assert.throws(() => readTaskAssessment(root, 'local/assessment.json', text), /64 KiB/);
});

test('published schema uses the same enums as the runtime validation', () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../assets/task-semantics/assessment.schema.json', import.meta.url), 'utf8'));
  for (const [field, values] of Object.entries(TASK_SEMANTIC_ENUMS)) assert.deepEqual(schema.properties[field].items?.enum ?? schema.properties[field].enum, values);
  assert.equal(schema.additionalProperties, false);
});


test('unconfigured handoff resolves readable package assets from an unrelated working directory', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-semantic-assets-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'unconfigured project');
  const elsewhere = path.join(root, 'unrelated working directory');
  fs.mkdirSync(project);
  fs.mkdirSync(elsewhere);
  const command = spawnSync(process.execPath, [fileURLToPath(new URL('../bin/aicg.js', import.meta.url)),
    'handoff', project, '--text', text, '--scope', 'ASSETS', '--json'], { cwd: elsewhere, encoding: 'utf8' });
  assert.equal(command.status, 0, command.stderr);
  const handoff = JSON.parse(command.stdout);
  const request = handoff.semanticRequest;
  assert.equal(request.text, text);
  assert.equal(request.digest, taskSemanticRequest(text).digest);
  assert.equal(fs.existsSync(path.join(project, 'docs')), false);
  for (const field of ['schemaPath', 'promptPath']) {
    assert.ok(path.isAbsolute(request[field]));
    assert.ok(fs.statSync(request[field]).isFile());
    assert.ok(fs.readFileSync(request[field], 'utf8').length > 0);
    assert.equal(request[field], taskSemanticRequest(text)[field]);
  }
  assert.equal(JSON.parse(fs.readFileSync(request.schemaPath, 'utf8')).title, 'Host task semantic assessment');
});
