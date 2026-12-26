import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { scanProject } from '../src/scanner.mjs';
import { prepareInit } from '../src/cli/commands/init.mjs';

test('monorepo unit AGENTS.md and index isolate per-package stacks beyond 8 packages', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-monorepo-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true }, null, 2));

  // Create 9 backend packages so manifestPaths exceeds the 8-item display slice.
  for (let i = 1; i <= 9; i += 1) {
    const dir = path.join(root, 'apps', `srv-${i}`);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: `@mono/srv-${i}`,
      dependencies: { fastify: '^5.0.0', 'drizzle-orm': '^0.38.0', pg: '^8.13.0' },
    }, null, 2));
    fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const ok = true;\n');
  }

  fs.mkdirSync(path.join(root, 'apps', 'web', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'apps', 'web', 'package.json'), JSON.stringify({
    name: '@mono/web',
    dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' },
  }, null, 2));
  fs.writeFileSync(path.join(root, 'apps', 'web', 'src', 'app.tsx'), 'export const App = () => null;\n');

  fs.mkdirSync(path.join(root, 'packages', 'shared', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'packages', 'shared', 'package.json'), JSON.stringify({
    name: '@mono/shared',
  }, null, 2));
  fs.writeFileSync(path.join(root, 'packages', 'shared', 'src', 'constants.ts'), 'export const CODE = "OK";\n');

  const scan = scanProject(root, { probeEnvironment: false });
  const prepared = await prepareInit(root, { yes: true, 'no-assist': true }, {
    providedScan: scan,
    suppliedConfig: {
      clients: ['codex'],
      stacks: ['frontend-react', 'backend-node'],
      initialization: { lifecycle: 'existing', existingCodeStrategy: 'new-code-standard' },
    },
  });

  const artifacts = new Map(prepared.plan.operations.map((op) => [op.path, op.desired ?? op.content ?? '']));
  const index = JSON.parse(artifacts.get('docs/ai/development/index.json'));
  const srv9Unit = index.units.find((u) => u.path === 'apps/srv-9');
  const webUnit = index.units.find((u) => u.path === 'apps/web');
  const sharedUnit = index.units.find((u) => u.path === 'packages/shared');
  assert.deepEqual(srv9Unit.stacks, ['backend-node']);
  assert.deepEqual(webUnit.stacks, ['frontend-react']);
  assert.deepEqual(sharedUnit.stacks, []);

  const srv9Agents = artifacts.get('apps/srv-9/AGENTS.md');
  assert.match(srv9Agents, /fastify-contracts-and-serialization/);
  assert.doesNotMatch(srv9Agents, /react-component-purity/);

  const webAgents = artifacts.get('apps/web/AGENTS.md');
  assert.match(webAgents, /react-component-purity/);
  assert.doesNotMatch(webAgents, /fastify-contracts-and-serialization|drizzle-transaction-boundaries/);

  const sharedAgents = artifacts.get('packages/shared/AGENTS.md');
  assert.match(sharedAgents, /module-boundaries/);
  assert.doesNotMatch(sharedAgents, /react-component-purity|fastify-contracts-and-serialization/);
});
