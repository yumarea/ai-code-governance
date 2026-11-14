import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { assertArtifactPlanMatches, assertPlanFresh, buildExecutionPlan } from '../src/execution-plan.mjs';
import { defaultConfig, buildArtifacts } from '../src/generator.mjs';
import { planArtifacts } from '../src/managed-files.mjs';
import { scanProject } from '../src/scanner.mjs';
import { scanInputDescriptor, scanInputFingerprint } from '../src/modules/repository/input-fingerprint.mjs';
import { sha256 } from '../src/shared/index.mjs';

function fixture(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `aicg-execution-plan-${name}-`));
}

const initializeIntent = { id: 'governance.initialize', handler: 'init', mode: 'write' };
const pruneIntent = { id: 'governance.prune', handler: 'sync', mode: 'write' };

for (const object of ['root', 'directory', 'file']) for (const [name, bit] of [['sticky', 0o1000], ['setgid', 0o2000], ['setuid', 0o4000]]) {
  test(`prune approval binds ${name} on ${object}`, (context) => {
    const root = fixture(`${object}-${name}`);
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const target = object === 'root' ? root : path.join(root, 'nested');
    if (object === 'directory') fs.mkdirSync(target);
    if (object === 'file') fs.writeFileSync(target, 'Inert fixture content.\n');
    fs.chmodSync(target, 0o755);
    const plan = buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) });
    try { fs.chmodSync(target, 0o755 | bit); } catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error;
      context.skip(`${process.platform} cannot set ${name} on ${object}: ${error.code}`);
      return;
    }
    if ((fs.lstatSync(target).mode & 0o7777) !== (0o755 | bit)) {
      context.skip(`${process.platform} filesystem does not preserve ${name} on ${object}`);
      return;
    }
    assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /stale/.test(error.message));
    assert.notEqual(buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) }).planHash, plan.planHash);
  });
}

for (const change of ['add-empty-directory', 'remove-empty-directory', 'directory-mode', 'root-mode', 'file-to-directory', 'directory-to-file', 'directory-to-symlink']) {
  test(`prune approval becomes stale after ${change}`, (context) => {
    const root = fixture(change);
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const entry = path.join(root, 'content');
    if (change === 'file-to-directory') fs.writeFileSync(entry, 'content');
    else fs.mkdirSync(entry, { mode: 0o755 });
    const plan = buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) });
    if (change === 'add-empty-directory') fs.mkdirSync(path.join(root, 'new-empty'));
    if (change === 'remove-empty-directory') fs.rmdirSync(entry);
    if (change === 'directory-mode' || change === 'root-mode') {
      const target = change === 'root-mode' ? root : entry;
      const original = fs.statSync(target).mode & 0o777;
      context.after(() => { if (fs.existsSync(target)) fs.chmodSync(target, original); });
      fs.chmodSync(target, process.platform === 'win32' ? original & ~0o222 : original ^ 0o040);
      if ((fs.statSync(target).mode & 0o777) === original) {
        context.skip('This filesystem did not report a directory mode change.');
        return;
      }
    }
    if (change === 'file-to-directory') { fs.unlinkSync(entry); fs.mkdirSync(entry); }
    if (change === 'directory-to-file') { fs.rmdirSync(entry); fs.writeFileSync(entry, 'content'); }
    if (change === 'directory-to-symlink') { fs.rmdirSync(entry); fs.symlinkSync(root, entry, process.platform === 'win32' ? 'junction' : 'dir'); }
    assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /stale/.test(error.message));
    assert.notEqual(buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) }).planHash, plan.planHash);
  });
}

test('prune approval excludes git metadata and its internal directories', (context) => {
  const root = fixture('git-metadata');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) });
  fs.mkdirSync(path.join(root, '.git/objects'), { recursive: true });
  fs.writeFileSync(path.join(root, '.git/HEAD'), 'ref: refs/heads/main\n');
  fs.chmodSync(path.join(root, '.git'), 0o700);
  assert.equal(assertPlanFresh(plan), true);
  assert.equal(buildExecutionPlan({ intent: pruneIntent, scan: scanProject(root) }).planHash, plan.planHash);
});

test('execution plans reject stale preimages before apply', (context) => {
  const root = fixture('stale');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# User-managed entry\n');
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  const artifactPlan = planArtifacts(root, buildArtifacts(config, scan));
  const plan = buildExecutionPlan({ intent: initializeIntent, scan, artifactPlan, config });
  fs.appendFileSync(path.join(root, 'AGENTS.md'), 'changed after planning\n');
  assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /stale/.test(error.message));
});

test('execution plans reject repository input changes and altered desired content', (context) => {
  const root = fixture('inputs');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { react: '19.0.0' } }));
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  const artifactPlan = planArtifacts(root, buildArtifacts(config, scan));
  const plan = buildExecutionPlan({ intent: initializeIntent, scan, artifactPlan, config });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ dependencies: { react: '19.0.1' } }));
  assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /repository inputs changed/.test(error.message));

  const refreshedScan = scanProject(root);
  const refreshedConfig = defaultConfig(refreshedScan);
  const refreshedArtifactPlan = planArtifacts(root, buildArtifacts(refreshedConfig, refreshedScan));
  const refreshedPlan = buildExecutionPlan({ intent: initializeIntent, scan: refreshedScan, artifactPlan: refreshedArtifactPlan, config: refreshedConfig });
  refreshedArtifactPlan.operations.find((operation) => operation.path === 'AGENTS.md').desired += '\nchanged after approval\n';
  assert.throws(() => assertArtifactPlanMatches(refreshedPlan, root, refreshedArtifactPlan), (error) => error.exitCode === 2 && /approved artifact plan/.test(error.message));
});

test('execution plans bind effective deep scan inputs but ignore built-in runtime logs', (context) => {
  const root = fixture('effective-scan-inputs');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const deepDirectory = path.join(root, 'src/a/b/c/d/e/f');
  fs.mkdirSync(deepDirectory, { recursive: true });
  const deepSource = path.join(deepDirectory, 'feature.mjs');
  fs.writeFileSync(deepSource, 'export const value = 1;\n');
  fs.mkdirSync(path.join(root, 'logs'));
  fs.writeFileSync(path.join(root, 'logs/runtime.log'), 'first\n');

  const scan = scanProject(root);
  const plan = buildExecutionPlan({ intent: initializeIntent, scan });
  fs.writeFileSync(path.join(root, 'logs/runtime.log'), 'second\n');
  assert.equal(assertPlanFresh(plan), true);

  fs.writeFileSync(deepSource, 'export const value = 2;\n');
  assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /repository inputs changed/.test(error.message));
});

test('execution input descriptors bind visible regular-file bytes and link targets', (context) => {
  const root = fixture('content-digests');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const content = 'export const visible = true;\n';
  fs.writeFileSync(path.join(root, 'visible.mjs'), content);
  fs.symlinkSync('visible.mjs', path.join(root, 'visible-link.mjs'));

  const descriptor = scanInputDescriptor(scanProject(root));
  const file = descriptor.files.find((entry) => entry.path === 'visible.mjs');
  const link = descriptor.files.find((entry) => entry.path === 'visible-link.mjs');
  assert.equal(file.sha256, sha256(content));
  assert.equal(link.target, 'visible.mjs');
  assert.equal(Object.hasOwn(link, 'sha256'), false);
});

test('execution plans bind the project ignore policy itself', (context) => {
  const root = fixture('ignore-policy');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'public'));
  fs.writeFileSync(path.join(root, 'public/vendor.js'), '/* vendor */\n');
  fs.writeFileSync(path.join(root, '.aicgignore'), 'public/vendor.js\n');
  const plan = buildExecutionPlan({ intent: initializeIntent, scan: scanProject(root) });
  assert.equal(assertPlanFresh(plan), true);
  fs.writeFileSync(path.join(root, '.aicgignore'), 'public/**\n');
  assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /repository inputs changed/.test(error.message));
});

test('execution plans explicitly bind deterministic manifest content', (context) => {
  const root = fixture('manifest');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  const artifactPlan = planArtifacts(root, buildArtifacts(config, scan));
  const plan = buildExecutionPlan({ intent: initializeIntent, scan, artifactPlan, config });
  const operation = plan.operations.find((item) => item.path === '.ai-governance/manifest.json');
  assert.ok(operation);
  assert.equal(operation.action, 'create');
  assert.equal(operation.afterSha256.length, 64);
  artifactPlan.manifest.content = `${artifactPlan.manifest.content}\n`;
  assert.throws(() => assertArtifactPlanMatches(plan, root, artifactPlan), (error) => error.exitCode === 2 && /approved artifact plan/.test(error.message));
});

test('execution plans reject a symlink inserted after planning', (context) => {
  const root = fixture('symlink');
  const outside = fixture('symlink-outside');
  context.after(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  const artifactPlan = planArtifacts(root, buildArtifacts(config, scan));
  const plan = buildExecutionPlan({ intent: initializeIntent, scan, artifactPlan, config });
  fs.symlinkSync(outside, path.join(root, '.cursor'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertPlanFresh(plan), (error) => error.exitCode === 2 && /repository inputs changed/.test(error.message));
  assert.equal(fs.readdirSync(outside).length, 0);
});

test('execution plans bind the planned link rather than its covered descendants', (context) => {
  const root = fixture('planned-link');
  const outside = fixture('planned-link-target');
  const alternate = fixture('planned-link-alternate');
  context.after(() => {
    for (const directory of [root, outside, alternate]) fs.rmSync(directory, { recursive: true, force: true });
  });
  const linkPath = path.join(root, '.agents');
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(outside, linkPath, linkType);
  const scan = scanProject(root);
  const config = defaultConfig(scan);
  const artifactPlan = planArtifacts(root, buildArtifacts(config, scan), { migrateLinks: true });
  const plan = buildExecutionPlan({ intent: initializeIntent, scan, artifactPlan, config });
  const relative = '.agents/skills/generic-unknown/SKILL.md';
  assert.deepEqual(plan.operations.find((operation) => operation.path === relative).before, {
    kind: 'covered-by-planned-link', link: '.agents',
  });

  const linkedArtifact = path.join(outside, path.relative('.agents', relative));
  fs.mkdirSync(path.dirname(linkedArtifact), { recursive: true });
  fs.writeFileSync(linkedArtifact, '# Owner-managed target\n');
  assert.equal(assertPlanFresh(plan), true);
  assert.equal(assertArtifactPlanMatches(plan, root, artifactPlan), true);

  fs.unlinkSync(linkPath);
  fs.symlinkSync(alternate, linkPath, linkType);
  assert.throws(() => assertPlanFresh(plan), /stale/);
  assert.throws(() => assertArtifactPlanMatches(plan, root, artifactPlan), /approved artifact plan/);
});

test('execution plans bind the exact user content remaining after managed block removal', (context) => {
  const root = fixture('block-removal-output');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# User content\n');
  const scan = scanProject(root);
  const artifactPlan = planArtifacts(root, []);
  artifactPlan.operations.push({ path: 'CLAUDE.md', ownership: 'managed-block', kind: 'adapter', source: 'AGENTS.md', changed: true, remove: true, deleteWhenEmpty: false, desired: '# User content\n' });
  const plan = buildExecutionPlan({ intent: { id: 'governance.prune', handler: 'sync', mode: 'write' }, scan, artifactPlan });
  artifactPlan.operations[0].desired = '# Lost user content\n';
  assert.throws(() => assertArtifactPlanMatches(plan, root, artifactPlan), (error) => error.exitCode === 2 && /approved artifact plan/.test(error.message));
});


test('content identity survives checkout copies but approval binds the target root', (context) => {
  const first = fixture('first-checkout');
  const second = fixture('second-checkout');
  const configRoot = fixture('checkout-config');
  context.after(() => {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(second, { recursive: true, force: true });
    fs.rmSync(configRoot, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(first, 'package.json'), JSON.stringify({ name: 'sample-web-stack' }));
  fs.writeFileSync(path.join(first, 'source.mjs'), 'export const value = 1;\n');
  fs.cpSync(first, second, { recursive: true });
  const firstScan = scanProject(first);
  const secondScan = scanProject(second);
  assert.equal(firstScan.projectName, 'sample-web-stack');
  assert.equal(secondScan.projectName, firstScan.projectName);
  assert.equal(scanInputFingerprint(firstScan), scanInputFingerprint(secondScan));
  const firstPlan = buildExecutionPlan({ intent: initializeIntent, scan: firstScan });
  const secondPlan = buildExecutionPlan({ intent: initializeIntent, scan: secondScan });
  assert.notEqual(firstPlan.planHash, secondPlan.planHash);
  assert.equal(assertPlanFresh(firstPlan), true);
  assert.equal(assertPlanFresh(secondPlan), true);
  assert.throws(() => assertPlanFresh({ ...firstPlan, targetRoot: second }), /digest is invalid/);
  const firstArtifacts = planArtifacts(first, buildArtifacts(defaultConfig(firstScan), firstScan));
  const artifactExecution = buildExecutionPlan({ intent: initializeIntent, scan: firstScan, artifactPlan: firstArtifacts });
  assert.throws(() => assertArtifactPlanMatches(artifactExecution, second, firstArtifacts), /target root.*apply target/);

  const before = (root) => fs.readdirSync(root, { recursive: true }).sort().map((relative) => {
    const absolute = path.join(root, relative);
    const stat = fs.lstatSync(absolute);
    return { relative, mode: stat.mode, mtimeMs: stat.mtimeMs, content: stat.isFile() ? fs.readFileSync(absolute, 'utf8') : null };
  });
  const firstBefore = before(first);
  const secondBefore = before(second);
  const answers = path.join(configRoot, 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ initialization: { lifecycle: 'existing', existingCodeStrategy: 'keep-existing' } }));
  const initialize = (root, extra) => spawnSync(process.execPath, [path.resolve('bin/aicg.js'), 'init', root,
    '--yes', '--clients', 'all', '--config', answers, '--no-assist', ...extra], { encoding: 'utf8' });
  const preview = initialize(first, ['--dry-run']);
  assert.equal(preview.status, 0, preview.stderr);
  const approvedHash = JSON.parse(preview.stdout.slice(preview.stdout.indexOf('{\n  \"dryRun\"'))).planHash;
  const rejected = initialize(second, ['--approve', approvedHash]);
  assert.equal(rejected.status, 2, rejected.stderr);
  assert.match(rejected.stderr + rejected.stdout, /approv|planHash/i);
  assert.deepEqual(before(first), firstBefore);
  assert.deepEqual(before(second), secondBefore);
});

test('touching unchanged content preserves the scan fingerprint and current-root approval', (context) => {
  const root = fixture('timestamp-only');
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'source.mjs');
  fs.writeFileSync(source, 'export const value = 1;\n');
  const initialScan = scanProject(root);
  const initialFingerprint = scanInputFingerprint(initialScan);
  const plan = buildExecutionPlan({ intent: initializeIntent, scan: initialScan });
  const changedTime = new Date(Date.now() - 60_000);
  fs.utimesSync(source, changedTime, changedTime);
  assert.equal(scanInputFingerprint(scanProject(root)), initialFingerprint);
  assert.equal(buildExecutionPlan({ intent: initializeIntent, scan: scanProject(root) }).planHash, plan.planHash);
  assert.equal(assertPlanFresh(plan), true);
});
