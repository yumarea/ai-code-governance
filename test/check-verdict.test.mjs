import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { checkProject } from '../src/checker.mjs';
import { scanProject } from '../src/scanner.mjs';

const cli = path.resolve('bin/aicg.js');

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd: process.cwd(), encoding: 'utf8' });
}

test('check exposes pass-with-warnings and structured counts when warnings or orphans exist while keeping ok true', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-check-verdict-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const initialized = run(['init', root, '--yes', '--no-assist', '--clients', 'codex']);
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);

  const orphan = path.join(root, 'docs/ai/unmanaged-orphan.md');
  fs.writeFileSync(orphan, '# stray file\n');

  const apiResult = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(apiResult.ok, true);
  assert.equal(apiResult.verdict, 'pass-with-warnings');
  assert.equal(apiResult.counts.errors, 0);
  assert.ok(apiResult.counts.warnings >= 1);
  assert.ok(apiResult.counts.orphans >= 1);
  assert.equal(typeof apiResult.counts.staleConventions, 'number');
  assert.equal(typeof apiResult.counts.conventionConflicts, 'number');
  assert.equal(typeof apiResult.counts.sharedLiterals, 'number');

  const jsonRun = run(['check', root, '--json', '--enforce']);
  assert.equal(jsonRun.status, 0, jsonRun.stderr || jsonRun.stdout);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.verdict, 'pass-with-warnings');
  assert.equal(parsed.summary.verdict, 'pass-with-warnings');
  assert.equal(parsed.summary.governance, 'passed');

  const humanRun = run(['check', root]);
  assert.equal(humanRun.status, 0, humanRun.stderr || humanRun.stdout);
  assert.match(humanRun.stdout, /^governance_check=pass-with-warnings$/m);
  assert.match(humanRun.stdout, /^governance_counts=warnings=\d+ orphans=\d+ stale_conventions=\d+$/m);
});

test('check reports verdict fail when a managed file is corrupted', (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-check-verdict-fail-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const initialized = run(['init', root, '--yes', '--no-assist', '--clients', 'codex']);
  assert.equal(initialized.status, 0, initialized.stderr || initialized.stdout);

  fs.writeFileSync(path.join(root, 'docs/ai/context-map.yaml'), 'invalid: [\n');
  const apiResult = checkProject(scanProject(root, { probeEnvironment: false }));
  assert.equal(apiResult.ok, false);
  assert.equal(apiResult.verdict, 'fail');
  assert.ok(apiResult.counts.errors >= 1);

  const humanRun = run(['check', root, '--enforce']);
  assert.equal(humanRun.status, 1);
  assert.match(humanRun.stdout, /^governance_check=fail$/m);
});
