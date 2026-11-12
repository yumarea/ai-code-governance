import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildArtifacts, defaultConfig } from '../src/generator.mjs';
import { applyArtifactPlan, planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { checkProject } from '../src/checker.mjs';

function fixture(context) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-pilot-preservation-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = { ...defaultConfig(scan), clients: ['codex'], stacks: ['generic-unknown'] };
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  return { root, config };
}

test('seed edits are reported without overwriting owner content and sync accepts the new baseline', (context) => {
  const { root, config } = fixture(context);
  const manifestPath = path.join(root, '.ai-governance/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const seed = manifest.seeds.find((entry) => entry.path.endsWith('SKILL.md'));
  assert.ok(seed, 'a real generated skill must have a seed baseline');
  const absolute = path.join(root, seed.path);
  const edited = `${fs.readFileSync(absolute, 'utf8')}\nOwner-specific working convention.\n`;
  fs.writeFileSync(absolute, edited);
  const result = checkProject(scanProject(root));
  assert.ok(result.warnings.some((warning) => warning.includes(seed.path) && warning.includes('seed content changed')));
  assert.equal(fs.readFileSync(absolute, 'utf8'), edited, 'checking is read-only');
  const scan = scanProject(root);
  applyArtifactPlan(root, planArtifacts(root, buildArtifacts(config, scan)));
  assert.equal(fs.readFileSync(absolute, 'utf8'), edited, 'sync preserves the seed');
  const refreshed = checkProject(scanProject(root));
  assert.ok(!refreshed.warnings.some((warning) => warning.includes(seed.path) && warning.includes('seed content changed')));
});

test('conditional context load remains visible separately from the required closure', (context) => {
  const { root } = fixture(context);
  const result = checkProject(scanProject(root));
  assert.ok(result.telemetry.context.conditional.files > 0);
  assert.ok(result.telemetry.context.conditional.tokens > 0);
  assert.equal(result.telemetry.context.conditional.effectiveBehaviorChangeTokens,
    result.telemetry.context.profiles.behavior_change + result.telemetry.context.conditional.tokens);
});

test('seed baseline checks refuse symbolic-link ancestors instead of reading outside the project', (context) => {
  const { root } = fixture(context);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-seed-outside-'));
  context.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'owner.md'), 'Owner material outside the project.\n');
  fs.symlinkSync(outside, path.join(root, 'linked-seeds'), process.platform === 'win32' ? 'junction' : 'dir');
  const manifestPath = path.join(root, '.ai-governance/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.seeds.push({ path: 'linked-seeds/owner.md', kind: 'seed', sha256: '0'.repeat(64) });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const originalRead = fs.readFileSync;
  let outsideReads = 0;
  context.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (typeof file === 'string' && [path.join(root, 'linked-seeds/owner.md'), path.join(outside, 'owner.md')].includes(file)) outsideReads += 1;
    return originalRead.call(this, file, ...args);
  });
  const result = checkProject(scanProject(root));
  assert.equal(outsideReads, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('linked-seeds/owner.md')));
});

test('managed drift explains the exact repair action while check leaves bytes unchanged', (context) => {
  const { root } = fixture(context);
  const absolute = path.join(root, 'AGENTS.md');
  const original = fs.readFileSync(absolute, 'utf8');
  const edited = original.replace('<!-- ai-code-governance:end -->', 'Changed managed instructions.\n<!-- ai-code-governance:end -->');
  assert.notEqual(edited, original);
  fs.writeFileSync(absolute, edited);
  const result = checkProject(scanProject(root));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('AGENTS.md') && error.includes('aicg sync . --force')));
  assert.equal(fs.readFileSync(absolute, 'utf8'), edited);
});
