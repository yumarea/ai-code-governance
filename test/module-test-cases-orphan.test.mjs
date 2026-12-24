import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { checkProject } from '../src/modules/governance/checker.mjs';
import { prepareDeliveryArtifacts } from '../src/modules/governance/delivery-preparation.mjs';
import { assessDeliveryArtifacts } from '../src/modules/governance/delivery-assessment.mjs';
import { defaultTestCaseManifest } from '../src/modules/testing/index.mjs';

function write(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function createGovernedFixture(t, testingOverrides = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-test-case-orphan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-app', private: true }, null, 2));
  const initialScan = scanProject(root);
  const config = defaultConfig(initialScan);
  config.testing = { ...config.testing, ...testingOverrides };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, initialScan)));
  return root;
}

function validManifest(scope, overrides = {}) {
  const manifest = defaultTestCaseManifest({ scope });
  manifest.shared.actors.operator = {
    role: 'Operator',
    goal: 'Manage member records',
    authority: 'May create member records',
    familiarity: 'Daily',
    platform: 'Web',
    accessibility: 'Keyboard',
  };
  manifest.shared.environments.local = {
    platform: 'Linux',
    entry: 'http://localhost:3000',
    requirements: [],
  };
  manifest.cases = [
    {
      id: `${scope}-TC-001`,
      title: 'Reject blank member name',
      priority: 'P1',
      layer: 'unit',
      tags: ['negative_input', 'smoke'],
      sourceIds: ['REQ-MEM-001'],
      ctx: { actor: 'operator', environment: 'local', data: [] },
      pre: [],
      steps: [{ do: 'input', target: 'Name', see: ['Validation error shown'] }],
      final: [],
      evidence: [],
      cleanup: [],
      automation: { kind: 'agent', runPolicy: 'manual-confirmation', driver: 'browser' },
    },
  ];
  manifest.coverageDimensions.smoke = {
    status: 'COVERED',
    caseIds: [`${scope}-TC-001`],
    rationale: 'Blank member name rejection is the scoped smoke case.',
  };
  return { ...manifest, ...overrides };
}

const BA_DOC = '# Members\n\n## Actors and permissions\nOperators may add members; visitors cannot.\n\n## Business rules\nREQ-MEM-001: A member name cannot be blank.\n\n## Acceptance criteria\nSubmitting a blank name shows an inline error and leaves the list unchanged.\n';

test('structurally-ready official module-test-cases under default caseRoot is not flagged as an orphan', (t) => {
  const root = createGovernedFixture(t);
  const delivery = {
    level: 'L2',
    artifacts: [
      { id: 'ba', mode: 'create-or-update' },
      { id: 'module-test-cases', mode: 'create-or-update' },
    ],
  };
  prepareDeliveryArtifacts(root, { delivery, scope: 'MEMBERS', text: 'Add member validation', write: true });
  write(root, 'docs/changes/MEMBERS/ba.md', BA_DOC);
  write(root, 'docs/ai/testing/MEMBERS-test-cases.json', `${JSON.stringify(validManifest('MEMBERS'), null, 2)}\n`);

  const assessed = assessDeliveryArtifacts(root, { delivery, scope: 'MEMBERS', text: 'Add member validation' });
  assert.equal(assessed.readiness, 'structurally-ready');

  const checked = checkProject(scanProject(root));
  assert.equal(checked.orphans.status, 'clean', JSON.stringify(checked.orphans));
  assert.equal(checked.orphans.count, 0);
  assert.deepEqual(checked.orphans.files, []);
});

test('custom caseRoot under docs/ai accepts valid files inside caseRoot and flags files outside it', (t) => {
  const root = createGovernedFixture(t, { caseRoot: 'docs/ai/qa-cases' });
  write(root, 'docs/ai/qa-cases/MEMBERS-test-cases.json', `${JSON.stringify(validManifest('MEMBERS'), null, 2)}\n`);
  write(root, 'docs/ai/testing/MEMBERS-test-cases.json', `${JSON.stringify(validManifest('MEMBERS'), null, 2)}\n`);

  const checked = checkProject(scanProject(root));
  assert.equal(checked.orphans.status, 'orphan-files-detected');
  assert.deepEqual(checked.orphans.files, ['docs/ai/testing/MEMBERS-test-cases.json']);
});

test('markdown-plus-json accepts verified execution manifest and completed baseline while flagging mismatched formats', (t) => {
  const root = createGovernedFixture(t, { caseFormat: 'markdown-plus-json' });
  write(root, 'docs/ai/testing/MEMBERS-execution.json', `${JSON.stringify(validManifest('MEMBERS'), null, 2)}\n`);
  write(
    root,
    'docs/ai/testing/MEMBERS-test-cases.md',
    '# MEMBERS test-case baseline\n\nExecution manifest: [MEMBERS-execution.json](MEMBERS-execution.json)\n\n## Test basis\nConfirmed requirement REQ-MEM-001.\n',
  );
  write(root, 'docs/ai/testing/OTHER-test-cases.json', `${JSON.stringify(validManifest('OTHER'), null, 2)}\n`);

  const checked = checkProject(scanProject(root));
  assert.equal(checked.orphans.status, 'orphan-files-detected');
  assert.deepEqual(checked.orphans.files, ['docs/ai/testing/OTHER-test-cases.json']);
});

test('malformed, empty, placeholder, scope-mismatched, unrelated, nested, symlink, and stale-import files remain orphans', (t) => {
  const root = createGovernedFixture(t);
  // 1. Fresh empty scaffold (missing evidence)
  write(root, 'docs/ai/testing/EMPTY-test-cases.json', `${JSON.stringify(defaultTestCaseManifest({ scope: 'EMPTY' }), null, 2)}\n`);
  // 2. Placeholder text
  const withPlaceholder = validManifest('DRAFT');
  withPlaceholder.cases[0].title = 'TODO: fill member validation case';
  write(root, 'docs/ai/testing/DRAFT-test-cases.json', `${JSON.stringify(withPlaceholder, null, 2)}\n`);
  // 3. Malformed JSON
  write(root, 'docs/ai/testing/BROKEN-test-cases.json', '{ invalid json');
  // 4. Scope mismatch
  write(root, 'docs/ai/testing/AUTH-test-cases.json', `${JSON.stringify(validManifest('BILLING'), null, 2)}\n`);
  // 5. Unrelated files and invalid naming
  write(root, 'docs/ai/testing/notes.md', '# Notes\n');
  write(root, 'docs/ai/testing/random.json', '{"ok":true}\n');
  write(root, 'docs/ai/testing/lower-test-cases.json', `${JSON.stringify(validManifest('LOWER'), null, 2)}\n`);
  // 6. Nested path under caseRoot
  write(root, 'docs/ai/testing/nested/MEMBERS-test-cases.json', `${JSON.stringify(validManifest('MEMBERS'), null, 2)}\n`);
  // 7. Symlink pointing to a valid manifest
  write(root, 'outside-valid.json', `${JSON.stringify(validManifest('LINKED'), null, 2)}\n`);
  fs.symlinkSync(path.join(root, 'outside-valid.json'), path.join(root, 'docs/ai/testing/LINKED-test-cases.json'));
  // 8. Stale context import digest
  const withStaleImport = validManifest('STALE');
  withStaleImport.imports = [{ path: 'qa/context.json', sha256: '0'.repeat(64) }];
  write(root, 'qa/context.json', JSON.stringify({ schemaVersion: 1, shared: { actors: {}, environments: {}, data: {} } }));
  write(root, 'docs/ai/testing/STALE-test-cases.json', `${JSON.stringify(withStaleImport, null, 2)}\n`);

  const checked = checkProject(scanProject(root));
  assert.equal(checked.orphans.status, 'orphan-files-detected');
  assert.deepEqual(checked.orphans.files, [
    'docs/ai/testing/AUTH-test-cases.json',
    'docs/ai/testing/BROKEN-test-cases.json',
    'docs/ai/testing/DRAFT-test-cases.json',
    'docs/ai/testing/EMPTY-test-cases.json',
    'docs/ai/testing/LINKED-test-cases.json',
    'docs/ai/testing/STALE-test-cases.json',
    'docs/ai/testing/lower-test-cases.json',
    'docs/ai/testing/nested/MEMBERS-test-cases.json',
    'docs/ai/testing/notes.md',
    'docs/ai/testing/random.json',
  ].sort((left, right) => left.localeCompare(right)));
});
