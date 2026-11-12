import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testRoot = path.dirname(fileURLToPath(import.meta.url));
const workflow = fs.readFileSync(path.join(testRoot, '..', '.github/workflows/ci.yml'), 'utf8');

test('CI runs layered on pull requests, main pushes, and release tags', () => {
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /push:/);
  assert.match(workflow, /branches:\s*\[?\s*main/);
  assert.match(workflow, /tags:\s*\[?\s*'v\*'/);
  assert.match(workflow, /workflow_dispatch:/);
});

test('platform state is published from current run evidence including both Windows legs', () => {
  assert.match(workflow, /platform-state/);
  assert.match(workflow, /needs:\s*\[?\s*fast/);
  assert.match(workflow, /actions\/upload-artifact/);
  assert.match(workflow, /platform:process\.platform/);
  assert.doesNotMatch(workflow, /continue-on-error/);
  assert.doesNotMatch(workflow, /dangerously|--full-auto|--yolo/);
});

test('the required fast layer is never softened and node stays above the 24 floor for the required layer', () => {
  const fastJob = workflow.slice(workflow.indexOf('  fast:'), workflow.indexOf('  full:'));
  assert.doesNotMatch(fastJob, /continue-on-error/);
  assert.match(fastJob, /node-version:\s*24/);
});
test('published platform state is derived from the legs the run produced, not from a literal list', () => {
  assert.doesNotMatch(workflow, /"verifiedPlatforms":\["linux","darwin"\]/);
  assert.match(workflow, /pattern:\s*platform-leg-\*/);
  assert.match(workflow, /fullExpected &&/);
  assert.match(workflow, /supportedNodes\.every/);
  assert.match(workflow, /leg\.status === 'success'/);
  assert.match(workflow, /platform-leg\.json/);
  assert.match(workflow, /if:\s*always\(\)/);
});

test('every matrix leg records its own real status before the state job reads it', () => {
  const fullJob = workflow.slice(workflow.indexOf('full:'), workflow.indexOf('platform-state:'));
  assert.match(fullJob, /status:\s*'\$\{\{\s*job\.status\s*\}\}'/);
  assert.match(fullJob, /if:\s*always\(\)/);
  assert.match(workflow, /verifiedPlatforms\.length !== supported\.length/);
});

test('platform state accepts the actual Node platform IDs and requires both versions', (context) => {
  const script = workflow.match(/node - <<'NODE'\n([\s\S]+?)^ +NODE$/m)?.[1];
  assert.ok(script, 'platform state script is present');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aicg-platform-'));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const platform of ['darwin', 'linux', 'win32']) {
    for (const node of ['22', '24']) {
      const artifact = path.join(root, 'legs', platform + '-' + node);
      fs.mkdirSync(artifact, { recursive: true });
      fs.writeFileSync(path.join(artifact, 'platform-leg.json'), JSON.stringify({ platform, node, status: 'success' }));
    }
  }
  const run = (fullResult) => spawnSync(process.execPath, ['-e', script], {
    cwd: root, env: { ...process.env, FULL_RESULT: fullResult }, encoding: 'utf8',
  });
  const readPlatforms = () => JSON.parse(fs.readFileSync(path.join(root, 'platform-state.json'), 'utf8')).verifiedPlatforms;
  const success = run('success');
  assert.equal(success.status, 0, success.stderr);
  assert.deepEqual(readPlatforms(), ['darwin', 'linux', 'win32']);
  fs.rmSync(path.join(root, 'legs', 'win32-24'), { recursive: true });
  assert.equal(run('success').status, 1);
  assert.deepEqual(readPlatforms(), ['darwin', 'linux']);
});
