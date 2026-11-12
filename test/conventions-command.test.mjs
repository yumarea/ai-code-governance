import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { projectConventionIssues } from '../src/modules/standards/project-conventions.mjs';
import { readCanonicalPath } from '../src/modules/governance/index.mjs';
import { readText } from '../src/adapters/filesystem/index.mjs';
import { conventionsCommand } from '../src/cli/commands/conventions.mjs';

function write(root, relative, content) {
  fs.mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
  fs.writeFileSync(path.join(root, relative), content);
}

test('conventions refresh previews, requires --yes, writes the seed, and clears the stale evidence warning', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-conventions-refresh-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ name: 'conventions-refresh-fixture', type: 'module' }));
  write(root, 'src/controllers/order.ts', 'export const list = () => [];\n');
  write(root, 'src/services/order.ts', 'export const order = 1;\n');
  write(root, 'src/services/user.ts', 'export const user = 1;\n');
  write(root, 'src/services/account.ts', 'export const account = 1;\n');
  write(root, 'src/repositories/order.ts', 'export const repo = 1;\n');
  write(root, 'src/dtos/order.ts', 'export interface Order { id: string }\n');
  write(root, 'src/pages/Orders.tsx', 'export const Orders = () => null;\n');
  write(root, 'src/components/Button.tsx', 'export const Button = () => null;\n');
  write(root, 'test/orders.test.ts', 'import "../src/services/order.ts";\n');

  const initialScan = scanProject(root);
  const config = { ...defaultConfig(initialScan), clients: ['codex'] };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, initialScan)));
  const relative = readCanonicalPath(root, 'docs/ai/project-conventions.json');
  const before = readText(path.join(root, relative), '');
  assert.deepEqual(projectConventionIssues(root, scanProject(root)), []);

  write(root, 'src/services/order.ts', 'export const order = 2;\n');
  const stale = projectConventionIssues(root, scanProject(root));
  assert.ok(stale.some((issue) => issue.status === 'stale'), 'a changed evidence digest must surface as a stale convention warning');

  const preview = conventionsCommand(root, 'refresh', { 'dry-run': true, json: true });
  assert.equal(preview.changed, true);
  assert.equal(preview.dryRun, true);
  assert.equal(readText(path.join(root, relative), ''), before, '--dry-run must not write the catalog');

  assert.throws(() => conventionsCommand(root, 'refresh', {}), /conventions refresh would rewrite/);
  assert.equal(readText(path.join(root, relative), ''), before, 'a missing --yes must not write the catalog');

  const written = conventionsCommand(root, 'refresh', { yes: true, json: true });
  assert.equal(written.changed, true);
  assert.equal(written.written, true);
  assert.notEqual(readText(path.join(root, relative), ''), before);
  assert.deepEqual(projectConventionIssues(root, scanProject(root)), []);

  const again = conventionsCommand(root, 'refresh', { 'dry-run': true, json: true });
  assert.equal(again.changed, false);
});
