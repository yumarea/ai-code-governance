import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { defaultConfig, buildArtifacts } from '../src/generator.mjs';
import { scanProject } from '../src/scanner.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { readOnlyAssessment, semanticAssessment } from './helpers/task-assessment.mjs';

const bin = path.resolve('bin/aicg.js');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-semantic-host-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  config.initialization = { lifecycle: 'existing', existingCodeStrategy: 'keep-existing', source: 'config' };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  return root;
}
function call(root, command, text, assessment) {
  const [name, action] = command.split(' ');
  const args = [bin, name, ...(action ? [action] : []), root, '--text', text, '--json'];
  if (name === 'delivery' || name === 'handoff') args.push('--scope', 'MEMBERS');
  if (assessment) args.push('--assessment', assessment);
  if (command === 'delivery prepare') args.push('--yes');
  if (command === 'delivery assess') args.push('--enforce');
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  return { ...result, value: JSON.parse(result.stdout) };
}

test('every task consumer stops missing or uncertain interpretation before delivery writes', (t) => {
  const root = fixture(t);
  const ledger = path.join(root, '.ai-governance/state/flow-state.json');
  const before = fs.readFileSync(ledger, 'utf8');
  const text = '请判断这项修改';
  const unknown = semanticAssessment(text, { intent: 'unknown', mutation: 'unknown', uncertainties: ['The requested change is unspecified.'] });
  fs.writeFileSync(path.join(root, 'assessment.json'), JSON.stringify(unknown));
  for (const command of ['route', 'flow start', 'handoff', 'delivery prepare', 'delivery assess']) {
    for (const assessment of [undefined, 'assessment.json']) {
      const result = call(root, command, text, assessment);
      assert.equal(result.value.status, assessment ? 'semantic-clarification-required' : 'semantic-assessment-required', command);
      assert.equal(result.value.nextAction.id, assessment ? 'host-semantic-clarification' : 'host-semantic-assessment', command);
      assert.notEqual(result.value.route.level, 'L0');
      assert.equal(result.status, command === 'delivery assess' ? 1 : 0);
    }
  }
  assert.equal(fs.readFileSync(ledger, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(root, 'docs/changes/MEMBERS')), false);
});

test('all task callers validate the exact original text and propagate the same assessment', (t) => {
  const root = fixture(t);
  const text = 'Ajouter la validation des membres';
  const assessment = semanticAssessment(text, { roleCategories: ['backend'], risk: 'business' });
  fs.writeFileSync(path.join(root, 'assessment.json'), JSON.stringify(assessment));
  for (const command of ['route', 'flow start', 'handoff', 'delivery prepare', 'delivery assess']) {
    const result = call(root, command, text, 'assessment.json');
    assert.ok(!result.value.status?.startsWith('semantic-'), command);
    assert.equal(result.value.route?.level ?? result.value.delivery?.level ?? 'L2', 'L2', command);
  }
  const flow = JSON.parse(fs.readFileSync(path.join(root, '.ai-governance/state/flow-state.json'), 'utf8'));
  assert.deepEqual(flow.route.assessment, assessment);
  const handoff = call(root, 'handoff', text, 'assessment.json').value;
  assert.deepEqual(handoff.semanticAssessment, assessment);
  const stale = spawnSync(process.execPath, [bin, 'handoff', root, '--scope', 'MEMBERS', '--text', `${text}!`, '--assessment', 'assessment.json', '--json'], { encoding: 'utf8' });
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /exact original task/);
});

test('generated host instructions reach packaged schema and automatic interpretation guidance', (t) => {
  const root = fixture(t);
  const guide = fs.readFileSync(path.join(root, 'docs/ai/routing/task-semantics.md'), 'utf8');
  assert.match(guide, /task-assessment\.schema\.json/);
  assert.match(guide, /lists planned changes, not files to read: omit it for read-only work/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(root, 'docs/ai/routing/task-assessment.schema.json'), 'utf8')));
  for (const file of ['AGENTS.md', 'docs/WORKFLOW.md', 'docs/ai/policies/00_always.mdc']) {
    assert.match(fs.readFileSync(path.join(root, file), 'utf8'), /task-semantics\.md/);
  }
  assert.match(fs.readFileSync('SKILL.md', 'utf8'), /assets\/task-semantics\/host-prompt\.md/);
});


test('unconfigured handoff exposes a usable installed prompt without setup or user JSON steps', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-unconfigured-semantic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = call(root, 'handoff', '説明してください');
  assert.equal(result.value.status, 'semantic-assessment-required');
  assert.equal(fs.existsSync(result.value.semanticRequest.promptPath), true);
  assert.equal(fs.existsSync(result.value.semanticRequest.schemaPath), true);
  assert.ok(result.value.prompt.includes(result.value.semanticRequest.promptPath));
  assert.deepEqual(fs.readdirSync(root), []);
});


test('handoff never recommends implementation while the route still requires affected paths', (t) => {
  const root = fixture(t);
  const text = 'Correct spelling in the project documentation';
  fs.writeFileSync(path.join(root, 'assessment.json'), JSON.stringify(semanticAssessment(text, { mutation: 'non-production', scope: 'single-file' })));
  const pending = call(root, 'handoff', text, 'assessment.json').value;
  assert.equal(pending.route.implementationAllowed, false);
  assert.equal(pending.status, 'needs-path-evidence');
  assert.equal(pending.nextAction.id, 'identify-task-paths');
  assert.match(pending.prompt, /actual affected paths/);
  assert.ok(pending.preparation, 'planning documents remain available without permission to implement');
  const result = spawnSync(process.execPath, [bin, 'handoff', root, '--text', text, '--scope', 'DOCS', '--assessment', 'assessment.json', '--paths', 'docs/guide.md', '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const ready = JSON.parse(result.stdout);
  assert.equal(ready.route.implementationAllowed, true);
  assert.equal(ready.status, 'prepared-for-agent');
  assert.equal(ready.nextAction.id, 'review-scope-and-proceed');
  const readText = 'Explain the documentation';
  fs.writeFileSync(path.join(root, 'readonly.json'), JSON.stringify(readOnlyAssessment(readText)));
  const read = call(root, 'handoff', readText, 'readonly.json').value;
  assert.equal(read.route.level, 'L0');
  assert.equal(read.status, 'prepared-for-agent');
  assert.equal(read.nextAction.id, 'inspect-and-answer');
});
