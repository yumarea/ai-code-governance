import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkProject } from '../src/checker.mjs';
import { initCommand, prepareInit } from '../src/cli/commands/init.mjs';
import { buildExecutionPlan } from '../src/execution-plan.mjs';
import { defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { repositoryTopologyMigrationRequired } from '../src/modules/repository/index.mjs';
import { scanProject } from '../src/scanner.mjs';

function fixture(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `aicg-topology-${name}-`));
}

function write(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

test('pnpm-workspace.yaml with only allowBuilds is detected as brownfield single-repo', (context) => {
  const root = fixture('allow-builds');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-web-stack', dependencies: { react: '19.0.0' } }));
  write(root, 'pnpm-workspace.yaml', 'allowBuilds:\n  esbuild: true\n');
  write(root, 'src/App.tsx', 'export const App = () => null;\n');

  const scan = scanProject(root, { probeEnvironment: false });
  assert.equal(scan.projectMode, 'brownfield');
});

test('pnpm-workspace.yaml with packages entries is detected as monorepo', (context) => {
  const root = fixture('packages');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-monorepo' }));
  write(root, 'pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");

  const scan = scanProject(root, { probeEnvironment: false });
  assert.equal(scan.projectMode, 'monorepo');
});

test('package.json with empty workspaces array is not treated as monorepo', (context) => {
  const root = fixture('empty-workspaces');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-web-stack', workspaces: [] }));

  const scan = scanProject(root, { probeEnvironment: false });
  assert.equal(scan.projectMode, 'brownfield');
});

test('repositoryTopologyMigrationRequired detects single-repo vs monorepo transitions', (context) => {
  const root = fixture('migration-flag');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-web-stack' }));
  write(root, 'pnpm-workspace.yaml', 'allowBuilds:\n  esbuild: true\n');
  const scan = scanProject(root, { probeEnvironment: false });

  assert.equal(repositoryTopologyMigrationRequired(scan, { projectMode: 'monorepo' }), true);
  assert.equal(repositoryTopologyMigrationRequired(scan, { projectMode: 'brownfield' }), false);
});

test('official non-interactive init reconciles misclassified monorepo to active brownfield architecture while preserving decisions and baseline sources', async (context) => {
  const root = fixture('reconcile');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-web-stack', dependencies: { react: '19.0.0' } }));
  write(root, 'pnpm-workspace.yaml', "packages:\n  - 'packages/*'\n");
  write(root, 'src/App.tsx', 'export const App = () => null;\n');
  write(root, 'src/services/client.ts', 'export const ping = () => true;\n');

  const initialScan = scanProject(root, { probeEnvironment: false });
  assert.equal(initialScan.projectMode, 'monorepo');

  const seedConfig = {
    ...defaultConfig(initialScan),
    clients: ['codex'],
    clientSupport: { mode: 'selected', selectedClients: ['codex'], source: 'cli' },
    domainConstraints: ['Keep domain boundary invariants intact.'],
    confirmedRiskSignals: ['authorization'],
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'new-code-standard', source: 'config' },
  };
  write(root, 'init-config.json', JSON.stringify(seedConfig));
  await initCommand(root, {
    config: path.join(root, 'init-config.json'),
    yes: true,
    'no-assist': true,
    skipCompletionAssist: true,
  });

  // Switch pnpm-workspace.yaml to allowBuilds-only (matching single-repo pnpm v10/11 usage)
  write(root, 'pnpm-workspace.yaml', 'allowBuilds:\n  esbuild: true\n');
  const preCheck = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(preCheck.ok, false);
  assert.ok(preCheck.errors.some((entry) => entry.includes('migration-required')));

  const configPath = path.join(root, '.ai-governance/config.json');
  const prepared = await prepareInit(root, {
    config: configPath,
    yes: true,
    'dry-run': true,
    'no-assist': true,
  });
  const executionPlan = buildExecutionPlan({
    intent: { id: 'governance.initialize', handler: 'init', mode: 'write' },
    scan: prepared.scan,
    artifactPlan: prepared.plan,
    config: prepared.config,
  });
  await initCommand(root, {
    config: configPath,
    yes: true,
    approve: executionPlan.planHash,
    'no-assist': true,
    skipCompletionAssist: true,
  });

  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(saved.projectMode, 'brownfield');
  assert.equal(saved.initialClassification.codebase.projectMode, 'brownfield');
  assert.equal(saved.initialClassification.codebase.topology.value, 'single-repo');
  assert.equal(saved.architecture.topologyBinding, 'single-repo');
  assert.equal(saved.architecture.status, 'active');
  assert.ok(saved.architecture.scope.baselineSourcePaths.includes('src/App.tsx'));
  assert.ok(saved.architecture.scope.baselineSourcePaths.includes('src/services/client.ts'));
  assert.deepEqual(saved.domainConstraints, ['Keep domain boundary invariants intact.']);
  assert.deepEqual(saved.confirmedRiskSignals, ['authorization']);

  const postCheck = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(postCheck.ok, true, postCheck.errors.join('; '));
  assert.equal(postCheck.architecture.status, 'active');
});

test('checker warns on internally inconsistent stored topology fields and suggests official reconcile command', async (context) => {
  const root = fixture('inconsistent-warning');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'sample-web-stack', dependencies: { react: '19.0.0' } }));
  write(root, 'src/App.tsx', 'export const App = () => null;\n');

  const scan = scanProject(root, { probeEnvironment: false });
  const seedConfig = {
    ...defaultConfig(scan),
    clients: ['codex'],
    clientSupport: { mode: 'selected', selectedClients: ['codex'], source: 'cli' },
    initialization: { lifecycle: 'existing', existingCodeStrategy: 'new-code-standard', source: 'config' },
  };
  write(root, 'init-config.json', JSON.stringify(seedConfig));
  await initCommand(root, {
    config: path.join(root, 'init-config.json'),
    yes: true,
    'no-assist': true,
    skipCompletionAssist: true,
  });

  const configPath = path.join(root, '.ai-governance/config.json');
  const mutated = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  mutated.architecture.topologyBinding = 'monorepo';
  fs.writeFileSync(configPath, `${JSON.stringify(mutated, null, 2)}\n`);

  const checked = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.ok(checked.warnings.some((entry) => entry.includes('inconsistent stored topology fields') && entry.includes('aicg init . --config .ai-governance/config.json --yes --dry-run')));
});

